// Загрузка .env (без зависимостей): строки KEY=VALUE из backend/.env подхватываются,
// если переменная ещё не задана в окружении.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

try {
  const raw = readFileSync(join(root, '.env'), 'utf8')
  for (const line of raw.split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/)
    if (!m || line.trim().startsWith('#')) continue
    const [, k, v] = m
    if (process.env[k] === undefined) process.env[k] = v.replace(/^["']|["']$/g, '')
  }
} catch { /* .env нет — ок, берём из окружения */ }

export const config = {
  port: Number(process.env.PORT || 7100),
  familyToken: process.env.FAMILY_TOKEN,
  databaseUrl: process.env.DATABASE_URL || '',
  dataDir: process.env.DATA_DIR || join(root, 'data'),
  supabaseUrl: process.env.SUPABASE_URL || '',
  supabaseKey: process.env.SUPABASE_SERVICE_ROLE_KEY || '',
  allowedOrigins: (process.env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean),
  isProd: !!process.env.RENDER, // флаг Render (или любой другой хостинг)
}

if (!config.familyToken) {
  console.error('FATAL: задай FAMILY_TOKEN (см. .env.example)')
  process.exit(1)
}
