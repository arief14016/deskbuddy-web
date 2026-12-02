import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { after, test } from 'node:test'
import { app, database, requestN8n, setN8nRequester } from './index.js'

const originalQuery = database.query.bind(database)
const token = 'local-test-token-that-is-long-enough'
const tokenHash = createHash('sha256').update(token).digest('hex')
let lastHeartbeat: unknown[] | undefined
let latestExpression: { command_id: string; expression: string; user_text: string; reply_text: string | null; acknowledged_at: Date | null } | null = null

database.query = (async (text: string | { text?: string }, values?: unknown[]) => {
  const sql = typeof text === 'string' ? text : text.text ?? ''
  if (sql.includes('SELECT token_hash')) {
    return { rows: [{ token_hash: tokenHash }], rowCount: 1 } as never
  }
  if (sql.includes('UPDATE devices SET last_seen')) {
    lastHeartbeat = values
    return { rows: [], rowCount: 1 } as never
  }
  if (sql.includes('SELECT d.id, d.name')) {
    return { rows: [{ id: 'DB-ONLINE', name: 'Online device', last_seen: new Date(Date.now() - 30_000), firmware_version: '1.0.0', active_mode: 'normal', command_id: latestExpression?.command_id ?? null, expression: latestExpression?.expression ?? null, user_text: latestExpression?.user_text ?? null, reply_text: latestExpression?.reply_text ?? null, acknowledged_at: latestExpression?.acknowledged_at ?? null }], rowCount: 1 } as never
  }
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

after(async () => {
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
  database.query = originalQuery
  setN8nRequester(requestN8n)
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

test('valid heartbeat returns 204 and updates metadata', async () => {
  const response = await fetch(`${baseUrl}/api/devices/DB-TEST/heartbeat`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ firmware_version: '1.2.3', active_mode: 'focus' }),
  })
  assert.equal(response.status, 204)
  assert.deepEqual(lastHeartbeat, ['DB-TEST', '1.2.3', 'focus'])
})

test('device list applies the 90-second threshold and excludes token data', async () => {
  const response = await fetch(`${baseUrl}/api/devices`)
  assert.equal(response.status, 200)
  const body = await response.json() as Array<Record<string, unknown>>
  assert.equal(body[0].status, 'Online')
  assert.equal('token_hash' in body[0], false)
  assert.equal('token' in body[0], false)
})

test('legacy OLED text endpoint is disabled', async () => {
  const response = await fetch(`${baseUrl}/api/devices/DB-ONLINE/messages/pending`, { headers: { authorization: `Bearer ${token}` } })
  assert.equal(response.status, 410)
})

test('mock chat creates latest expression and ESP can fetch and acknowledge it', async () => {
  const chat = await fetch(`${baseUrl}/api/devices/DB-ONLINE/chat`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'Hai Sisi' }) })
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
  const devices = await (await fetch(`${baseUrl}/api/devices`)).json() as Array<{ latest_chat: { status: string } }>
  assert.equal(devices[0].latest_chat.status, 'Sisi sudah bereaksi')
})

test('stale expression ACK cannot acknowledge replacement command', async () => {
  const send = (text: string) => fetch(`${baseUrl}/api/devices/DB-ONLINE/chat`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text }) })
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
    const response = await fetch(`${baseUrl}/api/devices/DB-ONLINE/chat`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text }) })
    assert.equal(response.status, 201)
    const payload = await response.json() as { expression: string; replyText?: string }
    assert.equal(payload.expression, expected)
    assert.equal(payload.replyText, undefined)
  }
})

test('ordinary development mock text keeps the default reply', async () => {
  const invalid = await fetch(`${baseUrl}/api/devices/DB-ONLINE/chat`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: ' ' }) })
  assert.equal(invalid.status, 400)
  const response = await fetch(`${baseUrl}/api/devices/DB-ONLINE/chat`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'Apa kabar?' }) })
  assert.equal(response.status, 201)
  const payload = await response.json() as { expression: string; replyText: string }
  assert.equal(payload.expression, 'happy')
  assert.equal(payload.replyText, 'Aku membaca: Apa kabar?')
})

test('chat reports webhook failure clearly and preserves existing command', async () => {
  const existingId = latestExpression?.command_id
  setN8nRequester(async () => { throw new Error('Webhook n8n tidak merespons dalam 8 detik.') })
  const response = await fetch(`${baseUrl}/api/devices/DB-ONLINE/chat`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'Tolong jawab' }) })
  assert.equal(response.status, 502)
  const payload = await response.json() as { error: string }
  assert.match(payload.error, /Sisi belum bisa merespons/)
  assert.match(payload.error, /8 detik/)
  assert.equal(latestExpression?.command_id, existingId)
})
