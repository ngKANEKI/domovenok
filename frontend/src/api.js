// Базовый URL бэкенда. Публичный деплой — это не секрет, ключом является FAMILY_TOKEN.
const BASE = import.meta.env.VITE_API_BASE_URL || 'https://hcc4p4fyo4mh4.kimi.place'

let token = localStorage.getItem('fam_token') || ''

export function setToken(t) { token = t; localStorage.setItem('fam_token', t) }
export function hasToken() { return !!token }
export function logout() { token = ''; localStorage.removeItem('fam_token'); localStorage.removeItem('fam_me') }

export function me() { const v = localStorage.getItem('fam_me'); return v ? JSON.parse(v) : null }
export function setMe(m) { localStorage.setItem('fam_me', JSON.stringify(m)) }

async function req(method, path, body, isForm) {
  const headers = { 'X-Family-Token': token }
  if (body && !isForm) headers['Content-Type'] = 'application/json'
  const res = await fetch(BASE + path, { method, headers, body: isForm ? body : body ? JSON.stringify(body) : undefined })
  if (res.status === 401) { logout(); location.reload(); throw new Error('unauthorized') }
  if (!res.ok) {
    let msg = res.statusText
    try { msg = (await res.json()).error || msg } catch (e) {}
    throw new Error(msg)
  }
  return res.json()
}

export const api = {
  get: (p) => req('GET', p),
  post: (p, b) => req('POST', p, b),
  put: (p, b) => req('PUT', p, b),
  del: (p) => req('DELETE', p),
  upload: (p, formData) => req('POST', p, formData, true),
  health: () => fetch(BASE + '/api/health').then(r => r.json()),
  base: BASE,
}
