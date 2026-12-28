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
  inspection: /inspection|diagnos|visit|jaanch|checkup|जाँच|जांच|विजिट|विज़िट/i,
  hours: /hours|timings|open|when|samay|घंटे|समय/i,
  payment: /upi|payment|pay\b|cash|भुगतान|नकद/i,
  cancellation: /cancel|रद्द/i,
}
export const retrieve = RunnableLambda.from(async (text) => {
  const hit = await nearest(text, 'faq')
  const unsafe =
    /repair (?:price|cost|charge)|cost (?:to|of) (?:the )?repair|warranty|refund|discount|card|repair.*(?:kitn|kharch)|(?:kitn|kharch).*repair|मरम्मत|कितना खर्च/i.test(
      text,
    )
  const doc =
    !unsafe && hit.score >= 0.61 && allowedTopics[hit.id].test(text)
      ? faq.find((d) => d.id === hit.id)
      : null
  return { source: doc?.id ?? null, score: hit.score, answer: doc?.[language(text)] ?? null }
}).withConfig({ runName: 'Retrieve grounded FAQ' })

export const language = (text) => (/[\u0900-\u097F]/.test(text) ? 'hi' : 'en')
const numberWords = {
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  nau: 9,
  das: 10,
  gyarah: 11,
  barah: 12,
  do: 2,
  teen: 3,
  chaar: 4,
  char: 4,
  paanch: 5,
  panch: 5,
  नौ: 9,
  दस: 10,
  ग्यारह: 11,
  बारह: 12,
  एक: 1,
  दो: 2,
  तीन: 3,
  चार: 4,
  पांच: 5,
  पाँच: 5,
  छह: 6,
}
function normalizeTime(text) {
  return text
    .toLowerCase()
    .replace(/[०-९]/g, (d) => String(d.charCodeAt(0) - 2406))
    .replace(/[\p{L}\p{M}]+/gu, (w) => (Object.hasOwn(numberWords, w) ? String(numberWords[w]) : w))
    .replace(/[.]/g, '')
    .replace(/([ap])\s+m\b/g, '$1m')
    .replace(/subah|morning|सवेरे/g, 'सुबह')
    .replace(/shaam|sham|evening/g, 'शाम')
    .replace(/dopahar|dophar|dopaher|afternoon/g, 'दोपहर')
    .replace(/\s*[-–]\s*|\s+(?:to|se|से)\s+/g, '-')
    .replace(/\b(9|11)\s*am-/g, '$1-')
    .replace(/\b(2|4)\s*pm-/g, '$1-')
}
const vague =
  /maybe|might|sometime|after lunch|around|शायद|कभी|बाद में|later|next week|परसों|\bor\b|या फिर|ya phir|today|tonight|shayad|lunch ke baad|ke baad|के बाद|after \d|before \d|not at|नहीं आ|raat|रात|\b(?:9|10|11)\s*pm|\b[1-6]\s*am/
export function timeSlot(text) {
  const t = normalizeTime(text)
  if (vague.test(t)) return null
  if (/:\d\d/.test(t) && !/^(?:[^:]*:00)*[^:]*$/.test(t)) return null
  const ranges = t.match(/\b\d{1,2}-\d{1,2}\b/g)
  if (ranges) {
    if (
      ranges.length !== 1 ||
      /\d\s*(?:am|pm)/.test(t.replace(/\b\d{1,2}-\d{1,2}\s*(?:am|pm)?/, '')) ||
      /शाम\s*9|सुबह\s*[24]\b/.test(t)
    )
      return null
    return slots[['9-11', '11-1', '2-4', '4-6'].indexOf(ranges[0])] ?? null
  }
  const patterns = [
    /\b(?:9|10)(?::00)?\s*am\b|सुबह\s*(?:9|10)\b/,
    /\b11(?::00)?\s*am\b|\b12\s*pm\b|सुबह\s*11\b|दोपहर\s*12\b/,
    /\b[23](?::00)?\s*pm\b|दोपहर\s*[23]\b/,
    /\b[45](?::00)?\s*pm\b|शाम\s*[45]\b/,
  ]
  const matches = slots.filter((_, i) => patterns[i].test(t))
  return matches.length === 1 ? matches[0] : null
}
export function ambiguousTime(text) {
  const t = normalizeTime(text)
  return (
    vague.test(t) ||
    (!timeSlot(text) && /(?:\d\s*(?:am|pm|baje|बजे)|सुबह|दोपहर|शाम|\d-\d|:\d\d)/.test(t))
  )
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
  // Speech transcripts often lack commas between a symptom and "X ke paas".
  const parts = reply
    .replace(
      /(रहा है|रही है|रहे हैं|खराब है|raha(?: hai)?|rahi(?: hai)?|kharab hai|cooling|leaking)\s+(?=[^,।.!?\n]{1,55}\s+(?:के |ke ))/gi,
      '$1, ',
    )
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
      .find((s) =>
        /के पास|के सामने|के पीछे|के बगल|\bke (?:paas|pas|saamne|samne|peeche|bagal)/i.test(s),
      )
      ?.replace(/(?:के (?:पास|सामने|पीछे|बगल)|\bke (?:paas|pas|saamne|samne|peeche|bagal)).*$/i, '')
      .trim()
  const symptom =
    /cool|not heating|leak|broken|noisy|noise|not working|won't|doesn't|ठंड|खराब|आवाज़|टपक|नहीं (?:चल|हो|कर|रही|रहा)|आवाज|thand[ai]|kharab|kharaab|awaaz|awaz|paani|pani|tapak|nahi (?:chal|ho|kar)|garam|band hai/i
  const candidate = (parts.find((p) => symptom.test(p)) || first).split(
    /\s+(?:near|beside|opposite|next to|at \d)/i,
  )[0]
  const hit = await nearest(candidate, 'issue')
  const problem =
    symptom.test(candidate) ||
    (hit.score >= 0.53 && !(landmark && candidate.includes(landmark)) && !timeSlot(candidate))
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
