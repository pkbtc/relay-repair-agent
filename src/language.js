import { pipeline } from '@huggingface/transformers'
import { Embeddings } from '@langchain/core/embeddings'
import { ChatPromptTemplate } from '@langchain/core/prompts'
import { RunnableLambda } from '@langchain/core/runnables'
import { StructuredOutputParser } from '@langchain/core/output_parsers'
import { ChatOllama } from '@langchain/ollama'
import { z } from 'zod'
import faq from '../data/faq.json' with { type: 'json' }
import { slots } from './storage.js'

const schema = z.object({
  language: z.enum(['hi', 'en']),
  problem: z.string().nullable(),
  landmark: z.string().nullable(),
  preferredSlot: z.enum(slots).nullable(),
})
const parser = StructuredOutputParser.fromZodSchema(schema)
const issues = [
  ['cooling', 'AC or fridge is not cooling', 'ठंडा नहीं कर रहा है'],
  ['leaking', 'Water is leaking from my appliance', 'पानी टपक रहा है'],
  ['power', 'My appliance will not turn on', 'मशीन चालू नहीं हो रही है'],
  ['noise', 'My washing machine makes a loud noise', 'बहुत आवाज आ रही है'],
  ['spin', 'The washer drum is not spinning', 'मशीन घूम नहीं रही है'],
  ['heat', 'My microwave is not heating food', 'खाना गर्म नहीं हो रहा है'],
  ['drain', 'The washing machine will not drain', 'पानी नहीं निकल रहा'],
]

class MiniLM extends Embeddings {
  constructor() {
    super({})
  }
  async embedDocuments(texts) {
    this.model ??= pipeline('feature-extraction', 'Xenova/paraphrase-multilingual-MiniLM-L12-v2', {
      cache_dir: '.cache/models',
      dtype: 'q8',
      session_options: { intraOpNumThreads: 2 },
    })
    const result = await (await this.model)(texts, { pooling: 'mean', normalize: true })
    return result.tolist()
  }
  async embedQuery(input) {
    return (await this.embedDocuments([input]))[0]
  }
}

const embeddings = new MiniLM()
const prototypes = [
  ...faq.flatMap((doc) => doc.questions.map((text) => ({ type: 'faq', id: doc.id, text }))),
  ...issues.flatMap(([id, ...examples]) => examples.map((text) => ({ type: 'issue', id, text }))),
]
let index
export async function warmup() {
  index ??= embeddings.embedDocuments(prototypes.map((p) => p.text))
  await index
}

async function nearest(text, type) {
  await warmup()
  const vector = await embeddings.embedQuery(text)
  const ranked = (await index)
    .map((v, i) => ({
      ...prototypes[i],
      score: v.reduce((sum, x, j) => sum + x * vector[j], 0),
    }))
    .filter((p) => p.type === type)
    .sort((a, b) => b.score - a.score)
  const best = ranked[0]
  return { id: best.id, score: +best.score.toFixed(3) }
}

// Only quote a retrieved document when both similarity and topic agree.
const allowedTopics = {
  inspection: /inspection|diagnos|visit|जाँच|जांच|विजिट|विज़िट/i,
  hours: /hours|timings|open|when|घंटे|समय/i,
  payment: /upi|payment|pay\b|cash|भुगतान|नकद/i,
  cancellation: /cancel|रद्द/i,
}
export const retrieve = RunnableLambda.from(async (text) => {
  const hit = await nearest(text, 'faq')
  const unsafe =
    /repair (?:price|cost|charge)|cost (?:to|of) (?:the )?repair|warranty|refund|discount|card|मरम्मत|कितना खर्च/i.test(
      text,
    )
  const doc =
    !unsafe && hit.score >= 0.61 && allowedTopics[hit.id].test(text)
      ? faq.find((d) => d.id === hit.id)
      : null
  return { source: doc?.id ?? null, score: hit.score, answer: doc?.[language(text)] ?? null }
}).withConfig({ runName: 'Retrieve grounded FAQ' })

export const language = (text) => (/[\u0900-\u097F]/.test(text) ? 'hi' : 'en')
export function timeSlot(text) {
  const t = text
    .toLowerCase()
    .replace(/[.]/g, '')
    .replace(/\s*[-–]\s*|\s+to\s+| से /g, '-')
    .replace(/\b(9|11)\s*am-/g, '$1-')
    .replace(/\b(2|4)\s*pm-/g, '$1-')
  if (
    /maybe|sometime|after lunch|around|शायद|कभी|बाद में|later|next week|परसों|\bor\b|या फिर|today|tonight|\b(?:9|10|11)\s*pm|\b[1-6]\s*am/.test(
      t,
    )
  )
    return null
  const patterns = [
    /\b9(?:\s*am)?-11|\b(?:9|10)(?::00)?\s*am|सुबह\s*(?:9|९|10|१०)/,
    /\b11(?:\s*am)?-1\b|\b11(?::00)?\s*am|\b12\s*pm|सुबह\s*(?:11|११)/,
    /\b2(?:\s*pm)?-4|\b[23](?::00)?\s*pm|दोपहर\s*(?:2|२|3|३)/,
    /\b4(?:\s*pm)?-6|\b[45](?::00)?\s*pm|शाम\s*(?:4|४|5|५)/,
  ]
  // Consume ranges first so the end time is not counted as a second request.
  const range = t.match(/\b(?:9-11|11-1|2-4|4-6)\b/g)
  if (range)
    return range.length === 1 ? slots[['9-11', '11-1', '2-4', '4-6'].indexOf(range[0])] : null
  const matches = slots.filter((_, i) => patterns[i].test(t))
  return matches.length === 1 ? matches[0] : null
}

const prompt = ChatPromptTemplate.fromMessages([
  [
    'system',
    'Extract the appliance problem and landmark verbatim from the customer reply. Never invent missing values. Use null for uncertainty. Allowed time windows are {windows}. {format}',
  ],
  ['human', '{reply}'],
])

// The local encoder classifies the symptom span. The other fields are copied
// from the reply so a missing address cannot be supplied by a language model.
const extractive = RunnableLambda.from(async (messages) => {
  const reply = messages.toChatMessages().at(-1).content
  const parts = reply
    .split(/[,;।\n.!?]+/)
    .map((s) => s.trim())
    .filter(Boolean)
  const first = parts[0] || ''
  const landmark =
    reply
      .match(
        /(?:\bnear(?: the)?|\bopposite|\bbeside|\bnext to|\blandmark[: ]*)\s+([^,;.!?\n।]+)/i,
      )?.[1]
      ?.split(/\s+(?:at|from|between|for|\d)\b/i)[0]
      ?.trim() ||
    parts
      .find((s) => /के पास|के सामने|के पीछे|के बगल/.test(s))
      ?.replace(/के (?:पास|सामने|पीछे|बगल).*$/, '')
      .trim()
  const candidate = first.split(/\s+(?:near|beside|opposite|next to|at \d)/i)[0]
  const hit = await nearest(candidate, 'issue')
  const problem =
    hit.score >= 0.53 ||
    /cool|leak|broken|noisy|noise|not working|won't|doesn't|ठंड|खराब|आवाज़|टपक|नहीं (?:चल|हो|कर)|आवाज/i.test(
      candidate,
    )
      ? candidate
      : null
  return JSON.stringify({
    language: language(reply),
    problem,
    landmark: landmark || null,
    preferredSlot: timeSlot(reply),
  })
}).withConfig({ runName: 'MiniLM symptom classification and span extraction' })

const model = process.env.OLLAMA_MODEL
  ? new ChatOllama({
      model: process.env.OLLAMA_MODEL,
      temperature: 0,
      format: 'json',
      maxRetries: 0,
    })
  : extractive
const chain = prompt.pipe(model).pipe(parser)
export async function extract(reply, config) {
  const result = await chain.invoke(
    { reply, windows: slots.join(', '), format: parser.getFormatInstructions() },
    config,
  )
  for (const key of ['problem', 'landmark']) {
    if (!result[key] || !reply.includes(result[key])) result[key] = null
  }
  return { ...result, language: language(reply), preferredSlot: timeSlot(reply) }
}
