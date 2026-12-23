// Бизнес-логика: честное распределение задач с баллами.
// Правила (согласованы с семьёй):
//  - своя комната каждого — ответственность самого, в систему не входит
//  - назначения: свободные люди с наименьшей суммой баллов за 30 дней
//  - баллы исполнителя = base_points * оценка_проверяющего / 5 (округление)
//  - проверяющий получает 1 балл за день проверки
//  - начальник условной задачи получает 50% от base_points (за организацию)
//  - исполнители условной задачи делят base_points * оценка / 5 поровну
//  - просроченные невыполненные задачи вечером становятся «пропущенными» (0 баллов)
import { store } from './store.js'

export const todayStr = (d = new Date()) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

export function addDays(dateStr, n) {
  const d = new Date(dateStr + 'T00:00:00')
  d.setDate(d.getDate() + n)
  return todayStr(d)
}

const ANCHOR = '2026-01-01' // репер для периодичности freq_days

/* ---------- баллы за период ---------- */
export function pointsByMember(days = 30) {
  const from = addDays(todayStr(), -(days - 1))
  const out = {}
  const bump = (id, pts, kind) => {
    if (!id) return
    const o = (out[id] ||= { points_total: 0, points_doer: 0, points_boss: 0, points_verifier: 0, done_count: 0, missed_count: 0, rating_sum: 0, rating_n: 0 })
    o.points_total += pts
    o['points_' + kind] = (o['points_' + kind] || 0) + pts
  }
  for (const a of store.all('assignments')) {
    if (a.date < from) continue
    if (a.role === 'verifier') { bump(a.member_id, a.points || 0, 'verifier'); continue }
    bump(a.member_id, a.points || 0, a.role === 'boss' ? 'boss' : 'doer')
    // баллы помощников по вызову в помощь — тоже учитываются в «честности»
    for (const [mid, pts] of Object.entries(a.helper_points || {})) bump(Number(mid), pts, 'doer')
    if (a.status === 'done') { bump(a.member_id, 0, 'doer'); out[a.member_id].done_count++ }
    if (a.status === 'missed') out[a.member_id].missed_count++
    if (a.rating) { out[a.member_id].rating_sum += a.rating; out[a.member_id].rating_n++ }
  }
  for (const c of store.all('conditional_tasks')) {
    if (c.status !== 'done' || c.date < from) continue
    // баллы условных задач лежат в c.points_split = {member_id: pts}
    for (const [mid, pts] of Object.entries(c.points_split || {})) {
      const o = (out[mid] ||= { points_total: 0, points_doer: 0, points_boss: 0, points_verifier: 0, done_count: 0, missed_count: 0, rating_sum: 0, rating_n: 0 })
      o.points_total += pts
      if (Number(mid) === c.boss_id) o.points_boss += pts; else o.points_doer += pts
      o.done_count++
      if (c.rating) { o.rating_sum += c.rating; o.rating_n++ }
    }
  }
  return out
}

/* ---------- занятость ---------- */
const toMin = (t) => { const [h, m] = (t || '00:00').split(':').map(Number); return h * 60 + (m || 0) }
const overlaps = (s1, e1, s2, e2) => s1 < e2 && s2 < e1

// Ключи weekly_schedule: 0 = Пн ... 6 = Вс
const dowKey = (dateStr) => (new Date(dateStr + 'T00:00:00').getDay() + 6) % 7

// Окно задачи. Для задачи человек подходит, если в окне у него достаточно
// свободного времени (>= MIN_FREE_MIN или всё окно, если оно короче) — можно
// же убраться вечером, если утром занят. Для роли проверяющего нужен строго
// свободный день (strict: ни одного пересечения).
export function freeMinutes(member, date, timeStart, timeEnd, strict = false) {
  const MIN_FREE_MIN = 180
  const ws = member.weekly_schedule || {}
  const dayBusy = Array.isArray(ws[dowKey(date)]) ? ws[dowKey(date)] : (Array.isArray(ws[String(dowKey(date))]) ? ws[String(dowKey(date))] : [])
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
  // свободные минуты внутри окна
  let free = winE - winS
  for (const [s, e] of blocks) {
    const ovS = Math.max(winS, s), ovE = Math.min(winE, e)
    if (ovS < ovE) free -= ovE - ovS
  }
  return free >= Math.min(MIN_FREE_MIN, winE - winS)
}

/* ---------- генерация плана на день ---------- */
export const HELPER_SHARE = 0.6 // доля баллов исполнителя, которую получает помощник

export function basePointsOf(a) {
  if (a.points_base) return a.points_base
  if (a.conditional_task_id) return store.get('conditional_tasks', a.conditional_task_id)?.base_points || 1
  return taskOf(a)?.base_points || 1
}

export async function markMissed() {
  const t = todayStr()
  for (const a of store.all('assignments')) {
    if (a.status === 'pending' && a.date < t) await store.update('assignments', a.id, { status: 'missed' })
  }
}

export async function generatePlan(date) {
  await markMissed()
  const existing = store.find('assignments', a => a.date === date)

  const members = store.all('members')
  if (!members.length) return existing
  const pts = pointsByMember(30)

  const tasksDue = store.find('task_types', t => t.active !== false).filter(t => {
    const diff = Math.round((new Date(date + 'T00:00:00') - new Date(ANCHOR + 'T00:00:00')) / 86400000)
    return diff % Math.max(1, t.freq_days || 1) === 0
  })

  // День «полон», когда все выпавшие задачи имеют исполнителей и есть проверяющий.
  const missingTasks = tasksDue.filter(t => !existing.some(a => a.role === 'doer' && a.task_type_id === t.id))
  const hasVerifier = existing.some(a => a.role === 'verifier')
  if (!missingTasks.length && hasVerifier) return existing

  // Проверяющий: свободный весь день (без окна), с минимумом проверок за 30 дней,
  // в первую очередь из тех, у кого в этот день ещё нет задач.
  const dayCount = {} // сколько задач уже назначено человеку в ЭТОТ день
  for (const a of existing) if (a.role === 'doer') dayCount[a.member_id] = (dayCount[a.member_id] || 0) + 1
  const verifierCount = (id) => store.find('assignments', a => a.member_id === id && a.role === 'verifier' && a.date >= addDays(date, -30)).length
  const freeAllDay = (m) => freeMinutes(m, date, '00:00', '23:59', true)
  const existingVerifier = existing.find(a => a.role === 'verifier')
  const verifier = existingVerifier
    ? members.find(m => m.id === existingVerifier.member_id) || null
    : members.filter(freeAllDay).sort((a, b) => (dayCount[a.id] ? 1 : 0) - (dayCount[b.id] ? 1 : 0) || verifierCount(a.id) - verifierCount(b.id))[0] || null

  // Если задач больше, чем людей минус проверяющий, проверяющий тоже работает:
  // лучше по одной задаче у всех, чем две у кого-то одного.
  const tight = tasksDue.length > members.length - 1
  const doerPool = (task) => members
    .filter(m => tight || m.id !== verifier?.id)
    .filter(m => !task.males_only || m.is_male)
    .filter(m => freeMinutes(m, date, task.time_start, task.time_end))

  // Честность: баллы начисляются только после выполнения, поэтому на «холодной»
  // системе все равны и задачи скапливаются у первых в списке. Учитываем также
  // вес уже назначенных, но ещё не выполненных задач (и будущих — тоже).
  const pendingLoad = {}
  for (const a of store.all('assignments')) {
    if (a.status !== 'pending' || a.role !== 'doer') continue
    const b = basePointsOf(a)
    pendingLoad[a.member_id] = (pendingLoad[a.member_id] || 0) + b
    for (const h of a.helpers || []) pendingLoad[h] = (pendingLoad[h] || 0) + b * HELPER_SHARE
  }
  const score = (id) => (pts[id]?.points_total || 0) + (pendingLoad[id] || 0)

  const made = []
  for (const task of missingTasks) {
    let pool = doerPool(task)
      .sort((a, b) => score(a.id) - score(b.id) || members.indexOf(a) - members.indexOf(b))
    // Правило «каждый делает понемногу»: не более 1 задачи на человека в день.
    // Двойное назначение — только если свободных людей меньше, чем задач.
    const fresh = pool.filter(m => !dayCount[m.id])
    if (fresh.length >= Math.max(1, task.min_people || 1)) pool = fresh
    const chosen = pool.slice(0, Math.max(1, task.min_people || 1))
    for (const m of chosen) {
      pendingLoad[m.id] = (pendingLoad[m.id] || 0) + (task.base_points || 0)
      dayCount[m.id] = (dayCount[m.id] || 0) + 1
      made.push(await store.insert('assignments', {
        date,
        task_type_id: task.id,
        conditional_task_id: null,
        member_id: m.id,
        role: 'doer',
        status: 'pending',
        photo_url: null, rating: null, rated_by: null,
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
      status: 'done', // проверка состоялась сам фактом дня; балл начисляется при выставлении оценок
      photo_url: null, rating: null, rated_by: null,
      points: 0,
      created_at: new Date().toISOString(),
    }))
  }
  return made
}

/* ---------- закрытие и оценки ---------- */
export function taskOf(a) {
  return a.task_type_id ? store.get('task_types', a.task_type_id) : null
}

export async function completeAssignment(id, photoUrl) {
  const a = store.get('assignments', id)
  if (!a) throw httpErr(404, 'Назначение не найдено')
  if (a.role === 'verifier') throw httpErr(400, 'Проверяющий задачу не выполняет')
  if (a.status === 'done') return a
  return store.update('assignments', id, { status: 'done', photo_url: photoUrl, points: basePointsOf(a) })
}

export async function rateAssignment(id, rating, ratedBy) {
  const a = store.get('assignments', id)
  if (!a) throw httpErr(404, 'Назначение не найдено')
  if (a.status !== 'done') throw httpErr(400, 'Оценивать можно только выполненное')
  const r = Math.max(1, Math.min(5, Number(rating) || 5))
  const base = basePointsOf(a)
  const pts = Math.round(base * r / 5)
  const helperPoints = {}
  for (const h of a.helpers || []) helperPoints[h] = Math.round(base * HELPER_SHARE * r / 5)
  await store.update('assignments', id, { rating: r, rated_by: ratedBy, points: pts, helper_points: helperPoints })
  // проверяющий дня получает 1 балл (один раз)
  const verifier = store.find('assignments', x => x.date === a.date && x.role === 'verifier')[0]
  if (verifier && !verifier.points) await store.update('assignments', verifier.id, { points: 1 })
  return store.get('assignments', id)
}

/* ---------- помощь и ручные назначения ---------- */
export async function createManualAssignment({ taskTypeId, customName, memberIds, date, requestedBy, pointsBase }) {
  const mIds = (memberIds || []).map(Number).filter(Boolean)
  if (!mIds.length) throw httpErr(400, 'Укажите хотя бы одного исполнителя')
  const day = /^\d{4}-\d{2}-\d{2}$/.test(date || '') ? date : todayStr()
  const task = taskTypeId ? store.get('task_types', Number(taskTypeId)) : null
  const name = task?.name || (customName || '').trim()
  if (!name) throw httpErr(400, 'Нужно название задачи')
  const base = Math.max(1, Number(pointsBase) || task?.base_points || 2)
  // Первый в списке — основной исполнитель, остальные сразу идут помощниками (все получают баллы)
  return await store.insert('assignments', {
    date: day,
    task_type_id: task?.id || null,
    custom_name: task ? null : name,
    points_base: base,
    conditional_task_id: null,
    member_id: Number(mIds[0]),
    helpers: mIds.slice(1),
    helper_points: {},
    requested_by: requestedBy ? Number(requestedBy) : null,
    manual: true,
    role: 'doer',
    status: 'pending',
    photo_url: null, rating: null, rated_by: null,
    points: 0,
    created_at: new Date().toISOString(),
  })
}

// Автоподбор помощника: свободный в окне задачи, не основной исполнитель, без задач сегодня в приоритете, с минимальным весом нагрузки
export function pickFairHelper(a) {
  const members = store.all('members')
  const pts = pointsByMember(30)
  const load = {}
  const dayCount = {}
  for (const x of store.all('assignments')) {
    if (x.status === 'pending' && x.role === 'doer') {
      const b = basePointsOf(x)
      load[x.member_id] = (load[x.member_id] || 0) + b
      for (const h of x.helpers || []) load[h] = (load[h] || 0) + b * HELPER_SHARE
    }
    if (x.date === a.date && x.role === 'doer') dayCount[x.member_id] = (dayCount[x.member_id] || 0) + 1
  }
  const taken = new Set([a.member_id, ...(a.helpers || [])])
  const candidates = members.filter(m =>
    !taken.has(m.id) &&
    m.role !== 'verifier' &&
    freeMinutes(m, a.date, taskOf(a)?.time_start || null, taskOf(a)?.time_end || null))
  const scored = candidates.map(m => ({
    m,
    todayBusy: dayCount[m.id] || 0,
    verifierToday: store.find('assignments', x => x.date === a.date && x.role === 'verifier' && x.member_id === m.id).length,
    score: (pts[m.id]?.points_total || 0) + (load[m.id] || 0),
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
