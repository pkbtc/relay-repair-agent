import { test, before, after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { openStore } from '../src/storage.js'
import { buildGraph, call } from '../src/graph.js'
import { rankOptions, resolveReview } from '../src/allocation.js'
import { transcribe } from '../src/speech.js'
import { extract, timeSlot } from '../src/language.js'
import cases from '../data/cases.json' with { type: 'json' }

let store, graph
before(async () => {
  store = await openStore({ isolated: true })
  graph = buildGraph(store)
})
beforeEach(async () => store.reset())
after(async () => store?.close())
const run = (key, reply = '', visitId = 1) => call(graph, { key, reply, visitId })
for (const { label, key, reply, expected } of cases) {
  test(label, async () => {
    const doc = await run(key, reply)
    assert.equal(doc.decision.status, expected)
    const state = await store.snapshot()
    assert.equal(state.history.length, 1)
    assert.equal(
      state.handoffs.length,
      ['review', 'urgent', 'opted_out'].includes(expected) ? 1 : 0,
    )
    assert.equal(state.schedule.length, 10)
    assert.equal((await store.rows('SELECT keypress FROM call_responses'))[0].keypress, key)
    if (expected === 'cancelled') {
      assert.equal(state.schedule[0].customer, 'Ali Malik')
      assert.equal(state.waiting.length, 3)
    } else assert.equal(state.schedule[0].id, 1)
    if (label === 'Full time slot') assert.match(doc.decision.reason, /All technicians/)
    if (label === 'Unknown cost') assert.equal(doc.faq.answer, null)
    if (expected === 'opted_out') await assert.rejects(run('1'), /blocked/)
    if (expected === 'urgent') assert.equal((await run('2')).decision.status, 'urgent')
  })
}
test('confirm and ask for free text', async () => {
  assert.equal(timeSlot('2 pm to 4 pm'), '2–4 PM')
  assert.equal(timeSlot('9–11 pm'), null)
  assert.equal(timeSlot('9 AM or 4 PM'), null)
  assert.match((await run('1')).decision.message, /landmark/)
  const doc = await run('1', 'AC is leaking, near Metro Gate, 9 AM')
  assert.equal(doc.decision.status, 'confirmed')
  assert.deepEqual(doc.route, ['calling', 'detail', 'decision'])
})
test('Hindi reschedule moves once and backfills only the old window', async () => {
  const doc = await run('3', 'फ्रिज ठंडा नहीं कर रहा है, मंदिर के पास, शाम 4 बजे', 2)
  assert.equal(doc.decision.status, 'rescheduled')
  const { schedule, waiting } = await store.snapshot()
  assert.equal(schedule.find((v) => v.id === 2).slot, 3)
  assert.equal(schedule.length, 11)
  assert.equal(waiting[0].name, 'Tara Joshi')
})
test('one free slot, two concurrent requests', async () => {
  const docs = await Promise.all(
    [1, 2].map((id) => run('3', 'Water is leaking, near Metro, 2 PM', id)),
  )
  assert.deepEqual(docs.map((d) => d.decision.status).sort(), ['rescheduled', 'review'])
})
test('database rejects a double booking even outside agent logic', async () => {
  await assert.rejects(
    store.rows('UPDATE schedule SET technician_id=1 WHERE visit_id=2'),
    (e) => e.code === '23505',
  )
})
test('duplicate cancellation cannot consume two waitlist entries', async () => {
  const id = crypto.randomUUID()
  const event = { visitId: 1, key: '2', id }
  const doc = await call(graph, event)
  assert.deepEqual(await call(graph, event), doc)
  assert.equal((await store.snapshot()).waiting.length, 3)
})
test('a failed MongoDB delivery can be replayed from the SQL outbox', async () => {
  const offline = {
    ...store,
    flush: async () => {
      throw Error('offline')
    },
  }
  const event = { visitId: 1, key: '2', id: crypto.randomUUID() }
  await assert.rejects(call(buildGraph(offline), event), /offline/)
  assert.equal((await store.rows('SELECT * FROM outbox')).length, 1)
  await call(graph, event)
  assert.equal((await store.rows('SELECT * FROM outbox')).length, 0)
  assert.equal((await store.snapshot()).history.length, 1)
})
test('FAQ answers in both languages and declines unsupported topics', async () => {
  assert.match((await run('1', 'What is the inspection fee?')).decision.message, /299/)
  assert.match((await run('1', 'जाँच का शुल्क कितना है?')).decision.message, /299/)
  assert.equal((await run('1', 'Is the repair covered by a warranty?')).faq.source, null)
  for (const reply of ['Can I cancel my visit?', 'Do not cancel my visit', 'I might not be home']) {
    assert.notEqual((await run('1', reply)).decision.status, 'cancelled')
  }
  assert.equal((await store.snapshot()).waiting.length, 4)
})
test('ten JSONL examples match the local extractor', async () => {
  const lines = (await readFile('data/training.jsonl', 'utf8')).trim().split('\n')
  assert.equal(lines.length, 10)
  for (const line of lines) {
    const { input, output } = JSON.parse(line)
    assert.deepEqual(await extract(input), output)
  }
})
const more = (doc, reply) =>
  call(graph, { key: doc.key, visitId: doc.visitId, previousId: doc._id, reply })
const resolve = (doc, action, slot) =>
  resolveReview(store, { responseId: doc._id, action, note: 'Confirmed by operator', slot })

test('speech draft, FAQ interruption and Hinglish follow-ups preserve one transcript', async () => {
  const first = await run('1', 'My air conditioner is not cooling.')
  assert.deepEqual(first.decision.missing, ['landmark', 'preferredSlot'])
  const second = await more(first, 'Visit ka charge kitna hai?')
  assert.equal(second.faq.source, 'inspection')
  const third = await more(second, 'City Mall ke paas')
  assert.deepEqual(third.decision.missing, ['preferredSlot'])
  const last = await more(third, 'subah nau baje')
  assert.equal(last.conversationId, first._id)
  assert.equal(last.turn, 4)
  assert.equal(last.decision.status, 'confirmed')
  assert.equal(last.details.landmark, 'City Mall')
  assert.equal(last.transcript.filter((t) => t.text === 'Pressed 1').length, 1)
  assert.equal((await store.snapshot()).history.length, 4)
})
test('a later landmark corrects the previous value without losing symptoms', async () => {
  const first = await run('1', 'AC leaking, near West Gate')
  const last = await more(first, 'near East Gate, 9 AM')
  assert.equal(last.details.landmark, 'East Gate')
  assert.equal(last.details.problem, 'AC leaking')
})
test('stale and cross-customer continuations cannot overwrite the schedule', async () => {
  const first = await run('1', 'AC leaking')
  await assert.rejects(
    call(graph, { visitId: 2, key: '1', previousId: first._id, reply: '9 AM' }),
    /cannot be continued/,
  )
  await more(first, 'near City Mall')
  await assert.rejects(more(first, 'near Airport, 9 AM'), /changed/)
})
test('Hinglish hazards, unavailability and opt outs are routed before extraction', async () => {
  assert.equal((await run('1', 'AC se jalne ki smell aa rahi hai')).decision.status, 'urgent')
  assert.equal((await run('1', 'Kal main ghar par nahi rahunga', 2)).decision.status, 'cancelled')
  assert.equal((await run('1', 'Dobara phone mat karna', 3)).decision.status, 'opted_out')
  assert.equal(
    (await run('3', 'Subah ghar par nahi hun, shaam 4 baje aao', 4)).decision.status,
    'review',
  )
  assert.notEqual((await run('1', 'Cancel mat karna', 5)).decision.status, 'cancelled')
})
test('mixed language details and Hindi numbers map to the evening slot', async () => {
  const doc = await run('3', 'Fridge thanda nahi kar raha, mandir ke paas, shaam chaar baje', 2)
  assert.equal(doc.decision.status, 'rescheduled')
  assert.equal(doc.details.landmark, 'mandir')
  assert.equal(doc.details.preferredSlot, '4–6 PM')
  assert.equal(timeSlot('शाम चार बजे'), '4–6 PM')
  assert.equal(timeSlot('सुबह ९ बजे'), '9–11 AM')
  assert.equal(timeSlot('shaam 4 baje ya phir 9 AM'), null)
})
test('ambiguous correction never reuses an earlier time', async () => {
  const first = await run('1', 'AC leaking, 9 AM')
  const last = await more(first, 'near Airport, after lunch maybe')
  assert.equal(last.decision.status, 'review')
})
test('a full slot suggests the closest open time and an operator can rebook it once', async () => {
  const doc = await run('3', 'AC leaking, near Airport, 11 AM')
  assert.deepEqual(doc.decision.alternatives, ['2–4 PM', '4–6 PM'])
  const saved = await resolve(doc, 'move', 2)
  assert.equal(saved.outcome, 'rescheduled')
  assert.deepEqual(await resolve(doc, 'move', 2), saved)
  const state = await store.snapshot()
  assert.equal(state.schedule.length, 11)
  assert.equal(state.handoffs.length, 0)
  assert.equal(state.resolutions.length, 1)
  assert.equal(state.history[0].decision.status, 'review')
})
test('manual confirmation and cancellation are recorded separately', async () => {
  const a = await run('1', 'How much will repair cost?')
  const b = await run('3', 'after lunch maybe', 2)
  assert.equal((await resolve(a, 'confirm')).outcome, 'confirmed')
  assert.equal((await resolve(b, 'cancel')).outcome, 'cancelled')
  const state = await store.snapshot()
  assert.equal(state.waiting.length, 3)
  assert.equal(state.handoffs.length, 0)
  assert.equal(state.resolutions.length, 2)
})
test('recheck capacity and refuse obsolete review actions', async () => {
  const doc = await run('3', 'after lunch maybe')
  await run('3', 'Washer leaking, near Mall, 2 PM', 3)
  await assert.rejects(resolve(doc, 'move', 2), /full/)
  await run('1', 'AC not cooling, near Station, 9 AM')
  await assert.rejects(resolve(doc, 'cancel'), /stale/)
  assert.equal((await store.snapshot()).handoffs.length, 0)
})
test('review actions cannot bypass opt-outs and safety holds', async () => {
  for (const doc of [await run('1', 'Smoke'), await run('1', 'Do not call again', 2)]) {
    await assert.rejects(resolve(doc, 'confirm'), /preserve/)
    await assert.rejects(resolve(doc, 'cancel'), /preserve/)
    await resolve(doc, 'hold')
  }
  const snapshot = await store.snapshot()
  assert.equal(snapshot.handoffs.length, 0)
  assert.equal(snapshot.schedule[0].status, 'urgent')
  assert.equal(snapshot.schedule[4].do_not_call, true)
})
test('rank by specialty, workload, and continuity with time priority', () => {
  const techs = [1, 2, 3].map((id) => ({ id, name: 'Tech ' + id }))
  const jobs = [
    { slot: 0, technician_id: 1 },
    { slot: 1, technician_id: 2 },
  ]
  const options = (appliance) =>
    rankOptions(techs, jobs, { appliance, slot: 0, technician_id: 1 }, 2)
  assert.equal(options('Refrigerator')[0].id, 2)
  assert.equal(options('Washing machine')[0].id, 3)
  assert.equal(options('Air conditioner')[0].id, 1)
  assert.deepEqual(
    options('Refrigerator').map((v) => v.slot),
    [2, 3, 1],
  )
})
test('reject silence, malformed PCM and too-short audio without inference', async () => {
  await assert.rejects(transcribe(new Float32Array(8000), 'auto'), /quiet/)
  await assert.rejects(transcribe(new Float32Array(8000).fill(NaN), 'hi'), /invalid/)
  await assert.rejects(transcribe(new Float32Array(8), 'en'), /seconds/)
})
test('unpunctuated Hindi and Hinglish voice transcripts separate symptom and landmark', async () => {
  const hi = await extract('फ्रिज ठंडा नहीं कर रहा है मंदिर के पास शाम चार बजे')
  assert.equal(hi.problem, 'फ्रिज ठंडा नहीं कर रहा है')
  assert.equal(hi.landmark, 'मंदिर')
  const en = await extract('Mera AC thanda nahi kar raha mandir ke paas shaam 4 baje')
  assert.equal(en.problem, 'Mera AC thanda nahi kar raha')
  assert.equal(en.landmark, 'mandir')
  assert.equal(en.preferredSlot, '4–6 PM')
  assert.equal(timeSlot('Meet me at 1:04 pm'), null)
})
test('a technical fault and a contact opt-out together keep both protections', async () => {
  const doc = await run('1', 'AC se dhua aa raha hai, phone mat karna')
  assert.equal(doc.decision.status, 'urgent')
  await assert.rejects(run('1'), /blocked/)
  await assert.rejects(resolve(doc, 'confirm'), /preserve/)
})
