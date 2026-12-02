import { createHash } from 'node:crypto'
import { pool } from '../db/pool.js'

const { DEVICE_ID, DEVICE_NAME, DEVICE_TOKEN } = process.env
if (!DEVICE_ID || !DEVICE_NAME || !DEVICE_TOKEN || DEVICE_TOKEN.length < 24) {
  throw new Error('DEVICE_ID, DEVICE_NAME, dan DEVICE_TOKEN (minimal 24 karakter) wajib diatur di .env')
}

const tokenHash = createHash('sha256').update(DEVICE_TOKEN, 'utf8').digest('hex')

try {
  await pool.query(
    `INSERT INTO devices (id, name, token_hash)
     VALUES ($1, $2, $3)
     ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, token_hash = EXCLUDED.token_hash`,
    [DEVICE_ID, DEVICE_NAME, tokenHash],
  )
  console.log(`Seed perangkat lokal selesai: ${DEVICE_ID}`)
} catch (error) {
  console.error('Seed gagal:', error)
  process.exitCode = 1
} finally {
  await pool.end()
}
