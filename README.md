# al-blaster

Sistem manajemen antrian, penjadwalan cerdas, dan *anti-ban engine* WhatsApp berbasis **Rust (Axum + SQLite)** dengan **Web UI (React + Vite)** yang menggunakan **GoWA (`go-whatsapp-web-multidevice`)** sebagai kurir pengiriman pesan.

## Fitur Utama

- **Antrian Persisten SQLite (WAL Mode):** Pesan tetap aman saat aplikasi restart; pesan berstatus `processing` otomatis dipulihkan saat startup.
- **Smart Anti-Ban Engine:**
  - **Jeda Acak Manusiawi (*Triangular Random Jitter*):** Menjaga jeda antar pesan di rentang minimal–maksimal (plus variasi panjang pesan) agar tidak terlihat seperti bot.
  - **Batch Cooldown Otomatis:** Setelah mengirim *N* pesan pada satu perangkat, perangkat beristirahat otomatis sesuai rentang *cooldown*.
  - **Jam Kirim Aktif (*Active Hours*):** Membatasi blast pada jam kerja (mengikuti timezone IANA seperti `Asia/Jakarta`), dengan opsi bypass khusus untuk pesan **Urgent / OTP** (`priority >= 10`).
  - **Spintax & Variabel Personal:** Mendukung nested spintax `{Halo|Hai|Selamat {pagi|siang}}` dan substitusi `{{name}}` agar isi blast bervariasi.
  - **Rotasi Multi-Device & Kuota Harian:** Membagi beban secara adil ke perangkat GoWA yang sehat dan membatasi total pesan harian per nomor.
  - **Simulasi Mengetik & Cek Nomor:** Opsional mengirim indikator typing (`/send/chat-presence`) serta memeriksa registrasi WhatsApp (`/user/check`) sebelum mengirim.
  - **Webhook Listener & Auto-Protection:** Endpoint `/api/webhooks/gowa` otomatis membekukan perangkat selama 30 menit jika GoWA mengirim event `device.reachout_timelock` atau menandai perangkat terputus.
- **Single Binary:** Hasil build Vite (`web/dist`) di-embed langsung ke dalam binary Rust menggunakan `rust-embed`.

## Menjalankan Aplikasi

1. Salin konfigurasi contoh (opsional, pengaturan juga dapat diubah langsung dari Web UI):
   ```bash
   cp .env.example .env
   ```
2. Build Web UI terlebih dahulu:
   ```bash
   cd web && npm install && npm run build && cd ..
   ```
3. Jalankan server Rust:
   ```bash
   cargo run --release
   ```
4. Buka dashboard di `http://localhost:8080`, masuk ke tab **Pengaturan & API**, isi URL GoWA Anda (mis. `http://localhost:3000`), klik **Test Koneksi**, lalu sinkronkan perangkat di tab **Perangkat GoWA**.

## Ringkasan Endpoint API

| Method | Endpoint | Keterangan |
| :--- | :--- | :--- |
| `GET` | `/api/health` | Status kesehatan layanan |
| `POST` | `/api/messages` | Masukkan 1 pesan ke antrian (dukung `priority`, `idempotency_key`, `scheduled_at`) |
| `POST` | `/api/messages/bulk` | Buat campaign & masukkan banyak penerima sekaligus |
| `GET` | `/api/messages` | Daftar antrian/log dengan filter `status`, `campaign_id`, `search` |
| `POST` | `/api/queue/pause` / `resume` | Jeda / lanjutkan antrian global |
| `GET` | `/api/devices` & `POST /api/devices/sync` | Daftar & sinkronisasi perangkat dari GoWA |
| `GET` / `PUT` | `/api/settings` | Baca & ubah konfigurasi GoWA serta aturan anti-ban |
| `POST` | `/api/webhooks/gowa` | Penerima webhook GoWA (`device.reachout_timelock`, disconnect) |
