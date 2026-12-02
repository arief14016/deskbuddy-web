import 'dotenv/config'
import { createHash, timingSafeEqual } from 'node:crypto'
import express from 'express'
import type { Pool } from 'pg'
import { pool } from './db/pool.js'

export const database: Pick<Pool, 'query'> = pool
export const app = express()
app.disable('x-powered-by')
app.use(express.json({ limit: '4kb', type: 'application/json' }))

const allowedFirmware = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/
const allowedModes = new Set(['normal', 'focus', 'quiet'])
const expressions = ['happy', 'curious', 'thinking', 'sleepy'] as const
const onlineWindowMs = 90_000
const localActionsEnabled = process.env.NODE_ENV !== 'production'
const mockN8n = localActionsEnabled && process.env.N8N_MOCK !== 'false'
const webhookTimeoutMs = 8_000

async function authenticateDevice(deviceId: string, authorization: string | undefined): Promise<boolean> {
  const match = authorization?.match(/^Bearer ([^\s]+)$/)
  if (!match) return false
  const providedHash = createHash('sha256').update(match[1], 'utf8').digest()
  const result = await database.query<{ token_hash: string }>('SELECT token_hash FROM devices WHERE id = $1', [deviceId])
  const stored = result.rows[0]?.token_hash
  const storedHash = stored && /^[a-f0-9]{64}$/i.test(stored) ? Buffer.from(stored, 'hex') : null
  return Boolean(storedHash && storedHash.length === providedHash.length && timingSafeEqual(storedHash, providedHash))
}

export async function requestN8n(deviceId: string, text: string): Promise<{ expression: typeof expressions[number]; replyText?: string }> {
  if (mockN8n) {
    const commandExpressions: Record<string, typeof expressions[number]> = {
      '/happy': 'happy',
      '/curious': 'curious',
      '/thinking': 'thinking',
      '/sleepy': 'sleepy',
    }
    const command = text.trim().toLowerCase()
    const expression = commandExpressions[command]
    if (expression) return { expression }
    return { expression: 'happy', replyText: `Aku membaca: ${text}` }
  }
  const webhookUrl = process.env.N8N_WEBHOOK_URL
  if (!webhookUrl) throw new Error('Webhook n8n belum dikonfigurasi di server.')
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), webhookTimeoutMs)
  try {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    if (process.env.N8N_WEBHOOK_TOKEN) headers.Authorization = `Bearer ${process.env.N8N_WEBHOOK_TOKEN}`
    const result = await fetch(webhookUrl, { method: 'POST', headers, signal: controller.signal, body: JSON.stringify({ deviceId, text }) })
    if (!result.ok) throw new Error(`Webhook n8n merespons HTTP ${result.status}.`)
    const json: unknown = await result.json()
    const data = Array.isArray(json) ? json[0] : json
    if (!data || typeof data !== 'object' || !('expression' in data) || typeof data.expression !== 'string' || !expressions.includes(data.expression as typeof expressions[number])) {
      throw new Error('Respons webhook tidak memiliki expression yang didukung.')
    }
    if ('replyText' in data && data.replyText !== undefined && (typeof data.replyText !== 'string' || data.replyText.length > 1000)) {
      throw new Error('replyText dari webhook tidak valid.')
    }
    return {
      expression: data.expression as typeof expressions[number],
      ...('replyText' in data && typeof data.replyText === 'string' ? { replyText: data.replyText } : {}),
    }
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') throw new Error('Webhook n8n tidak merespons dalam 8 detik.', { cause: error })
    throw error
  } finally {
    clearTimeout(timeout)
  }
}

app.get('/api/devices', async (_request, response) => {
  try {
    const result = await database.query<{
      id: string; name: string; last_seen: Date | null; firmware_version: string; active_mode: string
      command_id: string | null; expression: string | null; user_text: string | null; reply_text: string | null; acknowledged_at: Date | null
    }>(`SELECT d.id, d.name, d.last_seen, d.firmware_version, d.active_mode,
       e.command_id, e.expression, e.user_text, e.reply_text, e.acknowledged_at
       FROM devices d LEFT JOIN device_expressions e ON e.device_id = d.id ORDER BY d.name, d.id`)
    const now = Date.now()
    response.json(result.rows.map((device) => ({
      id: device.id,
      name: device.name,
      status: device.last_seen && now - new Date(device.last_seen).getTime() <= onlineWindowMs ? 'Online' : 'Offline',
      last_seen: device.last_seen,
      firmware_version: device.firmware_version,
      active_mode: device.active_mode,
      latest_chat: device.command_id ? {
        id: device.command_id,
        text: device.user_text,
        replyText: device.reply_text,
        expression: device.expression,
        status: device.acknowledged_at ? 'Sisi sudah bereaksi' : 'Menunggu perangkat',
      } : null,
    })))
  } catch (error) {
    console.error('Gagal mengambil daftar perangkat:', error)
    response.status(500).json({ error: 'Gagal mengambil daftar perangkat.' })
  }
})

app.post('/api/devices/:id/heartbeat', async (request, response) => {
  const body: unknown = request.body
  if (body === null || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length !== 2 ||
    !('firmware_version' in body) || typeof body.firmware_version !== 'string' || !allowedFirmware.test(body.firmware_version) ||
    !('active_mode' in body) || typeof body.active_mode !== 'string' || !allowedModes.has(body.active_mode)) {
    response.status(400).json({ error: 'Payload harus berisi firmware_version dan active_mode yang valid.' })
    return
  }
  try {
    if (!await authenticateDevice(request.params.id, request.get('authorization'))) {
      response.status(401).json({ error: 'Token perangkat tidak valid.' })
      return
    }
    await database.query('UPDATE devices SET last_seen = now(), firmware_version = $2, active_mode = $3 WHERE id = $1', [request.params.id, body.firmware_version, body.active_mode])
    response.status(204).end()
  } catch (error) {
    console.error('Heartbeat gagal diproses:', error)
    response.status(500).json({ error: 'Heartbeat gagal diproses.' })
  }
})

app.post('/api/devices/:id/messages', (_request, response) => {
  response.status(410).json({ error: 'Endpoint pesan teks OLED lama dinonaktifkan.' })
})
app.get('/api/devices/:id/messages/pending', (_request, response) => {
  response.status(410).json({ error: 'Endpoint pesan teks OLED lama dinonaktifkan.' })
})

let n8nRequester = requestN8n
export function setN8nRequester(requester: typeof requestN8n) {
  n8nRequester = requester
}

export const chatHandler = async (request: express.Request, response: express.Response) => {
  const remote = request.socket.remoteAddress
  const local = remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1'
  if (!localActionsEnabled || !local) {
    response.status(403).json({ error: 'Chat hanya tersedia dari dashboard lokal pada mode pengujian.' })
    return
  }
  const body: unknown = request.body
  if (body === null || typeof body !== 'object' || Array.isArray(body) || !('text' in body) || typeof body.text !== 'string' || !body.text.trim() || body.text.trim().length > 1000) {
    response.status(400).json({ error: 'Pesan wajib diisi dan maksimal 1000 karakter.' })
    return
  }
  try {
    const device = await database.query('SELECT 1 FROM devices WHERE id = $1', [request.params.id])
    if (!device.rowCount) {
      response.status(404).json({ error: 'Perangkat tidak ditemukan.' })
      return
    }
    const deviceId = String(request.params.id)
    const result = await n8nRequester(deviceId, body.text.trim())
    const saved = await database.query<{ command_id: string }>(
      `INSERT INTO device_expressions (device_id, command_id, expression, user_text, reply_text, created_at, acknowledged_at)
       VALUES ($1, gen_random_uuid(), $2, $3, $4, now(), NULL)
       ON CONFLICT (device_id) DO UPDATE SET command_id = gen_random_uuid(), expression = EXCLUDED.expression,
       user_text = EXCLUDED.user_text, reply_text = EXCLUDED.reply_text, created_at = now(), acknowledged_at = NULL
       RETURNING command_id`,
      [deviceId, result.expression, body.text.trim(), result.replyText ?? null],
    )
    response.status(201).json({ id: saved.rows[0].command_id, expression: result.expression, ...(result.replyText ? { replyText: result.replyText } : {}), status: 'Menunggu perangkat' })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Respons n8n gagal diproses.'
    console.error('Percakapan Sisi gagal:', message)
    response.status(502).json({ error: `Sisi belum bisa merespons. ${message}` })
  }
}
app.post('/api/devices/:id/chat', chatHandler)

app.get('/api/devices/:id/expressions/pending', async (request, response) => {
  try {
    if (!await authenticateDevice(request.params.id, request.get('authorization'))) {
      response.status(401).json({ error: 'Token perangkat tidak valid.' })
      return
    }
    const result = await database.query<{ command_id: string; expression: string }>(
      'SELECT command_id, expression FROM device_expressions WHERE device_id = $1 AND acknowledged_at IS NULL',
      [request.params.id],
    )
    const command = result.rows[0]
    if (!command) {
      response.status(204).end()
      return
    }
    response.json({ id: command.command_id, expression: command.expression })
  } catch (error) {
    console.error('Gagal mengambil ekspresi:', error)
    response.status(500).json({ error: 'Gagal mengambil ekspresi.' })
  }
})

app.post('/api/devices/:id/expressions/:commandId/ack', async (request, response) => {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(request.params.commandId))) {
    response.status(400).json({ error: 'ID ekspresi tidak valid.' })
    return
  }
  try {
    if (!await authenticateDevice(request.params.id, request.get('authorization'))) {
      response.status(401).json({ error: 'Token perangkat tidak valid.' })
      return
    }
    const result = await database.query(
      `UPDATE device_expressions SET acknowledged_at = COALESCE(acknowledged_at, now())
       WHERE device_id = $1 AND command_id = $2`,
      [request.params.id, request.params.commandId],
    )
    if (!result.rowCount) {
      response.status(409).json({ error: 'Perintah ekspresi sudah diganti atau tidak ditemukan.' })
      return
    }
    response.status(204).end()
  } catch (error) {
    console.error('Gagal mengonfirmasi ekspresi:', error)
    response.status(500).json({ error: 'Gagal mengonfirmasi ekspresi.' })
  }
})

app.use((error: unknown, _request: express.Request, response: express.Response, next: express.NextFunction) => {
  if (error instanceof SyntaxError) {
    response.status(400).json({ error: 'JSON tidak valid.' })
    return
  }
  console.error('Kesalahan API:', error)
  response.status(500).json({ error: 'Kesalahan server.' })
  void next
})
