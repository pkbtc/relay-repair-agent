import { mkdir, readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import pg from 'pg'
import { MongoMemoryServer } from 'mongodb-memory-server-core'
import { MongoClient } from 'mongodb'

const sql = (name) => readFile(new URL('../db/' + name + '.sql', import.meta.url), 'utf8')
const schema = await sql('schema')
export const scheduleSQL = await sql('schedule')
export const tomorrow = "(now() AT TIME ZONE 'Asia/Kolkata')::date + 1"
export const slots = ['9–11 AM', '11 AM–1 PM', '2–4 PM', '4–6 PM']

const people = [
  ['Aarav Mehta', 'Air conditioner'],
  ['Diya Shah', 'Refrigerator'],
  ['Kabir Rao', 'Washing machine'],
  ['Meera Nair', 'Microwave'],
  ['Arjun Singh', 'Air conditioner'],
  ['Sara Khan', 'Refrigerator'],
  ['Rohan Das', 'Water purifier'],
  ['Isha Jain', 'Washing machine'],
  ['Dev Patel', 'Air conditioner'],
  ['Nina Roy', 'Refrigerator'],
  ['Ali Malik', 'Microwave'],
  ['Tara Joshi', 'Water purifier'],
  ['Om Verma', 'Washing machine'],
  ['Anya Bose', 'Air conditioner'],
]

// Two afternoon openings on the third technician's calendar.
const assignments = [
  [1, 0],
  [2, 0],
  [3, 0],
  [1, 1],
  [2, 1],
  [3, 1],
  [1, 2],
  [2, 2],
  [1, 3],
  [2, 3],
]

async function seed(tx) {
  const query = (s, p) => tx.query(s, p)
  await query(
    "INSERT INTO technicians VALUES (1,'Ravi Kumar'),(2,'Neha Joshi'),(3,'Sahil Roy') ON CONFLICT DO NOTHING",
  )
  for (const [i, [name, appliance]] of people.entries()) {
    const id = i + 1
    await query(
      'INSERT INTO customers(id,name,appliance) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING',
      [id, name, appliance],
    )
    if (i < 10) {
      const { rows } = await query(
        `INSERT INTO visits(customer_id,day) VALUES ($1,${tomorrow})
        ON CONFLICT DO NOTHING RETURNING id`,
        [id],
      )
      if (rows.length)
        await query(`INSERT INTO schedule VALUES ($1,${tomorrow},$2,$3)`, [
          rows[0].id,
          ...assignments[i],
        ])
    } else {
      await query(
        `INSERT INTO waiting_list(day,customer_id,position) VALUES (${tomorrow},$1,$2)
        ON CONFLICT DO NOTHING`,
        [id, i - 9],
      )
    }
  }
}

async function postgres(isolated) {
  if (!isolated && process.env.DATABASE_URL) {
    const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL })
    await pool.query(schema)
    return {
      query: pool.query.bind(pool),
      close: () => pool.end(),
      async transaction(work) {
        const client = await pool.connect()
        try {
          await client.query('BEGIN')
          const result = await work(client)
          await client.query('COMMIT')
          return result
        } catch (error) {
          await client.query('ROLLBACK')
          throw error
        } finally {
          client.release()
        }
      },
    }
  }
  const local = await PGlite.create(isolated ? 'memory://' : './.data/pg')
  await local.exec(schema)
  return local
}

export async function openStore({ isolated = false } = {}) {
  await mkdir('.data/mongo', { recursive: true })
  const uri = !isolated && process.env.MONGODB_URI
  const server = uri
    ? null
    : await MongoMemoryServer.create({
        binary: { version: '8.0.12', downloadDir: resolve('.cache/mongodb') },
        instance: { ip: '127.0.0.1', ...(isolated ? {} : { dbPath: resolve('.data/mongo') }) },
      })
  const mongo = new MongoClient(uri || server.getUri(), { serverSelectionTimeoutMS: 3000 })
  try {
    await mongo.connect()
    const calls = mongo.db('relay').collection('calls')
    await calls.createIndex({ 'decision.handoff': 1, createdAt: -1 })
    const db = await postgres(isolated)
    const rows = async (s, p) => (await db.query(s, p)).rows
    async function flush() {
      for (const { id, payload } of await rows('SELECT * FROM outbox')) {
        await calls.replaceOne({ _id: id }, payload, { upsert: true })
        await rows('DELETE FROM outbox WHERE id=$1', [id])
      }
    }
    async function snapshot() {
      const day = (await rows(`SELECT (${tomorrow})::text AS day`))[0].day
      const schedule = await rows(scheduleSQL)
      const waiting = await rows(`SELECT c.name,c.appliance FROM waiting_list w JOIN customers c
        ON w.customer_id=c.id WHERE w.day=${tomorrow} AND NOT taken ORDER BY position`)
      const history = await calls.find({ day }).sort({ createdAt: -1 }).toArray()
      const escalated = await calls
        .find({ day, 'decision.handoff': true })
        .sort({ createdAt: -1 })
        .toArray()
      const resolutions = await rows(`SELECT r.* FROM resolutions r
        JOIN call_responses cr ON cr.id=r.response_id JOIN visits v ON v.id=cr.visit_id
        WHERE v.day=${tomorrow}`)
      const current = new Set(schedule.map((v) => v.last_response_id))
      const closed = new Set(resolutions.map((r) => r.response_id))
      const handoffs = escalated
        .filter((d) => current.has(d._id) && !closed.has(d._id))
        .sort(
          (a, b) =>
            Number(b.decision.priority === 'urgent') - Number(a.decision.priority === 'urgent'),
        )
      return {
        day,
        schedule,
        waiting,
        history,
        handoffs,
        escalated,
        resolutions,
        slots,
        sql: scheduleSQL,
      }
    }
    async function reset() {
      if (!isolated) throw Error('Only disposable test databases can be reset.')
      await db.exec(
        'TRUNCATE resolutions,outbox,call_responses,schedule,waiting_list,visits,customers,technicians RESTART IDENTITY',
      )
      await calls.deleteMany({})
      await db.transaction(seed)
    }
    await db.transaction(seed)
    await flush()
    return {
      db,
      rows,
      calls,
      flush,
      snapshot,
      reset,
      async close() {
        await db.close()
        await mongo.close()
        await server?.stop()
      },
    }
  } catch (err) {
    await mongo.close()
    await server?.stop()
    throw err
  }
}
