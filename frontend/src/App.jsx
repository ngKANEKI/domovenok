import React, { useState, useEffect, useCallback, useRef } from 'react'
import { api, setToken, hasToken, logout, me, setMe } from './api.js'

const absUrl = (u) => u && u.startsWith('/') ? api.base + u : u

const DOW = ['Пн','Вт','Ср','Чт','Пт','Сб','Вс']
const fmtD = d => `${d.getDate()}.${String(d.getMonth()+1).padStart(2,'0')}`
const todayStr = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}` }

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

/* ---------- TODAY ---------- */
function AssignmentRow({ a, iAm, members, canRate, onRefresh }) {
  const [busy, setBusy] = useState(false); const [rating, setRating] = useState(5); const [pickOpen, setPickOpen] = useState(false)
  const doComplete = async (file) => {
    if (!file) return; setBusy(true)
    try { const fd = new FormData(); fd.append('photo', file); await api.upload(`/api/assignments/${a.id}/complete`, fd); onRefresh() }
    catch (e) { alert(e.message) } finally { setBusy(false) }
  }
  const doRate = async () => {
    try { await api.post(`/api/assignments/${a.id}/rate`, { rating: +rating, rated_by: iAm.id }); onRefresh() } catch (e) { alert(e.message) }
  }
  const askHelp = async (mode, memberId) => {
    try { await api.post(`/api/assignments/${a.id}/help`, { mode, member_id: memberId }); setPickOpen(false); onRefresh() } catch (e) { alert(e.message) }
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
  return <div className={`row ${st === 'done' ? 'done' : ''}`} style={{ flexWrap: 'wrap' }}>
    <span className="who" style={{ color: a.member?.color }}>{a.member?.name}</span>
    <span className="task">{a.task_name} {a.task_time_start ? <span className="muted">🕐 {a.task_time_start}–{a.task_time_end}</span> : null} {a.role === 'boss' ? '👑' : a.role === 'verifier' ? '🔍' : ''}
      {a.manual && <span className="badge" title="Назначено вручную" style={{ marginLeft: 4 }}>ручн.</span>}
      {a.helpers_info?.length > 0 && <div className="muted" style={{ fontSize: 12, marginTop: 3 }}>🤝 помощь: {a.helpers_info.map(h =>
        <span key={h.id} style={{ marginRight: 6, color: h.color, fontWeight: 700 }}>{h.name}
          {st === 'pending' && (isMain || isHelper) && <button className="btn small ghost" style={{ padding: '0 4px', fontSize: 10 }} title="Убрать из помощников" onClick={() => dropHelper(h.id)}>✕</button>}
        </span>)}</div>}
    </span>
    <span className="badge pts">{a.base_points} б.</span>
    {st === 'done' && <>
      <span className="badge ok">✓ {a.points != null ? `+${a.points} б.` : ''}{a.rating ? ` · оценка ${a.rating}` : ''}</span>
      <Photo url={a.photo_url} />
      {canRate && a.rating == null && a.role !== 'verifier' && <span style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
        <select value={rating} onChange={e => setRating(e.target.value)}>{[5, 4, 3, 2, 1].map(r => <option key={r} value={r}>{r} — {['','плохо','так себе','нормально','хорошо','отлично'][r]}</option>)}</select>
        <button className="btn small green" onClick={doRate}>Оценить</button>
      </span>}
    </>}
    {st === 'pending' && (isMain || isHelper) && <>
      {isMain && <label className="btn small" style={{ cursor: 'pointer' }}>{busy ? 'Загрузка…' : '📷 Сделано + фото'}
        <input type="file" accept="image/*" capture="environment" hidden onChange={e => doComplete(e.target.files[0])} /></label>}
      <button className="btn small ghost" onClick={() => setPickOpen(o => !o)}>🙋 Позвать: выбрать</button>
      <button className="btn small green" title="Система сама выберет свободного человека с минимальной нагрузкой" onClick={() => askHelp('auto')}>⚖️ Помощь: справедливо</button>
      {isMain && a.manual && <button className="btn small ghost" title="Удалить ручную задачу" onClick={delTask}>✕</button>}
    </>}
    {pickOpen && st === 'pending' && <div style={{ width: '100%', display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', background: '#faf8f2', padding: 6, borderRadius: 8 }}>
      <span className="muted" style={{ fontSize: 12 }}>Кого позвать:</span>
      {helpChoices.length ? helpChoices.map(m => <button key={m.id} className="btn small ghost" style={{ borderLeft: `4px solid ${m.color}` }} onClick={() => askHelp('choose', m.id)}>{m.name}</button>) : <span className="muted">некого звать</span>}
      <button className="btn small ghost" onClick={() => setPickOpen(false)}>отмена</button>
    </div>}
    {st === 'pending' && !isMain && !isHelper && <span className="muted">в процессе</span>}
    {st === 'missed' && <span className="badge bad">✗ пропущено</span>}
  </div>
}

function ManualAssign({ iAm, members, onCreated }) {
  const tasks = useAsync(() => api.get('/api/tasks').catch(() => []), [])
  const [mode, setMode] = useState('onlyme') // onlyme | choose
  const [selTask, setSelTask] = useState('')
  const [customName, setCustomName] = useState(''); const [pts, setPts] = useState(3)
  const [picked, setPicked] = useState(() => [iAm.id])
  const [date, setDate] = useState(todayStr())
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
        {(tasks.data || []).filter(t => t.active !== false).map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
        <option value="custom">✏️ Своя задача…</option>
      </select>
      {selTask === 'custom' && <>
        <input placeholder="Название задачи" value={customName} onChange={e => setCustomName(e.target.value)} style={{ flex: 1, minWidth: 160 }} />
        <label className="muted">баллы <input type="number" min="1" value={pts} onChange={e => setPts(e.target.value)} style={{ width: 56 }} /></label>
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
    {mode === 'choose' && <div className="muted" style={{ fontSize: 12, marginTop: 6 }}>Первым в списке идёт тот, кого отметишь раньше — он основной исполнитель (с фото), остальные записываются помощниками. Баллы получат все: основной 100%, помощники 60% — и это снизит их будущие назначения.</div>}
  </div>
}

function ConditionalBlock({ list, iAm, members, onRefresh }) {
  const [name, setName] = useState(''); const [pts, setPts] = useState(5); const [helpers, setHelpers] = useState(1); const [asBoss, setAsBoss] = useState(true)
  const create = async () => {
    if (!name.trim()) return
    try { await api.post('/api/conditional', { name: name.trim(), base_points: +pts, helpers_needed: +helpers, boss_id: asBoss ? iAm.id : null, date: todayStr() }); setName(''); onRefresh() } catch (e) { alert(e.message) }
  }
  const join = async (c) => { try { await api.post(`/api/conditional/${c.id}/join`, { member_id: iAm.id }); onRefresh() } catch (e) { alert(e.message) } }
  const close = async (c, rating) => { try { await api.post(`/api/conditional/${c.id}/close`, { rating, rated_by: iAm.id }); onRefresh() } catch (e) { alert(e.message) } }
  const del = async (c) => { try { await api.del(`/api/conditional/${c.id}`); onRefresh() } catch (e) { alert(e.message) } }
  const falseAlarm = async (c) => { try { await api.post(`/api/conditional/${c.id}/false-alarm`, { member_id: iAm.id }); onRefresh() } catch (e) { alert(e.message) } }
  return <div className="card">
    <h2>⚡ Условные задачи (заявки)</h2>
    <div className="muted" style={{ marginBottom: 10 }}>Появляются по необходимости. Снег также создаётся автоматически по прогнозу погоды (❄️ авто) — если прогноз не сбылся, жмите «Прогноз соврал». Создатель может быть начальником 👑 — объясняет и контролирует, получает ~50% баллов; помощники — полные баллы после оценки.</div>
    {list.filter(c => c.status === 'open').map(c => <div className="row" key={c.id}>
      <span className="task"><b>{c.name}</b> {c.source === 'weather' && <span className="badge" style={{ background: '#e8f0fb', borderColor: '#c8daf2' }}>❄️ авто</span>} <span className="badge pts">{c.base_points} б.</span> нужно помощников: {c.helpers_needed}</span>
      <span className="muted">{c.boss_id ? `начальник: ${members.find(m => m.id === c.boss_id)?.name || '—'}` : 'без начальника'}</span>
      {(!c.boss_id || c.boss_id !== iAm.id) && <button className="btn small ghost" onClick={() => join(c)}>+ Помочь</button>}
      {c.boss_id === iAm.id && <button className="btn small green" onClick={() => close(c, 5)}>Закрыть (отлично)</button>}
      {c.source === 'weather' && <button className="btn small ghost" title="Снег не выпал — отменить без последствий" onClick={() => falseAlarm(c)}>🌤 Прогноз соврал</button>}
      {c.created_by === iAm.id && <button className="btn small ghost" onClick={() => del(c)}>✕</button>}
    </div>)}
    <div className="row" style={{ background: '#faf8f2' }}>
      <input placeholder="Новая заявка: убрать снег, повесить гирлянды…" value={name} onChange={e => setName(e.target.value)} style={{ flex: 1, minWidth: 200 }} />
      <label className="muted">баллы <input type="number" min="1" value={pts} onChange={e => setPts(e.target.value)} /></label>
      <label className="muted">помощников <input type="number" min="1" max="5" value={helpers} onChange={e => setHelpers(e.target.value)} /></label>
      <label className="muted"><input type="checkbox" checked={asBoss} onChange={e => setAsBoss(e.target.checked)} /> я начальник</label>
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
        {data.checked_at && <> · проверено {new Date(data.checked_at).toLocaleString('ru-RU')}</>}
        {data.next_check_at && <> · следующая проверка {new Date(data.next_check_at).toLocaleString('ru-RU')}</>}</div>
    </div>
    {data.snow_expected_24h && <span className="badge" style={{ background: '#e8f0fb', borderColor: '#c8daf2' }}>при снеге заявка на уборку создастся автоматически</span>}
  </div>
}

function Today({ iAm, members }) {
  const load = useCallback(async () => {
    await api.post('/api/plan/generate', { date: todayStr() })
    return api.get('/api/plan?date=' + todayStr())
  }, [])
  const { data, err, refresh } = useAsync(load, [])
  const cond = useAsync(() => api.get('/api/conditional'), [data])
  if (err) return <div className="card"><div className="err">{err}</div></div>
  if (!data) return <div className="card muted">Загружаю план…</div>
  const verifier = data.assignments?.find(a => a.role === 'verifier')
  const canRate = verifier && verifier.member?.id === iAm.id
  const pendingCount = data.assignments?.filter(a => a.status === 'pending' && a.role !== 'verifier').length || 0
  return <>
    <div className="card hero">
      <h2>Сегодня</h2>
      <div className="notice">Своя комната — ответственность каждого самого, в систему не входит. Проверяющий сегодня: <b>{verifier?.member?.name || '—'}</b>. Задача закрывается только с фото; без фото к вечеру она станет «пропущенной».</div>
      {data.assignments?.filter(a => a.role !== 'verifier').map(a => <AssignmentRow key={a.id} a={a} iAm={iAm} members={members} canRate={canRate} onRefresh={refresh} />)}
      {verifier && <div className="row" style={{ borderStyle: 'dashed' }}>
        <span className="who" style={{ color: verifier.member?.color }}>🔍 {verifier.member?.name}</span>
        <span className="task">проверяющий — оценивает выполненное сегодня</span>
        {verifier.member?.id === iAm.id && pendingCount > 0 && <span className="badge">ждёт закрытия: {pendingCount}</span>}
      </div>}
    </div>
    <ManualAssign iAm={iAm} members={members} onCreated={refresh} />
    <WeatherCard />
    <ConditionalBlock list={cond.data || []} iAm={iAm} members={members} onRefresh={() => { refresh(); cond.refresh() }} />
  </>
}

/* ---------- SCHEDULE ---------- */
function Schedule() {
  const load = useCallback(async () => {
    const days = []; const base = new Date()
    for (let i = 0; i < 14; i++) { const d = new Date(base); d.setDate(d.getDate() + i); days.push(d) }
    await Promise.all(days.map(d => api.post('/api/plan/generate', { date: `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}` }).catch(() => {})))
    return api.get('/api/plan?days=14')
  }, [])
  const { data, err } = useAsync(load, [])
  if (err) return <div className="card"><div className="err">{err}</div></div>
  if (!data) return <div className="card muted">Считаю расписание…</div>
  const days = Array.isArray(data) ? data : [data]
  return <div className="card"><h2>Расписание на 14 дней</h2>
    <div className="notice">Назначения честные: система берёт свободных людей с наименьшей суммой баллов за 30 дней. 👑 — начальник заявки, 🔍 — проверяющий.</div>
    <table><tr><th>День</th><th>Назначения</th></tr>
      {days.map((d, i) => <tr key={d.date || i} className={i === 0 ? 'today' : ''}>
        <td style={{ fontWeight: 800, whiteSpace: 'nowrap' }}>{i === 0 ? 'Сегодня, ' : ''}{fmtD(new Date(d.date + 'T00:00:00'))}</td>
        <td>{(d.assignments || []).filter(a => a.role !== 'verifier').map(a =>
          <span key={a.id} className="badge" style={{ borderLeft: `4px solid ${a.member?.color}` }}><b>{a.member?.name}</b> — {a.task_name}{a.role === 'boss' ? ' 👑' : ''} {a.status === 'done' ? '✓' : a.status === 'missed' ? '✗' : ''}</span>)}
          {(d.conditional || []).map(c => <span key={c.id} className="badge">⚡ {c.name} — {c.helpers?.map(h => h.name).join(', ') || 'нет помощников'}</span>)}
          {!d.assignments?.filter(a => a.role !== 'verifier').length && !(d.conditional || []).length && <span className="muted">—</span>}
        </td></tr>)}
    </table></div>
}

/* ---------- REPORT ---------- */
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
        const cd = (d.conditional || [])
        return <tr key={d.date} className={d.date === todayStr() ? 'today' : ''}>
          <td style={{ fontWeight: 800, whiteSpace: 'nowrap' }}>{fmtD(new Date(d.date + 'T00:00:00'))}</td>
          <td>{list.map(a => <div key={a.id} style={{ fontSize: 13, padding: '3px 0' }}>
            <b style={{ color: a.status === 'done' ? 'var(--green)' : a.status === 'missed' ? 'var(--red)' : 'var(--muted)' }}>{a.status === 'done' ? '✓' : a.status === 'missed' ? '✗' : '·'}</b>{' '}
            <b style={{ color: a.member?.color }}>{a.member?.name}</b> — {a.task_name}
            {a.points != null && <span className="muted"> +{a.points} б.{a.rating ? ` (оценка ${a.rating})` : ''}</span>}
            {a.photo_url && <Photo url={a.photo_url} />}
          </div>)}
          {cd.map(c => <div key={c.id} style={{ fontSize: 13, padding: '3px 0' }}>⚡ <b>{c.name}</b> — {c.status}{c.points ? ` +${c.points} б.` : ''}</div>)}
          {!list.length && !cd.length && <span className="muted">—</span>}
          </td></tr>
      })}
    </table></div>
}

/* ---------- POINTS ---------- */
function Points({ members }) {
  const lb = useAsync(() => api.get('/api/points/leaderboard?days=30'), [])
  const series = useAsync(() => api.get('/api/stats/series?days=30'), [])
  if (lb.err) return <div className="card"><div className="err">{lb.err}</div></div>
  const rows = lb.data || []
  const max = Math.max(1, ...rows.map(r => r.points_total))
  // график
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
      <text x="0" y={H + 15} fontSize="10" fill="#8a8577">{days[0] ? fmtD(new Date(days[0] + 'T00:00:00')) : ''}</text>
      <text x={W - 40} y={H + 15} fontSize="10" fill="#8a8577">{days[days.length - 1] ? fmtD(new Date(days[days.length - 1] + 'T00:00:00')) : ''}</text>
    </svg>
  }
  return <>
    <div className="card"><h2>🏆 Лидерборд (30 дней)</h2>
      {rows.sort((a, b) => b.points_total - a.points_total).map((r, i) => <div className="bar-row" key={r.member_id}>
        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 14, fontWeight: 700 }}>
          <span>{['🥇','🥈','🥉'][i] || (i + 1) + '.'} {r.name}</span><span>{r.points_total} б.</span></div>
        <div className="bar-track"><div className="bar-fill" style={{ width: (r.points_total / max * 100) + '%', background: r.color }} /></div>
        <div className="muted">выполнил: {r.points_doer} · начальник: {r.points_boss} · проверки: {r.points_verifier} · задач сделано: {r.done_count} · пропущено: {r.missed_count} · средняя оценка: {r.rating_avg || '—'}</div>
      </div>)}
      {!rows.length && <div className="muted">Пока нет данных — закройте первую задачу с фото.</div>}
    </div>
    <div className="card"><h2>Накопление баллов за месяц</h2>{chart || <div className="muted">График появится после первых задач.</div>}</div>
  </>
}

/* ---------- GRAPHS (недельная сетка с рисованием) ---------- */
const WD = ['Пн','Вт','Ср','Чт','Пт','Сб','Вс']
const HOURS = [...Array(24).keys()]
const toMin = t => { const [h,m] = t.split(':').map(Number); return h*60+m }

function normWs(ws) {
  const out = {}
  for (let d = 0; d < 7; d++) {
    const v = ws?.[d]
    if (!v || Array.isArray(v)) out[d] = v || []
    else if (v === 'busy') out[d] = [{ start: '00:00', end: '23:59' }]
    else out[d] = []
  }
  return out
}
const iv2set = (list) => { const s = new Set(); (list||[]).forEach(iv => { for (let h = toMin(iv.start) / 60; h < toMin(iv.end) / 60; h++) s.add(h) }); return s }
const set2iv = (s) => {
  const out = []
  for (let h = 0; h < 24; h++) if (s.has(h)) {
    let e = h
    while (e < 24 && s.has(e)) e++
    out.push({ start: String(h).padStart(2,'0') + ':00', end: String(e).padStart(2,'0') + ':00' })
    h = e - 1
  }
  return out
}

function WeekGrid({ ws, onSaveDay, canEdit }) {
  const paint = useRef(null)
  const apply = (day, hour, mode) => {
    const s = iv2set(ws[day])
    const before = s.size
    if (mode === 'add') s.add(hour); else s.delete(hour)
    if (s.size !== before) onSaveDay(day, set2iv(s))
  }
  const start = (day, hour, e) => {
    if (!canEdit) return
    e.preventDefault()
    const busy = iv2set(ws[day]).has(hour)
    paint.current = { day, mode: busy ? 'del' : 'add' }
    apply(day, hour, paint.current.mode)
  }
  const move = (e) => {
    if (!paint.current) return
    const el = document.elementFromPoint(e.clientX, e.clientY)
    if (el && el.dataset && +el.dataset.day === paint.current.day) apply(paint.current.day, +el.dataset.hour, paint.current.mode)
  }
  useEffect(() => {
    const up = () => { paint.current = null }
    window.addEventListener('pointerup', up)
    return () => window.removeEventListener('pointerup', up)
  }, [])
  const busyOf = d => iv2set(ws[d])
  return <div onPointerMove={move} style={{ userSelect: 'none', touchAction: 'none' }}>
    <div style={{ display: 'flex', gap: 8, marginBottom: 4 }}>
      <div style={{ width: 34, flexShrink: 0 }} />
      {WD.map((d, i) => <div key={i} style={{ flex: 1, textAlign: 'center', fontSize: 12, fontWeight: 800, color: 'var(--muted)' }}>{d}</div>)}
    </div>
    {HOURS.map(h => <div key={h} style={{ display: 'flex', gap: 8, marginBottom: 1, height: 16, alignItems: 'center' }}>
      <div style={{ width: 34, flexShrink: 0, fontSize: 10, color: 'var(--muted)', textAlign: 'right', paddingRight: 4, lineHeight: '16px' }}>{h}</div>
      {WD.map((_, d) => <div key={d} data-day={d} data-hour={h}
        onPointerDown={e => start(d, h, e)}
        style={{ flex: 1, height: 16, borderRadius: 3, cursor: canEdit ? 'pointer' : 'default',
          background: busyOf(d).has(h) ? '#e9a88a' : (h % 2 ? '#faf8f2' : '#f3f0e7'),
          border: '1px solid #eee7d8' }} />)}
    </div>)}
    {canEdit && <div style={{ display: 'flex', gap: 8, marginTop: 6 }}>
      <div style={{ width: 34, flexShrink: 0 }} />
      {WD.map((_, d) => <div key={d} style={{ flex: 1, display: 'flex', gap: 3, justifyContent: 'center' }}>
        <button className="btn small ghost" style={{ padding: '2px 6px', fontSize: 10 }} onClick={() => onSaveDay(d, [{ start: '00:00', end: '23:59' }])}>весь день</button>
        <button className="btn small ghost" style={{ padding: '2px 6px', fontSize: 10 }} onClick={() => onSaveDay(d, [])}>✕</button>
      </div>)}
    </div>}
  </div>
}

function Graphs({ members, onChanged, iAm }) {
  const [sel, setSel] = useState(iAm?.id || members[0]?.id)
  const [label, setLabel] = useState(''); const [date, setDate] = useState(todayStr())
  const [evS, setEvS] = useState(''); const [evE, setEvE] = useState('')
  const m = members.find(x => x.id === sel)
  // Единое локальное состояние расписания: источник истины — здесь, пока открыт экран
  const [ws, setWs] = useState(() => normWs(m?.weekly_schedule))
  useEffect(() => { setWs(normWs(members.find(x => x.id === sel)?.weekly_schedule)) }, [sel])
  const wsRef = useRef(ws); wsRef.current = ws
  const saveTimer = useRef(null)
  useEffect(() => () => clearTimeout(saveTimer.current), [])
  const saveDay = (day, intervals) => {
    if (!m) return
    const newWs = { ...wsRef.current, [day]: intervals }
    setWs(newWs) // мгновенный отклик
    clearTimeout(saveTimer.current)
    saveTimer.current = setTimeout(() => {
      api.put(`/api/members/${m.id}/schedule`, newWs)
        .then(() => onChanged())
        .catch(e => alert('Не сохранилось: ' + e.message))
    }, 500) // одно сохранение на серию изменений, всегда ПОЛНЫМ объектом
  }
  const addEv = async () => {
    if (!label.trim()) return
    await api.post(`/api/members/${m.id}/events`, { date, label: label.trim(), start: evS || undefined, end: evE || undefined })
    setLabel(''); onChanged()
  }
  const events = (m?.events || []).slice().sort((a,b)=>(b.date + (b.start||'')).localeCompare(a.date + (a.start||'')))
  const canEdit = sel === iAm?.id
  return <div className="card"><h2>📅 Календарь занятости</h2>
    <div className="muted" style={{ marginBottom: 10 }}>{canEdit ? 'Зажми мышку и проведи по часам — выделишь занятые. Проведи по закрашенному — сотрёшь. Задачи назначаются с учётом свободных часов.' : `Режим просмотра: это расписание «${m?.name}», редактировать можно только своё.`}</div>
    <div style={{ marginBottom: 12 }}>{members.map(x => <button key={x.id} className={`tab ${x.id === sel ? 'active' : ''}`} onClick={() => setSel(x.id)}>{x.name}</button>)}</div>
    {m && <>
      <WeekGrid ws={ws} onSaveDay={saveDay} canEdit={canEdit} />
      <h2 style={{ fontSize: 14, marginTop: 16 }}>Разовые события (смены, встречи, зачёты)</h2>
      {events.map(ev => <div className="row" key={ev.id}>
        <span className="badge">{fmtD(new Date(ev.date + 'T00:00:00'))}</span>
        {ev.start && <span className="badge">{ev.start}{ev.end ? '–' + ev.end : ''}</span>}
        <span className="task">{ev.label}</span>
        {canEdit && <button className="btn small ghost" onClick={async () => { await api.del(`/api/members/${m.id}/events/${ev.id}`); onChanged() }}>✕</button>}
      </div>)}
      {!events.length && <div className="muted" style={{ marginBottom: 8 }}>Нет событий.</div>}
      {canEdit && <div className="row" style={{ background: '#faf8f2' }}>
        <input type="date" value={date} onChange={e => setDate(e.target.value)} />
        <input type="time" value={evS} onChange={e => setEvS(e.target.value)} title="Начало" />
        <input type="time" value={evE} onChange={e => setEvE(e.target.value)} title="Конец" />
        <input placeholder="Напр.: смена, встреча, зачёт" value={label} onChange={e => setLabel(e.target.value)} style={{ flex: 1, minWidth: 160 }} />
        <button className="btn" onClick={addEv}>Добавить</button>
      </div>}
    </>}
  </div>
}

/* ---------- SETTINGS ---------- */
function Settings({ members, onChanged }) {
  const tasks = useAsync(() => api.get('/api/tasks'), [])
  const [newName, setNewName] = useState('')
  const addMember = async () => { if (!newName.trim()) return; await api.post('/api/members', { name: newName.trim(), color: '#' + Math.floor(Math.random() * 0xffffff).toString(16).padStart(6, '0'), weekly_schedule: {} }); setNewName(''); onChanged() }
  const updMember = async (m, patch) => { await api.put(`/api/members/${m.id}`, patch); onChanged() }
  const updTask = async (t, patch) => { await api.put(`/api/tasks/${t.id}`, patch); tasks.refresh() }
  const [tn, setTn] = useState('')
  const addTask = async () => { if (!tn.trim()) return; await api.post('/api/tasks', { name: tn.trim(), freq_days: 1, base_points: 3, min_people: 1, males_only: false, active: true }); setTn(''); tasks.refresh() }
  return <>
    <div className="card"><h2>Члены семьи</h2>
      {members.map(m => <div className="row" key={m.id}>
        <input type="color" value={m.color || '#e07a3f'} onChange={e => updMember(m, { color: e.target.value })} />
        <input value={m.name} onChange={e => updMember(m, { name: e.target.value })} style={{ minWidth: 140 }} />
        <label className="muted"><input type="checkbox" checked={!!m.is_male} onChange={e => updMember(m, { is_male: e.target.checked })} /> муж.</label>
        <button className="btn small ghost" onClick={async () => { await api.del(`/api/members/${m.id}`); onChanged() }}>Удалить</button>
      </div>)}
      <div className="row" style={{ background: '#faf8f2' }}><input placeholder="Имя" value={newName} onChange={e => setNewName(e.target.value)} /><button className="btn" onClick={addMember}>+ Добавить</button></div>
    </div>
    <div className="card"><h2>Регулярные задачи</h2>
      <div className="muted" style={{ marginBottom: 10 }}>Частота: 1 — каждый день, 2 — через день. Баллы — вес задачи (снег тяжелее посуды). «Только мужчины» — напр. снег.</div>
      {(tasks.data || []).map(t => <div className="row" key={t.id}>
        <input value={t.name} onChange={e => updTask(t, { name: e.target.value })} style={{ minWidth: 170 }} />
        <label className="muted">раз в <input type="number" min="1" max="14" value={t.freq_days} onChange={e => updTask(t, { freq_days: +e.target.value })} /> дн.</label>
        <label className="muted">баллы <input type="number" min="1" value={t.base_points} onChange={e => updTask(t, { base_points: +e.target.value })} /></label>
        <label className="muted">людей <input type="number" min="1" max="4" value={t.min_people} onChange={e => updTask(t, { min_people: +e.target.value })} /></label>
        <label className="muted">удобное время <input type="time" value={t.time_start || ''} onChange={e => updTask(t, { time_start: e.target.value || null })} style={{ padding: '4px 6px' }} />–<input type="time" value={t.time_end || ''} onChange={e => updTask(t, { time_end: e.target.value || null })} style={{ padding: '4px 6px' }} /></label>
        <label className="muted"><input type="checkbox" checked={!!t.males_only} onChange={e => updTask(t, { males_only: e.target.checked })} /> только муж.</label>
        <label className="muted"><input type="checkbox" checked={!!t.active} onChange={e => updTask(t, { active: e.target.checked })} /> активна</label>
        <button className="btn small ghost" onClick={async () => { await api.del(`/api/tasks/${t.id}`); tasks.refresh() }}>✕</button>
      </div>)}
      <div className="row" style={{ background: '#faf8f2' }}><input placeholder="Новая задача" value={tn} onChange={e => setTn(e.target.value)} /><button className="btn" onClick={addTask}>+ Добавить</button></div>
      {tasks.err && <div className="err">{tasks.err}</div>}
    </div>
  </>
}

/* ---------- APP ---------- */
const VIEWS = [['today', 'Сегодня'], ['schedule', 'Расписание'], ['report', 'Отчёт'], ['points', 'Баллы'], ['graphs', 'Графики'], ['settings', 'Настройки']]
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
    {view === 'schedule' && <Schedule />}
    {view === 'report' && <Report />}
    {view === 'points' && <Points members={members} />}
    {view === 'graphs' && <Graphs members={members} onChanged={membersRes.refresh} iAm={iAm} />}
    {view === 'settings' && <Settings members={members} onChanged={membersRes.refresh} />}
  </>
}
