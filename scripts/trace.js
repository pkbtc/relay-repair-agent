import { Client } from 'langsmith'
import { RunnableLambda } from '@langchain/core/runnables'
import { LangChainTracer } from '@langchain/core/tracers/tracer_langchain'
import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'
import { writeFile } from 'node:fs/promises'
import { openStore } from '../src/storage.js'
import { buildGraph, call } from '../src/graph.js'

const local = process.argv.includes('--local')
if (!local && !process.env.LANGSMITH_API_KEY?.trim()) {
  console.error(
    'Set LANGSMITH_API_KEY in .env to share two synthetic runs. For offline checks use npm run trace -- --local.',
  )
  process.exit(1)
}
const client = local ? null : new Client()
const store = await openStore({ isolated: true })
const projectName = process.env.LANGSMITH_PROJECT || 'relay-repair-desk'
const summaries = []
async function share(runId, failed, turns) {
  await client.awaitPendingTraceBatches()
  const project = await client.readProject({ projectName, includeStats: false })
  for (let i = 0; i < 12; i++) {
    await wait(1500)
    const { items } = await client.runs.query({
      project_ids: [project.id],
      trace_id: runId,
      selects: ['ID', 'NAME', 'STATUS', 'END_TIME', 'ERROR', 'INPUTS_PREVIEW', 'OUTPUTS_PREVIEW'],
    })
    const root = items.find((r) => r.id === runId)
    const completed = items.filter((r) => r.end_time && r.name.startsWith('Turn '))
    const deliveries = items.filter((r) => r.end_time && r.name === 'deliver')
    if (!root?.end_time || completed.length !== turns || deliveries.length !== turns) continue
    assert.equal(root.status, failed ? 'error' : 'success')
    assert.equal(deliveries.filter((r) => r.status === 'error').length, failed ? 1 : 0)
    if (/lsv2_|[A-Z]:[\\/]+Users[\\/]|file:\/\/\//i.test(JSON.stringify(items)))
      throw Error('Check trace for private data before sharing.')
    const result = await client.runs.share.create(runId, {
      session_id: project.id,
      trace_id: runId,
    })
    if (!result.share_token) throw Error('Sharing was not enabled for this project')
    return client.getHostUrl() + '/public/' + result.share_token + '/r'
  }
  throw Error('Could not verify the trace. Check key, workspace, region and tracing permissions.')
}

// One root per conversation. Each child invokes the same graph as POST /api/call.
const outage = 'Simulated MongoDB delivery outage'
const graph = buildGraph(store)
const offline = buildGraph({
  ...store,
  async flush() {
    const failure = Error(outage)
    failure.stack = 'Error: ' + outage + '\n    at deliver (injected outage)'
    throw failure
  },
})

try {
  for (const failed of [false, true]) {
    const runId = crypto.randomUUID()
    const runName = failed
      ? 'FAQ and cancellation during a MongoDB outage'
      : 'Hindi confirmation in three turns'
    const callbacks = local ? [] : [new LangChainTracer({ client, projectName })]
    const input = failed
      ? { key: '1', visitId: 2, replies: ['Visit ka charge kitna hai?', 'Actually, I will not be home'] }
      : { key: '1', visitId: 1, replies: ['एसी ठंडा नहीं कर रहा है', 'बाजार के पास', 'सुबह 9 बजे'] }
    const conversation = RunnableLambda.from(async ({ key, visitId, replies }, config) => {
      let doc
      for (const [index, reply] of replies.entries()) {
        const last = index === replies.length - 1
        const request = { key, visitId, reply, previousId: doc?._id }
        doc = await call(failed && last ? offline : graph, request, {
          callbacks: config.callbacks,
          runName: 'Turn ' + (index + 1),
        })
        assert.equal(doc.turn, index + 1)
        if (!last) assert.equal(doc.decision.status, 'awaiting_details')
        if (failed && !last) assert.equal(doc.faq?.source, 'inspection')
      }
      return doc
    })
    let outcome
    try {
      outcome = await conversation.invoke(input, { runId, runName, callbacks })
      assert.equal(failed, false)
      assert.equal(outcome.decision.status, 'confirmed')
      assert.deepEqual(outcome.details, {
        problem: input.replies[0],
        landmark: 'बाजार',
        language: 'hi',
        preferredSlot: '9–11 AM',
      })
    } catch (err) {
      if (!failed || err.message !== outage) throw err
      // Recover outside the trace so the failed delivery remains visible.
      const pending = await store.rows('SELECT id FROM outbox')
      assert.equal(pending.length, 1)
      await store.flush()
      const recovered = await store.calls.findOne({ _id: pending[0].id })
      assert.equal(recovered.turn, 2)
      assert.equal(recovered.decision.status, 'cancelled')
      assert.equal(recovered.decision.promoted, 'Ali Malik')
      const pendingAfterReplay = (await store.rows('SELECT id FROM outbox')).length
      assert.equal(pendingAfterReplay, 0)
      outcome = { error: err.message, pending: pending.length, pendingAfterReplay, recovered }
    }
    const url = local ? null : await share(runId, failed, input.replies.length)
    summaries.push({ runName, outcome, url })
    console.log(runName, url || 'checked locally')
  }
  if (local) await writeFile('docs/local-runs.json', JSON.stringify(summaries, null, 2) + '\n')
  else
    await writeFile(
      'docs/traces.md',
      '# Public LangSmith traces\n\n' +
        summaries.map((s) => `- [${s.runName}](${s.url})`).join('\n') +
        '\n',
    )
} finally {
  await store.close()
}
