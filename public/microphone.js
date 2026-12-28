// Capture is opt-in. Stopping only fills a draft, never submits a booking.
export function setupMicrophone() {
  const record = document.querySelector('#mic')
  const indicator = document.querySelector('#micStatus')
  const reply = document.querySelector('#reply')
  const lang = document.querySelector('#micLang')
  const controls = [...document.querySelectorAll('#run,#example,[data-key],#reply,#micLang')]
  let recorder,
    stream,
    timer,
    controller,
    aborted = false
  function release() {
    clearTimeout(timer)
    stream?.getTracks().forEach((t) => t.stop())
  }
  function reset(message) {
    release()
    record.textContent = 'Record reply'
    record.classList.remove('recording')
    record.disabled = false
    controls.forEach((b) => (b.disabled = false))
    indicator.textContent = message
  }
  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
    record.disabled = true
    indicator.textContent = 'Recording unavailable. Type a reply below.'
    return
  }
  record.onclick = async () => {
    if (recorder?.state === 'recording') {
      recorder.stop()
      return
    }
    window.speechSynthesis?.cancel()
    controls.forEach((b) => (b.disabled = true))
    record.disabled = true
    indicator.textContent = 'Waiting for microphone permission…'
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true },
      })
      if (aborted) {
        release()
        return
      }
      const chunks = []
      recorder = new MediaRecorder(stream)
      recorder.ondataavailable = (e) => chunks.push(e.data)
      recorder.onstop = async () => {
        release()
        if (aborted) return
        record.disabled = true
        record.classList.remove('recording')
        record.textContent = 'Transcribing…'
        indicator.textContent = 'Local Whisper · first use downloads the model (~76 MB).'
        try {
          const bytes = await new Blob(chunks).arrayBuffer()
          const audio = await new OfflineAudioContext(1, 1, 16000).decodeAudioData(bytes)
          if (aborted) return
          controller = new AbortController()
          const res = await fetch('/api/transcribe/' + lang.value, {
            method: 'POST',
            signal: controller.signal,
            headers: { 'Content-Type': 'application/octet-stream' },
            body: audio.getChannelData(0),
          })
          const value = await res.json()
          if (!res.ok) throw Error(value.error)
          if (aborted) return
          reply.value = [reply.value.trim(), value.text].filter(Boolean).join(', ').slice(0, 600)
          reset('Check the transcript before submitting.')
          reply.focus()
        } catch (err) {
          if (!aborted) reset(err.message || 'Try typing your reply.')
        }
      }
      recorder.start()
      record.disabled = false
      record.classList.add('recording')
      record.textContent = 'Stop recording'
      indicator.textContent = 'Listening · stops automatically after 25 seconds.'
      timer = setTimeout(() => {
        if (recorder.state === 'recording') recorder.stop()
      }, 25000)
    } catch {
      reset('Microphone unavailable. Check permission or type your reply.')
    }
  }
  return () => {
    aborted = true
    controller?.abort()
    if (recorder?.state === 'recording') recorder.stop()
    release()
  }
}
