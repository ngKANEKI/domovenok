// Хранение фото. Прод: Supabase Storage через REST (public bucket "photos").
// Локально: файлы в DATA_DIR/uploads, раздача сервером с /uploads/*.
import { config } from './config.js'
import { mkdirSync, writeFileSync, createReadStream } from 'node:fs'
import { join, extname } from 'node:path'
import { randomBytes } from 'node:crypto'

const MIME = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.heic': 'image/heic', '.gif': 'image/gif' }

export function contentTypeFor(name) { return MIME[extname(name).toLowerCase()] || 'application/octet-stream' }

// Вернёт публичный URL фото (абсолютный для S3/Supabase, /uploads/... для локального режима)
export async function savePhoto(buf, origName) {
  const ext = extname(origName || '').toLowerCase() || '.jpg'
  const key = `${Date.now()}-${randomBytes(6).toString('hex')}${ext}`
  if (config.supabaseUrl && config.supabaseKey) {
    const res = await fetch(`${config.supabaseUrl}/storage/v1/object/photos/${key}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.supabaseKey}`,
        apikey: config.supabaseKey,
        'Content-Type': contentTypeFor(key),
        'x-upsert': 'true',
      },
      body: buf,
    })
    if (!res.ok) throw new Error('Supabase Storage: ' + res.status)
    return `${config.supabaseUrl}/storage/v1/object/public/photos/${key}`
  }
  // локальный режим
  const dir = join(config.dataDir, 'uploads')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, key), buf)
  return `/uploads/${key}`
}

export function localPhotoPath(key) { return join(config.dataDir, 'uploads', key) }
export function isLocalPhotoUrl(url) { return typeof url === 'string' && url.startsWith('/uploads/') }
export function streamLocalPhoto(key) { return createReadStream(localPhotoPath(key)) }
