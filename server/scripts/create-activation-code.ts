import 'dotenv/config'
import { createHash, randomBytes } from 'node:crypto'
import { pool } from '../db/pool.js'

const deviceId = process.argv[2]
if (process.env.NODE_ENV === 'production') throw new Error('Pembuatan kode aktivasi dibatasi untuk development lokal.')
if (!process.env.ADMIN_LOCAL_SECRET) throw new Error('ADMIN_LOCAL_SECRET wajib diatur untuk aksi admin lokal.')
if (!deviceId) throw new Error('Gunakan: npm run activation:create -- <DEVICE_ID>')
const code = randomBytes(9).toString('hex').toUpperCase()
try {
  const result = await pool.query('SELECT 1 FROM devices WHERE id = $1', [deviceId])
  if (!result.rowCount) throw new Error('Device ID belum terdaftar. Jalankan seed atau daftarkan perangkat terlebih dahulu.')
  await pool.query('INSERT INTO activation_codes (device_id, code_hash) VALUES ($1, $2)', [deviceId, createHash('sha256').update(code).digest('hex')])
  console.log(`Kode aktivasi (tampilkan dan bagikan sekali): ${code}`)
} finally {
  await pool.end()
}
