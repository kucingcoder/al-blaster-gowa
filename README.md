# al-blaster

Sistem manajemen antrian, penjadwalan cerdas, dan *anti-ban engine* WhatsApp berbasis **Rust (Axum + SQLite)** dengan **Web UI (React + Vite)** yang menggunakan **GoWA (`go-whatsapp-web-multidevice`)** sebagai kurir pengiriman pesan.

## Fitur Utama

- **Antrian Persisten SQLite (WAL Mode):** Pesan tetap aman saat aplikasi restart; pesan berstatus `processing` otomatis dipulihkan saat startup.
- **Smart Anti-Ban Engine:**
  - **Jeda Acak Manusiawi (*Triangular Random Jitter*):** Menjaga jeda antar pesan di rentang minimal–maksimal (plus variasi panjang pesan) agar tidak terlihat seperti bot.
  - **Batch Cooldown Otomatis:** Setelah mengirim *N* pesan pada satu perangkat, perangkat beristirahat otomatis sesuai rentang *cooldown*.
  - **Jam Kirim Aktif (*Active Hours*):** Membatasi blast pada jam kerja (mengikuti timezone IANA seperti `Asia/Jakarta`), dengan opsi bypass khusus untuk pesan **Urgent / OTP** (`priority >= 10`).
  - **Spintax & Variabel Personal:** Mendukung nested spintax `{Halo|Hai|Selamat {pagi|siang}}` dan substitusi `{{name}}` agar isi blast bervariasi.
  - **Pengirim Terkunci & Opt-in Failover + Kuota Harian:** Secara default mengirim lewat nomor/akun pilihan (atau `Default Device ID` / perangkat aktif pertama) tanpa pindah nomor; mendukung pencocokan `device_id` via ID GoWA maupun nomor WA, serta opsi `auto_failover: true` per request untuk berpindah otomatis hanya saat perangkat utama bermasalah (terputus, timelock, error beruntun, atau kuota harian habis).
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
4. Buka dashboard di `http://localhost:16969`, masuk ke tab **Pengaturan & API**, isi URL GoWA Anda (mis. `http://localhost:3000`), klik **Test Koneksi**, lalu sinkronkan perangkat di tab **Perangkat GoWA**.

## Cross-Build Linux x86_64 (amd64) & ARM64 (aarch64)

Gunakan skrip [build.sh](build.sh) untuk mem-build aset Web UI sekaligus mengompilasi binary statis (`musl`) untuk `amd64` dan `arm64`:

```bash
./build.sh              # Build x86_64 & arm64 (output di dist/)
./build.sh --archive    # Sekalian buat arsip .tar.gz + SHA256SUMS
./build.sh --deb        # Build binary + paket .deb (amd64 & arm64) di dist/
./build.sh --deb-only   # Kemas binary di dist/ menjadi .deb tanpa compile ulang
./build.sh --target arm64 --deb        # Paket .deb hanya untuk arm64
./build.sh --target arm64 --libc gnu   # Target tertentu / glibc
```

### Instalasi Paket `.deb` & Daemon (`systemd`)

Paket `.deb` (`dist/al-blaster_<versi>_amd64.deb` dan `dist/al-blaster_<versi>_arm64.deb`) menginstal aplikasi ke `/etc/al-blaster` dan otomatis mendaftarkan service `al-blaster.service`:

- Binary: `/etc/al-blaster/al-blaster` (symlink `/usr/bin/al-blaster`)
- Konfigurasi: `/etc/al-blaster/.env` (tercatat sebagai `conffile`, terjaga saat upgrade) & `/etc/al-blaster/.env.example`
- Database SQLite: `/etc/al-blaster/al-blaster.db`
- Unit systemd: `/usr/lib/systemd/system/al-blaster.service`

#### 1. Instalasi Baru

```bash
# Pilih sesuai arsitektur server (amd64 untuk x86_64, arm64 untuk ARM64)
sudo apt install ./dist/al-blaster_0.1.0_amd64.deb

# (Opsional) Ubah konfigurasi seperti PORT (default 16969) atau AL_API_KEY
sudo nano /etc/al-blaster/.env
sudo systemctl restart al-blaster

# Cek status daemon dan log
sudo systemctl status al-blaster
sudo journalctl -u al-blaster -f
```

Setelah aktif, buka dashboard di `http://<IP-SERVER>:16969`.

#### 2. Update / Upgrade yang Sudah Terinstall

Jika di server Anda menjalankan build dari repo ini, tarik perubahan terbaru lalu build ulang paket `.deb` (`./build.sh --deb`), kemudian install ke server:

```bash
# Backup database sebelum update (opsional, disarankan)
sudo cp /etc/al-blaster/al-blaster.db /etc/al-blaster/al-blaster.db.bak

# Jika versi di Cargo.toml naik (mis. 0.1.0 -> 0.2.0):
sudo apt install ./dist/al-blaster_<versi_baru>_amd64.deb

# Jika build ulang menggunakan versi yang sama (mis. tetap 0.1.0), tambahkan --reinstall:
sudo apt install --reinstall ./dist/al-blaster_0.1.0_amd64.deb
# (atau langsung dengan dpkg: sudo dpkg -i ./dist/al-blaster_0.1.0_amd64.deb)
```

Yang terjadi saat proses update `.deb`:
- `/etc/al-blaster/.env` **tidak ditimpa secara diam-diam** (jika muncul prompt `conffile`, pilih mempertahankan versi lokal Anda agar konfigurasi tetap utuh).
- Database `/etc/al-blaster/al-blaster.db` beserta antrian, campaign, perangkat, dan pengaturan tetap aman; migrasi skema baru otomatis dijalankan saat startup.
- Service `al-blaster.service` otomatis di-reload dan di-restart oleh skrip `postinst`.

Verifikasi setelah update:

```bash
sudo systemctl status al-blaster
sudo journalctl -u al-blaster -n 50 --no-pager
```

*(Jika sebelumnya Anda menjalankan binary manual di `/etc/al-blaster` tanpa `.deb`, hentikan proses lama terlebih dahulu, lalu jalankan perintah instalasi `.deb` di atas—hak akses folder `/etc/al-blaster` dan database akan otomatis disesuaikan ke user sistem `al-blaster`.)*

#### 3. Hapus Instalasi

```bash
# Hapus aplikasi & nonaktifkan daemon, tetapi simpan .env dan database al-blaster.db
sudo apt remove al-blaster

# Hapus total beserta .env, database, dan user sistem al-blaster
sudo apt purge al-blaster
```

## Ringkasan Endpoint API

| Method | Endpoint | Keterangan |
| :--- | :--- | :--- |
| `GET` | `/api/health` | Status kesehatan layanan |
| `POST` | `/api/messages` | Masukkan 1 pesan ke antrian (dukung `device_id` ID/nomor WA, `auto_failover`, `priority`, `idempotency_key`, `scheduled_at`) |
| `POST` | `/api/messages/bulk` | Buat campaign & masukkan banyak penerima sekaligus (dukung `device_id`, `auto_failover`) |
| `GET` | `/api/messages` | Daftar antrian/log dengan filter `status`, `campaign_id`, `search` |
| `POST` | `/api/queue/pause` / `resume` | Jeda / lanjutkan antrian global |
| `GET` | `/api/devices` & `POST /api/devices/sync` | Daftar & sinkronisasi perangkat dari GoWA |
| `GET` / `PUT` | `/api/settings` | Baca & ubah konfigurasi GoWA serta aturan anti-ban |
| `POST` | `/api/webhooks/gowa` | Penerima webhook GoWA (`device.reachout_timelock`, disconnect) |
