import 'dotenv/config'
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import bcrypt from 'bcryptjs'
import express from 'express'
import session from 'express-session'
import connectPgSimple from 'connect-pg-simple'
import type { Pool } from 'pg'
import { pool } from './db/pool.js'

declare module 'express-session' { interface SessionData { userId?: string } }

const PgSessionStore = connectPgSimple(session)

export const database: Pick<Pool, 'query'> = pool
export const app = express()
app.disable('x-powered-by')
app.use(express.json({ limit: '4kb', type: 'application/json' }))
app.set('trust proxy', 1)
app.use(session({
  name: 'deskbuddy.sid',
  ...(process.env.NODE_ENV === 'test' || process.argv.some((argument) => argument.endsWith('api.test.ts')) ? {} : { store: new PgSessionStore({ pool, tableName: 'user_sessions', createTableIfMissing: true }) }),
  secret: process.env.SESSION_SECRET ?? (process.env.NODE_ENV === 'production' ? (() => { throw new Error('SESSION_SECRET wajib di production.') })() : 'deskbuddy-local-development-session-secret-change-this'),
  resave: false,
  saveUninitialized: false,
  cookie: { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', maxAge: 7 * 24 * 60 * 60 * 1000 },
}))
if (process.env.NODE_ENV === 'test' || process.argv.some((argument) => argument.endsWith('api.test.ts'))) app.use((request, _response, next) => { request.session.userId = request.get('x-test-user') || 'account-a'; next() })

function establishUserSession(request: express.Request, userId: string, callback: (error?: unknown) => void) {
  request.session.regenerate((error) => {
    if (error) { callback(error); return }
    request.session.userId = userId
    request.session.save(callback)
  })
}

const requireUser: express.RequestHandler = (request, response, next) => {
  if (!request.session.userId) { response.status(401).json({ error: 'Masuk untuk melanjutkan.' }); return }
  next()
}

const requireLocalUser: express.RequestHandler = (request, response, next) => {
  if (process.env.NODE_ENV === 'production' || !isLocalRequest(request.socket.remoteAddress)) { response.status(403).json({ error: 'Aksi ini hanya tersedia pada lingkungan pengujian lokal.' }); return }
  if (!request.session.userId) { response.status(401).json({ error: 'Masuk untuk melanjutkan.' }); return }
  next()
}

app.post('/api/auth/register', async (request, response) => {
  const { email, password } = request.body ?? {}
  if (typeof email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()) || typeof password !== 'string' || password.length < 10 || password.length > 128) {
    response.status(400).json({ error: 'Email tidak valid atau kata sandi harus berisi 10–128 karakter.' }); return
  }
  try {
    const hash = await bcrypt.hash(password, 12)
    const created = await database.query<{ id: string }>('INSERT INTO accounts (email, password_hash) VALUES (lower($1), $2) ON CONFLICT (email) DO NOTHING RETURNING id', [email.trim(), hash])
    if (!created.rowCount) { response.status(409).json({ error: 'Email sudah terdaftar.' }); return }
    establishUserSession(request, created.rows[0].id, (error) => {
      if (error) { console.error('Gagal membuat sesi:', error); response.status(500).json({ error: 'Sesi belum dapat dibuat.' }); return }
      response.status(201).json({ id: created.rows[0].id, email: email.trim().toLowerCase() })
    })
  } catch (error) { console.error('Pendaftaran gagal:', error); response.status(500).json({ error: 'Pendaftaran belum dapat diproses.' }) }
})

app.post('/api/auth/login', async (request, response) => {
  const { email, password } = request.body ?? {}
  if (typeof email !== 'string' || typeof password !== 'string') { response.status(400).json({ error: 'Email dan kata sandi wajib diisi.' }); return }
  try {
    const result = await database.query<{ id: string; email: string; password_hash: string }>('SELECT id, email, password_hash FROM accounts WHERE email = lower($1)', [email.trim()])
    const account = result.rows[0]
    if (!account || !await bcrypt.compare(password, account.password_hash)) { response.status(401).json({ error: 'Email atau kata sandi salah.' }); return }
    establishUserSession(request, account.id, (error) => {
      if (error) { console.error('Gagal membuat sesi:', error); response.status(500).json({ error: 'Sesi belum dapat dibuat.' }); return }
      response.json({ id: account.id, email: account.email })
    })
  } catch (error) { console.error('Login gagal:', error); response.status(500).json({ error: 'Login belum dapat diproses.' }) }
})

app.post('/api/auth/logout', requireUser, (request, response, next) => request.session.destroy((error) => {
  if (error) { next(error); return }
  response.clearCookie('deskbuddy.sid', { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production' })
  response.status(204).end()
}))
app.get('/api/auth/me', requireUser, (request, response) => response.json({ id: request.session.userId }))

app.post('/api/activation-codes', async (request, response) => {
  if (process.env.NODE_ENV === 'production' || process.env.ADMIN_LOCAL_SECRET === undefined || request.get('x-admin-secret') !== process.env.ADMIN_LOCAL_SECRET) { response.status(403).json({ error: 'Pembuatan kode hanya tersedia untuk admin lokal.' }); return }
  const { deviceId } = request.body ?? {}
  if (typeof deviceId !== 'string' || !deviceId.trim()) { response.status(400).json({ error: 'Device ID wajib diisi.' }); return }
  const code = randomBytes(9).toString('hex').toUpperCase()
  try {
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      const exists = await client.query('SELECT 1 FROM devices WHERE id = $1 FOR UPDATE', [deviceId.trim()])
      if (!exists.rowCount) { await client.query('ROLLBACK'); response.status(404).json({ error: 'Device ID belum terdaftar.' }); return }
      await client.query('INSERT INTO activation_codes (device_id, code_hash) VALUES ($1, $2)', [deviceId.trim(), createHash('sha256').update(code).digest('hex')])
      await client.query('COMMIT')
    } finally { client.release() }
    response.status(201).json({ code })
  } catch (error) { console.error('Pembuatan kode aktivasi gagal:', error); response.status(500).json({ error: 'Kode aktivasi belum dapat dibuat.' }) }
})

app.post('/api/activation/claim', requireUser, async (request, response) => {
  const { code } = request.body ?? {}
  if (typeof code !== 'string' || code.trim().length !== 18) { response.status(400).json({ error: 'Masukkan kode aktivasi 18 karakter.' }); return }
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const claimed = await client.query<{ id: string; name: string }>(
      `UPDATE devices d SET owner_id = $2 FROM activation_codes c
       WHERE c.device_id = d.id AND c.code_hash = $1 AND c.used_at IS NULL
         AND d.owner_id IS NULL
       RETURNING d.id, d.name`,
      [createHash('sha256').update(code.trim().toUpperCase()).digest('hex'), request.session.userId],
    )
    if (!claimed.rowCount) { await client.query('ROLLBACK'); response.status(400).json({ error: 'Kode tidak valid atau sudah digunakan.' }); return }
    const marked = await client.query('UPDATE activation_codes SET used_at = now(), used_by = $2 WHERE device_id = $1 AND code_hash = $3 AND used_at IS NULL', [claimed.rows[0].id, request.session.userId, createHash('sha256').update(code.trim().toUpperCase()).digest('hex')])
    if (!marked.rowCount) { await client.query('ROLLBACK'); response.status(400).json({ error: 'Kode tidak valid atau sudah digunakan.' }); return }
    await client.query('COMMIT')
    response.status(201).json({ id: claimed.rows[0].id, name: claimed.rows[0].name })
  } catch (error) { await client.query('ROLLBACK'); console.error('Aktivasi gagal:', error); response.status(500).json({ error: 'Aktivasi belum dapat diproses.' }) }
  finally { client.release() }
})

const allowedFirmware = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/
const allowedModes = new Set(['normal', 'focus', 'quiet'])
const expressions = ['happy', 'curious', 'thinking', 'sleepy'] as const
const onlineWindowMs = 90_000
const localActionsEnabled = process.env.NODE_ENV !== 'production'
const mockN8n = localActionsEnabled && process.env.N8N_MOCK !== 'false'
const webhookTimeoutMs = 8_000
const maxHistoryPairs = 3
const maxHistoryCharacters = 3_000

export function isLocalRequest(remote: string | undefined): boolean {
  return localActionsEnabled && (remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1')
}

async function authenticateDevice(deviceId: string, authorization: string | undefined): Promise<boolean> {
  const match = authorization?.match(/^Bearer ([^\s]+)$/)
  if (!match) return false
  const providedHash = createHash('sha256').update(match[1], 'utf8').digest()
  const result = await database.query<{ token_hash: string }>('SELECT token_hash FROM devices WHERE id = $1', [deviceId])
  const stored = result.rows[0]?.token_hash
  const storedHash = stored && /^[a-f0-9]{64}$/i.test(stored) ? Buffer.from(stored, 'hex') : null
  return Boolean(storedHash && storedHash.length === providedHash.length && timingSafeEqual(storedHash, providedHash))
}

export interface ChatHistoryMessage {
  role: 'user' | 'assistant'
  text: string
}

function limitChatHistory(history: ChatHistoryMessage[]): ChatHistoryMessage[] {
  const pairs: ChatHistoryMessage[][] = []
  for (let index = 0; index < history.length; index += 2) pairs.push(history.slice(index, index + 2))
  const recent = pairs.slice(-maxHistoryPairs)
  let totalCharacters = recent.reduce((total, pair) => total + pair.reduce((sum, message) => sum + message.text.length, 0), 0)
  while (recent.length && totalCharacters > maxHistoryCharacters) {
    const oldest = recent.shift()!
    totalCharacters -= oldest.reduce((sum, message) => sum + message.text.length, 0)
  }
  return recent.flat()
}

export async function requestN8n(deviceId: string, text: string, history?: ChatHistoryMessage[]): Promise<{ expression: typeof expressions[number]; replyText?: string }> {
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
    const result = await fetch(webhookUrl, { method: 'POST', headers, signal: controller.signal, body: JSON.stringify({ deviceId, text, ...(history ? { history } : {}) }) })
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

app.get('/api/devices', requireUser, async (request, response) => {
  try {
    const result = await database.query<{
      id: string; name: string; last_seen: Date | null; firmware_version: string; active_mode: string
      command_id: string | null; expression: string | null; user_text: string | null; reply_text: string | null; acknowledged_at: Date | null
    }>(`SELECT d.id, d.name, d.last_seen, d.firmware_version, d.active_mode,
       e.command_id, e.expression, e.user_text, e.reply_text, e.acknowledged_at
       FROM devices d LEFT JOIN device_expressions e ON e.device_id = d.id WHERE d.owner_id = $1 ORDER BY d.name, d.id`, [request.session.userId])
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

app.patch('/api/devices/:id/profile', requireUser, async (request, response) => {
  const body: unknown = request.body
  if (body === null || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length !== 1 ||
    !('name' in body) || typeof body.name !== 'string' || body.name.trim().length < 1 || body.name.trim().length > 24) {
    response.status(400).json({ error: 'Nama panggilan harus berisi 1–24 karakter.' })
    return
  }
  try {
    const result = await database.query<{ id: string; name: string }>(
      'UPDATE devices SET name = $2 WHERE id = $1 AND owner_id = $3 RETURNING id, name',
      [request.params.id, body.name.trim(), request.session.userId],
    )
    if (!result.rowCount) {
      response.status(404).json({ error: 'Perangkat tidak ditemukan.' })
      return
    }
    response.json(result.rows[0])
  } catch (error) {
    console.error('Gagal menyimpan profil perangkat:', error)
    response.status(500).json({ error: 'Profil belum dapat disimpan. Coba lagi.' })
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
  const body: unknown = request.body
  if (body === null || typeof body !== 'object' || Array.isArray(body) || !('text' in body) || typeof body.text !== 'string' || !body.text.trim() || body.text.trim().length > 1000) {
    response.status(400).json({ error: 'Pesan wajib diisi dan maksimal 1000 karakter.' })
    return
  }
  const history = 'history' in body ? body.history : undefined
  if (history !== undefined && (!Array.isArray(history) || history.length > 6 || history.length % 2 !== 0 || history.some((message, index) =>
    message === null || typeof message !== 'object' || Array.isArray(message) ||
    !('role' in message) || message.role !== (index % 2 === 0 ? 'user' : 'assistant') ||
    !('text' in message) || typeof message.text !== 'string' || !message.text.trim() || message.text.length > 1000
  ))) {
    response.status(400).json({ error: 'History harus berisi maksimal 6 pesan user/assistant dengan teks 1–1000 karakter.' })
    return
  }
  try {
    const device = await database.query('SELECT 1 FROM devices WHERE id = $1 AND owner_id = $2', [request.params.id, request.session.userId])
    if (!device.rowCount) {
      response.status(404).json({ error: 'Perangkat tidak ditemukan.' })
      return
    }
    const deviceId = String(request.params.id)
    const normalizedHistory = history === undefined ? undefined : limitChatHistory(history as ChatHistoryMessage[])
    const result = await n8nRequester(deviceId, body.text.trim(), normalizedHistory)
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
app.post('/api/devices/:id/chat', requireLocalUser, chatHandler)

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
