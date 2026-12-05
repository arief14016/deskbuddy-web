# DeskBuddy

Prototipe lokal DeskBuddy: React, TypeScript, Vite, Tailwind CSS, Node.js/Express, dan PostgreSQL. Dashboard “Ngobrol dengan Sisi” menampilkan percakapan, tombol ekspresi, serta pratinjau mata Sisi yang responsif. Balasan n8n tampil di web, sedangkan perangkat fisik menerima ekspresi. Status ekspresi berubah menjadi tampil setelah perangkat mengirim ACK.

Dashboard memakai akun email/kata sandi dengan hash bcrypt dan cookie sesi HttpOnly. Setiap permintaan web hanya melihat perangkat yang dimiliki akun aktif; status `Online` dihitung jika heartbeat terakhir berumur paling lama 90 detik. Aksi chat/rename tetap dibatasi ke localhost pada mode non-production.

## Prasyarat

Node.js dan PostgreSQL lokal. Buat database kosong bernama `deskbuddy_local` (misalnya `createdb deskbuddy_local`) dan siapkan kredensial lokal yang sesuai.

## Setup

```bash
npm install
```

Buat file `.env` lokal (jangan commit) dari `.env.example`, lalu isi `DATABASE_URL`, `SESSION_SECRET`, `ADMIN_LOCAL_SECRET`, `DEVICE_ID`, `DEVICE_NAME`, dan `DEVICE_TOKEN`. `SESSION_SECRET` wajib di production dan harus berupa nilai acak kuat. Token perangkat untuk seed minimal 24 karakter. Tambahkan `N8N_MOCK=true` untuk mencoba chat tanpa webhook. Untuk webhook nyata, isi `N8N_MOCK=false` dan `N8N_WEBHOOK_URL`; `N8N_WEBHOOK_TOKEN` opsional. Jangan gunakan token contoh pada perangkat nyata.

Jalankan migration dan seed:

```bash
npm run db:migrate
npm run db:seed
```

Jalankan API dan Vite di dua terminal:

```bash
npm run api
npm run dev
```

Buka URL Vite. Proxy `/api` meneruskan request ke API pada `localhost:3001` (port dapat diubah melalui `API_PORT`).

## Akun, kepemilikan, dan aktivasi

Migration `004_accounts_ownership_activation.sql` menambahkan akun, pemilik aktif perangkat, dan hash kode aktivasi. Jalankan `npm run db:migrate` setelah mengisi `.env`; perangkat yang telah di-seed tetap belum dimiliki hingga diklaim. Akun baru dibuat melalui layar masuk/daftar. Password minimal 10 karakter; cookie sesi HttpOnly, SameSite=Lax, Secure hanya di production (HTTPS).

Buat kode sekali pakai untuk perangkat yang sudah terdaftar, hanya dari admin lokal. Nilai kode asli hanya dicetak sekali:

```bash
npm run activation:create -- DB-C3-0001
```

Perintah ini membutuhkan `ADMIN_LOCAL_SECRET` di konfigurasi lokal. Kode disimpan sebagai SHA-256 hash. Pengguna masuk, memasukkan kode di “Tambah DeskBuddy”, lalu diarahkan ke Edit profil. Kode salah/terpakai memberi pesan umum. Klaim update pemilik dan tandai kode terpakai dilakukan dalam transaksi; Device ID dan token perangkat tidak berubah.

Dashboard list, profil, chat, serta ekspresi pengguna dibatasi berdasarkan `owner_id`. API ESP32 heartbeat, pending, dan ACK tetap memakai Bearer token perangkat dan tidak bergantung pada sesi pengguna.

## Chat lokal

Dengan `N8N_MOCK=true` (default saat development), kirim pesan dari kotak chat atau pilih Senang, Penasaran, Berpikir, maupun Mengantuk. Mock membalas dengan teks uji. Perangkat offline tetap dapat menggunakan layanan chat; ekspresi akan menunggu sampai ESP32 mengambilnya. Gunakan `npm run test:api` untuk memverifikasi mock, kontrak perangkat, ACK, dan penanganan kegagalan webhook.

## Heartbeat perangkat

`POST /api/devices/:id/heartbeat` menerima `Authorization: Bearer <DEVICE_TOKEN>` dan JSON dengan `firmware_version` serta `active_mode` (`normal`, `focus`, atau `quiet`). Server menyimpan waktu `last_seen`; jangan kirim timestamp dari perangkat.

## Ngobrol dengan Sisi / n8n

Dashboard mengirim chat ke Node API, tidak langsung ke n8n. Saat development `N8N_MOCK=true` adalah default dan menghasilkan ekspresi `happy` serta balasan mock, sehingga alur UI dapat dicoba tanpa webhook. Untuk webhook sungguhan, atur `N8N_MOCK=false`, `N8N_WEBHOOK_URL`, dan opsional `N8N_WEBHOOK_TOKEN` di `.env`. Rahasia hanya dibaca server. Request ke webhook berbentuk `{ "deviceId": "...", "text": "..." }`; respons harus `{ "expression": "happy|curious|thinking|sleepy", "replyText": "..." }`, dengan `replyText` opsional. Timeout webhook 8 detik; kegagalan ditampilkan sebagai error pada chat dan tidak mengganti ekspresi pending sebelumnya.

Aksi chat memerlukan sesi pemilik dan hanya tersedia pada request loopback non-production. Rename profil memerlukan sesi pemilik. Pembuatan kode via API admin menggunakan `x-admin-secret: <ADMIN_LOCAL_SECRET>`; CLI lokal adalah cara yang disarankan. Jangan ekspos API development ini ke jaringan publik. UI tidak mengirim token perangkat.

## Kontrak ekspresi ESP32

ESP32 menggunakan token yang sama seperti heartbeat melalui `Authorization: Bearer <DEVICE_TOKEN>`:

- `GET /api/devices/:id/expressions/pending` mengembalikan `204 No Content` jika tidak ada perintah, atau `200` dengan payload **persis** `{ "id": "<uuid>", "expression": "happy|curious|thinking|sleepy" }`.
- Setelah ekspresi diaplikasikan, kirim `POST /api/devices/:id/expressions/:commandId/ack`. Sukses dan ACK berulang untuk ID yang sama memberi `204`; ID lama yang sudah tergantikan memberi `409` dan tidak mengubah perintah terbaru. Token salah memberi `401`.

Migration `003_device_expressions.sql` menyimpan satu ekspresi terbaru per perangkat. Pengiriman chat baru mengganti UUID ekspresi, teks chat, dan balasan. Endpoint teks lama `POST /api/devices/:id/messages` dan `GET /api/devices/:id/messages/pending` dinonaktifkan dengan `410 Gone`, sehingga firmware lama tidak dapat mengambil teks percakapan.

Contoh (shell POSIX; ganti nilai placeholder dengan nilai lokal dari `.env`, jangan publikasikan token):

```bash
curl -i -X POST http://localhost:3001/api/devices/DB-C3-0001/heartbeat \
  -H 'Authorization: Bearer replace-with-your-local-test-token' \
  -H 'Content-Type: application/json' \
  -d '{"firmware_version":"0.1.0","active_mode":"normal"}'
```

Sukses mengembalikan `204 No Content`; token salah/tidak valid `401`; payload tidak valid `400`. `GET /api/devices` mengembalikan metadata dashboard tanpa token/hash.

## Verifikasi

```bash
npm run lint
npm run build
npm run test:api
```

Test API memakai mock query untuk kontrak HTTP. Untuk menguji migration, seed, serta heartbeat terhadap database sungguhan, PostgreSQL lokal harus berjalan dan `.env` terisi. Tes chat memakai mock n8n development; mode webhook nyata perlu diuji dengan URL n8n yang valid.
