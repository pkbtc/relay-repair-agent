import { StateGraph, Annotation, START, END } from '@langchain/langgraph'
import { z } from 'zod'
import { flags, decide, commit } from './decision.js'
import { extract, retrieve } from './language.js'

const Request = z.object({
  visitId: z.number().int().positive(),
  key: z.string().regex(/^(?:[0-9*#]|none)$/),
  reply: z.string().trim().max(600).default(''),
  id: z.uuid(),
  previousId: z.uuid().optional(),
})
const State = Annotation.Root({
  input: Annotation(),
  previous: Annotation(),
  route: Annotation(),
  details: Annotation(),
  faq: Annotation(),
  error: Annotation(),
  proposal: Annotation(),
  result: Annotation(),
  queued: Annotation(),
})

export function buildGraph(store) {
  return new StateGraph(State)
    .addNode('calling', async (s) => {
      const input = Request.parse(s.input)
      if (!['1', '3'].includes(input.key) && input.reply)
        throw Error('Only keys 1 and 3 accept details.')
      let previous = null
      if (input.previousId) {
        previous = await store.calls.findOne({
          _id: input.previousId,
          visitId: input.visitId,
          key: input.key,
          'decision.status': 'awaiting_details',
        })
        if (!previous || !input.reply)
          throw Error('Conversation cannot be continued. Check the customer and reply.')
      }
      return { input, previous, route: ['calling'] }
    })
    .addConditionalEdges(
      'calling',
      (s) => (['1', '3'].includes(s.input.key) ? 'detail' : 'decision'),
      ['detail', 'decision'],
    )
    .addNode('detail', async ({ input: { reply }, route, previous }, config) => {
      const next = { route: [...route, 'detail'], details: previous?.details ?? null }
      const f = flags(reply)
      if (!reply || f.stop || f.urgent || f.away) return next
      try {
        if (f.question) return { ...next, faq: await retrieve.invoke(reply, config) }
        const details = await extract(reply, config)
        for (const key of ['problem', 'landmark', 'preferredSlot']) {
          details[key] ??= next.details?.[key] ?? null
        }
        return { ...next, details }
      } catch (err) {
        console.warn('Model unavailable:', err.message)
        return { ...next, error: true }
      }
    })
    .addEdge('detail', 'decision')
    .addNode('decision', async (s) => {
      const proposal = decide(s)
      const route = [...s.route, 'decision']
      const result = await commit(store, { ...s, route, proposal })
      return { proposal, route, result }
    })
    .addConditionalEdges('decision', (s) => (s.result.decision?.handoff ? 'human' : 'deliver'), [
      'human',
      'deliver',
    ])
    .addNode('human', (s) => ({
      queued: {
        id: s.input.id,
        priority: s.result.decision.priority,
        reason: s.result.decision.reason,
      },
    }))
    .addEdge('human', 'deliver')
    .addNode('deliver', async (s) => {
      await store.flush()
      const result = await store.calls.findOne({ _id: s.input.id })
      if (!result) throw Error('Audit delivery pending.')
      return { result }
    })
    .addEdge('deliver', END)
    .addEdge(START, 'calling')
    .compile({ name: 'Relay • repair confirmation' })
}

export async function call(graph, request, config = {}) {
  const state = await graph.invoke({ input: { id: crypto.randomUUID(), ...request } }, config)
  return state.result
}
