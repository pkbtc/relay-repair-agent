import http from 'node:http'
import { readFile } from 'node:fs/promises'
import { openStore } from './storage.js'
import { buildGraph, call } from './graph.js'
import { warmup } from './language.js'
import { greeting, choice } from './decision.js'

const demo = process.argv.includes('--demo')
const store = await openStore({ isolated: demo })
const graph = buildGraph(store)
const schema = await readFile('db/schema.sql', 'utf8')
const mongoQuery = await readFile('db/handoffs.js', 'utf8')
await warmup()
const port = Number(process.env.PORT || 3000)
const origin = 'http://127.0.0.1:' + port
const staticFiles = { '/': 'index.html', '/style.css': 'style.css', '/app.js': 'app.js' }
const server = http.createServer(async (req, res) => {
  const json = (data, code = 200) => {
    res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
    res.end(JSON.stringify(data))
  }
  try {
    const path = req.url
    if (!['localhost:' + port, '127.0.0.1:' + port].includes(req.headers.host))
      return json({ error: 'Local only' }, 403)
    if (req.method === 'GET' && Object.hasOwn(staticFiles, path)) {
      const type = path === '/' ? 'text/html' : path.endsWith('js') ? 'text/javascript' : 'text/css'
      res.setHeader('Content-Type', type + '; charset=utf-8')
      return res.end(await readFile('public/' + staticFiles[path]))
    }
    if (req.method === 'GET' && path === '/api/state') {
      await store.flush()
      return json({ ...(await store.snapshot()), greeting, choice, demo, schema, mongoQuery })
    }
    if (req.method === 'POST' && req.headers['content-type'] === 'application/json') {
      if (req.headers.origin && ![origin, 'http://localhost:' + port].includes(req.headers.origin))
        return json({}, 403)
      if (demo && path === '/api/reset') {
        await store.reset()
        return json({ ok: true })
      }
      if (path === '/api/call') {
        let body = ''
        req.setEncoding('utf8')
        for await (const chunk of req) {
          body += chunk
          if (body.length > 5000) return json({ error: 'Request too long' }, 413)
        }
        return json(await call(graph, JSON.parse(body)))
      }
    }
    return json({ error: 'Unknown endpoint' }, 404)
  } catch (error) {
    console.error(error.message)
    const message = /Calls blocked|no longer scheduled|Only keys/.test(error.message)
      ? error.message
      : 'Call failed. Refresh the desk to check the latest state.'
    return json({ error: message }, 409)
  }
})
server.listen(port, '127.0.0.1', () => console.log('Relay ready at ' + origin))
for (const signal of ['SIGINT', 'SIGTERM'])
  process.once(signal, async () => {
    server.close()
    await store.close()
    process.exit()
  })
