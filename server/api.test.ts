import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import bcrypt from 'bcryptjs'
import { after, test } from 'node:test'
import { app, database, isLocalRequest, requestN8n, setN8nRequester } from './index.js'

const originalQuery = database.query.bind(database)
let requestUser = 'account-a'
const token = 'local-test-token-that-is-long-enough'
const tokenHash = createHash('sha256').update(token).digest('hex')
const testN8nRequester = async (_deviceId: string, text: string) => {
  const commands = new Map([['/happy', 'happy'], ['/curious', 'curious'], ['/thinking', 'thinking'], ['/sleepy', 'sleepy']])
  const expression = commands.get(text.trim().toLowerCase())
  return expression
    ? { expression: expression as 'happy' | 'curious' | 'thinking' | 'sleepy' }
    : { expression: 'happy' as const, replyText: `Aku membaca: ${text}` }
}
setN8nRequester(testN8nRequester)
let lastHeartbeat: unknown[] | undefined
let renamedDevice: { id: string; name: string } = { id: 'DB-ONLINE', name: 'Sisi' }
const testAccount = { id: 'account-a', email: 'a@example.test', password_hash: await bcrypt.hash('long-test-password', 4) }

const registeredDevices = [{ id: 'DB-ONLINE', name: 'Sisi', owner_id: 'account-a' }, { id: 'DB-B', name: 'B', owner_id: 'account-b' }]

let latestExpression: { command_id: string; expression: string; user_text: string; reply_text: string | null; acknowledged_at: Date | null } | null = null

database.query = (async (text: string | { text?: string }, values?: unknown[]) => {
  const sql = typeof text === 'string' ? text : text.text ?? ''
  if (sql.includes('SELECT to_regclass')) return { rows: [{ to_regclass: 'user_sessions' }], rowCount: 1 } as never
  if (sql.includes('SELECT sid, sess FROM "user_sessions"')) return { rows: [], rowCount: 0 } as never
  if (sql.includes('SELECT id, email, password_hash FROM accounts')) return { rows: [testAccount], rowCount: 1 } as never
  if (sql.includes('SELECT d.id, d.name')) return { rows: registeredDevices.filter((device) => device.owner_id === values?.[0]).map((device) => ({ ...device, id: device.id === renamedDevice.id ? renamedDevice.id : device.id, name: device.id === renamedDevice.id ? renamedDevice.name : device.name, last_seen: new Date(), firmware_version: '1.0.0', active_mode: 'normal', command_id: device.id === renamedDevice.id ? latestExpression?.command_id ?? null : null, expression: device.id === renamedDevice.id ? latestExpression?.expression ?? null : null, user_text: device.id === renamedDevice.id ? latestExpression?.user_text ?? null : null, reply_text: device.id === renamedDevice.id ? latestExpression?.reply_text ?? null : null, acknowledged_at: device.id === renamedDevice.id ? latestExpression?.acknowledged_at ?? null : null })), rowCount: registeredDevices.filter((device) => device.owner_id === values?.[0]).length } as never
  if (sql.includes('SELECT token_hash')) {
    return { rows: [{ token_hash: tokenHash }], rowCount: 1 } as never
  }
  if (sql.includes('UPDATE devices SET name')) {
    if (values?.[0] !== renamedDevice.id || values?.[2] !== 'account-a') return { rows: [], rowCount: 0 } as never
    renamedDevice = { id: renamedDevice.id, name: String(values?.[1]) }
    return { rows: [renamedDevice], rowCount: 1 } as never
  }
  if (sql.includes('UPDATE devices SET last_seen')) {
    lastHeartbeat = values
    return { rows: [], rowCount: 1 } as never
  }
  if (sql.includes('SELECT 1 FROM devices') && sql.includes('owner_id')) return { rows: [{ '?column?': 1 }], rowCount: values?.[1] === 'account-a' ? 1 : 0 } as never
  if (sql.includes('SELECT 1 FROM devices')) return { rows: [{ '?column?': 1 }], rowCount: 1 } as never
  if (sql.includes('INSERT INTO device_expressions')) {
    latestExpression = { command_id: randomUUID(), expression: String(values?.[1]), user_text: String(values?.[2]), reply_text: values?.[3] ? String(values[3]) : null, acknowledged_at: null }
    return { rows: [{ command_id: latestExpression.command_id }], rowCount: 1 } as never
  }
  if (sql.includes('SELECT command_id, expression FROM device_expressions')) {
    return { rows: latestExpression && !latestExpression.acknowledged_at ? [latestExpression] : [], rowCount: latestExpression && !latestExpression.acknowledged_at ? 1 : 0 } as never
  }
  if (sql.includes('UPDATE device_expressions SET acknowledged_at')) {
    if (!latestExpression || latestExpression.command_id !== values?.[1]) return { rows: [], rowCount: 0 } as never
    latestExpression.acknowledged_at ??= new Date()
    return { rows: [], rowCount: 1 } as never
  }
  throw new Error(`Unexpected query: ${sql}`)
}) as typeof database.query

const server = app.listen(0)
await new Promise<void>((resolve) => server.once('listening', resolve))
const address = server.address()
if (!address || typeof address === 'string') throw new Error('Test server did not bind TCP port')
const baseUrl = `http://127.0.0.1:${address.port}`
let sessionCookie = ''
async function apiFetch(path: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers)
  if (sessionCookie) headers.set('cookie', sessionCookie)
  headers.set('x-test-user', requestUser)
    const response = await fetch(`${baseUrl}${path}`, { ...init, headers })
  const cookie = response.headers.get('set-cookie')
  if (cookie) sessionCookie = cookie.split(';')[0]
  return response
}
const login = async () => {
  const response = await apiFetch('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: testAccount.email, password: 'long-test-password' }) })
  assert.equal(response.status, 200)
}
await login()

after(async () => {
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
  database.query = originalQuery
  setN8nRequester(requestN8n)
})

test('account registration validates email and password', async () => {
  const invalid = await apiFetch('/api/auth/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'bad', password: 'short' }) })
  assert.equal(invalid.status, 400)
})

test('heartbeat rejects a wrong token', async () => {
  const response = await fetch(`${baseUrl}/api/devices/DB-TEST/heartbeat`, {
    method: 'POST',
    headers: { authorization: 'Bearer wrong-token', 'content-type': 'application/json' },
    body: JSON.stringify({ firmware_version: '1.0.0', active_mode: 'normal' }),
  })
  assert.equal(response.status, 401)
})

test('heartbeat rejects invalid mode', async () => {
  const response = await fetch(`${baseUrl}/api/devices/DB-TEST/heartbeat`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ firmware_version: '1.0.0', active_mode: 'invalid' }),
  })
  assert.equal(response.status, 400)
})

test('local profile rename trims the name and preserves device ID', async () => {
  const response = await apiFetch('/api/devices/DB-ONLINE/profile', {
    method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: '  Momo  ' }),
  })
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { id: 'DB-ONLINE', name: 'Momo' })
  const devices = await (await apiFetch('/api/devices')).json() as Array<{ id: string; name: string }>
  assert.equal(devices[0].id, 'DB-ONLINE')
  assert.equal(devices[0].name, 'Momo')
})

test('profile rename validates name and enforces account ownership', async () => {
  const send = (name: string) => apiFetch('/api/devices/DB-ONLINE/profile', {
    method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name }),
  })
  assert.equal((await send('   ')).status, 400)
  assert.equal((await send('x'.repeat(25))).status, 400)
  requestUser = 'account-b'
  assert.equal((await send('Milik akun lain')).status, 404)
  requestUser = 'account-a'
  assert.equal(isLocalRequest('203.0.113.8'), false)
})

test('valid heartbeat returns 204 and updates metadata', async () => {
  const response = await fetch(`${baseUrl}/api/devices/DB-TEST/heartbeat`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ firmware_version: '1.2.3', active_mode: 'focus' }),
  })
  assert.equal(response.status, 204)
  assert.deepEqual(lastHeartbeat, ['DB-TEST', '1.2.3', 'focus'])
})

test('device list applies the 90-second threshold, excludes token data, and scopes by owner', async () => {
  const response = await apiFetch('/api/devices')
  assert.equal(response.status, 200)
  const body = await response.json() as Array<Record<string, unknown>>
  assert.equal(body[0].status, 'Online')
  assert.equal('token_hash' in body[0], false)
  assert.equal('token' in body[0], false)
  assert.equal(body.some((device) => device.id === 'DB-B'), false)
  requestUser = 'account-b'
  const otherAccount = await (await apiFetch('/api/devices')).json() as Array<{ id: string }>
  assert.deepEqual(otherAccount.map((device) => device.id), ['DB-B'])
  requestUser = 'account-a'
})

test('legacy OLED text endpoint is disabled', async () => {
  const response = await fetch(`${baseUrl}/api/devices/DB-ONLINE/messages/pending`, { headers: { authorization: `Bearer ${token}` } })
  assert.equal(response.status, 410)
})

test('mock chat enforces ownership and ESP can fetch and acknowledge with its bearer token', async () => {
  requestUser = 'account-b'
  const forbiddenChat = await apiFetch('/api/devices/DB-ONLINE/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'Tidak boleh' }) })
  assert.equal(forbiddenChat.status, 404)
  requestUser = 'account-a'
  const chat = await apiFetch('/api/devices/DB-ONLINE/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'Hai Sisi' }) })
  assert.equal(chat.status, 201)
  const result = await chat.json() as { id: string; expression: string; replyText: string; status: string }
  assert.equal(result.expression, 'happy')
  assert.equal(result.replyText, 'Aku membaca: Hai Sisi')
  assert.equal(result.status, 'Menunggu perangkat')

  const invalidToken = await fetch(`${baseUrl}/api/devices/DB-ONLINE/expressions/pending`, { headers: { authorization: 'Bearer salah' } })
  assert.equal(invalidToken.status, 401)
  const pending = await fetch(`${baseUrl}/api/devices/DB-ONLINE/expressions/pending`, { headers: { authorization: `Bearer ${token}` } })
  assert.equal(pending.status, 200)
  const command = await pending.json() as { id: string; expression: string; text?: string }
  assert.equal(command.id, result.id)
  assert.equal(command.expression, 'happy')
  assert.equal('text' in command, false)

  const ackUrl = `${baseUrl}/api/devices/DB-ONLINE/expressions/${command.id}/ack`
  const ack = () => fetch(ackUrl, { method: 'POST', headers: { authorization: `Bearer ${token}` } })
  assert.equal((await ack()).status, 204)
  assert.equal((await ack()).status, 204)
  const devices = await (await apiFetch('/api/devices')).json() as Array<{ latest_chat: { status: string } }>
  assert.equal(devices[0].latest_chat.status, 'Sisi sudah bereaksi')
})

test('stale expression ACK cannot acknowledge replacement command', async () => {
  const send = (text: string) => apiFetch('/api/devices/DB-ONLINE/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text }) })
  const first = await send('Pertama')
  const oldId = (await first.json() as { id: string }).id
  const second = await send('Kedua')
  const newId = (await second.json() as { id: string }).id
  assert.notEqual(oldId, newId)
  const stale = await fetch(`${baseUrl}/api/devices/DB-ONLINE/expressions/${oldId}/ack`, { method: 'POST', headers: { authorization: `Bearer ${token}` } })
  assert.equal(stale.status, 409)
  const pending = await fetch(`${baseUrl}/api/devices/DB-ONLINE/expressions/pending`, { headers: { authorization: `Bearer ${token}` } })
  assert.equal((await pending.json() as { id: string }).id, newId)
})

test('development mock supports the four exact expression commands after trim/lowercase', async () => {
  const cases = [
    [' /HAPPY ', 'happy'],
    ['/CuRiOuS', 'curious'],
    ['  /THINKING  ', 'thinking'],
    ['/sleepy', 'sleepy'],
  ] as const
  for (const [text, expected] of cases) {
    const response = await apiFetch('/api/devices/DB-ONLINE/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text }) })
    assert.equal(response.status, 201)
    const payload = await response.json() as { expression: string; replyText?: string }
    assert.equal(payload.expression, expected)
    assert.equal(payload.replyText, undefined)
  }
})

test('chat validates optional history and forwards it to the requester', async () => {
  const history = [
    { role: 'user', text: 'Pesan awal' },
    { role: 'assistant', text: 'Balasan awal' },
  ]
  let receivedHistory: unknown
  setN8nRequester(async (_deviceId, _text, requestHistory) => {
    receivedHistory = requestHistory
    return { expression: 'happy', replyText: 'Balasan berikutnya' }
  })
  const send = (payload: unknown) => apiFetch('/api/devices/DB-ONLINE/chat', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload),
  })
  const invalid = await send({ text: 'Halo', history: [{ role: 'system', text: 'tidak boleh' }] })
  assert.equal(invalid.status, 400)
  assert.equal(receivedHistory, undefined)

  const response = await send({ text: 'Lanjut', history })
  assert.equal(response.status, 201)
  assert.deepEqual(receivedHistory, history)
  setN8nRequester(testN8nRequester)
})

test('chat trims history to complete recent pairs under 3000 characters', async () => {
  let receivedHistory: Array<{ role: string; text: string }> | undefined
  setN8nRequester(async (_deviceId, _text, history) => {
    receivedHistory = history
    return { expression: 'happy', replyText: 'Balasan' }
  })
  const history = [
    { role: 'user', text: 'u'.repeat(550) }, { role: 'assistant', text: 'a'.repeat(550) },
    { role: 'user', text: 'v'.repeat(550) }, { role: 'assistant', text: 'b'.repeat(550) },
    { role: 'user', text: 'w'.repeat(550) }, { role: 'assistant', text: 'c'.repeat(550) },
  ]
  const response = await apiFetch('/api/devices/DB-ONLINE/chat', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'pertanyaan baru', history }),
  })
  assert.equal(response.status, 201)
  assert.deepEqual(receivedHistory, history.slice(2))
  assert.equal(receivedHistory?.reduce((sum, message) => sum + message.text.length, 0), 2200)
  setN8nRequester(testN8nRequester)
})

test('ordinary development mock text keeps the default reply', async () => {
  const invalid = await apiFetch('/api/devices/DB-ONLINE/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: ' ' }) })
  assert.equal(invalid.status, 400)
  const response = await apiFetch('/api/devices/DB-ONLINE/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'Apa kabar?' }) })
  assert.equal(response.status, 201)
  const payload = await response.json() as { expression: string; replyText: string }
  assert.equal(payload.expression, 'happy')
  assert.equal(payload.replyText, 'Aku membaca: Apa kabar?')
})

test('chat reports webhook failure clearly and preserves existing command', async () => {
  const existingId = latestExpression?.command_id
  setN8nRequester(async () => { throw new Error('Webhook n8n tidak merespons dalam 8 detik.') })
  const response = await apiFetch('/api/devices/DB-ONLINE/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'Tolong jawab' }) })
  assert.equal(response.status, 502)
  const payload = await response.json() as { error: string }
  assert.match(payload.error, /Sisi belum bisa merespons/)
  assert.match(payload.error, /8 detik/)
  assert.equal(latestExpression?.command_id, existingId)
})
