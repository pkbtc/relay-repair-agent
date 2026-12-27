import { writeFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { openStore } from '../src/storage.js'
import { buildGraph, call } from '../src/graph.js'
import cases from '../data/cases.json' with { type: 'json' }

const store = await openStore({ isolated: true })
const graph = buildGraph(store)
const lines = [
  '# Eight assignment cases',
  '',
  'Generated with `npm run cases` against a fresh ten-visit schedule for each case. The first booking starts at 9 AM.',
  '',
  '| # | Key | Reply | Result | Human | Reason |',
  '|---|---|---|---|---|---|',
]
try {
  for (const [index, { key, reply, expected }] of cases.entries()) {
    await store.reset()
    const { decision: d } = await call(graph, { visitId: 1, key, reply })
    assert.equal(d.status, expected)
    lines.push(
      `| ${index + 1} | ${key} | ${reply || '—'} | ${d.status} | ${d.handoff ? 'Yes' : 'No'} | ${d.reason} |`,
    )
    console.log(lines.at(-1))
  }
  await writeFile('docs/results.md', lines.join('\n') + '\n')
} finally {
  await store.close()
}
