import React, { useState, useEffect, useCallback, useRef } from 'react'
import { api, setToken, hasToken, logout, me, setMe } from './api.js'

const absUrl = (u) => u && u.startsWith('/') ? api.base + u : u
const MONTHS = ['Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь', 'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь']
const MONTHS_GEN = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря']
const DOW = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс']
const DOW_FULL = ['Понедельник', 'Вторник', 'Среда', 'Четверг', 'Пятница', 'Суббота', 'Воскресенье']

// Все даты — строго в UTC-арифметике строк 'YYYY-MM-DD', чтобы месяцы и переходы года не съезжали.
const todayStr = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Moscow', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
const parseUTC = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)) }
const fmtUTC = (d) => d.toISOString().slice(0, 10)
const addDays = (s, n) => { const d = parseUTC(s); d.setUTCDate(d.getUTCDate() + n); return fmtUTC(d) }
const dowKey = (s) => (parseUTC(s).getUTCDay() + 6) % 7 // 0=Пн..6=Вс
const fmtDM = (s) => { const [y, m, d] = s.split('-').map(Number); return `${d} ${MONTHS_GEN[m - 1]}` }
const monthLabel = (ym) => { const [y, m] = ym.split('-').map(Number); return `${MONTHS[m - 1]} ${y}` }
const addMonths = (ym, n) => { const [y, m] = ym.split('-').map(Number); const d = new Date(Date.UTC(y, m - 1 + n, 1)); return fmtUTC(d).slice(0, 7) }
// 42 ячейки календарной сетки месяца 'YYYY-MM' (пн–вс)
function monthCells(ym) {
  const [y, m] = ym.split('-').map(Number)
  const first = fmtUTC(new Date(Date.UTC(y, m - 1, 1)))
  const start = addDays(first, -dowKey(first))
  return Array.from({ length: 42 }, (_, i) => addDays(start, i))
}

function useAsync(fn, deps) {
  const [data, setData] = useState(null); const [err, setErr] = useState(''); const [reload, setReload] = useState(0)
  useEffect(() => { let on = true; setErr(''); fn().then(d => on && setData(d)).catch(e => on && setErr(e.message)); return () => { on = false } }, [...deps, reload])
  return { data, err, refresh: () => setReload(r => r + 1) }
}

function Photo({ url }) {
  const [big, setBig] = useState(false)
  if (!url) return null
  const src = absUrl(url)
  return <>{big && <div className="photo-modal" onClick={() => setBig(false)}><img src={src} /></div>}
    <img className="photo" src={src} onClick={() => setBig(true)} alt="фото" /></>
}

/* ---------- LOGIN ---------- */
function Login({ onOk }) {
  const [step, setStep] = useState(1); const [tok, setTok] = useState(''); const [members, setMembers] = useState([]); const [err, setErr] = useState('')
  const tryToken = async () => {
    setErr('')
    try { setToken(tok.trim()); const ms = await api.get('/api/members'); setMembers(ms); setStep(2) }
    catch (e) { setErr('Не подходит: ' + e.message) }
  }
  return <div className="lock-wrap"><div className="lock-card">
    <h2>🏠 Домовёнок</h2>
    {step === 1 ? <>
      <p className="muted">Введите семейный пароль (токен).</p>
      <input type="password" value={tok} onChange={e => setTok(e.target.value)} placeholder="Семейный пароль" onKeyDown={e => e.key === 'Enter' && tryToken()} />
      <button className="btn" onClick={tryToken}>Войти</button>
    </> : <>
      <p className="muted">Кто вы?</p>
      {members.map(m => <button key={m.id} className="btn ghost" style={{ marginTop: 6 }} onClick={() => { setMe(m); onOk() }}>{m.name}</button>)}
    </>}
    <div className="err">{err}</div>
  </div></div>
}

/* ---------- TASK ROW ---------- */
function AssignmentRow({ a, iAm, members, canRate, onRefresh, dateStr }) {
  const [busy, setBusy] = useState(false); const [rating, setRating] = useState(5)
  const [mins, setMins] = useState(a.minutes || a.task_max_minutes || 30)
  const [pickOpen, setPickOpen] = useState(false)
  useEffect(() => { setMins(a.minutes || a.task_max_minutes || 30) }, [a.id, a.minutes, a.task_max_minutes])

  const doComplete = async (file) => {
    if (!file) return; setBusy(true)
    try {
      const fd = new FormData()
      if (a.points_mode === 'time' && mins) fd.append('minutes', String(mins))
      fd.append('photo', file)
      await api.upload(`/api/assignments/${a.id}/complete`, fd); onRefresh()
    } catch (e) { alert(e.message) } finally { setBusy(false) }
  }
  const doRate = async () => {
    try { await api.post(`/api/assignments/${a.id}/rate`, { rating: +rating, rated_by: iAm.id, minutes: a.points_mode === 'time' && mins ? +mins : undefined }); onRefresh() } catch (e) { alert(e.message) }
  }
  const askHelp = async (mode, memberId) => {
    try { await api.post(`/api/assignments/${a.id}/help`, { mode, member_id: memberId }); setPickOpen(false); onRefresh() } catch (e) { alert(e.message) }
  }
  const take = async () => {
    if (!confirm(`Забрать задачу «${a.task_name}» у ${a.member?.name} себе?\nБаллы будут тебе, а будущие дни пересчитаются по нагрузке.`)) return
    try { await api.post(`/api/assignments/${a.id}/take`, { member_id: iAm.id }); onRefresh() } catch (e) { alert(e.message) }
  }
  const dropHelper = async (mid) => {
    try { await api.del(`/api/assignments/${a.id}/helpers/${mid}`); onRefresh() } catch (e) { alert(e.message) }
  }
  const delTask = async () => {
    if (!confirm('Удалить эту задачу из плана?')) return
    try { await api.del(`/api/assignments/${a.id}`); onRefresh() } catch (e) { alert(e.message) }
  }
  const st = a.status
  const isMain = iAm?.id === a.member?.id
  const isHelper = (a.helpers || []).includes(iAm?.id)
  const helpChoices = (members || []).filter(m => m.id !== a.member?.id && !(a.helpers || []).includes(m.id))
  const isTime = a.points_mode === 'time'
  const maxM = a.task_max_minutes || 60
  const useM = mins && +mins > 0 ? +mins : maxM
  const ratio = isTime ? Math.min(1, useM / maxM) : 1
  const pct = Math.round(ratio * 100)
  const estBeforeRating = Math.round(a.base_points * ratio)

  return <div className={`row ${st === 'done' ? 'done' : ''}`}>
    <span className="who" style={{ color: a.member?.color }}>{a.member?.name}</span>
    <div className="task">
      <div>{a.task_name} {a.task_time_start ? <span className="muted">🕐 {a.task_time_start}–{a.task_time_end}</span> : null}
        {a.taken_from_name && <span className="muted" style={{ fontSize: 11 }}> (забрано у {a.taken_from_name})</span>}
      </div>
      <div className="muted" style={{ fontSize: 11.5, marginTop: 2 }}>
        {isTime
          ? <span>⏱ до {maxM} мин → баллы по % времени</span>
          : <span>🏷 типичная · фикс. {a.base_points} б.</span>}
        {a.manual && <span> · ручн.</span>}
        {a.helpers_info?.length > 0 && <span> · 🤝 {a.helpers_info.map(h =>
          <span key={h.id} style={{ marginRight: 6, color: h.color, fontWeight: 700 }}>{h.name}
            {st === 'pending' && (isMain || isHelper) && <button className="btn small ghost" style={{ padding: '0 4px', fontSize: 10 }} title="Убрать помощника" onClick={() => dropHelper(h.id)}>✕</button>}
          </span>)}</span>}
      </div>
    </div>
    <span className="badge pts">{isTime ? `макс ${a.base_points} б.` : `${a.base_points} б.`}</span>
    {st === 'done' && <>
      <span className="badge ok">✓ {a.points != null ? `+${a.points} б.` : ''}{a.rating ? ` · оц. ${a.rating}` : ''}{isTime && a.minutes ? ` · ${a.minutes} мин (${a.time_percent ?? pct}%)` : ''}{a.closed_late ? ' · поздн.' : ''}</span>
      <Photo url={a.photo_url} />
      {canRate && a.rating == null && a.role !== 'verifier' && <span style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
        {isTime && <input type="number" min="1" value={mins} onChange={e => setMins(e.target.value)} title="Сколько минут заняла задача" style={{ width: 66 }} />}
        <select value={rating} onChange={e => setRating(+e.target.value)}>{[5, 4, 3, 2, 1].map(r => <option key={r} value={r}>{r} — {['','плохо','так себе','нормально','хорошо','отлично'][r]}</option>)}</select>
        <button className="btn small green" onClick={doRate}>Оценить</button>
      </span>}
    </>}
    {st === 'pending' && (isMain || isHelper) && <>
      {isMain && isTime && <span style={{ display: 'inline-flex', flexDirection: 'column', gap: 1 }}>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          <input type="number" min="1" max="600" value={mins} onChange={e => setMins(e.target.value)} title="Введи число минут, за сколько сделал задачу" placeholder="мин" style={{ width: 68 }} />
          <span className="muted" style={{ fontSize: 11 }}>мин</span>
        </span>
        <span className="muted" style={{ fontSize: 10.5 }}>это {pct}% → ~{estBeforeRating} б. до оц.</span>
      </span>}
      {isMain && <label className="btn small upload-btn">{busy ? 'Загрузка…' : '📷 Сделано + фото'}
        <input type="file" accept="image/*" capture="environment" onChange={e => doComplete(e.target.files[0])} />
      </label>}
      <button className="btn small ghost" onClick={() => setPickOpen(o => !o)}>🙋 Помощь: выбрать</button>
      <button className="btn small green" title="Система выберет свободного человека с минимальной нагрузкой" onClick={() => askHelp('auto')}>⚖️ Помощь: авто</button>
      {isMain && a.manual && <button className="btn small ghost" title="Удалить ручную задачу" onClick={delTask}>✕</button>}
    </>}
    {st === 'pending' && !isMain && <>
      <button className="btn small" onClick={take}>🤲 Забрать</button>
      <button className="btn small ghost" onClick={() => askHelp('choose', iAm?.id)}>🙋 В помощь</button>
    </>}
    {pickOpen && st === 'pending' && <div style={{ width: '100%', display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', background: '#faf8f2', padding: 6, borderRadius: 8 }}>
      <span className="muted" style={{ fontSize: 12 }}>Кого позвать в помощь (получит 60% баллов):</span>
      {helpChoices.length ? helpChoices.map(m => <button key={m.id} className="btn small ghost" style={{ borderLeft: `4px solid ${m.color}` }} onClick={() => askHelp('choose', m.id)}>{m.name}</button>) : <span className="muted">некого звать</span>}
      <button className="btn small ghost" onClick={() => setPickOpen(false)}>отмена</button>
    </div>}
    {st === 'pending' && isHelper && !isMain && <span className="muted" style={{ fontSize: 11 }}>фото присылает основной</span>}
    {st === 'missed' && <span className="badge bad">✗ пропущено</span>}
  </div>
}

/* ---------- MANUAL SINGLE ASSIGN ---------- */
function ManualAssign({ iAm, members, onCreated, initialDate }) {
  const tasks = useAsync(() => api.get('/api/tasks').catch(() => []), [])
  const [mode, setMode] = useState('onlyme')
  const [selTask, setSelTask] = useState('')
  const [customName, setCustomName] = useState(''); const [pts, setPts] = useState(3)
  const [picked, setPicked] = useState(() => [iAm.id])
  const [date, setDate] = useState(initialDate || todayStr())
  const toggle = (id) => setPicked(p => p.includes(id) ? p.filter(x => x !== id) : [...p, id])
  const submit = async () => {
    const taskId = selTask === 'custom' ? null : (selTask || (tasks.data || []).find(t => t.active)?.id)
    const body = { task_type_id: taskId || null, name: taskId ? undefined : customName.trim(), base_points: taskId ? undefined : +pts, member_ids: mode === 'onlyme' ? [iAm.id] : picked, date, requested_by: iAm.id }
    if (!body.task_type_id && !body.name) return alert('Напиши название задачи или выбери из списка')
    if (!body.member_ids.length) return alert('Выбери хотя бы одного исполнителя')
    try { await api.post('/api/assignments', body); setCustomName(''); onCreated() } catch (e) { alert(e.message) }
  }
  return <div className="card">
    <h2>✋ Назначить задачу вручную</h2>
    <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center', marginBottom: 8 }}>
      <select value={selTask} onChange={e => setSelTask(e.target.value)}>
        {(tasks.data || []).map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
        <option value="custom">✏️ Своя задача…</option>
      </select>
      {selTask === 'custom' && <>
        <input placeholder="Название задачи" value={customName} onChange={e => setCustomName(e.target.value)} style={{ flex: 1, minWidth: 160 }} />
        <label className="muted">макс. баллы <input type="number" min="1" value={pts} onChange={e => setPts(e.target.value)} /></label>
      </>}
      <input type="date" value={date} onChange={e => setDate(e.target.value)} />
    </div>
    <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', alignItems: 'center' }}>
      <label className="muted" style={{ cursor: 'pointer' }}><input type="radio" name="massign" checked={mode === 'onlyme'} onChange={() => setMode('onlyme')} /> чисто себя, одного ({iAm?.name})</label>
      <label className="muted" style={{ cursor: 'pointer' }}><input type="radio" name="massign" checked={mode === 'choose'} onChange={() => setMode('choose')} /> выбрать исполнителей:</label>
      {mode === 'choose' && members.map(m => <label key={m.id} style={{ cursor: 'pointer', fontSize: 14 }}>
        <input type="checkbox" checked={picked.includes(m.id)} onChange={() => toggle(m.id)} /> <span style={{ color: m.color, fontWeight: 700 }}>{m.name}</span>
      </label>)}
      <button className="btn" onClick={submit}>Назначить</button>
    </div>
  </div>
}

/* ---------- CONDITIONAL (условные задачи со снегом и др.) ---------- */
function ConditionalBlock({ list, iAm, members, onRefresh }) {
  const [name, setName] = useState(''); const [pts, setPts] = useState(5); const [mins, setMins] = useState(60)
  const [joinMe, setJoinMe] = useState(false); const [bossMode, setBossMode] = useState('none'); const [closeRatings, setCloseRatings] = useState({})
  const [localParts, setLocalParts] = useState({}) // мгновенные локальные списки участников — чтобы «Закрыть» видела последний клик

  const create = async () => {
    if (!name.trim()) return
    try {
      await api.post('/api/conditional', {
        name: name.trim(), base_points: +pts, max_minutes: +mins,
        helpers_needed: 6,
        boss_id: bossMode === 'me' ? iAm.id : null,
        member_ids: joinMe ? [iAm.id] : [],
        date: todayStr(),
      })
      setName(''); setJoinMe(false); setBossMode('none'); onRefresh()
    } catch (e) { alert(e.message) }
  }
  const toggleParticipant = (c, m) => {
    const cur = localParts[c.id] ?? (c.helpers || []).map(h => h.member_id)
    const next = cur.includes(m.id) ? cur.filter(x => x !== m.id) : [...cur, m.id]
    setLocalParts(lp => ({ ...lp, [c.id]: next }))
    api.post(`/api/conditional/${c.id}/participants`, { member_ids: next, boss_id: c.boss_id }).then(onRefresh).catch(e => { alert(e.message); setLocalParts(lp => { const n = { ...lp }; delete n[c.id]; return n }) })
  }
  const setBoss = async (c, bossId) => {
    try { await api.post(`/api/conditional/${c.id}/participants`, { member_ids: (localParts[c.id] ?? (c.helpers || []).map(h => h.member_id)), boss_id: bossId || null }); onRefresh() } catch (e) { alert(e.message) }
  }
  const close = async (c) => {
    const rating = closeRatings[c.id] || 5
    const mIds = localParts[c.id] ?? (c.helpers || []).map(h => h.member_id)
    if (!c.boss_id && !mIds.length) return alert('Сначала отметьте в списке участников, кто реально выполнял задачу (например, Папу)')
    try { await api.post(`/api/conditional/${c.id}/close`, { rating: +rating, rated_by: iAm.id, member_ids: mIds }); setLocalParts(lp => { const n = { ...lp }; delete n[c.id]; return n }); onRefresh() } catch (e) { alert(e.message) }
  }
  const del = async (c) => { if (confirm('Удалить заявку?')) { try { await api.del(`/api/conditional/${c.id}`); onRefresh() } catch (e) { alert(e.message) } } }
  const falseAlarm = async (c) => { try { await api.post(`/api/conditional/${c.id}/false-alarm`, { member_id: iAm.id }); onRefresh() } catch (e) { alert(e.message) } }

  return <div className="card">
    <h2>⚡ Условные задачи (заявки)</h2>
    <div className="notice">Баллы получают ТОЛЬКО отмеченные участники (или начальник, если работал один). Чтобы закрыть снег после уборки Папой — отметьте в списке участников <b>Папу</b> (снимите галочку с себя, если не помогали) и нажмите «Закрыть». Автоматически никто не записывается.</div>
    {list.filter(c => c.status === 'open').map(c => {
      const effHelpers = localParts[c.id] ?? (c.helpers || []).map(h => h.member_id)
      const partIds = new Set([...(c.boss_id ? [c.boss_id] : []), ...effHelpers])
      return <div className="row" key={c.id} style={{ alignItems: 'flex-start' }}>
        <div style={{ flex: 1, minWidth: 240 }}>
          <div><b>{c.name}</b> {c.source === 'weather' && <span className="badge">❄️ авто по погоде</span>} <span className="badge pts">макс {c.base_points} б.</span></div>
          <div className="muted" style={{ marginTop: 4 }}>Участники (кто реально делает — клик добавляет/убирает):</div>
          <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap', marginTop: 4 }}>
            {members.map(m => {
              const on = partIds.has(m.id)
              return <button key={m.id} className={on ? 'chip on' : 'chip'} style={on ? { background: m.color, borderColor: m.color } : { borderColor: m.color }} onClick={() => toggleParticipant(c, m)}>
                {on ? '✓ ' : '+ '}{m.name}{c.boss_id === m.id ? ' 👑' : ''}
              </button>
            })}
          </div>
          <div className="muted" style={{ marginTop: 6 }}>Начальник (50% за организацию): <select value={c.boss_id || ''} onChange={e => setBoss(c, e.target.value || null)} style={{ padding: '3px 6px', fontSize: 12 }}>
            <option value="">— без начальника —</option>
            {members.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
          </select></div>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, alignItems: 'flex-end' }}>
          <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
            <select value={closeRatings[c.id] || 5} onChange={e => setCloseRatings(r => ({ ...r, [c.id]: +e.target.value }))} style={{ padding: '5px 8px' }}>
              {[5, 4, 3, 2, 1].map(r => <option key={r} value={r}>оценка {r}</option>)}
            </select>
            <button className="btn small green" onClick={() => close(c)}>Закрыть</button>
          </div>
          <div style={{ display: 'flex', gap: 4 }}>
            {c.source === 'weather' && <button className="btn small ghost" onClick={() => falseAlarm(c)}>🌤 Прогноз соврал</button>}
            <button className="btn small ghost" onClick={() => del(c)}>✕</button>
          </div>
        </div>
      </div>
    })}
    <div className="row" style={{ background: '#faf8f2', marginTop: 10 }}>
      <input placeholder="Новая заявка: повесить гирлянды, огород…" value={name} onChange={e => setName(e.target.value)} style={{ flex: 1, minWidth: 200 }} />
      <label className="muted">макс. баллы <input type="number" min="1" value={pts} onChange={e => setPts(e.target.value)} /></label>
      <label className="muted">до <input type="number" min="5" value={mins} onChange={e => setMins(e.target.value)} /> мин</label>
      <label className="muted" style={{ cursor: 'pointer' }}><input type="checkbox" checked={joinMe} onChange={e => setJoinMe(e.target.checked)} /> я участвую</label>
      <label className="muted" style={{ cursor: 'pointer' }}><input type="checkbox" checked={bossMode === 'me'} onChange={e => setBossMode(e.target.checked ? 'me' : 'none')} /> я начальник</label>
      <button className="btn" onClick={create}>Создать</button>
    </div>
  </div>
}

function WeatherCard() {
  const { data } = useAsync(() => api.get('/api/weather/status').catch(() => null), [])
  if (!data) return null
  return <div className="card" style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
    <span style={{ fontSize: 26 }}>{data.snow_expected_24h ? '❄️' : '🌤'}</span>
    <div style={{ flex: 1, minWidth: 200 }}>
      <b>Прогноз погоды, Верхнее Валуево</b>
      <div className="muted">Снег в ближайшие 24 ч: <b>{data.snow_expected_24h ? `да, до ${data.max_snowfall_mm} мм` : 'нет'}</b>
        {data.checked_at && <> · проверено {new Date(data.checked_at).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow' })}</>}
        {data.next_check_at && <> · следующая проверка {new Date(data.next_check_at).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow' })}</>}</div>
    </div>
    {data.snow_expected_24h && <span className="badge">при снеге заявка создастся автоматически</span>}
  </div>
}

function DayTasksPanel({ date, iAm, members, onRefresh, compact }) {
  const plan = useAsync(() => api.get('/api/plan?date=' + date), [date])
  const cond = useAsync(() => api.get('/api/conditional'), [plan.data])
  if (plan.err) return <div className="err">{plan.err}</div>
  if (!plan.data) return <div className="muted">Загружаю день…</div>
  const verifier = plan.data.assignments?.find(a => a.role === 'verifier')
  const canRate = date === todayStr() && verifier && verifier.member?.id === iAm.id
  const dayCond = (cond.data || []).filter(c => c.date === date && c.status !== 'cancelled')
  return <div style={{ marginTop: compact ? 10 : 0 }}>
    {plan.data.assignments?.filter(a => a.role !== 'verifier').map(a => <AssignmentRow key={a.id} a={a} iAm={iAm} members={members} canRate={canRate} onRefresh={onRefresh} dateStr={date} />)}
    {!plan.data.assignments?.some(a => a.role !== 'verifier') && <div className="muted" style={{ padding: 6 }}>Задач на этот день пока нет.</div>}
    {verifier && <div className="row" style={{ borderStyle: 'dashed' }}>
      <span className="who" style={{ color: verifier.member?.color }}>🔍 {verifier.member?.name}</span>
      <span className="task">проверяющий</span>
    </div>}
    {dayCond.map(c => <div className="row" key={'c' + c.id}><span className="badge">⚡ заявка</span><span className="task">{c.name}</span><span className="muted">{c.status === 'done' ? 'выполнена ✓' : (c.helpers?.map(h => h.name).join(', ') || 'участники не выбраны')}</span></div>)}
  </div>
}

function Today({ iAm, members }) {
  const { refresh: r1 } = useAsync(() => api.get('/api/plan?date=' + todayStr()), [])
  const [tick, setTick] = useState(0)
  const refresh = () => setTick(t => t + 1)
  return <>
    <div className="card hero">
      <h2>Сегодня — {fmtDM(todayStr())}</h2>
      <div className="notice">Своя комната — ответственность каждого самого. Типичная задача даёт фиксированные баллы; задача «по времени» — баллы по минутам, которые ты впишешь. Чужую невыполненную задачу можно <b>🤲 Забрать</b> — будущие дни пересчитаются автоматически.</div>
      <div key={tick}>
        <DayTasksPanel date={todayStr()} iAm={iAm} members={members} onRefresh={refresh} />
      </div>
    </div>
    <ManualAssign iAm={iAm} members={members} onCreated={refresh} />
    <WeatherCard />
    <ConditionalWrap iAm={iAm} members={members} />
  </>
}

function ConditionalWrap({ iAm, members }) {
  const cond = useAsync(() => api.get('/api/conditional'), [])
  return <ConditionalBlock list={cond.data || []} iAm={iAm} members={members} onRefresh={cond.refresh} />
}

/* ---------- CALENDAR: РАСПИСАНИЕ ЗАДАЧ ---------- */
function Schedule({ iAm, members }) {
  const [ym, setYm] = useState(todayStr().slice(0, 7))
  const [selDate, setSelDate] = useState(todayStr())
  const cells = monthCells(ym)
  const from = cells[0], to = cells[41]
  const { data, err, refresh } = useAsync(() => api.get(`/api/calendar?from=${from}&to=${to}`), [from, to])
  const byDate = {}; (data || []).forEach(d => { byDate[d.date] = d.assignments || [] })
  const ymOf = (s) => s.slice(0, 7)
  const curYm = todayStr().slice(0, 7)
  const regenerateDay = async (d) => { await api.post('/api/plan/regenerate', { date: d }); refresh() }

  return <>
    <div className="card">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginBottom: 10 }}>
        <h2 style={{ margin: 0 }}>📆 Расписание задач — {monthLabel(ym)}</h2>
        <div style={{ display: 'flex', gap: 6 }}>
          <button className="btn small ghost" onClick={() => setYm(addMonths(ym, -1))}>‹ Месяц</button>
          <button className="btn small ghost" onClick={() => { setYm(curYm); setSelDate(todayStr()) }}>Сегодня</button>
          <button className="btn small ghost" onClick={() => setYm(addMonths(ym, 1))}>Месяц ›</button>
        </div>
      </div>
      <div className="muted" style={{ marginBottom: 10 }}>Календарь задач на месяц. Чтобы изменить, кто делает задачу на конкретные дни — переключи режим задачи в Настройках или открой блок «Ручное распределение по дням» ниже.</div>
      {err && <div className="err">{err}</div>}
      <div className="cal-grid">
        {DOW.map(d => <div key={d} className="cal-head">{d}</div>)}
        {cells.map(date => {
          const inMonth = ymOf(date) === ym
          const list = (byDate[date] || []).filter(a => a.role !== 'verifier')
          return <div key={date} className={`cal-cell ${inMonth ? '' : 'cal-dim'} ${date === todayStr() ? 'cal-today' : ''} ${date === selDate ? 'cal-sel' : ''}`} onClick={() => setSelDate(date)}>
            <div style={{ fontWeight: 800, fontSize: 12, marginBottom: 3 }}>{+date.slice(8)}</div>
            {list.slice(0, 4).map(a => <div key={a.id} className="cal-chip" style={{ borderLeftColor: a.member?.color }}><b>{a.member?.name?.slice(0, 5)}</b> {a.task_name.slice(0, 14)}{a.status === 'done' ? ' ✓' : ''}</div>)}
            {list.length > 4 && <div className="muted" style={{ fontSize: 10 }}>+ ещё {list.length - 4}</div>}
          </div>
        })}
      </div>
    </div>
    <div className="card">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
        <h2 style={{ margin: 0 }}>Задачи на {fmtDM(selDate)} ({DOW[dowKey(selDate)]})</h2>
        {selDate >= todayStr() && <button className="btn small ghost" onClick={() => regenerateDay(selDate)}>🔄 Пересобрать авто-план дня</button>}
      </div>
      <DayTasksPanel date={selDate} iAm={iAm} members={members} onRefresh={refresh} />
    </div>
    <ManualTaskScheduler iAm={iAm} members={members} onChanged={refresh} />
  </>
}

/* ---------- Ручное распределение задач на дни ---------- */
function ManualTaskScheduler({ iAm, members, onChanged }) {
  const tasks = useAsync(() => api.get('/api/tasks'), [])
  const [tid, setTid] = useState('')
  const [ym, setYm] = useState(todayStr().slice(0, 7))
  const [selDates, setSelDates] = useState({})
  const [pickedPeople, setPickedPeople] = useState(() => [iAm.id])
  const [msg, setMsg] = useState('')
  useEffect(() => { if (!tid && tasks.data?.length) setTid(String(tasks.data[0].id)) }, [tasks.data, tid])

  const months = [ym, addMonths(ym, 1)]
  const from = monthCells(months[0])[0], to = monthCells(months[1])[41]
  const cal = useAsync(() => tid ? api.get(`/api/calendar?from=${from}&to=${to}`) : Promise.resolve([]), [from, to, tid])

  const onCal = {}
  ;(cal.data || []).forEach(d => {
    onCal[d.date] = (d.assignments || []).filter(a => a.task_type_id === Number(tid))
  })
  const toggleDate = (d) => { if (d >= todayStr()) setSelDates(s => ({ ...s, [d]: !s[d] })) }
  const pickAllDow = (k) => {
    const next = { ...selDates }
    for (const d of Object.keys(onCal)) if (d >= todayStr() && dowKey(d) === k) next[d] = true
    setSelDates(next)
  }
  const save = async (overrideMap) => {
    const map = {}
    for (const d of Object.keys(selDates)) if (selDates[d]) map[d] = pickedPeople
    if (overrideMap) for (const [k, v] of Object.entries(overrideMap)) if (selDates[k]) map[k] = v
    if (!Object.keys(map).length) return alert('Сначала выбери хотя бы один день в календаре (кликом по дате)')
    try {
      await api.post(`/api/tasks/${tid}/assign-days`, { days: map })
      setSelDates({}); setMsg('Сохранено: ' + Object.keys(map).length + ' дн. Назначения видны в ячейках дат.')
      cal.refresh(); onChanged && onChanged()
    } catch (e) { alert(e.message) }
  }

  const selCount = Object.values(selDates).filter(Boolean).length
  return <div className="card">
    <h2>🗂 Ручное распределение задач по дням и людям</h2>
    <div className="notice">Задачи в режиме «ручной» (переключается в Настройках) вообще не участвуют в авторотации. Здесь ты сам решаешь, в какие дни и кому она выпадает. Можно выбирать даты по дню недели (кнопки под календарём) — сетка охватывает 2 месяца и корректно переходит на следующий.</div>
    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginBottom: 10 }}>
      <select value={tid} onChange={e => { setTid(e.target.value); setSelDates({}) }}>
        {(tasks.data || []).map(t => <option key={t.id} value={t.id}>{t.name} {t.mode === 'manual' ? '(ручной)' : ''}</option>)}
      </select>
      <button className="btn small ghost" onClick={() => setYm(addMonths(ym, -2))}>‹</button>
      <span className="muted">{monthLabel(months[0])} — {monthLabel(months[1]).toLowerCase()}</span>
      <button className="btn small ghost" onClick={() => setYm(addMonths(ym, 2))}>›</button>
    </div>
    <div className="grid2">
      {months.map(mym => <MiniMonth key={mym} ym={mym} isSel={d => !!selDates[d]} onClick={toggleDate}
        renderSub={d => (onCal[d] || []).length ? <div className="cal-sub">{onCal[d].map(a => a.member?.name).join(', ')}</div> : null} />)}
    </div>
    <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap', marginTop: 8 }}>
      <span className="muted">Выбрать все в 2 мес.:</span>
      {DOW.map((d, k) => <button key={d} className="btn small ghost" onClick={() => pickAllDow(k)}>{d}</button>)}
      <button className="btn small ghost" onClick={() => setSelDates({})}>Снять выделение</button>
    </div>
    <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center', marginTop: 10 }}>
      <span className="muted">Кому ({selCount} дн. выбрано):</span>
      {members.map(m => <label key={m.id} style={{ cursor: 'pointer' }}>
        <input type="checkbox" checked={pickedPeople.includes(m.id)} onChange={() => setPickedPeople(p => p.includes(m.id) ? p.filter(x => x !== m.id) : [...p, m.id])} /> <b style={{ color: m.color }}>{m.name}</b>
      </label>)}
    </div>
    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 10 }}>
      <button className="btn" onClick={() => save()}>Назначить этих людей на выбранные дни</button>
      <button className="btn ghost" onClick={() => {
        const map = {}; for (const d of Object.keys(selDates)) if (selDates[d]) map[d] = []
        if (!Object.keys(map).length) return alert('Выбери даты для очистки')
        api.post(`/api/tasks/${tid}/assign-days`, { days: map }).then(() => { setSelDates({}); cal.refresh(); onChanged && onChanged() })
      }}>Очистить эту задачу на выбранных днях</button>
    </div>
    {msg && <div className="muted" style={{ marginTop: 6 }}>{msg}</div>}
  </div>
}

function MiniMonth({ ym, isSel, onClick, renderSub }) {
  const cells = monthCells(ym)
  const curYm = ym
  return <div>
    <div style={{ fontWeight: 800, fontSize: 13, marginBottom: 4 }}>{monthLabel(ym)}</div>
    <div className="mini-cal">
      {DOW.map(d => <div key={d} className="mini-head">{d}</div>)}
      {cells.map(d => {
        const inM = d.slice(0, 7) === curYm
        const past = d < todayStr()
        return <div key={d} onClick={() => onClick(d)} className={`mini-cell ${inM ? '' : 'cal-dim'} ${d === todayStr() ? 'cal-today' : ''} ${isSel(d) ? 'mini-sel' : ''} ${past ? 'mini-past' : ''}`}>
          <div style={{ fontSize: 11, fontWeight: 700 }}>{+d.slice(8)}</div>
          {renderSub && renderSub(d)}
        </div>
      })}
    </div>
  </div>
}

/* ---------- ОТЧЁТ И БАЛЛЫ ---------- */
function Report() {
  const { data, err } = useAsync(() => api.get('/api/report?days=30'), [])
  if (err) return <div className="card"><div className="err">{err}</div></div>
  if (!data) return <div className="card muted">Гружу отчёт…</div>
  const days = Array.isArray(data) ? data : []
  let done = 0, missed = 0
  days.forEach(d => (d.assignments || []).forEach(a => { if (a.role === 'verifier') return; if (a.status === 'done') done++; if (a.status === 'missed') missed++ }))
  const tot = done + missed
  return <div className="card"><h2>Отчёт за 30 дней</h2>
    <div className="notice">✓ — сделано с фото, ✗ — пропущено. Записи старше 30 дней удаляются автоматически.</div>
    <div style={{ marginBottom: 14 }}>
      <span className="badge ok">✓ {done}</span> <span className="badge bad">✗ {missed}</span> <span className="badge">исполнение: {tot ? Math.round(done / tot * 100) + '%' : '—'}</span>
    </div>
    <table><tr><th>День</th><th>Факты</th></tr>
      {days.slice().reverse().map(d => {
        const list = (d.assignments || []).filter(a => a.role !== 'verifier')
        return <tr key={d.date} className={d.date === todayStr() ? 'today' : ''}>
          <td style={{ fontWeight: 800, whiteSpace: 'nowrap' }}>{fmtDM(d.date)}</td>
          <td>{list.map(a => <div key={a.id} style={{ fontSize: 13, padding: '3px 0' }}>
            <b style={{ color: a.status === 'done' ? 'var(--green)' : a.status === 'missed' ? 'var(--red)' : 'var(--muted)' }}>{a.status === 'done' ? '✓' : a.status === 'missed' ? '✗' : '·'}</b>{' '}
            <b style={{ color: a.member?.color }}>{a.member?.name}</b> — {a.task_name}
            {a.points != null && a.status === 'done' && <span className="muted"> +{a.points} б.{a.rating ? ` (оценка ${a.rating})` : ''}</span>}
            {a.photo_url && <Photo url={a.photo_url} />}
          </div>)}
          {(d.conditional || []).map(c => <div key={c.id} style={{ fontSize: 13, padding: '3px 0' }}>⚡ <b>{c.name}</b> — {c.status}{c.points ? ` +${c.points} б.` : ''}</div>)}
          {!list.length && !(d.conditional || []).length && <span className="muted">—</span>}
          </td></tr>
      })}
    </table></div>
}

function Points({ members }) {
  const lb = useAsync(() => api.get('/api/points/leaderboard?days=30'), [])
  const series = useAsync(() => api.get('/api/stats/series?days=30'), [])
  if (lb.err) return <div className="card"><div className="err">{lb.err}</div></div>
  const rows = lb.data || []
  const max = Math.max(1, ...rows.map(r => r.points_total))
  let chart = null
  if (series.data) {
    const days = [...new Set(series.data.map(p => p.date))].sort()
    const per = {}; series.data.forEach(p => { per[p.member_id] = per[p.member_id] || {}; per[p.member_id][p.date] = p.points })
    const W = 720, H = 180, step = days.length > 1 ? W / (days.length - 1) : W
    chart = <svg viewBox={`0 0 ${W} ${H + 20}`} style={{ width: '100%' }}>
      {members.filter(m => per[m.id]).map(m => {
        let acc = 0
        const pts = days.map((d, i) => { acc += per[m.id][d] || 0; return [i * step, H - (acc / (max || 1)) * (H - 20)] })
        return <polyline key={m.id} fill="none" stroke={m.color} strokeWidth="2.5" points={pts.map(p => p.join(',')).join(' ')} />
      })}
      <text x="0" y={H + 15} fontSize="10" fill="#8a8577">{days[0] ? fmtDM(days[0]) : ''}</text>
      <text x={W - 40} y={H + 15} fontSize="10" fill="#8a8577">{days[days.length - 1] ? fmtDM(days[days.length - 1]) : ''}</text>
    </svg>
  }
  return <>
    <div className="card"><h2>🏆 Лидерборд (30 дней)</h2>
      {rows.slice().sort((a, b) => b.points_total - a.points_total).map((r, i) => <div className="bar-row" key={r.member_id}>
        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 14, fontWeight: 700 }}>
          <span>{['🥇','🥈','🥉'][i] || (i + 1) + '.'} {r.name}</span><span>{r.points_total} б.</span></div>
        <div className="bar-track"><div className="bar-fill" style={{ width: (r.points_total / max * 100) + '%', background: r.color }} /></div>
        <div className="muted">выполнил: {r.points_doer} · начальник: {r.points_boss} · проверки: {r.points_verifier} · задач сделано: {r.done_count} · пропущено: {r.missed_count} · средняя оценка: {r.rating_avg || '—'}</div>
      </div>)}
      {!rows.length && <div className="muted">Пока нет данных.</div>}
    </div>
    <div className="card"><h2>Накопление баллов за месяц</h2>{chart || <div className="muted">График появится после первых задач.</div>}</div>
  </>
}

/* ---------- ЗАНЯТОСТЬ: КАЛЕНДАРЬ НА 2 МЕСЯЦА + ЦИКЛИЧНОСТЬ ---------- */
const HOURS = Array.from({ length: 24 }, (_, h) => h)
const toMin = t => { const [h, m] = t.split(':').map(Number); return h * 60 + m }
function normWs(ws) {
  const out = {}
  for (let d = 0; d < 7; d++) {
    const v = ws?.[d] || ws?.[String(d)]
    if (!v || Array.isArray(v)) out[d] = v || []
    else if (v === 'busy') out[d] = [{ start: '00:00', end: '23:59' }]
    else out[d] = []
  }
  return out
}
const iv2set = (list) => { const s = new Set(); (list || []).forEach(iv => { for (let h = toMin(iv.start) / 60; h < toMin(iv.end) / 60; h++) s.add(Math.floor(h)) }); return s }
const set2iv = (s) => {
  const out = []
  for (let h = 0; h < 24; h++) if (s.has(h)) {
    let e = h
    while (e < 24 && s.has(e)) e++
    out.push({ start: String(h).padStart(2, '0') + ':00', end: String(e).padStart(2, '0') + ':00' })
    h = e - 1
  }
  return out
}

// Почасовой редактор одного выбранного дня — шкала часов слева ровно напротив клеток
function DayHoursEditor({ intervals, onChange, canEdit }) {
  const paint = useRef(null)
  const setRef = useRef(new Set())
  setRef.current = iv2set(intervals)
  const apply = (h, mode) => {
    const s = new Set(setRef.current)
    if (mode === 'add') s.add(h); else s.delete(h)
    setRef.current = s
    onChange(set2iv(s))
  }
  const onMove = (e) => {
    if (!paint.current || !canEdit) return
    const el = document.elementFromPoint(e.clientX, e.clientY)
    if (el && el.dataset && el.dataset.hour !== undefined) apply(+el.dataset.hour, paint.current.mode)
  }
  useEffect(() => {
    const up = () => { paint.current = null }
    window.addEventListener('pointerup', up)
    return () => window.removeEventListener('pointerup', up)
  }, [])
  const busy = iv2set(intervals)
  return <div onPointerMove={onMove} style={{ userSelect: 'none', touchAction: 'none', width: 230 }}>
    {HOURS.map(h => <div key={h} style={{ display: 'flex', height: 19, alignItems: 'stretch' }}>
      <div style={{ width: 36, fontSize: 10.5, color: 'var(--muted)', textAlign: 'right', paddingRight: 6, lineHeight: '19px', fontVariantNumeric: 'tabular-nums' }}>{String(h).padStart(2, '0')}</div>
      <div data-hour={h} onPointerDown={e => { if (!canEdit) return; e.preventDefault(); const m = busy.has(h) ? 'del' : 'add'; paint.current = { mode: m }; apply(h, m) }}
        style={{ flex: 1, height: 19, borderRadius: 3, cursor: canEdit ? 'pointer' : 'default', background: busy.has(h) ? '#e9a88a' : (h % 2 ? '#faf8f2' : '#f3f0e7'), border: '1px solid #eee7d8' }} />
    </div>)}
  </div>
}

function Graphs({ members, onChanged, iAm }) {
  const [sel, setSel] = useState(iAm?.id || members[0]?.id)
  const [label, setLabel] = useState('')
  const [evS, setEvS] = useState(''); const [evE, setEvE] = useState('')
  const [baseYm, setBaseYm] = useState(todayStr().slice(0, 7))
  const [selDate, setSelDate] = useState(todayStr())
  const m = members.find(x => x.id === sel)

  // Локальное зеркало расписания: обновляется мгновенно и синхронизируется одним объектом (нет потерь дней)
  const [ov, setOv] = useState(() => ({ ...(m?.overrides || {}) }))
  const [ws, setWs] = useState(() => normWs(m?.weekly_schedule))
  const [eventsLocal, setEventsLocal] = useState([])
  useEffect(() => {
    const mm = members.find(x => x.id === sel)
    setOv({ ...(mm?.overrides || {}) }); setWs(normWs(mm?.weekly_schedule))
    setEventsLocal(mm?.events || [])
  }, [sel]) // eslint-disable-line

  const ovRef = useRef(ov); ovRef.current = ov
  const wsRef = useRef(ws); wsRef.current = ws
  const timer = useRef(null)
  useEffect(() => () => clearTimeout(timer.current), [])

  const canEdit = sel === iAm?.id
  const intervalsFor = (d) => {
    if (Object.prototype.hasOwnProperty.call(ovRef.current, d)) return ovRef.current[d]
    return wsRef.current[dowKey(d)] || []
  }
  const persistDays = (datesMap, extraDatesObj) => {
    clearTimeout(timer.current)
    timer.current = setTimeout(() => {
      const payload = extraDatesObj || datesMap
      api.put(`/api/members/${m.id}/day-schedule`, { dates: payload })
        .then(() => onChanged()).catch(e => alert('Не сохранилось: ' + e.message))
    }, 350)
  }
  const editDay = (intervals) => {
    if (!canEdit || !m) return
    const next = { ...ovRef.current, [selDate]: intervals }
    ovRef.current = next; setOv(next)
    persistDays({ [selDate]: intervals }, next)
  }
  const resetDay = () => {
    if (!canEdit || !m) return
    const next = { ...ovRef.current }; delete next[selDate]
    ovRef.current = next; setOv(next)
    persistDays(null, { ...next, [selDate]: null })
  }

  // Цикличность: интервалы выбранного дня применяются к таким же дням недели (через +7 дней)
  const repeatWeekly = (weeksCount) => {
    if (!canEdit || !m) return
    const intervals = intervalsFor(selDate)
    const next = { ...ovRef.current }
    const applied = []
    for (let k = 1; k <= weeksCount; k++) {
      const d = addDays(selDate, 7 * k)
      next[d] = intervals.map(x => ({ ...x }))
      applied.push(d)
    }
    ovRef.current = next; setOv(next)
    clearTimeout(timer.current)
    api.put(`/api/members/${m.id}/day-schedule`, { dates: Object.fromEntries(applied.map(d => [d, intervals])) })
      .then(() => { onChanged(); alert(`Готово: занятость как в ${DOW_FULL[dowKey(selDate)].toLowerCase()} (${fmtDM(selDate)}) применена ещё к ${applied.length} датам:\n${applied.map(x => x.split('-').reverse().join('.')).join(', ')}`) })
      .catch(e => alert('Не сохранилось: ' + e.message))
  }
  const saveAsWeekTemplate = async () => {
    if (!canEdit || !m) return
    const k = dowKey(selDate)
    const nextWs = { ...wsRef.current, [k]: intervalsFor(selDate) }
    wsRef.current = nextWs; setWs(nextWs)
    await api.put(`/api/members/${m.id}/schedule`, nextWs)
    onChanged()
    alert(`Сохранено в недельный шаблон (${DOW[k]}): действует на все даты без точечных настроек.`)
  }

  const addEv = async () => {
    if (!label.trim() || !m) return
    const ev = await api.post(`/api/members/${m.id}/events`, { date: selDate, label: label.trim(), start: evS || undefined, end: evE || undefined })
    setLabel(''); setEventsLocal(l => [...l, ev]); onChanged()
  }
  const delEv = async (ev) => {
    await api.del(`/api/members/${m.id}/events/${ev.id}`); setEventsLocal(l => l.filter(x => x.id !== ev.id)); onChanged()
  }
  const events = (eventsLocal || []).filter(e => e.date === selDate)
  const selIntervals = intervalsFor(selDate)
  const monthA = baseYm, monthB = addMonths(baseYm, 1)
  const allDates = [...monthCells(monthA), ...monthCells(monthB)].filter((v, i, arr) => arr.indexOf(v) === i)

  return <>
    <div className="card">
      <h2>📅 Занятость — календарь на 2 месяца</h2>
      <div className="muted" style={{ marginBottom: 8 }}>{canEdit ? 'Кликни по дате — слева откроются часы этого дня, закрась занятые. Изменения сохраняются сами и сразу влияют на распределение задач. Чтобы «работаю каждый четверг» — открой четверг, закрась и нажми «Повторить по этим дням недели».' : `Режим просмотра: занятость «${m?.name}». Редактировать можно только своё.`}</div>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 10, justifyContent: 'space-between' }}>
        <div>{members.map(x => <button key={x.id} className={`tab ${x.id === sel ? 'active' : ''}`} style={{ marginRight: 4 }} onClick={() => setSel(x.id)}>{x.name}</button>)}</div>
        <div style={{ display: 'flex', gap: 5, alignItems: 'center' }}>
          <button className="btn small ghost" onClick={() => setBaseYm(addMonths(baseYm, -2))}>‹ −2 мес</button>
          <span className="muted">МСК: {todayStr().split('-').reverse().join('.')}</span>
          <button className="btn small ghost" onClick={() => setBaseYm(addMonths(baseYm, 2))}>+2 мес ›</button>
        </div>
      </div>

      <div style={{ display: 'flex', gap: 22, flexWrap: 'wrap', alignItems: 'flex-start' }}>
        <div style={{ flex: '1 1 520px', minWidth: 320 }}>
          <div className="grid2">
            <OccupancyMonth ym={monthA} intervalsFor={intervalsFor} isSelected={d => d === selDate} onPick={setSelDate} events={eventsLocal} />
            <OccupancyMonth ym={monthB} intervalsFor={intervalsFor} isSelected={d => d === selDate} onPick={setSelDate} events={eventsLocal} />
          </div>
          <div className="muted" style={{ marginTop: 6 }}>Полоска в клетке дня — сутки с 00:00 до 24:00, розовым — занятость. 📌 — разовые события.</div>
        </div>

        <div style={{ flex: '0 0 250px' }}>
          <div style={{ fontWeight: 800, marginBottom: 4 }}>{fmtDM(selDate)}</div>
          <div className="muted" style={{ marginBottom: 8 }}>{DOW_FULL[dowKey(selDate)]}{Object.prototype.hasOwnProperty.call(ov, selDate) ? ' · точечный день' : ' · по шаблону недели'}</div>
          <DayHoursEditor key={selDate} intervals={selIntervals} onChange={editDay} canEdit={canEdit} />
          {canEdit && <>
            <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginTop: 8 }}>
              <button className="btn small ghost" onClick={() => editDay([{ start: '00:00', end: '23:59' }])}>Весь день</button>
              <button className="btn small ghost" onClick={() => editDay([])}>Свободен</button>
              <button className="btn small ghost" onClick={resetDay} title="Удалить точечную настройку и вернуться к недельному шаблону">Шаблон недели</button>
            </div>
            <div className="notice" style={{ marginTop: 10, marginBottom: 4 }}>🔁 Цикличность (для «работаю каждый {DOW[dowKey(selDate)].toLowerCase()}»):</div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
              <button className="btn small green" onClick={() => repeatWeekly(4)}>Ко всем {DOW[dowKey(selDate)].toLowerCase()}ам на месяц (4 нед.)</button>
              <button className="btn small green" onClick={() => repeatWeekly(9)}>На все 2 месяца (~9 нед.)</button>
              <button className="btn small ghost" onClick={saveAsWeekTemplate}>Сделать шаблоном всех {DOW[dowKey(selDate)].toLowerCase()}ов (без срока)</button>
            </div>
          </>}

          <div style={{ marginTop: 14 }}>
            <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 4 }}>События в этот день</div>
            {events.map(ev => <div className="row" key={ev.id} style={{ padding: '6px 8px' }}>
              {ev.start && <span className="badge">{ev.start}{ev.end ? '–' + ev.end : ''}</span>}
              <span className="task" style={{ fontSize: 13 }}>{ev.label}</span>
              {canEdit && <button className="btn small ghost" onClick={() => delEv(ev)}>✕</button>}
            </div>)}
            {!events.length && <div className="muted" style={{ marginBottom: 6 }}>Нет событий</div>}
            {canEdit && <>
              <div style={{ display: 'flex', gap: 4, marginBottom: 4 }}>
                <input type="time" value={evS} onChange={e => setEvS(e.target.value)} style={{ width: '48%', padding: '5px' }} />
                <input type="time" value={evE} onChange={e => setEvE(e.target.value)} style={{ width: '48%', padding: '5px' }} />
              </div>
              <div style={{ display: 'flex', gap: 4 }}>
                <input placeholder="Смена, зачёт…" value={label} onChange={e => setLabel(e.target.value)} style={{ flex: 1, minWidth: 0, padding: '6px' }} />
                <button className="btn small" onClick={addEv}>+</button>
              </div>
            </>}
          </div>
        </div>
      </div>
    </div>
  </>
}

function OccupancyMonth({ ym, intervalsFor, isSelected, onPick, events }) {
  const cells = monthCells(ym)
  const curYm = ym
  return <div>
    <div style={{ fontWeight: 800, fontSize: 13, marginBottom: 4 }}>{monthLabel(ym)}</div>
    <div className="mini-cal">
      {DOW.map(d => <div key={d} className="mini-head">{d}</div>)}
      {cells.map(d => {
        const s = iv2set(intervalsFor(d))
        const busyCnt = s.size
        const evs = (events || []).filter(e => e.date === d).length
        return <div key={d} onClick={() => onPick(d)} className={`mini-cell ${d.slice(0, 7) === curYm ? '' : 'cal-dim'} ${d === todayStr() ? 'cal-today' : ''} ${isSelected(d) ? 'mini-sel' : ''}`}>
          <div style={{ fontSize: 11, fontWeight: 700 }}>{+d.slice(8)}{evs ? ' 📌' : ''}</div>
          <div style={{ display: 'flex', height: 5, borderRadius: 2, overflow: 'hidden', marginTop: 3, background: '#eee' }}>
            {Array.from({ length: 24 }, (_, h) => <div key={h} style={{ flex: 1, background: s.has(h) ? '#e39a7b' : '#e9f2e5' }} />)}
          </div>
          <div style={{ fontSize: 9, color: 'var(--muted)', marginTop: 1 }}>{busyCnt ? `${busyCnt} ч` : ''}</div>
        </div>
      })}
    </div>
  </div>
}

/* ---------- НАСТРОЙКИ ---------- */
const PRESETS = [
  { label: '15 мин · 2 б.', m: 15, p: 2 },
  { label: '30 мин · 4 б.', m: 30, p: 4 },
  { label: '1 ч · 6 б.', m: 60, p: 6 },
  { label: '2 ч · 8 б.', m: 120, p: 8 },
]

function TaskSettingsRow({ t, updTask, delTask }) {
  const pMode = t.points_mode === 'time' ? 'time' : 'fixed'
  return <div className="row" style={{ alignItems: 'flex-start' }}>
    <div style={{ flex: 1, minWidth: 260 }}>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
        <input defaultValue={t.name} key={t.id + t.name} onBlur={e => { if (e.target.value.trim() && e.target.value !== t.name) updTask(t, { name: e.target.value.trim() }) }} style={{ minWidth: 170, fontWeight: 700 }} />
        <select value={t.mode === 'manual' ? 'manual' : 'auto'} onChange={e => updTask(t, { mode: e.target.value })} style={{ background: t.mode === 'manual' ? '#fdf3e2' : '#eef6ee', fontWeight: 700 }}>
          <option value="auto">Авто-распределение</option>
          <option value="manual">Ручной режим</option>
        </select>
        <select value={pMode} onChange={e => updTask(t, { points_mode: e.target.value, ...(e.target.value === 'time' && !t.max_minutes ? { max_minutes: 60 } : {}) })} title="Метка типичной задачи: ровно одно число баллов">
          <option value="fixed">🏷 Типичная (фикс. баллы)</option>
          <option value="time">⏱ По времени (минуты → %)</option>
        </select>
        <label className="muted"><input type="checkbox" checked={!!t.active} onChange={e => updTask(t, { active: e.target.checked })} /> активна</label>
        <button className="btn small ghost" onClick={delTask}>✕</button>
      </div>
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center', marginTop: 6 }}>
        {pMode === 'fixed' ? (
          <label className="muted" title="За типичную задачу всегда начисляется ровно столько баллов">Баллы за задачу (конкретно): <input type="number" min="1" defaultValue={t.base_points} key={t.id + 'p' + t.base_points} onBlur={e => { if (+e.target.value !== t.base_points) updTask(t, { base_points: +e.target.value }) }} /></label>
        ) : (
          <>
            <label className="muted" title="Сколько минут считается максимумом времени на задачу">макс. время, мин <input type="number" min="5" defaultValue={t.max_minutes || 60} key={t.id + 'm' + (t.max_minutes || 60)} onBlur={e => { if (+e.target.value !== (t.max_minutes || 60)) updTask(t, { max_minutes: +e.target.value }) }} /></label>
            <label className="muted" title="Максимум баллов за полное время и оценку 5">макс. баллы <input type="number" min="1" defaultValue={t.base_points} key={t.id + 'p' + t.base_points} onBlur={e => { if (+e.target.value !== t.base_points) updTask(t, { base_points: +e.target.value }) }} /></label>
          </>
        )}
        {t.mode !== 'manual' && <label className="muted">раз в <input type="number" min="1" max="30" defaultValue={t.freq_days} key={t.id + 'f' + t.freq_days} onBlur={e => { if (+e.target.value !== t.freq_days) updTask(t, { freq_days: +e.target.value }) }} /> дн.</label>}
        <label className="muted">людей <input type="number" min="1" max="4" defaultValue={t.min_people} key={t.id + 'ppl' + t.min_people} onBlur={e => { if (+e.target.value !== t.min_people) updTask(t, { min_people: +e.target.value }) }} /></label>
      </div>
      {pMode === 'time' && <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', alignItems: 'center', marginTop: 6 }}>
        <span className="muted" style={{ fontSize: 12 }}>Пресеты времени и макс. баллов:</span>
        {PRESETS.map(pr => <button key={pr.label} className={`chip ${(t.max_minutes || 60) === pr.m && t.base_points === pr.p ? 'on' : ''}`} onClick={() => updTask(t, { max_minutes: pr.m, base_points: pr.p })}>{pr.label}</button>)}
      </div>}
      <div className="muted" style={{ marginTop: 5, fontSize: 12 }}>
        Окно времени: <input type="time" defaultValue={t.time_start || ''} key={t.id + 'ts' + (t.time_start || '')} onBlur={e => updTask(t, { time_start: e.target.value || null })} style={{ padding: '3px 6px' }} /> –
        <input type="time" defaultValue={t.time_end || ''} key={t.id + 'te' + (t.time_end || '')} onBlur={e => updTask(t, { time_end: e.target.value || null })} style={{ padding: '3px 6px' }} />
        <span style={{ fontSize: 11 }}> (прошедшее окно сегодня не назначается задним числом)</span>
        <label className="muted" style={{ marginLeft: 10 }}><input type="checkbox" checked={!!t.males_only} onChange={e => updTask(t, { males_only: e.target.checked })} /> только муж.</label>
      </div>
    </div>
  </div>
}

function Settings({ members, onChanged }) {
  const tasks = useAsync(() => api.get('/api/tasks'), [])
  const [newName, setNewName] = useState('')
  const addMember = async () => { if (!newName.trim()) return; await api.post('/api/members', { name: newName.trim(), color: '#' + Math.floor(Math.random() * 0xffffff).toString(16).padStart(6, '0'), weekly_schedule: {} }); setNewName(''); onChanged() }
  const updMember = async (m, patch) => { await api.put(`/api/members/${m.id}`, patch); onChanged() }
  const updTask = async (t, patch) => { await api.put(`/api/tasks/${t.id}`, patch); tasks.refresh() }
  const [tn, setTn] = useState(''); const [tMode, setTMode] = useState('auto'); const [tPreset, setTPreset] = useState(1); const [tPMode, setTPMode] = useState('fixed')
  const addTask = async () => {
    if (!tn.trim()) return
    const pr = PRESETS[tPreset]
    await api.post('/api/tasks', { name: tn.trim(), freq_days: 1, base_points: pr.p, max_minutes: pr.m, mode: tMode, points_mode: tPMode, min_people: 1, males_only: false, active: true })
    setTn(''); tasks.refresh()
  }
  return <>
    <div className="card"><h2>Члены семьи</h2>
      {members.map(m => <div className="row" key={m.id}>
        <input type="color" defaultValue={m.color || '#e07a3f'} onBlur={e => { if (e.target.value !== m.color) updMember(m, { color: e.target.value }) }} />
        <input defaultValue={m.name} key={m.id + m.name} onBlur={e => { if (e.target.value !== m.name) updMember(m, { name: e.target.value }) }} style={{ minWidth: 140 }} />
        <label className="muted"><input type="checkbox" checked={!!m.is_male} onChange={e => updMember(m, { is_male: e.target.checked })} /> муж.</label>
      </div>)}
      <div className="row" style={{ background: '#faf8f2' }}><input placeholder="Имя" value={newName} onChange={e => setNewName(e.target.value)} /><button className="btn" onClick={addMember}>+ Добавить</button></div>
    </div>
    <div className="card"><h2>Регулярные и ручные задачи</h2>
      <div className="notice"><b>Типичная задача</b> — всегда даёт ровно заданное число баллов. <b>По времени</b> — ты задаёшь макс. время (мин) и макс. баллы, а при сдаче вручную пишешь, сколько минут заняло; программа сама считает процент от макс. времени и округляет баллы по математике (вместе с оценкой). Частоты по датам МСК: 1 — каждый день, 2 — через день. Изменения частоты и режима сразу пересобирают будущие дни.</div>
      {(tasks.data || []).map(t => <TaskSettingsRow key={t.id} t={t} updTask={updTask} delTask={async () => { if (confirm(`Удалить задачу «${t.name}»?`)) { await api.del(`/api/tasks/${t.id}`); tasks.refresh() } }} />)}
      <div className="row" style={{ background: '#faf8f2' }}>
        <input placeholder="Новая задача (напр. Прогулка с собакой)" value={tn} onChange={e => setTn(e.target.value)} />
        <select value={tMode} onChange={e => setTMode(e.target.value)}><option value="auto">Авто</option><option value="manual">Ручной</option></select>
        <select value={tPMode} onChange={e => setTPMode(e.target.value)}><option value="fixed">Типичная</option><option value="time">По времени</option></select>
        <select value={tPreset} onChange={e => setTPreset(+e.target.value)}>{PRESETS.map((p, i) => <option key={i} value={i}>{p.label}</option>)}</select>
        <button className="btn" onClick={addTask}>+ Добавить</button>
      </div>
      <div className="muted" style={{ fontSize: 12 }}>Подсказка: для собаки заведи две задачи — «Прогулка утром» с окном 06:30–09:30 и «Прогулка вечером» с окном 19:00–23:00. Система сможет поручить их разным людям по их свободным часам.</div>
      {tasks.err && <div className="err">{tasks.err}</div>}
    </div>
  </>
}

/* ---------- APP ---------- */
const VIEWS = [['today', 'Сегодня'], ['schedule', 'Расписание'], ['report', 'Отчёт'], ['points', 'Баллы'], ['graphs', 'Занятость'], ['settings', 'Настройки']]
export default function App() {
  const [authed, setAuthed] = useState(hasToken() && !!me())
  const [view, setView] = useState('today')
  const membersRes = useAsync(() => authed ? api.get('/api/members') : Promise.resolve([]), [authed])
  const members = membersRes.data || []
  const iAm = me()
  if (!authed) return <Login onOk={() => setAuthed(true)} />
  return <>
    <header>
      <h1>🏠 Домовёнок {iAm && <span className="muted" style={{ fontSize: 14 }}>— вы: <b style={{ color: iAm.color }}>{iAm.name}</b></span>}</h1>
      <div className="tabs">
        {VIEWS.map(([k, l]) => <button key={k} className={`tab ${view === k ? 'active' : ''}`} onClick={() => setView(k)}>{l}</button>)}
        <button className="tab" onClick={() => { logout(); setAuthed(false) }}>Выйти</button>
      </div>
    </header>
    {membersRes.err && <div className="card"><div className="err">{membersRes.err}</div></div>}
    {view === 'today' && <Today iAm={iAm} members={members} key={members.length} />}
    {view === 'schedule' && <Schedule iAm={iAm} members={members} />}
    {view === 'report' && <Report />}
    {view === 'points' && <Points members={members} />}
    {view === 'graphs' && <Graphs members={members} onChanged={membersRes.refresh} iAm={iAm} />}
    {view === 'settings' && <Settings members={members} onChanged={membersRes.refresh} />}
  </>
}
