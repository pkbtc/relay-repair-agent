const $ = (selector) => document.querySelector(selector)
const all = (selector) => [...document.querySelectorAll(selector)]
const escape = (value) =>
  String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
const initials = (name) =>
  name
    .split(' ')
    .map((w) => w[0])
    .join('')
const paths = {
  db: 'M4 5a8 3 0 1 0 16 0a8 3 0 1 0-16 0v14a8 3 0 0 0 16 0V5M4 12a8 3 0 0 0 16 0',
  phone: 'M6 3H4a2 2 0 0 0-2 2c1 9 8 16 17 17a2 2 0 0 0 2-2v-3l-5-2-2 2q-5-2-7-7l2-2-2-5Z',
  volume: 'M3 9h4l5-4v14l-5-4H3zM16 8q4 4 0 8M19 5q7 7 0 14',
  play: 'M7 4v16l13-8Z',
  Fridge: 'M5 3h14v18H5zM5 10h14M8 6v1M8 13v2',
  Washer: 'M4 2h16v20H4zM4 7h16M7 4.5h1M7 14a5 5 0 1 0 10 0a5 5 0 1 0-10 0',
  AC: 'M2 4h20v10H2zM5 11h14M7 17l-1 3M12 17v4M17 17l1 3',
  Microwave: 'M2 5h20v14H2zM16 5v14M19 9h.1M19 12h.1M5 9h8v6H5z',
  Purifier: 'M12 2Q5 11 5 15a7 7 0 0 0 14 0Q19 11 12 2Z',
}
function icon(name, size = 17) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[name]}"/></svg>`
}
all('i').forEach((i) => (i.innerHTML = icon(i.dataset.icon)))
const short = (a) =>
  ({
    Refrigerator: 'Fridge',
    'Air conditioner': 'AC',
    'Washing machine': 'Washer',
    'Water purifier': 'Purifier',
  })[a] || a
let data,
  selected,
  key = '1',
  tab = 'desk',
  result,
  busy = false
async function request(path, body) {
  const response = await fetch(
    '/api/' + path,
    body
      ? {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }
      : {},
  )
  const value = await response.json()
  if (!response.ok) throw Error(value.error)
  return value
}
function alertUser(message) {
  $('#alert').textContent = message
  $('#alert').hidden = false
  setTimeout(() => ($('#alert').hidden = true), 4500)
}
function selectVisit(id) {
  selected = id
  key = '1'
  result = null
  render()
}
function render() {
  $('#date').textContent = new Date(data.day + 'T12:00:00').toLocaleDateString('en-GB', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  })
  $('#badge').textContent = data.handoffs.length
  $('#desk').hidden = tab !== 'desk'
  $('#logs').hidden = tab === 'desk'
  $('#reset').hidden = !data.demo
  all('nav button').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab))
  $('h1').textContent = {
    desk: 'Tomorrow’s visits',
    history: 'Call log',
    handoffs: 'Human review',
  }[tab]
  if (tab !== 'desk') return renderLog()
  const visits = data.schedule
  $('#total').textContent = visits.length + ' of 12 slots booked'
  const techs = [1, 2, 3].map(
    (id) => visits.find((v) => v.technician_id === id)?.technician || 'Technician ' + id,
  )
  let grid =
    '<div class="cell tech time">Time (IST)</div>' +
    techs
      .map(
        (t) =>
          `<div class="cell tech"><span class="avatar">${initials(t)}</span>${escape(t)}</div>`,
      )
      .join('')
  data.slots.forEach((time, i) => {
    grid += `<div class="cell time">${time}</div>`
    for (let tech = 1; tech <= 3; tech++) {
      const v = visits.find((v) => v.slot === i && v.technician_id === tech)
      grid += `<div class="cell">${
        v
          ? `<button class="job ${v.status} ${v.id === selected ? 'selected' : ''}" data-id="${v.id}" title="${escape(v.status + ' · ' + v.reason)}">
        <em class="${v.status}"></em><strong>${escape(v.customer)}</strong>
        <small>${icon(short(v.appliance), 15)}${escape(v.appliance)}</small></button>`
          : '<div class="open">Open slot</div>'
      }</div>`
    }
  })
  $('#grid').innerHTML = grid
  all('.job').forEach((b) => (b.onclick = () => selectVisit(+b.dataset.id)))
  $('#waitcount').textContent = data.waiting.length
  $('#waiting').innerHTML =
    data.waiting
      .map(
        (w, i) =>
          `<div class="contact"><span class="avatar">0${i + 1}</span><div><strong>${escape(w.name)}</strong><small>${escape(w.appliance)}</small></div></div>`,
      )
      .join('') || '<div class="empty">No customers waiting</div>'
  renderSim()
}
const status = (d) =>
  `<span class="status"><em class="${d.status}"></em>${escape(d.status.replaceAll('_', ' '))}</span>`
const pretty = (obj) => `<pre>${escape(JSON.stringify(obj, null, 2))}</pre>`
function renderSim() {
  const visit = data.schedule.find((v) => v.id === selected)
  const select = `<label for="visit">Customer</label><select id="visit">${!visit ? '<option disabled selected>Choose another visit</option>' : ''}${data.schedule.map((v) => `<option value="${v.id}" ${v.id === selected ? 'selected' : ''}>${escape(v.customer)} · ${v.window}</option>`).join('')}</select>`
  let html = select
  if (result) {
    const d = result.decision
    html += `<div class="result">${status(d)}<p><strong>${escape(result.customer)}</strong> · ${escape(result.route.join(' → '))}</p>
    <p>${escape(d.message || 'No response received.')}</p><small>${escape(d.reason)}</small>
    ${result.details ? pretty(result.details) : ''}
    ${result.faq?.source ? `<p>Source · FAQ / ${result.faq.source}</p>` : ''}
    <p><button id="detail" class="link">View saved document ↗</button></p></div>
    <button class="primary" id="again">${d.status === 'awaiting_details' ? 'Continue with details' : 'Next simulation'}</button>`
  } else if (visit?.do_not_call)
    html += '<div class="result">Do not call · Customer opted out.</div>'
  else if (visit) {
    const wave = Array.from(
      { length: 63 },
      (_, i) =>
        `<span style="height:${4 + Math.abs(Math.sin(i * 3.89) * Math.sin(i * 0.21) * 32)}px"></span>`,
    ).join('')
    html += `<div class="prompt"><div class="wave">${wave}</div><p>${data.greeting}</p></div>
    <label>Keypad response</label>
    <div class="keys">${['Confirm', 'Cancel', 'Reschedule'].map((label, i) => `<button data-key="${i + 1}"><strong>${i + 1}</strong>${label}</button>`).join('')}</div>
    <div class="extras"><button data-key="7">Wrong key · 7</button><button data-key="none">No answer</button></div>
    <div id="fields"><div class="tools"><label for="reply">Customer reply</label><button id="example">Use example ↗</button></div>
    <textarea id="reply" maxlength="600" placeholder="Describe the issue, landmark and time in English or Hindi…"></textarea></div>
    <button class="primary" id="run"><i>${icon('play')}</i> Run simulation</button>`
  }
  $('#sim').innerHTML = html
  $('#visit').onchange = (e) => selectVisit(+e.target.value)
  if (result) {
    $('#detail').onclick = () => documentView(result)
    $('#again').onclick = () => {
      if (result.decision.status === 'awaiting_details') {
        result = null
        renderSim()
      } else
        selectVisit(data.schedule.find((v) => v.status === 'pending')?.id || data.schedule[0]?.id)
    }
  } else if ($('#run')) {
    function pick(k) {
      key = k
      all('[data-key]').forEach((b) => b.classList.toggle('picked', b.dataset.key === k))
      $('#fields').hidden = !['1', '3'].includes(k)
    }
    pick(key)
    all('[data-key]').forEach((b) => (b.onclick = () => pick(b.dataset.key)))
    $('#example').onclick = () => {
      const problem = {
        AC: 'not cooling',
        Fridge: 'not cooling',
        Washer: 'leaking',
        Microwave: 'not heating',
        Purifier: 'leaking',
      }[short(visit.appliance)]
      const time =
        key === '3'
          ? data.slots.find(
              (_, i) => data.schedule.filter((v) => v.slot === i).length < 3 && i !== visit.slot,
            )
          : visit.window
      $('#reply').value =
        visit.appliance + ' ' + problem + ', near City Mall, ' + (time || visit.window)
    }
    $('#run').onclick = async () => {
      if (busy) return
      busy = true
      $('#run').disabled = true
      try {
        const doc = await request('call', {
          key,
          visitId: selected,
          id: crypto.randomUUID(),
          reply: $('#fields').hidden ? '' : $('#reply').value,
        })
        data = await request('state')
        selected = doc.visitId
        result = doc
        render()
      } catch (err) {
        alertUser(err.message)
      } finally {
        busy = false
        if ($('#run')) $('#run').disabled = false
      }
    }
  }
}
function renderLog() {
  const logs = data[tab]
  $('#logs').innerHTML =
    `<div class="cardhead"><h2>${logs.length} ${tab === 'history' ? 'call records' : 'escalations'}</h2><small>Newest first</small></div>` +
    (logs
      .map(
        (doc) =>
          `<button class="logrow"><div><strong>${escape(doc.customer)}</strong><small>${new Date(doc.createdAt).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata' })} · Key ${escape(doc.key)}</small></div>${status(doc.decision)}<span>${escape(doc.decision.reason)}</span>↗</button>`,
      )
      .join('') || '<div class="empty">No calls here yet. Run a simulation in Dispatch.</div>')
  all('.logrow').forEach((b, i) => (b.onclick = () => documentView(logs[i])))
}
function modal(title, html) {
  $('#title').textContent = title
  $('#modal').innerHTML = html
  $('dialog').showModal()
}
function documentView(doc) {
  modal('MongoDB · ' + doc.customer, pretty(doc))
}
$('#close').onclick = () => $('dialog').close()
$('#db').onclick = () => {
  const tabs = ['Schedule SQL', 'Table schema', 'MongoDB document', 'Human handoffs']
  modal(
    'Data explorer',
    `<div class="chips">${tabs.map((t) => `<button>${t}</button>`).join('')}</div><div id="query"></div>`,
  )
  const buttons = all('.chips button')
  buttons.forEach(
    (b, i) =>
      (b.onclick = () => {
        buttons.forEach((el) => el.classList.toggle('picked', b === el))
        $('#query').innerHTML = [
          `<pre>${escape(data.sql)}</pre><table><tr><th>Technician</th><th>Time</th><th>Customer</th><th>Status</th></tr>${data.schedule.map((v) => `<tr><td>${escape(v.technician)}</td><td>${v.window}</td><td>${escape(v.customer)}</td><td>${v.status}</td></tr>`).join('')}</table>`,
          `<pre>${escape(data.schema)}</pre>`,
          pretty(data.history[0] || 'Run a call to create a document.'),
          `<pre>${escape(data.mongoQuery)}</pre>` +
            pretty(
              data.handoffs.map((d) => ({
                customer: d.customer,
                reason: d.decision.reason,
                priority: d.decision.priority,
              })),
            ),
        ][i]
      }),
  )
  buttons[0].click()
}
$('#voice').onclick = () => {
  if (!window.speechSynthesis) return alertUser('Speech playback is unavailable in this browser.')
  speechSynthesis.cancel()
  const text = result?.decision.message || data.greeting
  const speech = new SpeechSynthesisUtterance(text)
  speech.lang = /[अ-ह]/.test(text) ? 'hi-IN' : 'en-IN'
  speech.onerror = () => alertUser('This language needs a browser voice.')
  speechSynthesis.speak(speech)
}
all('nav button').forEach(
  (b) =>
    (b.onclick = () => {
      tab = b.dataset.tab
      render()
    }),
)
$('#reset').onclick = async () => {
  await request('reset', {})
  data = await request('state')
  tab = 'desk'
  selectVisit(data.schedule[0].id)
}
try {
  data = await request('state')
  selectVisit(data.schedule[0]?.id)
} catch (err) {
  alertUser(err.message)
}
