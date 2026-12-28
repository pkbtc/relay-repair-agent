import { slots } from './storage.js'
import { allocate, booking } from './allocation.js'
import { language, ambiguousTime } from './language.js'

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
    /\?|^(how much|what|can i|when|is there|do you|क्या|कितना)|कितन[ाी]|price|fee|cost|kitna|kitni|kharcha|kya |shulk/i.test(
      text,
    )
  const uncertain =
    /maybe|might|if i|shayad|ho sakta|ke baad|के बाद|instead|but (?:i |at )?|cancel mat|cancel nahi|रद्द न करें|do not cancel|don['’]?t cancel|शायद|रद्द मत/i.test(
      text,
    )
  // A customer declining only one time may still want a different visit.
  const partialAbsence =
    /not available|not (?:be )?(?:at )?home|ghar (?:par |pe )?nahi|घर पर नहीं/i.test(text) &&
    /\d|morning|evening|afternoon|subah|shaam|शाम|सुबह|दोपहर/i.test(text)
  return {
    partialAbsence,
    stop: /do not call|don['’]?t call|stop calling|never call|no more calls|कॉल मत|फोन मत|कॉल न करें|फोन न करें|(?:call|phone) (?:mat|nahi|na karo)|dobara (?:call|phone) mat|कॉल नहीं|फ़ोन मत/i.test(
      text,
    ),
    urgent:
      /burning|smell of gas|gas leak|electric shock|sparks?|smoke|fire\b|जलने|धुआँ|धुआं|चिंगारी|करंट|jalne|jal raha|dhua|dhuan|chingari|जल रहा|जलने की बदबू|गैस लीक/i.test(
        text,
      ),
    away:
      !question &&
      !uncertain &&
      !partialAbsence &&
      /not (?:be )?(?:at )?home|won['’]?t be (?:at )?home|not available|cancel (?:my|the|it)|घर पर नहीं|घर पे नहीं|घर में नहीं|ghar (?:par |pe |mein )?nahi|nahi rahunga|nahi rahungi|cancel kar|रद्द कर/i.test(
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
export function decide({ input, details, faq, error, previous }) {
  const { key, reply } = input
  const { stop, urgent, away, partialAbsence } = flags(reply)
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
  if (partialAbsence)
    return review(
      'Customer unavailable for part of the day. Original slot held.',
      local('A coordinator will clarify which time works.', 'टीम आपसे समय की पुष्टि करेगी।'),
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
  if (!faq && ambiguousTime(reply))
    return review(
      'Time is unclear or outside our windows. Original slot held.',
      local('A coordinator will check the time with you.', 'टीम आपसे समय की पुष्टि करेगी।'),
    )
  const missing = ['problem', 'landmark', 'preferredSlot'].filter((k) => !details?.[k])
  if (missing.length) {
    if (previous?.turn >= 5 || (!faq && reply && missing.length === 3))
      return review(
        'Unable to verify the remaining details. Original slot held.',
        local('A coordinator will check your details.', 'टीम बाकी जानकारी की जाँच करेगी।'),
      )
    const labels = {
      problem: local('appliance problem', 'समस्या'),
      landmark: local('nearby landmark', 'नज़दीकी जगह'),
      preferredSlot: local('preferred time', 'समय'),
    }
    const fields = new Intl.ListFormat(language(reply), { type: 'conjunction' }).format(
      missing.map((k) => labels[k]),
    )
    const ask = local('Please share your ' + fields + '.', fields + ' बताइए।')
    const message = faq?.answer ? faq.answer + ' ' + ask : !previous && !reply ? choice[key] : ask
    return {
      ...outcome(
        'awaiting_details',
        (faq ? 'Answered from FAQ #' + faq.source + '. ' : '') + 'Waiting for ' + fields + '.',
        message,
      ),
      missing,
    }
  }
  return outcome(
    'confirmed',
    'Details complete. Customer accepted the booked window.',
    local('Visit confirmed for ', 'विज़िट की पुष्टि हो गई है, ') + details.preferredSlot + '.',
  )
}

export async function commit(store, state) {
  const { input, details, faq, route, previous } = state
  const { visitId, key, reply, id } = input
  return store.db.transaction(async (tx) => {
    const q = async (s, p) => (await tx.query(s, p)).rows
    // Ten bookings per day. Serialize allocation so choosing a free tech and
    // taking a waitlist entry cannot interleave across concurrent callers.
    await q('LOCK TABLE schedule IN SHARE ROW EXCLUSIVE MODE')
    const [duplicate] = await q('SELECT id FROM call_responses WHERE id=$1', [id])
    if (duplicate) return { duplicate: true }
    const current = await booking(q, visitId)
    if (
      input.previousId &&
      (current.last_response_id !== input.previousId || current.status !== 'awaiting_details')
    )
      throw Error('Conversation has changed. Refresh the desk.')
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
    const requested = slots.indexOf(details?.preferredSlot)
    if (decision.status === 'confirmed' && requested === current.slot && key === '3') {
      decision = review(
        'Requested time matches the original booking. Check the intended change.',
        'A coordinator will clarify the new time.',
      )
    }
    decision = await allocate(q, current, decision, requested, language(reply) === 'hi')
    const transcript = previous ? [...previous.transcript] : [{ role: 'agent', text: greeting }]
    if (!previous && key !== 'none') transcript.push({ role: 'customer', text: 'Pressed ' + key })
    if (!previous && reply && choice[key]) transcript.push({ role: 'agent', text: choice[key] })
    if (reply) transcript.push({ role: 'customer', text: reply })
    if (decision.message) transcript.push({ role: 'agent', text: decision.message })
    const doc = {
      visitId,
      customer: current.name,
      day: current.date,
      createdAt: new Date().toISOString(),
      key,
      transcript,
      conversationId: previous?.conversationId ?? id,
      turn: (previous?.turn ?? 0) + 1,
      previousId: input.previousId ?? null,
      details: details ?? null,
      faq: faq ?? null,
      decision,
      route: [...route, ...(decision.handoff ? ['human'] : [])],
    }
    await q(
      'INSERT INTO call_responses(id,visit_id,keypress,reply,outcome,reason) VALUES ($1,$2,$3,$4,$5,$6)',
      [id, visitId, key, reply, decision.status, decision.reason],
    )
    await q('UPDATE visits SET status=$1,reason=$2,last_response_id=$3 WHERE id=$4', [
      decision.status,
      decision.reason,
      id,
      visitId,
    ])
    await q('INSERT INTO outbox VALUES ($1,$2::jsonb)', [id, JSON.stringify(doc)])
    return doc
  })
}
