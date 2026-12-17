// Погода для автозадачи «Убрать снег». Источник: Open-Meteo (бесплатно, без ключа).
// Точка: Верхнее Валуево, поселение Филимонковское (НАО, Москва).
import { store } from './store.js'
import { todayStr } from './planner.js'

const LAT = 55.565, LON = 37.298
const CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000
const SNOW_TASK_NAME = 'Убрать снег'
const SNOW_THRESHOLD_CM = 0.2 // снегопад в см за 24ч, с которого создаём задачу

async function fetchSnowfallCmNext24h() {
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${LAT}&longitude=${LON}` +
    `&hourly=snowfall&forecast_days=2&timezone=Europe%2FMoscow`
  const res = await fetch(url, { signal: AbortSignal.timeout(15000) })
  if (!res.ok) throw new Error('open-meteo ' + res.status)
  const j = await res.json()
  const now = new Date()
  const times = j.hourly?.time || []
  const vals = j.hourly?.snowfall || []
  let max = 0
  for (let i = 0; i < times.length; i++) {
    const t = new Date(times[i])
    if (t >= now && t <= new Date(now.getTime() + 24 * 3600 * 1000)) max = Math.max(max, vals[i] || 0)
  }
  return max
}

// Одна итерация проверки. Можно дергать чаще интервала — сама отсекает по next_check_at.
export async function checkWeather({ force = false } = {}) {
  const cache = store.get('weather_cache', 1)
  if (!force && cache.next_check_at && new Date(cache.next_check_at) > new Date()) return cache
  let maxCm = 0
  try { maxCm = await fetchSnowfallCmNext24h() } catch (e) {
    // сеть недоступна — не ломаемся, переносим проверку
    await store.update('weather_cache', 1, { next_check_at: new Date(Date.now() + 30 * 60000).toISOString() })
    return store.get('weather_cache', 1)
  }
  const snow = maxCm >= SNOW_THRESHOLD_CM
  await store.update('weather_cache', 1, {
    checked_at: new Date().toISOString(),
    next_check_at: new Date(Date.now() + CHECK_INTERVAL_MS).toISOString(),
    snow_expected_24h: snow,
    max_snowfall_mm: Math.round(maxCm * 10) / 10, // см -> мм
    source: 'open-meteo',
  })
  // при снеге — автозаявка на сегодня (если ещё нет открытой/закрытой)
  if (snow) {
    const t = todayStr()
    const exists = store.find('conditional_tasks', c => c.name === SNOW_TASK_NAME && c.date === t && !c.false_alarm && c.status !== 'cancelled')
    if (!exists.length) {
      await store.insert('conditional_tasks', {
        name: SNOW_TASK_NAME,
        base_points: 4,
        date: t,
        boss_id: null,
        helpers_needed: 1,
        status: 'open',
        created_by: null,
        source: 'weather',
        false_alarm: false, false_alarm_by: null, false_alarm_at: null,
        created_at: new Date().toISOString(),
      })
    }
  }
  return store.get('weather_cache', 1)
}

export function startWeatherLoop() {
  checkWeather().catch(() => {})
  setInterval(() => checkWeather().catch(() => {}), 10 * 60 * 1000) // раз в 10 мин опрос, внутри — 4-часовой гейт
}

// уборка старья: записи старше 30 дней удаляются (фото локальных — тоже)
export async function retentionSweep() {
  const cutoff = todayStr(new Date(Date.now() - 30 * 86400000))
  for (const a of [...store.all('assignments')]) if (a.date < cutoff) await store.remove('assignments', a.id)
  for (const e of [...store.all('member_events')]) if (e.date < todayStr(new Date(Date.now() - 60 * 86400000))) await store.remove('member_events', e.id)
  for (const c of [...store.all('conditional_tasks')]) if (c.date < cutoff) {
    for (const h of store.find('conditional_helpers', x => x.task_id === c.id)) await store.remove('conditional_helpers', h.id)
    await store.remove('conditional_tasks', c.id)
  }
}
