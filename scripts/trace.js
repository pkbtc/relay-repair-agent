import { Client } from 'langsmith'
import { LangChainTracer } from '@langchain/core/tracers/tracer_langchain'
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
async function share(runId, failed) {
  await client.awaitPendingTraceBatches()
  for (let i = 0; i < 12; i++) {
    await wait(1500)
    const run = await client.readRun(runId).catch(() => null)
    if (!run?.end_time || !run.session_id) continue
    if (Boolean(run.error) !== failed) throw Error('Unexpected trace status')
    const result = await client.runs.share.create(runId, {
      session_id: run.session_id,
      trace_id: runId,
    })
    if (!result.share_token) throw Error('Sharing was not enabled for this project')
    return client.getHostUrl() + '/public/' + result.share_token + '/r'
  }
  throw Error('Could not verify the trace. Check key, workspace, region and tracing permissions.')
}
try {
  for (const failed of [false, true]) {
    const runId = crypto.randomUUID()
    const runName = failed ? 'Failed delivery • injected Mongo outage' : 'Confirmed • Hindi details'
    const callbacks = local ? [] : [new LangChainTracer({ client, projectName })]
    const backend = failed
      ? {
          ...store,
          flush: async () => {
            const failure = Error('Simulated MongoDB delivery outage')
            // The trace is public. Keep the failure, omit local filesystem paths.
            failure.stack = 'Error: ' + failure.message + '\n    at deliver (injected outage)'
            throw failure
          },
        }
      : store
    const event = failed
      ? { key: '2', visitId: 2 }
      : { key: '1', visitId: 1, reply: 'एसी ठंडा नहीं कर रहा है, बाजार के पास, सुबह 9 बजे' }
    let outcome
    try {
      const doc = await call(buildGraph(backend), event, { runId, runName, callbacks })
      if (failed || doc.decision.status !== 'confirmed') throw Error('Unexpected outcome')
      outcome = doc
    } catch (err) {
      if (!failed || !err.message.includes('Simulated MongoDB')) throw err
      outcome = { error: err.message, pending: (await store.rows('SELECT * FROM outbox')).length }
      await store.flush()
      outcome.pendingAfterReplay = (await store.rows('SELECT * FROM outbox')).length
    }
    const url = local ? null : await share(runId, failed)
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
