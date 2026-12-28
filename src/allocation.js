import { z } from 'zod'
import { slots, tomorrow } from './storage.js'

// Everyone is qualified for these mock visits. Preferences are soft constraints.
export const specialties = {
  1: ['Air conditioner', 'Water purifier'],
  2: ['Refrigerator', 'Washing machine'],
  3: ['Microwave', 'Washing machine'],
}
const starts = [9, 11, 14, 16]
export function rankOptions(techs, schedule, current, requested) {
  const candidates = []
  for (const tech of techs) {
    const jobs = schedule.filter((s) => s.technician_id === tech.id)
    for (const [slot, window] of slots.entries()) {
      if (slot === current.slot || jobs.some((j) => j.slot === slot)) continue
      candidates.push({
        id: tech.id,
        name: tech.name,
        slot,
        window,
        specialist: specialties[tech.id]?.includes(current.appliance) ?? false,
        workload: jobs.length,
        distance: Math.abs(starts[slot] - starts[requested]),
      })
    }
  }
  // Rank windows by time first. Never silently accept an alternative.
  const ranked = candidates.sort(
    (a, b) =>
      a.distance - b.distance ||
      Number(b.specialist) - Number(a.specialist) ||
      a.workload - b.workload ||
      Number(b.id === current.technician_id) - Number(a.id === current.technician_id) ||
      a.slot - b.slot ||
      a.id - b.id,
  )
  return ranked.filter((v, i) => ranked.findIndex((w) => w.slot === v.slot) === i)
}

export async function booking(q, visitId) {
  const [current] = await q(
    `SELECT s.*,c.name,c.appliance,c.do_not_call,v.customer_id,v.status,
    v.last_response_id,s.day::text AS date FROM schedule s JOIN visits v ON v.id=s.visit_id
    JOIN customers c ON c.id=v.customer_id WHERE s.visit_id=$1 AND s.day=${tomorrow} FOR UPDATE`,
    [visitId],
  )
  if (!current) throw Error('Booking is no longer scheduled.')
  return current
}

async function fillVacancy(q, current) {
  const [next] = await q(`SELECT w.customer_id,c.name FROM waiting_list w
    JOIN customers c ON c.id=w.customer_id WHERE w.day=${tomorrow}
    AND NOT w.taken AND NOT c.do_not_call ORDER BY position LIMIT 1 FOR UPDATE OF w`)
  if (!next) return null
  await q(`UPDATE waiting_list SET taken=true WHERE day=${tomorrow} AND customer_id=$1`, [
    next.customer_id,
  ])
  const [visit] = await q(
    `INSERT INTO visits(customer_id,day,status,reason)
    VALUES ($1,${tomorrow},'promoted','First eligible waitlisted customer. Confirmation needed.') RETURNING id`,
    [next.customer_id],
  )
  await q(`INSERT INTO schedule VALUES ($1,${tomorrow},$2,$3)`, [
    visit.id,
    current.technician_id,
    current.slot,
  ])
  return next.name
}

// Called under the same schedule lock for automatic decisions and manual corrections.
export async function allocate(q, current, decision, requested, hi = false) {
  if (decision.status === 'cancelled') {
    await q('DELETE FROM schedule WHERE visit_id=$1', [current.visit_id])
  } else if (decision.status === 'confirmed' && requested !== current.slot) {
    const techs = await q('SELECT * FROM technicians')
    const schedule = await q(`SELECT technician_id,slot FROM schedule WHERE day=${tomorrow}`)
    const options = rankOptions(techs, schedule, current, requested)
    const selected = options.find((v) => v.slot === requested)
    if (!selected) {
      const alternatives = options.map((o) => o.window)
      const extra = alternatives.length
        ? (hi ? ' अन्य समय: ' : ' Available windows: ') + alternatives.join(', ') + '.'
        : ''
      return {
        status: 'review',
        handoff: true,
        priority: 'normal',
        alternatives,
        reason: 'All technicians are booked for ' + slots[requested] + '. Original slot held.',
        message:
          (hi
            ? 'यह समय उपलब्ध नहीं है। टीम आपकी मदद करेगी।'
            : 'That time is full. A coordinator will help.') + extra,
      }
    }
    await q('UPDATE schedule SET technician_id=$1,slot=$2 WHERE visit_id=$3', [
      selected.id,
      requested,
      current.visit_id,
    ])
    decision.status = 'rescheduled'
    decision.assignment = selected
    decision.reason = `Moved to ${selected.window} with ${selected.name} (${selected.specialist ? 'specialist' : 'generalist'}, ${selected.workload} prior bookings).`
  } else return decision
  decision.promoted = await fillVacancy(q, current)
  decision.reason += decision.promoted
    ? ' ' + decision.promoted + ' takes the freed slot from the waitlist.'
    : ' No one waiting.'
  return decision
}

const Review = z.object({
  responseId: z.uuid(),
  action: z.enum(['confirm', 'move', 'cancel', 'hold']),
  note: z.string().trim().min(3).max(400),
  slot: z.number().int().min(0).max(3).optional(),
})

export async function resolveReview(store, body) {
  const { responseId, action, note, slot } = Review.parse(body)
  const doc = await store.calls.findOne({ _id: responseId, 'decision.handoff': true })
  if (!doc) throw Error('Review is unavailable.')
  return store.db.transaction(async (tx) => {
    const q = async (s, p) => (await tx.query(s, p)).rows
    await q('LOCK TABLE schedule IN SHARE ROW EXCLUSIVE MODE')
    const [done] = await q('SELECT * FROM resolutions WHERE response_id=$1', [responseId])
    if (done) return done
    const current = await booking(q, doc.visitId)
    if (current.last_response_id !== responseId) throw Error('Review is stale. Refresh the desk.')
    if ((current.do_not_call || current.status === 'urgent') && action !== 'hold')
      throw Error('Review must preserve the safety or contact hold.')
    if (action === 'move' && (slot === undefined || slot === current.slot))
      throw Error('Choose a different time.')
    const initial = {
      hold: [
        current.status === 'review' ? 'held' : current.status,
        'Coordinator retained the hold.',
      ],
      confirm: ['confirmed', 'Coordinator confirmed the original window.'],
      cancel: ['cancelled', 'Coordinator cancelled the visit.'],
      move: ['confirmed', 'Coordinator approved a new window.'],
    }[action]
    const decision = await allocate(
      q,
      current,
      { status: initial[0], reason: initial[1] },
      action === 'move' ? slot : current.slot,
    )
    if (decision.handoff) throw Error('Selected time is full. Refresh the desk.')
    await q('UPDATE visits SET status=$1,reason=$2 WHERE id=$3', [
      decision.status,
      decision.reason,
      doc.visitId,
    ])
    const [saved] = await q(
      `INSERT INTO resolutions(response_id,action,note,outcome,reason)
      VALUES ($1,$2,$3,$4,$5) RETURNING *`,
      [responseId, action, note, decision.status, decision.reason],
    )
    return saved
  })
}
