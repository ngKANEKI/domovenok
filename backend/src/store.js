// Унифицированное хранилище. Два драйвера с одинаковым API:
//  - Postgres (DATABASE_URL, прод на Supabase): каждая коллекция = таблица (id serial, data jsonb)
//  - JSON-файл (локальная разработка): data/data.json, атомарная запись
// Вся бизнес-логика работает с массивами в памяти; мутации пишутся сквозь.
import { config } from './config.js'

export const COLLECTIONS = [
  'members',            // {id,name,color,is_male,pin,weekly_schedule:{0..6:[{start,end,label}]},created_at}
  'member_events',      // {id,member_id,date,label,start,end}
  'task_types',         // {id,name,freq_days,base_points,min_people,males_only,active,time_start,time_end}
  'conditional_tasks',  // {id,name,base_points,date,boss_id,helpers_needed,status,source,created_by,false_alarm,false_alarm_by,false_alarm_at,created_at}
  'conditional_helpers',// {id,task_id,member_id}
  'assignments',        // {id,date,task_type_id,conditional_task_id,member_id,role,status,photo_url,rating,rated_by,points,created_at}
  'weather_cache',      // единственная строка id=1
]

const mem = {}       // коллекция -> массив строк
let driver = null

/* ---------- JSON-драйвер ---------- */
import { readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'

let seq = {}
let pendingSave = null

function persistNow() {
  mkdirSync(config.dataDir, { recursive: true })
  const tmp = join(config.dataDir, 'data.json.tmp')
  writeFileSync(tmp, JSON.stringify({ seq, rows: mem }))
  renameSync(tmp, join(config.dataDir, 'data.json'))
}

function persist() {
  clearTimeout(pendingSave)
  pendingSave = setTimeout(persistNow, 300) // дебаунс серии быстрых правок
}

const jsonDriver = {
  async init() {
    for (const c of COLLECTIONS) { mem[c] = []; seq[c] = 0 }
    try {
      const raw = JSON.parse(readFileSync(join(config.dataDir, 'data.json'), 'utf8'))
      for (const c of COLLECTIONS) mem[c] = raw.rows?.[c] || []
      seq = raw.seq || {}
    } catch { /* первый запуск */ }
  },
  nextId(c) { seq[c] = (seq[c] || 0) + 1; return seq[c] },
  afterMutation: persist,
  async flush() { persistNow() },
}

/* ---------- Postgres-драйвер ---------- */
// Pool вместо одиночного клиента: пулер периодически рвёт соединения,
// пул сам выбрасывает битые клиенты и переподключается.
let pgPool = null
async function pgQuery(sql, params) {
  if (!pgPool) {
    const { Pool } = await import('pg')
    pgPool = new Pool({
      connectionString: config.databaseUrl,
      ssl: { rejectUnauthorized: false },
      max: 3,
      idleTimeoutMillis: 8000,
      connectionTimeoutMillis: 15000,
    })
    pgPool.on('error', (e) => console.error('pg pool error:', e.message))
  }
  try {
    return await pgPool.query(sql, params)
  } catch (e) {
    // транзиентный обрыв пулера — один повтор (пул сам выбросил битый клиент)
    if (!/ECONNRESET|ETIMEDOUT|Connection terminated|not queryable/i.test(e.message)) throw e
    await new Promise(r => setTimeout(r, 600))
    return pgPool.query(sql, params)
  }
}
const pgDriver = {
  async init() {
    // пулер может резать свежие соединения — инициализация с повторами
    let lastErr = null
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        for (const c of COLLECTIONS) {
          await pgQuery(`CREATE TABLE IF NOT EXISTS ${c} (id SERIAL PRIMARY KEY, data JSONB NOT NULL)`)
          const { rows } = await pgQuery(`SELECT id, data FROM ${c} ORDER BY id`)
          mem[c] = rows.map(r => ({ id: r.id, ...r.data }))
          const { rows: s } = await pgQuery(`SELECT COALESCE(MAX(id),0) AS m FROM ${c}`)
          seq[c] = Number(s[0].m)
        }
        return
      } catch (e) {
        lastErr = e
        console.error(`pg init attempt ${attempt + 1} failed:`, e.message)
        await new Promise(r => setTimeout(r, 1500))
      }
    }
    throw lastErr
  },
  nextId(c) { return null }, // id выдаёт SERIAL
  afterMutation() {},
  async flush() {},
}

async function pgInsert(c, obj) {
  const { id, ...data } = obj
  const { rows } = await pgQuery(`INSERT INTO ${c} (data) VALUES ($1) RETURNING id`, [JSON.stringify(data)])
  return rows[0].id
}
async function pgUpdate(c, id, obj) {
  const { id: _, ...data } = obj
  await pgQuery(`UPDATE ${c} SET data = $1 WHERE id = $2`, [JSON.stringify(data), id])
}

/* ---------- Публичный API ---------- */
export const store = {
  async init() {
    driver = config.databaseUrl ? pgDriver : jsonDriver
    await driver.init()
    if (!mem.weather_cache.length) mem.weather_cache.push({ id: 1, checked_at: null, next_check_at: null, snow_expected_24h: false, max_snowfall_mm: 0, source: 'open-meteo' })
  },

  all: (c) => mem[c],
  find: (c, pred) => mem[c].filter(pred),
  get: (c, id) => mem[c].find(r => r.id === Number(id)) || null,

  async insert(c, obj) {
    const row = { ...obj }
    if (config.databaseUrl) row.id = await pgInsert(c, row)
    else row.id = driver.nextId(c)
    mem[c].push(row)
    driver.afterMutation()
    return row
  },

  async update(c, id, patch) {
    const row = store.get(c, id)
    if (!row) return null
    Object.assign(row, patch)
    if (config.databaseUrl) await pgUpdate(c, row.id, row)
    driver.afterMutation()
    return row
  },

  async remove(c, id) {
    const i = mem[c].findIndex(r => r.id === Number(id))
    if (i < 0) return false
    mem[c].splice(i, 1)
    if (config.databaseUrl) await pgQuery(`DELETE FROM ${c} WHERE id = $1`, [id])
    driver.afterMutation()
    return true
  },

  async flush() { await driver.flush() },
}
