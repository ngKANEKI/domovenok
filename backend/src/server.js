// HTTP-сервер без фреймворков: маршрутизация, JSON, CORS, multipart (одно фото), статика /uploads.
import http from 'node:http'
import { config } from './config.js'
import { store } from './store.js'
import { savePhoto, streamLocalPhoto, isLocalPhotoUrl, contentTypeFor } from './photos.js'
import { checkWeather, startWeatherLoop, retentionSweep } from './weather.js'
import {
  todayStr, addDays, pointsByMember, generatePlan, markMissed,
  completeAssignment, rateAssignment, joinAssignment, joinConditional, httpErr,
  createManualAssignment, addHelper, removeHelper,
  takeAssignment, setTaskDays, refreshFuturePlans, markDoneRetro,
} from './planner.js'
import { extname } from 'node:path'

const MAX_BODY = 15 * 1024 * 1024

/* ---------- helpers ---------- */
function send(res, code, obj, headers = {}) {
  const body = JSON.stringify(obj)
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', ...headers })
  res.end(body)
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', c => {
      size += c.length
      if (size > MAX_BODY) { reject(httpErr(413, 'Слишком большой файл')); req.destroy(); return }
      chunks.push(c)
    })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

// Минимальный multipart: извлекает файл из поля name="photo"
function parsePhotoMultipart(buf, contentType) {
  const m = /boundary=([^;]+)/.exec(contentType || '')
  if (!m) throw httpErr(400, 'Нет boundary')
  const b = '--' + m[1].trim()
  const text = buf.toString('binary')
  const fieldMarker = 'name="photo"'
  let i = text.indexOf(fieldMarker)
  if (i < 0) throw httpErr(400, 'В форме нет поля photo')
  let headersEnd = text.indexOf('\r\n\r\n', i)
  if (headersEnd < 0) throw httpErr(400, 'Битый multipart')
  const nextBoundary = text.indexOf(b, headersEnd)
  if (nextBoundary < 0) throw httpErr(400, 'Битый multipart')
  let data = text.slice(headersEnd + 4, nextBoundary)
  // отрезаем завершающий CRLF перед boundary
  if (data.endsWith('\r\n')) data = data.slice(0, -2)
  const nameM = /filename="([^"]*)"/.exec(text.slice(i, headersEnd))
  return { buf: Buffer.from(data, 'binary'), filename: nameM ? nameM[1] : 'photo.jpg' }
}

function extractTextField(buf, contentType, fieldName) {
  const m = /boundary=([^;]+)/.exec(contentType || '')
  if (!m) return null
  const text = buf.toString('utf8')
  const i = text.indexOf('name="' + fieldName + '"\r\n')
  if (i < 0) return null
  const hs = text.indexOf('\r\n\r\n', i)
  if (hs < 0) return null
  const be = text.indexOf('\r\n--' + m[1].trim(), hs)
  if (be < 0) return null
  return text.slice(hs + 4, be)
}

async function readJson(req) {
  const buf = await readBody(req)
  if (!buf.length) return {}
  try { return JSON.parse(buf.toString('utf8')) } catch { throw httpErr(400, 'Битый JSON') }
}

const num = (v, d) => (v === undefined || v === null || v === '' ? d : Number(v))
const str = (v) => (v === undefined || v === null ? undefined : String(v))

/* ---------- маршруты ---------- */
const routes = []

function route(method, pattern, handler) {
  const keys = []
  const rx = new RegExp('^' + pattern.replace(/:[^/]+/g, (s) => { keys.push(s.slice(1)); return '([^/]+)' }) + '$')
  routes.push({ method, rx, keys, handler })
}

// --- health ---
route('GET', '/api/health', async () => ({ ok: true, v: 'planner-v2', ts: new Date().toISOString() }))

// --- members ---
route('GET', '/api/members', async () => store.all('members').map(m => ({
  ...m,
  events: store.find('member_events', e => e.member_id === m.id),
})))

route('POST', '/api/members', async (_req, body) => {
  const name = (body.name || '').trim()
  if (!name) throw httpErr(400, 'Имя обязательно')
  return store.insert('members', {
    name,
    color: str(body.color) || '#888888',
    is_male: body.is_male === undefined ? true : !!body.is_male,
    pin: null,
    weekly_schedule: body.weekly_schedule || {},
    created_at: new Date().toISOString(),
  })
})

route('PUT', '/api/members/:id', async (_req, body, p) => {
  const patch = {}
  for (const k of ['name', 'color', 'pin']) if (body[k] !== undefined) patch[k] = str(body[k])
  if (body.is_male !== undefined) patch.is_male = !!body.is_male
  const r = await store.update('members', p.id, patch)
  if (!r) throw httpErr(404, 'Не найден')
  return r
})

route('PUT', '/api/members/:id/schedule', async (_req, body, p) => {
  const m = store.get('members', p.id)
  if (!m) throw httpErr(404, 'Не найден')
  await store.update('members', p.id, { weekly_schedule: body || {} })
  await refreshFuturePlans(30)
  return { ok: true }
})

// Календарные переопределения занятости по конкретным датам: { 'YYYY-MM-DD': [{start,end}] }
// Если для даты передан null — удаляем переопределение (возврат к недельному шаблону).
route('PUT', '/api/members/:id/day-schedule', async (_req, body, p) => {
  const m = store.get('members', p.id)
  if (!m) throw httpErr(404, 'Не найден')
  const ov = { ...(m.overrides || {}) }
  const dates = body.dates || {}
  for (const [d, val] of Object.entries(dates)) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) continue
    if (val === null) delete ov[d]
    else if (Array.isArray(val)) ov[d] = val.map(iv => ({ start: str(iv.start) || '00:00', end: str(iv.end) || '23:59' }))
  }
  await store.update('members', p.id, { overrides: ov })
  await refreshFuturePlans(30)
  return { ok: true }
})

route('DELETE', '/api/members/:id', async (_req, _b, p) => {
  for (const e of store.find('member_events', e => e.member_id === Number(p.id))) await store.remove('member_events', e.id)
  await store.remove('members', p.id)
  return { ok: true }
})

route('POST', '/api/members/:id/events', async (_req, body, p) => {
  if (!store.get('members', p.id)) throw httpErr(404, 'Не найден')
  if (!body.date || !body.label) throw httpErr(400, 'Нужны date и label')
  const ev = await store.insert('member_events', {
    member_id: Number(p.id),
    date: str(body.date),
    label: str(body.label),
    start: str(body.start) || null,
    end: str(body.end) || null,
  })
  await refreshFuturePlans(30)
  return ev
})

route('DELETE', '/api/members/:id/events/:evId', async (_req, _b, p) => {
  await store.remove('member_events', p.evId)
  await refreshFuturePlans(30)
  return { ok: true }
})

// --- tasks ---
route('GET', '/api/tasks', async () => store.all('task_types'))

route('POST', '/api/tasks', async (_req, body) => {
  const name = (body.name || '').trim()
  if (!name) throw httpErr(400, 'Название обязательно')
  const t = await store.insert('task_types', {
    name,
    freq_days: Math.max(1, num(body.freq_days, 1)),
    base_points: num(body.base_points, 1),
    max_minutes: Math.max(5, num(body.max_minutes, 60)),
    points_mode: body.points_mode === 'time' ? 'time' : 'fixed',
    mode: body.mode === 'manual' ? 'manual' : 'auto',
    min_people: Math.max(1, num(body.min_people, 1)),
    males_only: !!body.males_only,
    active: body.active === undefined ? true : !!body.active,
    time_start: str(body.time_start) || null,
    time_end: str(body.time_end) || null,
  })
  return t
})

async function invalidateFuturePlans(onlyTaskId = null) {
  const t = todayStr()
  for (const a of store.find('assignments', x => x.date >= t && x.status === 'pending' && !x.manual)) {
    if (onlyTaskId && a.task_type_id !== Number(onlyTaskId)) continue
    await store.remove('assignments', a.id)
  }
  await refreshFuturePlans(30)
}

route('PUT', '/api/tasks/:id', async (_req, body, p) => {
  const t = store.get('task_types', p.id)
  if (!t) throw httpErr(404, 'Не найдена')
  const patch = {}
  for (const k of ['name', 'time_start', 'time_end']) if (body[k] !== undefined) patch[k] = str(body[k]) || null
  if (body.freq_days !== undefined) patch.freq_days = Math.max(1, num(body.freq_days, t.freq_days))
  for (const k of ['base_points', 'min_people']) if (body[k] !== undefined) patch[k] = num(body[k], t[k])
  if (body.max_minutes !== undefined) patch.max_minutes = Math.max(5, num(body.max_minutes, t.max_minutes || 60))
  if (body.points_mode !== undefined) patch.points_mode = body.points_mode === 'time' ? 'time' : 'fixed' 
  if (body.mode !== undefined) patch.mode = body.mode === 'manual' ? 'manual' : 'auto'
  for (const k of ['males_only', 'active']) if (body[k] !== undefined) patch[k] = !!body[k]
  const modeChanged = patch.mode && patch.mode !== (t.mode || 'auto')
  const updated = await store.update('task_types', p.id, patch)
  // Полная сброска будущих авто-назначений, чтобы сетка перестроилась под новую частоту/режим
  if (modeChanged || patch.freq_days !== undefined || patch.active !== undefined || patch.time_start !== undefined || patch.time_end !== undefined) {
    await invalidateFuturePlans()
  } else {
    // Для правки названия/баллов пересчитываем завтрашние дни без сноса сегодняшних
    await refreshFuturePlans(30)
  }
  return updated
})

// Ручное распределение задачи на конкретные дни: { days: { 'YYYY-MM-DD': [memberIds] } }
route('POST', '/api/tasks/:id/assign-days', async (_req, body, p) => setTaskDays(p.id, body.days || {}))

route('DELETE', '/api/tasks/:id', async (_req, _b, p) => {
  await store.remove('task_types', p.id)
  await invalidateFuturePlans()
  return { ok: true }
})

// --- plan ---
route('POST', '/api/plan/generate', async (_req, body) => {
  const date = /^\d{4}-\d{2}-\d{2}$/.test(body.date || '') ? body.date : todayStr()
  const rows = await generatePlan(date)
  return { date, count: rows.length }
})

route('POST', '/api/plan/regenerate', async (_req, body) => {
  const date = /^\d{4}-\d{2}-\d{2}$/.test(body.date || '') ? body.date : todayStr()
  for (const a of store.find('assignments', x => x.date === date && !x.manual)) {
    await store.remove('assignments', a.id)
  }
  const rows = await generatePlan(date)
  return { date, count: rows.length }
})

route('GET', '/api/plan', async (req) => {
  await markMissed()
  const u = new URL(req.url, 'http://x')
  const daysRaw = u.searchParams.get('days')
  const days = daysRaw === null ? 0 : Math.min(60, Math.max(1, Number(daysRaw) || 1))
  const date = u.searchParams.get('date')
  if (days) {
    const out = []
    for (let i = 0; i < days; i++) {
      const d = addDays(todayStr(), i)
      await generatePlan(d)
      out.push({ date: d, assignments: store.find('assignments', a => a.date === d).map(joinAssignment) })
    }
    return out
  }
  const d = /^\d{4}-\d{2}-\d{2}$/.test(date || '') ? date : todayStr()
  await generatePlan(d)
  return { date: d, assignments: store.find('assignments', a => a.date === d).map(joinAssignment) }
})

// --- assignments ---
route('POST', '/api/assignments', async (_req, body) => {
  const created = await createManualAssignment({
    taskTypeId: num(body.task_type_id, null) || null,
    customName: str(body.name),
    memberIds: Array.isArray(body.member_ids) ? body.member_ids : (num(body.member_id, null) ? [num(body.member_id, null)] : []),
    date: str(body.date),
    requestedBy: num(body.requested_by, null),
    pointsBase: body.base_points !== undefined ? num(body.base_points, 2) : undefined,
    pointsMode: body.points_mode === 'time' ? 'time' : undefined,
    maxMinutes: body.max_minutes !== undefined ? num(body.max_minutes, 60) : undefined,
  })
  return joinAssignment(created)
})

route('POST', '/api/assignments/:id/help', async (_req, body, p) =>
  joinAssignment(await addHelper(p.id, { mode: body.mode === 'auto' ? 'auto' : 'choose', memberId: num(body.member_id, null) })))

route('POST', '/api/assignments/:id/take', async (_req, body, p) =>
  joinAssignment(await takeAssignment(p.id, num(body.member_id, null))))

route('DELETE', '/api/assignments/:id/helpers/:memberId', async (_req, _b, p) =>
  joinAssignment(await removeHelper(p.id, p.memberId)))

route('DELETE', '/api/assignments/:id', async (_req, _b, p) => {
  await store.remove('assignments', p.id)
  return { ok: true }
})

route('POST', '/api/history/clear', async (_req, body) => {
  const before = /^\d{4}-\d{2}-\d{2}$/.test(body.before || '') ? body.before : todayStr()
  let n = 0
  for (const a of store.find('assignments', x => x.date < before)) { await store.remove('assignments', a.id); n++ }
  for (const c of store.find('conditional_tasks', x => x.date < before)) {
    for (const h of store.find('conditional_helpers', hh => hh.task_id === c.id)) await store.remove('conditional_helpers', h.id)
    await store.remove('conditional_tasks', c.id); n++
  }
  return { ok: true, removed: n, before }
})

route('POST', '/api/assignments/:id/complete', async (req, _b, p) => {
  const raw = await readBody(req)
  const { buf, filename } = parsePhotoMultipart(raw, req.headers['content-type'])
  if (!buf.length) throw httpErr(400, 'Фото обязательно')
  const photoUrl = await savePhoto(buf, filename)
  const mins = extractTextField(raw, req.headers['content-type'], 'minutes')
  return joinAssignment(await completeAssignment(p.id, photoUrl, mins ? Number(mins) : undefined))
})

route('POST', '/api/assignments/:id/rate', async (_req, body, p) =>
  joinAssignment(await rateAssignment(p.id, num(body.rating, 5), num(body.rated_by, null), body.minutes !== undefined ? Number(body.minutes) : undefined)))

route('POST', '/api/assignments/:id/mark-done', async (_req, body, p) =>
  joinAssignment(await markDoneRetro(p.id, { minutes: body.minutes !== undefined ? Number(body.minutes) : undefined, rating: num(body.rating, 5), ratedBy: num(body.rated_by, null) })))

// --- calendar (календарный формат расписания задач) ---
route('GET', '/api/calendar', async (req) => {
  const u = new URL(req.url, 'http://x')
  let from = u.searchParams.get('from'), to = u.searchParams.get('to')
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from || '')) from = todayStr()
  if (!/^\d{4}-\d{2}-\d{2}$/.test(to || '')) to = addDays(from, 30)
  // максимум 93 дня за один запрос
  let cur = from; const out = []
  for (let i = 0; i < 93 && cur <= to; i++, cur = addDays(cur, 1)) {
    if (cur >= todayStr()) await generatePlan(cur)
    out.push({ date: cur, assignments: store.find('assignments', a => a.date === cur).map(joinAssignment) })
  }
  return out
})

// --- conditional tasks ---
route('GET', '/api/conditional', async () =>
  store.all('conditional_tasks').filter(c => c.date >= addDays(todayStr(), -30)).map(joinConditional))

route('POST', '/api/conditional', async (_req, body) => {
  const name = (body.name || '').trim()
  if (!name) throw httpErr(400, 'Название обязательно')
  if (!/^\d{4}-\d{2}-\d{2}$/.test(body.date || '')) throw httpErr(400, 'Нужна дата')
  const memberIds = Array.isArray(body.member_ids) ? body.member_ids.map(Number).filter(Boolean) : []
  const c = await store.insert('conditional_tasks', {
    name,
    base_points: Math.max(1, num(body.base_points, 4)),
    max_minutes: Math.max(5, num(body.max_minutes, 60)),
    date: body.date,
    boss_id: num(body.boss_id, null),
    helpers_needed: Math.max(1, num(body.helpers_needed, memberIds.length || 1)),
    status: 'open',
    created_by: num(body.created_by, null),
    source: str(body.source) || null,
    false_alarm: false, false_alarm_by: null, false_alarm_at: null,
    created_at: new Date().toISOString(),
  })
  // Помощники записываются ТОЛЬКО явно переданными — никто не добавляется автоматически
  for (const mid of memberIds) {
    if (mid !== Number(c.boss_id)) await store.insert('conditional_helpers', { task_id: c.id, member_id: mid })
  }
  return joinConditional(store.get('conditional_tasks', c.id))
})

// Явное управление участниками: { member_ids: [...], boss_id: id|null }
route('POST', '/api/conditional/:id/participants', async (_req, body, p) => {
  const c = store.get('conditional_tasks', p.id)
  if (!c) throw httpErr(404, 'Не найдена')
  const bossId = body.boss_id !== undefined ? num(body.boss_id, null) : c.boss_id
  for (const h of store.find('conditional_helpers', h => h.task_id === Number(p.id))) await store.remove('conditional_helpers', h.id)
  for (const mid of (Array.isArray(body.member_ids) ? body.member_ids : [])) {
    const m = Number(mid)
    if (m && m !== Number(bossId) && store.get('members', m)) await store.insert('conditional_helpers', { task_id: Number(p.id), member_id: m })
  }
  await store.update('conditional_tasks', Number(p.id), { boss_id: bossId || null })
  return joinConditional(store.get('conditional_tasks', p.id))
})

route('POST', '/api/conditional/:id/join', async (_req, body, p) => {
  const c = store.get('conditional_tasks', p.id)
  if (!c) throw httpErr(404, 'Не найдена')
  if (c.status !== 'open') throw httpErr(400, 'Заявка закрыта')
  const mid = num(body.member_id, null)
  if (!mid) throw httpErr(400, 'member_id обязателен')
  const already = store.find('conditional_helpers', h => h.task_id === c.id && h.member_id === mid)
  if (already.length) return joinConditional(c)
  const count = store.find('conditional_helpers', h => h.task_id === c.id).length
  if (count >= c.helpers_needed) throw httpErr(400, 'Набор закрыт — добавить человека может владелец заявки в списке участников')
  await store.insert('conditional_helpers', { task_id: c.id, member_id: mid })
  return joinConditional(store.get('conditional_tasks', p.id))
})

route('POST', '/api/conditional/:id/close', async (_req, body, p) => {
  let c = store.get('conditional_tasks', p.id)
  if (!c) throw httpErr(404, 'Не найдена')
  if (c.status === 'done') return joinConditional(c)
  // Если при закрытии передали фактических участников — фиксируем их (исправление «чистил Папа, а записан я»)
  if (Array.isArray(body.member_ids)) {
    for (const h of store.find('conditional_helpers', h => h.task_id === Number(p.id))) await store.remove('conditional_helpers', h.id)
    for (const mid of body.member_ids) {
      const m = Number(mid)
      if (m && m !== Number(c.boss_id) && store.get('members', m)) await store.insert('conditional_helpers', { task_id: Number(p.id), member_id: m })
    }
  }
  if (body.boss_id !== undefined) await store.update('conditional_tasks', Number(p.id), { boss_id: num(body.boss_id, null) || null })
  c = store.get('conditional_tasks', p.id)
  const helpers = store.find('conditional_helpers', h => h.task_id === c.id)
  if (!c.boss_id && !helpers.length) throw httpErr(400, 'Отметьте, кто реально выполнял задачу — иначе баллы некому начислить')
  const r = Math.max(1, Math.min(5, num(body.rating, 5)))
  const total = Math.round((c.base_points || 1) * r / 5)
  const split = {}
  if (c.boss_id) split[c.boss_id] = Math.round(total * 0.5)
  const rest = total - (split[c.boss_id] || 0)
  if (helpers.length) {
    const per = Math.floor(rest / helpers.length)
    let left = rest - per * helpers.length
    for (const h of helpers) split[h.member_id] = (split[h.member_id] || 0) + per + (left-- > 0 ? 1 : 0)
  } else if (c.boss_id) split[c.boss_id] = total
  const upd = await store.update('conditional_tasks', Number(p.id), { status: 'done', rating: r, rated_by: num(body.rated_by, null), points_split: split })
  await refreshFuturePlans(30) // баллы учитываются в будущих днях сразу
  return joinConditional(upd)
})

route('POST', '/api/conditional/:id/false-alarm', async (_req, body, p) => {
  const c = store.get('conditional_tasks', p.id)
  if (!c) throw httpErr(404, 'Не найдена')
  return joinConditional(await store.update('conditional_tasks', p.id, {
    false_alarm: true,
    false_alarm_by: num(body.member_id, null),
    false_alarm_at: new Date().toISOString(),
    status: 'cancelled',
  }))
})

route('DELETE', '/api/conditional/:id', async (_req, _b, p) => {
  for (const h of store.find('conditional_helpers', h => h.task_id === Number(p.id))) await store.remove('conditional_helpers', h.id)
  await store.remove('conditional_tasks', p.id)
  return { ok: true }
})

// --- weather ---
route('GET', '/api/weather/status', async () => {
  const c = store.get('weather_cache', 1)
  if (!c.next_check_at || new Date(c.next_check_at) < new Date()) {
    try { return await checkWeather() } catch { return c }
  }
  return c
})

route('POST', '/api/weather/check', async () => checkWeather({ force: true }))

// --- report / stats ---
route('GET', '/api/report', async (req) => {
  await markMissed()
  const u = new URL(req.url, 'http://x')
  const days = Math.min(60, Math.max(1, num(u.searchParams.get('days'), 30)))
  const out = []
  for (let i = days - 1; i >= 0; i--) {
    const d = addDays(todayStr(), -i)
    out.push({
      date: d,
      assignments: store.find('assignments', a => a.date === d).map(joinAssignment),
      conditional: store.find('conditional_tasks', c => c.date === d && !c.false_alarm).map(joinConditional),
    })
  }
  return out
})

route('GET', '/api/points/leaderboard', async (req) => {
  const u = new URL(req.url, 'http://x')
  const days = Math.min(90, Math.max(1, num(u.searchParams.get('days'), 30)))
  const agg = pointsByMember(days)
  return store.all('members').map(m => {
    const a = agg[m.id] || {}
    return {
      member_id: m.id,
      name: m.name,
      color: m.color,
      points_total: a.points_total || 0,
      points_doer: a.points_doer || 0,
      points_boss: a.points_boss || 0,
      points_verifier: a.points_verifier || 0,
      done_count: a.done_count || 0,
      missed_count: a.missed_count || 0,
      rating_avg: a.rating_n ? Math.round(a.rating_sum / a.rating_n * 10) / 10 : null,
    }
  })
})

route('GET', '/api/stats/series', async (req) => {
  const u = new URL(req.url, 'http://x')
  const days = Math.min(90, Math.max(1, num(u.searchParams.get('days'), 30)))
  const from = addDays(todayStr(), -(days - 1))
  const out = []
  for (const a of store.all('assignments')) {
    if (a.date < from) continue
    out.push({ date: a.date, member_id: a.member_id, points: a.points || 0 })
    for (const [mid, pts] of Object.entries(a.helper_points || {})) out.push({ date: a.date, member_id: Number(mid), points: pts })
  }
  for (const c of store.all('conditional_tasks')) {
    if (c.status !== 'done' || c.date < from) continue
    for (const [mid, pts] of Object.entries(c.points_split || {})) out.push({ date: c.date, member_id: Number(mid), points: pts })
  }
  return out
})

/* ---------- сервер ---------- */
async function handle(req, res) {
  // CORS
  const origin = req.headers.origin
  const allowed = config.allowedOrigins.map(o => String(o).toLowerCase())
  if (origin && (allowed.includes(String(origin).toLowerCase()) || (!allowed.length && /localhost|127\.0\.0\.1|\.github\.io$/.test(origin)))) {
    res.setHeader('Access-Control-Allow-Origin', origin)
    res.setHeader('Vary', 'Origin')
  }
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Family-Token')
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,DELETE,OPTIONS')
  if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return }

  const u = new URL(req.url, 'http://x')
  const path = u.pathname.replace(/\/+$/, '') || '/'

  // локальная раздача фото
  if (path.startsWith('/uploads/')) {
    const key = path.slice('/uploads/'.length)
    if (!isLocalPhotoUrl(path)) { send(res, 404, { error: 'not found' }); return }
    try {
      res.writeHead(200, { 'Content-Type': contentTypeFor(key), 'Cache-Control': 'public, max-age=31536000, immutable' })
      streamLocalPhoto(key).on('error', () => { res.end() }).pipe(res)
    } catch { send(res, 404, { error: 'not found' }) }
    return
  }

  const r = routes.find(r => r.method === req.method && r.rx.test(path))
  if (!r) { send(res, 404, { error: 'not found' }); return }

  // auth
  if (path !== '/api/health' && req.headers['x-family-token'] !== config.familyToken) {
    send(res, 401, { error: 'unauthorized' })
    return
  }

  try {
    const m = r.rx.exec(path)
    const params = {}
    r.keys.forEach((k, i) => { params[k] = m[i + 1] })
    const isMultipart = (req.headers['content-type'] || '').includes('multipart/')
    const body = (req.method === 'GET' || req.method === 'DELETE' || isMultipart) ? {} : await readJson(req)
    const result = await r.handler(req, body, params)
    send(res, 200, result ?? { ok: true })
  } catch (e) {
    console.error('API error:', req.method, path, '-', e.message)
    send(res, e.status || 500, { error: e.message || 'internal error' })
  }
}

await store.init()
startWeatherLoop()
retentionSweep().catch(() => {})
setInterval(() => retentionSweep().catch(() => {}), 24 * 3600 * 1000)

http.createServer((req, res) => { handle(req, res).catch(e => send(res, 500, { error: e.message })) })
  .listen(config.port, () => console.log(`Домовёнок backend: http://localhost:${config.port}`))
