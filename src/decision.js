import { slots, tomorrow } from './storage.js'
import { language } from './language.js'

export const greeting = 'Press 1 to confirm tomorrow’s visit, 2 to cancel, 3 to reschedule.'
export const followup =
  'What’s the appliance problem, a nearby landmark and your preferred time? You can reply in Hindi or English.'
export const choice = {
  1: 'Thanks for confirming. ' + followup,
  2: 'I’ll cancel your visit.',
  3: 'Let’s find another time. ' + followup,
}

export function flags(text) {
  const question =
    /\?|^(how much|what|can i|when|is there|do you|क्या|कितना)|कितन[ाी]|price|fee|cost/i.test(text)
  const uncertain = /maybe|might|if i|do not cancel|don['’]?t cancel|शायद|रद्द मत/i.test(text)
  return {
    stop: /do not call|don['’]?t call|stop calling|never call|no more calls|कॉल मत|फोन मत|कॉल न करें|फोन न करें|call mat/i.test(
      text,
    ),
    urgent:
      /burning|smell of gas|gas leak|electric shock|sparks?|smoke|fire\b|जलने|धुआँ|धुआं|चिंगारी|करंट|jalne/i.test(
        text,
      ),
    away:
      !question &&
      !uncertain &&
      /not (?:be )?(?:at )?home|won['’]?t be (?:at )?home|not available|cancel (?:my|the|it)|घर पर नहीं|घर पे नहीं|रद्द कर/i.test(
        text,
      ),
    question,
  }
}

function outcome(status, reason, message, handoff = false, priority = 'normal') {
  return { status, reason, message, handoff, priority }
}
const review = (reason, message) => outcome('review', reason, message, true)

// This function only proposes an action. SQL resolves capacity under lock.
export function decide({ input, details, faq, error }) {
  const { key, reply } = input
  const { stop, urgent, away } = flags(reply)
  const local = (en, hi) => (language(reply) === 'hi' ? hi : en)
  if (urgent)
    return outcome(
      'urgent',
      'Possible safety hazard. Dispatch paused for urgent review.',
      local(
        'I’m escalating this to our safety team immediately.',
        'मैं इसे तुरंत सुरक्षा टीम को भेज रहा हूँ।',
      ),
      true,
      'urgent',
    )
  if (stop)
    return outcome(
      'opted_out',
      'Further calls blocked. Review the visit without calling.',
      local('We will not call you again.', 'हम आपको फिर कॉल नहीं करेंगे।'),
      true,
    )
  if (key === 'none') return outcome('no_answer', 'No answer. Hold the slot for a retry.', null)
  if (!choice[key])
    return outcome(
      'wrong_key',
      'Invalid key. Hold the slot and repeat the menu.',
      'That key is invalid. ' + greeting,
    )
  if (key === '2' || away)
    return outcome(
      'cancelled',
      away
        ? 'Customer is unavailable. Latest reply overrides the key.'
        : 'Customer cancelled the visit.',
      local('Tomorrow’s visit has been cancelled.', 'कल की विज़िट रद्द कर दी गई है।'),
    )
  if (error)
    return review(
      'Detail extraction failed. Preserve the original booking.',
      'A coordinator will check your details.',
    )
  if (faq && !faq.answer)
    return review(
      'No supported FAQ answer. A person must check the question.',
      local(
        'I don’t have that information. I’ll pass your question to a coordinator.',
        'मेरे पास यह जानकारी नहीं है। मैं आपका सवाल टीम को भेज रहा हूँ।',
      ),
    )
  if (!reply || faq?.answer)
    return outcome(
      'awaiting_details',
      faq
        ? 'Answered from FAQ #' + faq.source + '. Details still needed.'
        : 'Waiting for the problem, landmark and time.',
      faq?.answer
        ? faq.answer + ' ' + local(followup, 'समस्या, नज़दीकी जगह और समय बताइए।')
        : choice[key],
    )
  if (!details?.preferredSlot)
    return review(
      'Time is unclear or outside our windows. Original slot held.',
      local('A coordinator will check the time with you.', 'टीम आपसे समय की पुष्टि करेगी।'),
    )
  if (!details.problem || !details.landmark)
    return review(
      'Missing problem or landmark. Original slot held.',
      local('A coordinator will check the missing details.', 'टीम बाकी जानकारी की जाँच करेगी।'),
    )
  return outcome(
    'confirmed',
    'Details complete. Customer accepted the booked window.',
    local('Visit confirmed for ', 'विज़िट की पुष्टि हो गई है, ') + details.preferredSlot + '.',
  )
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

export async function commit(store, state) {
  const { input, details, faq, route } = state
  const { visitId, key, reply, id } = input
  return store.db.transaction(async (tx) => {
    const q = async (s, p) => (await tx.query(s, p)).rows
    // Ten bookings per day. Serialize allocation so choosing a free tech and
    // taking a waitlist entry cannot interleave across concurrent callers.
    await q('LOCK TABLE schedule IN SHARE ROW EXCLUSIVE MODE')
    const [duplicate] = await q('SELECT id FROM call_responses WHERE id=$1', [id])
    if (duplicate) return { duplicate: true }
    const [current] = await q(
      `SELECT s.*,c.name,c.do_not_call,v.customer_id,v.status,s.day::text AS date
      FROM schedule s JOIN visits v ON v.id=s.visit_id JOIN customers c ON c.id=v.customer_id
      WHERE s.visit_id=$1 AND s.day=${tomorrow} FOR UPDATE`,
      [visitId],
    )
    if (!current) throw Error('Booking is no longer scheduled.')
    if (current.do_not_call) throw Error('Calls blocked by customer preference.')
    const stop = flags(reply).stop
    if (stop) await q('UPDATE customers SET do_not_call=true WHERE id=$1', [current.customer_id])
    let decision = { ...state.proposal }
    if (current.status === 'urgent' && decision.status !== 'urgent') {
      decision = outcome(
        'urgent',
        'Existing safety hold. A person must clear this visit.',
        stop ? 'We will not call you again.' : 'This visit needs a safety review.',
        true,
        'urgent',
      )
    }
    let released = false
    if (decision.status === 'cancelled') {
      await q('DELETE FROM schedule WHERE visit_id=$1', [visitId])
      released = true
    } else if (decision.status === 'confirmed') {
      const requested = slots.indexOf(details.preferredSlot)
      if (requested === current.slot && key === '3') {
        decision = review(
          'Requested time matches the original booking. Check the intended change.',
          'A coordinator will clarify the new time.',
        )
      } else if (requested !== current.slot) {
        const [tech] = await q(
          `SELECT id FROM technicians WHERE NOT EXISTS
          (SELECT 1 FROM schedule WHERE day=${tomorrow} AND technician_id=technicians.id AND slot=$1)
          ORDER BY id LIMIT 1`,
          [requested],
        )
        if (!tech)
          decision = review(
            'All technicians are booked for ' + details.preferredSlot + '. Original slot held.',
            language(reply) === 'hi'
              ? 'यह समय उपलब्ध नहीं है। टीम अन्य समय बताएगी।'
              : 'That time is full. A coordinator will offer alternatives.',
          )
        else {
          await q('UPDATE schedule SET technician_id=$1,slot=$2 WHERE visit_id=$3', [
            tech.id,
            requested,
            visitId,
          ])
          decision.status = 'rescheduled'
          decision.reason = 'Moved to the requested open window, ' + details.preferredSlot + '.'
          released = true
        }
      }
    }
    if (released) {
      decision.promoted = await fillVacancy(q, current)
      decision.reason += decision.promoted
        ? ' ' + decision.promoted + ' takes the freed slot from the waitlist.'
        : ' No one waiting.'
    }
    const transcript = [{ role: 'agent', text: greeting }]
    if (key !== 'none') transcript.push({ role: 'customer', text: 'Pressed ' + key })
    if (reply && choice[key]) transcript.push({ role: 'agent', text: choice[key] })
    if (reply) transcript.push({ role: 'customer', text: reply })
    if (decision.message) transcript.push({ role: 'agent', text: decision.message })
    const doc = {
      visitId,
      customer: current.name,
      day: current.date,
      createdAt: new Date().toISOString(),
      key,
      transcript,
      details: details ?? null,
      faq: faq ?? null,
      decision,
      route: [...route, ...(decision.handoff ? ['human'] : [])],
    }
    await q('UPDATE visits SET status=$1,reason=$2 WHERE id=$3', [
      decision.status,
      decision.reason,
      visitId,
    ])
    await q(
      'INSERT INTO call_responses(id,visit_id,keypress,reply,outcome,reason) VALUES ($1,$2,$3,$4,$5,$6)',
      [id, visitId, key, reply, decision.status, decision.reason],
    )
    await q('INSERT INTO outbox VALUES ($1,$2::jsonb)', [id, JSON.stringify(doc)])
    return doc
  })
}
