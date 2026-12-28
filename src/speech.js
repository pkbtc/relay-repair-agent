import { pipeline } from '@huggingface/transformers'

let recognizer
export async function loadSpeech() {
  recognizer ??= pipeline('automatic-speech-recognition', 'Xenova/whisper-base', {
    cache_dir: '.cache/models',
    dtype: 'q8',
    session_options: { intraOpNumThreads: 3 },
  }).catch((err) => {
    recognizer = null
    throw err
  })
  return recognizer
}

// Never save raw audio. Browser sends mono 16 kHz float PCM to loopback.
export async function transcribe(samples, language) {
  if (!['en', 'hi', 'auto'].includes(language)) throw Error('Audio language is unsupported.')
  if (samples.length < 6400 || samples.length > 16000 * 30)
    throw Error('Audio must be between 0.4 and 30 seconds.')
  let energy = 0
  for (const x of samples) {
    if (!Number.isFinite(x) || Math.abs(x) > 1.1) throw Error('Audio samples are invalid.')
    energy += x * x
  }
  if (Math.sqrt(energy / samples.length) < 0.001)
    throw Error('Audio is too quiet. Try again closer to the microphone.')
  const stt = await loadSpeech()
  const response = await stt(samples, {
    ...(language === 'auto' ? {} : { language }),
    task: 'transcribe',
    max_new_tokens: 128,
  })
  const text = response.text.trim()
  if (!text) throw Error('Audio was unclear. Record again or type your reply.')
  return text
}
