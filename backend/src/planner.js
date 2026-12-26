// Бизнес-логика: честное распределение задач с баллами (МСК).
//  - своя комната каждого — ответственность каждого самого
//  - режим задачи 'auto' — участвует в автораспределении, 'manual' — только ручное распределение
//  - занятость: точечное переопределение по дате (overrides['YYYY-MM-DD']) важнее недельного шаблона weekly_schedule
//  - баллы исполнителя = макс_баллы × (процент объёма / 100) × (оценка / 5)
//  - помощник получает 60% от баллов основного; баллы влияют на будущие назначения
//  - проверяющий получает 1 балл при первой оценке за день
//  - просроченные задачи прошлых дней становятся «пропущенными» (0 баллов)
import { store } from './store.js'

const MSK_FMT = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Moscow', year: 'numeric', month: '2-digit', day: '2-digit' })
export const todayStr = (d = new Date()) => MSK_FMT.format(d)

export function nowMinutesMSK() {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Moscow', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(new Date())
  const h = Number(parts.find(p => p.type === 'hour')?.value || 0)
  const m = Number(parts.find(p => p.type === 'minute')?.value || 0)
  return (h % 24) * 60 + m
}

export function addDays(dateStr, n) {
  const d = new Date(dateStr + 'T00:00:00Z')
  d.setUTCDate(d.getUTCDate() + Number(n || 0))
  return d.toISOString().slice(0, 10)
}

const ANCHOR = '2026-01-01' // репер для периодичности freq_days

/* ---------- баллы за период ---------- */
const emptyAgg = () => ({ points_total: 0, points_doer: 0, points_boss: 0, points_verifier: 0, done_count: 0, missed_count: 0, task_count: 0, rating_sum: 0, rating_n: 0 })
export function pointsByMember(days = 30) {
  const from = addDays(todayStr(), -(days - 1))
  const out = {}
  const bump = (id, pts, kind, cnt = 0) => {
    if (!id) return
    const o = (out[id] ||= emptyAgg())
    o.points_total += pts
    o['points_' + kind] = (o['points_' + kind] || 0) + pts
    o.task_count += cnt
  }
  for (const a of store.all('assignments')) {
    if (a.date < from || a.role === 'verifier') continue
    bump(a.member_id, a.points || 0, a.role === 'boss' ? 'boss' : 'doer', a.status === 'done' ? 1 : 0)
    for (const [mid, pts] of Object.entries(a.helper_points || {})) bump(Number(mid), pts, 'doer', 0.5)
    if (a.status === 'done') out[a.member_id].done_count++
    if (a.status === 'missed') out[a.member_id].missed_count++
    if (a.rating) { out[a.member_id].rating_sum += a.rating; out[a.member_id].rating_n++ }
  }
  for (const c of store.all('conditional_tasks')) {
    if (c.status !== 'done' || c.date < from) continue
    for (const [mid, pts] of Object.entries(c.points_split || {})) {
      const o = (out[mid] ||= emptyAgg())
      o.points_total += pts
      if (Number(mid) === Number(c.boss_id)) o.points_boss += pts; else o.points_doer += pts
      o.done_count++
      o.task_count++
      if (c.rating) { o.rating_sum += c.rating; o.rating_n++ }
    }
  }
  return out
}

/* ---------- занятость ---------- */
const toMin = (t) => { const [h, m] = (t || '00:00').split(':').map(Number); return (Number(h) || 0) * 60 + (Number(m) || 0) }
const overlaps = (s1, e1, s2, e2) => s1 < e2 && s2 < e1

// Ключи weekly_schedule: 0 = Пн ... 6 = Вс
export const dowKey = (dateStr) => (new Date(dateStr + 'T00:00:00Z').getUTCDay() + 6) % 7

// Интервалы занятости человека на конкретную дату (без разовых событий):
// если для даты задано переопределение в календаре — берём его, иначе недельный шаблон.
export function busyIntervalsOn(member, date) {
  const ov = member.overrides || {}
  if (Object.prototype.hasOwnProperty.call(ov, date) && Array.isArray(ov[date])) return ov[date]
  const ws = member.weekly_schedule || {}
  const k = dowKey(date)
  return Array.isArray(ws[k]) ? ws[k] : (Array.isArray(ws[String(k)]) ? ws[String(k)] : [])
}

export function freeMinutes(member, date, timeStart, timeEnd, minFreeMin = 180, strict = false) {
  const dayBusy = busyIntervalsOn(member, date)
  const evs = store.find('member_events', e => e.member_id === member.id && e.date === date)
  const winS = toMin(timeStart || '09:00'), winE = toMin(timeEnd || '21:00')
  const blocks = dayBusy.map(iv => [toMin(iv.start), toMin(iv.end)])
  for (const ev of evs) {
    if (!ev.start) return false // событие на весь день
    blocks.push([toMin(ev.start), toMin(ev.end || ev.start)])
  }
  if (strict) {
    for (const [s, e] of blocks) if (overlaps(winS, winE, s, e)) return false
    return true
  }
  let free = winE - winS
  for (const [s, e] of blocks) {
    const ovS = Math.max(winS, s), ovE = Math.min(winE, e)
    if (ovS < ovE) free -= ovE - ovS
  }
  return free >= Math.min(Math.max(30, minFreeMin), winE - winS)
}

export async function markMissed() {
  const t = todayStr()
  for (const a of store.all('assignments')) {
    if (a.status === 'pending' && a.date < t && a.role !== 'verifier') await store.update('assignments', a.id, { status: 'missed' })
  }
}

export const HELPER_SHARE = 0.6 // доля баллов исполнителя, которую получает помощник

export function basePointsOf(a) {
  if (a.points_base) return a.points_base
  if (a.conditional_task_id) return store.get('conditional_tasks', a.conditional_task_id)?.base_points || 1
  return taskOf(a)?.base_points || 1
}

function effectiveScore(id, pts, load) {
  return (pts[id]?.points_total || 0) + (load[id] || 0) + (pts[id]?.task_count || 0) * 2
}

export function computeLoad() {
  const load = {}
  for (const a of store.all('assignments')) {
    if (a.status !== 'pending' || a.role !== 'doer') continue
    const b = basePointsOf(a)
    load[a.member_id] = (load[a.member_id] || 0) + b
    for (const h of a.helpers || []) load[h] = (load[h] || 0) + b * HELPER_SHARE
  }
  return load
}

// Задача прошла своё окно сегодня? (МСК)
function windowPassedToday(task) {
  if (!task.time_end) return false
  return toMin(task.time_end) <= nowMinutesMSK()
}

export function tasksDueOn(date, includeOverdueWindow = false) {
  const isToday = date === todayStr()
  return store.find('task_types', t => t.active !== false && t.mode !== 'manual').filter(t => {
    const diff = Math.round((Date.parse(date + 'T00:00:00Z') - Date.parse(ANCHOR + 'T00:00:00Z')) / 86400000)
    if (diff % Math.max(1, t.freq_days || 1) !== 0) return false
    // Утренняя задача не должна вписываться вечером задним числом
    if (isToday && !includeOverdueWindow && windowPassedToday(t)) return false
    return true
  })
}

export async function generatePlan(date) {
  await markMissed()
  const existing = store.find('assignments', a => a.date === date)

  const members = store.all('members')
  if (!members.length) return existing
  const pts = pointsByMember(30)

  const tasksDue = tasksDueOn(date)
  const missingTasks = tasksDue.filter(t => !existing.some(a => a.role === 'doer' && a.task_type_id === t.id))
  const hasVerifier = existing.some(a => a.role === 'verifier')
  if (!missingTasks.length && hasVerifier) return existing

  const dayCount = {}
  for (const a of existing) if (a.role === 'doer') dayCount[a.member_id] = (dayCount[a.member_id] || 0) + 1
  const verifierCount = (id) => store.find('assignments', a => a.member_id === id && a.role === 'verifier' && a.date >= addDays(date, -30)).length
  const freeAllDay = (m) => freeMinutes(m, date, '00:00', '23:59', 0, true)
  const existingVerifier = existing.find(a => a.role === 'verifier')
  const verifier = existingVerifier
    ? members.find(m => m.id === existingVerifier.member_id) || null
    : members.filter(freeAllDay).sort((a, b) => (dayCount[a.id] ? 1 : 0) - (dayCount[b.id] ? 1 : 0) || verifierCount(a.id) - verifierCount(b.id))[0] || null

  const tight = tasksDue.length > members.length - 1
  const doerPool = (task) => members
    .filter(m => tight || m.id !== verifier?.id)
    .filter(m => !task.males_only || m.is_male)
    .filter(m => freeMinutes(m, date, task.time_start, task.time_end, task.max_minutes || 120))

  const load = computeLoad()
  const score = (id) => effectiveScore(id, pts, load)

  const made = []
  for (const task of missingTasks) {
    let pool = doerPool(task)
      .sort((a, b) => score(a.id) - score(b.id) || members.indexOf(a) - members.indexOf(b))
    const fresh = pool.filter(m => !dayCount[m.id])
    if (fresh.length >= Math.max(1, task.min_people || 1)) pool = fresh
    const chosen = pool.slice(0, Math.max(1, task.min_people || 1))
    for (const m of chosen) {
      load[m.id] = (load[m.id] || 0) + (task.base_points || 0)
      dayCount[m.id] = (dayCount[m.id] || 0) + 1
      made.push(await store.insert('assignments', {
        date,
        task_type_id: task.id,
        conditional_task_id: null,
        member_id: m.id,
        helpers: [],
        helper_points: {},
        manual: false,
        role: 'doer',
        status: 'pending',
        photo_url: null, rating: null, rated_by: null,
        effort_percent: 100,
        points: 0,
        created_at: new Date().toISOString(),
      }))
    }
  }
  if (verifier && !existingVerifier) {
    made.push(await store.insert('assignments', {
      date,
      task_type_id: null,
      conditional_task_id: null,
      member_id: verifier.id,
      role: 'verifier',
      status: 'done',
      photo_url: null, rating: null, rated_by: null,
      points: 0,
      created_at: new Date().toISOString(),
    }))
  }
  return store.find('assignments', a => a.date === date)
}

// Пересборка уже сгенерированных будущих дней (завтра и далее в пределах горизонта),
// чтобы они учитывали новые баллы/частоты/режим/занятость. Ручные задачи не трогаются.
export async function refreshFuturePlans(horizonDays = 30) {
  const t = todayStr()
  const maxDate = addDays(t, horizonDays)
  const dates = Array.from(new Set(store.all('assignments').map(a => a.date)))
    .filter(d => d > t && d <= maxDate).sort()
  for (const d of dates) {
    for (const a of store.find('assignments', x => x.date === d && !x.manual)) {
      // Невыполненные авто-назначения и проверяющего пересчитываем заново
      await store.remove('assignments', a.id)
    }
    await generatePlan(d)
  }
  return dates
}

/* ---------- закрытие и оценки ---------- */
export function taskOf(a) {
  return a.task_type_id ? store.get('task_types', a.task_type_id) : null
}

// Режим баллов задачи: 'fixed' (типичная — ровно одно число баллов) или 'time' (по введённым минутам)
export function pointsModeOf(a) {
  if (a.points_mode) return a.points_mode
  const t = taskOf(a)
  if (t?.points_mode) return t.points_mode
  // старые задачи без max_minutes — типичные (сохраняют фиксированные баллы)
  return (t && t.max_minutes) ? 'time' : 'fixed'
}

export function maxMinutesOf(a) {
  return Number(a.max_minutes) || Number(taskOf(a)?.max_minutes) || Number(a.points_base) || 60
}

// Процент времени от максимума и итоговые баллы с математическим округлением
export function calcPoints(a, minutes, rating) {
  const base = basePointsOf(a)
  if (pointsModeOf(a) === 'fixed') return { points: base, percent: 100 }
  const maxMin = Math.max(1, maxMinutesOf(a))
  const mins = Math.max(1, Number(minutes) || maxMin)
  const ratio = Math.min(1, mins / maxMin)
  const percent = Math.round(ratio * 100)
  const r = rating ? Math.max(1, Math.min(5, Number(rating))) : 5
  const pts = Math.round(base * ratio * (r / 5))
  return { points: pts, percent }
}

export async function completeAssignment(id, photoUrl, minutes) {
  const a = store.get('assignments', id)
  if (!a) throw httpErr(404, 'Назначение не найдено')
  if (a.role === 'verifier') throw httpErr(400, 'Проверяющий задачу не выполняет')
  if (a.status === 'done') return a
  const mins = minutes && Number(minutes) > 0 ? Number(minutes) : maxMinutesOf(a)
  const { points, percent } = calcPoints(a, mins, a.rating)
  const patch = { status: 'done', photo_url: photoUrl, minutes: mins, time_percent: percent, points }
  if (pointsModeOf(a) === 'fixed') patch.points = basePointsOf(a)
  return store.update('assignments', id, patch)
}

export async function rateAssignment(id, rating, ratedBy, minutes) {
  const a = store.get('assignments', id)
  if (!a) throw httpErr(404, 'Назначение не найдено')
  if (a.status !== 'done') throw httpErr(400, 'Оценивать можно только выполненное')
  const r = Math.max(1, Math.min(5, Number(rating) || 5))
  const mins = minutes && Number(minutes) > 0 ? Number(minutes) : (a.minutes || maxMinutesOf(a))
  const { points, percent } = calcPoints(a, mins, r)
  const pts = pointsModeOf(a) === 'fixed' ? basePointsOf(a) : points
  const helperPoints = {}
  for (const h of a.helpers || []) helperPoints[h] = Math.round(pts * HELPER_SHARE)
  const updated = await store.update('assignments', id, { rating: r, rated_by: ratedBy, minutes: mins, time_percent: percent, points: pts, helper_points: helperPoints })
  const verifier = store.find('assignments', x => x.date === a.date && x.role === 'verifier')[0]
  if (verifier && !verifier.points) await store.update('assignments', verifier.id, { points: 1 })
  await refreshFuturePlans(30)
  return updated
}

// Отметить задачу выполненной задним числом (или по ошибочно ушедшей в «пропущено») без обязательного фото
export async function markDoneRetro(id, { minutes, rating = 5, ratedBy = null }) {
  const a = store.get('assignments', id)
  if (!a) throw httpErr(404, 'Назначение не найдено')
  if (a.role === 'verifier') throw httpErr(400, 'Проверяющий не закрывает задачи')
  const r = Math.max(1, Math.min(5, Number(rating) || 5))
  const mins = minutes && Number(minutes) > 0 ? Number(minutes) : maxMinutesOf(a)
  const { points, percent } = calcPoints(a, mins, r)
  const pts = pointsModeOf(a) === 'fixed' ? basePointsOf(a) : points
  const helperPoints = {}
  for (const h of a.helpers || []) helperPoints[h] = Math.round(pts * HELPER_SHARE)
  const updated = await store.update('assignments', id, {
    status: 'done', minutes: mins, time_percent: percent, rating: r, rated_by: ratedBy,
    points: pts, helper_points: helperPoints, closed_late: true,
    completed_at: a.date + 'T23:59:00+03:00',
  })
  const verifier = store.find('assignments', x => x.date === a.date && x.role === 'verifier')[0]
  if (verifier && !verifier.points) await store.update('assignments', verifier.id, { points: 1 })
  await refreshFuturePlans(30)
  return updated
}

// Забрать задачу у другого человека себе одним кликом
export async function takeAssignment(id, memberId) {
  const a = store.get('assignments', id)
  if (!a) throw httpErr(404, 'Задача не найдена')
  if (a.role === 'verifier') throw httpErr(400, 'Роль проверяющего не забирают')
  if (a.status !== 'pending') throw httpErr(400, 'Задача уже закрыта — забрать нельзя')
  if (Number(memberId) === Number(a.member_id)) throw httpErr(400, 'Эта задача уже у тебя')
  const prev = store.get('members', a.member_id)
  await store.update('assignments', id, { member_id: Number(memberId), taken_from_name: prev?.name || null })
  await refreshFuturePlans(30)
  return store.get('assignments', id)
}

/* ---------- ручные назначения и помощь ---------- */
export async function createManualAssignment({ taskTypeId, customName, memberIds, date, requestedBy, pointsBase, pointsMode, maxMinutes }) {
  const mIds = (memberIds || []).map(Number).filter(Boolean)
  if (!mIds.length) throw httpErr(400, 'Укажите хотя бы одного исполнителя')
  const day = /^\d{4}-\d{2}-\d{2}$/.test(date || '') ? date : todayStr()
  const task = taskTypeId ? store.get('task_types', Number(taskTypeId)) : null
  const name = task?.name || (customName || '').trim()
  if (!name) throw httpErr(400, 'Нужно название задачи')
  const base = Math.max(1, Number(pointsBase) || task?.base_points || 2)
  return await store.insert('assignments', {
    date: day,
    task_type_id: task?.id || null,
    custom_name: task ? null : name,
    points_base: base,
    points_mode: pointsMode || task?.points_mode || 'fixed',
    max_minutes: Math.max(5, Number(maxMinutes) || Number(task?.max_minutes) || 60),
    conditional_task_id: null,
    member_id: Number(mIds[0]),
    helpers: mIds.slice(1),
    helper_points: {},
    requested_by: requestedBy ? Number(requestedBy) : null,
    manual: true,
    role: 'doer',
    status: 'pending',
    photo_url: null, rating: null, rated_by: null,
    effort_percent: 100,
    points: 0,
    created_at: new Date().toISOString(),
  })
}

// Ручное распределение задачи на выбранные дни: { 'YYYY-MM-DD': [memberIds] }
export async function setTaskDays(taskId, daysMap) {
  const task = store.get('task_types', Number(taskId))
  if (!task) throw httpErr(404, 'Задача не найдена')
  const today = todayStr()
  let changed = 0
  for (const [d, ids] of Object.entries(daysMap || {})) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || d < today) continue // прошлое не трогаем
    const mIds = (Array.isArray(ids) ? ids : []).map(Number).filter(Boolean)
    for (const a of store.find('assignments', x => x.date === d && x.task_type_id === task.id && x.status === 'pending')) {
      await store.remove('assignments', a.id)
    }
    for (const mid of mIds) {
      await createManualAssignment({ taskTypeId: task.id, memberIds: [mid], date: d, requestedBy: null })
      changed++
    }
  }
  return { ok: true, created: changed }
}

export function pickFairHelper(a) {
  const members = store.all('members')
  const pts = pointsByMember(30)
  const load = computeLoad()
  const dayCount = {}
  for (const x of store.all('assignments')) {
    if (x.date === a.date && x.role === 'doer') dayCount[x.member_id] = (dayCount[x.member_id] || 0) + 1
  }
  const taken = new Set([a.member_id, ...(a.helpers || [])])
  const candidates = members.filter(m =>
    !taken.has(m.id) &&
    freeMinutes(m, a.date, taskOf(a)?.time_start || null, taskOf(a)?.time_end || null, taskOf(a)?.max_minutes || 60))
  const scored = candidates.map(m => ({
    m,
    todayBusy: dayCount[m.id] || 0,
    score: effectiveScore(m.id, pts, load),
    verifierToday: store.find('assignments', x => x.date === a.date && x.role === 'verifier' && x.member_id === m.id).length,
  }))
  scored.sort((x, y) => x.todayBusy - y.todayBusy || x.score - y.score || x.verifierToday - y.verifierToday)
  return scored[0]?.m || null
}

export async function addHelper(id, { mode = 'choose', memberId = null }) {
  const a = store.get('assignments', id)
  if (!a) throw httpErr(404, 'Задача не найдена')
  if (a.status !== 'pending') throw httpErr(400, 'Задача уже завершена — помощь не нужна')
  let mid
  if (mode === 'auto') {
    const m = pickFairHelper(a)
    if (!m) throw httpErr(400, 'Нет свободных людей, которых можно позвать')
    mid = m.id
  } else {
    mid = Number(memberId)
    if (!mid || !store.get('members', mid)) throw httpErr(400, 'Выберите человека')
    if (mid === a.member_id) throw httpErr(400, 'Этот человек уже основной исполнитель')
  }
  const helpers = Array.from(new Set([...(a.helpers || []), mid]))
  await store.update('assignments', id, { helpers })
  return store.get('assignments', id)
}

export async function removeHelper(id, memberId) {
  const a = store.get('assignments', id)
  if (!a) throw httpErr(404, 'Задача не найдена')
  const helpers = (a.helpers || []).filter(x => x !== Number(memberId))
  await store.update('assignments', id, { helpers })
  return store.get('assignments', id)
}

export function httpErr(code, msg) { const e = new Error(msg); e.status = code; return e }

/* ---------- сериализация ---------- */
export function joinAssignment(a) {
  const m = store.get('members', a.member_id)
  const t = taskOf(a)
  const c = a.conditional_task_id ? store.get('conditional_tasks', a.conditional_task_id) : null
  const helpers = (a.helpers || []).map(hid => {
    const hm = store.get('members', hid)
    return hm ? { id: hm.id, name: hm.name, color: hm.color } : { id: hid, name: '#' + hid, color: '#999' }
  })
  const reqBy = a.requested_by ? store.get('members', a.requested_by) : null
  return {
    ...a,
    base_points: basePointsOf(a),
    points_mode: pointsModeOf(a),
    task_max_minutes: maxMinutesOf(a),
    member: m ? { id: m.id, name: m.name, color: m.color } : null,
    helpers_info: helpers,
    requested_by_name: reqBy?.name || null,
    task_name: a.custom_name || t?.name || c?.name || 'задача',
    task_time_start: t?.time_start || null,
    task_time_end: t?.time_end || null,
  }
}

export function joinConditional(c) {
  const helpers = store.find('conditional_helpers', h => h.task_id === c.id)
    .map(h => ({ ...h, name: store.get('members', h.member_id)?.name || '?' }))
  const boss = c.boss_id ? store.get('members', c.boss_id) : null
  return { ...c, helpers, boss: boss ? { id: boss.id, name: boss.name } : null }
}
