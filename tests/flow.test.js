import { test, before, after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { openStore } from '../src/storage.js'
import { buildGraph, call } from '../src/graph.js'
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
