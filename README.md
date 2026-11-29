# al-blaster

Aplikasi **WhatsApp Gateway & Pengirim Pesan Massal (Blaster)** mandiri yang ringan, dikelola sepenuhnya lewat tampilan web (*Web Dashboard*), menjaga privasi (tanpa menyimpan riwayat chat), dan dilengkapi perlindungan **anti-ban** agar nomor WhatsApp tetap aman.

> **Untuk Pengguna Umum:** Ikuti panduan install dan cara pakai di bawah ini (tidak perlu keahlian coding).  
> **Untuk Developer / Maintainer:** Lihat bagian [Untuk Developer & Maintainer](#untuk-developer--maintainer) untuk build dari source code, packaging `.deb`, dan daftar endpoint API.

---

## Cara Install & Pakai (Untuk Pengguna Umum)

### 1. Install di Server / Komputer (Ubuntu & Debian)

Mendukung arsitektur `amd64` (x86_64) dan `arm64` (ARM64/Raspberry Pi). Jalankan satu perintah ini di terminal:

```bash
curl -fsSL https://kucingcoder.github.io/al-blaster-gowa/install.sh | sudo sh
```

Perintah di atas otomatis memasang `al-blaster` dan menjalankannya sebagai layanan latar belakang (*background service*).

### 2. Pengaturan Awal lewat Browser

1. Buka browser dan akses `http://<IP-SERVER>:16969` (atau `http://localhost:16969` jika dijalankan di komputer sendiri).
2. Ikuti **Setup Wizard** di layar untuk membuat password admin, memilih zona waktu, mengatur profil anti-ban, serta menyiapkan akun WA dan API Key pertama.
3. Tidak perlu mengedit file konfigurasi secara manual.

### 3. Hubungkan Nomor WhatsApp

1. Masuk ke dashboard menggunakan password admin yang baru dibuat.
2. Buka menu **Perangkat WA**, tambahkan perangkat baru, lalu hubungkan lewat **Scan QR Code** atau **Kode Pairing 8 karakter** dari aplikasi WhatsApp di HP Anda.

### 4. Update, Cek Status & Hapus

```bash
# Update ke versi terbaru (pengaturan & akun WA tetap aman)
sudo apt-get update && sudo apt-get upgrade

# Cek status layanan & lihat log
sudo systemctl status al-blaster
sudo journalctl -u al-blaster -f

# Hapus aplikasi (tetap simpan pengaturan & database)
sudo apt remove al-blaster

# Hapus total beserta seluruh data & pengaturan
sudo apt purge al-blaster
```

---

## Fitur Utama

- **Langsung Terhubung ke WhatsApp (Multi-Nomor):** Mendukung koneksi beberapa nomor WhatsApp sekaligus lewat **Scan QR Code** maupun **Kode Pairing 8 karakter**, tanpa perlu menginstall Node.js atau aplikasi pihak ketiga tambahan.
- **Privasi Terjaga (Tanpa Simpan Riwayat Chat):** Tidak menyinkronkan percakapan WhatsApp Anda dan otomatis menghapus pesan dari antrian segera setelah selesai diproses.
- **100% Dikelola lewat Web Dashboard:** Semua pengaturan tersedia di browser, lengkap dengan *Setup Wizard* awal dan pemisahan antara login dashboard (password admin) dengan akses integrasi (API Key).
- **Perlindungan Anti-Ban Cerdas:**
  - **Jeda Acak Manusiawi:** Mengatur jeda antar pesan secara acak agar tidak terdeteksi sebagai bot.
  - **Istirahat Otomatis per Batch:** Berhenti sejenak secara otomatis setiap selesai mengirim sejumlah pesan.
  - **Jam Kirim Aktif & Prioritas OTP:** Membatasi pengiriman massal hanya di jam kerja sesuai zona waktu, sambil tetap mengizinkan pesan penting/OTP langsung terkirim.
  - **Variasi Pesan (*Spintax* & Nama):** Mendukung variasi kata `{Halo|Hai|Selamat {pagi|siang}}` dan nama penerima `{{name}}` agar setiap pesan tidak identik.
  - **Kuota Harian & Pengaman Batas Kirim:** Membatasi jumlah pesan per hari, opsional menampilkan status mengetik dan cek nomor aktif sebelum mengirim, mendukung *auto-failover* ke nomor cadangan jika diperlukan, serta otomatis mengistirahatkan perangkat jika WhatsApp memberi peringatan batas kirim.
- **Siap Terhubung ke Sistem Lain:** Bisa membuat banyak API Key (akses penuh atau khusus nomor tertentu) serta mengatur Webhook per nomor WhatsApp. Panduan lengkapnya tersedia langsung di menu **Dokumentasi API** pada Web Dashboard.

---

## Untuk Developer & Maintainer

### Arsitektur & Detail Teknis

- **Single Binary (Pure Rust):** Backend dibangun dengan **Axum + SQLite (WAL mode) + `whatsapp-rust`** (koneksi multi-device langsung via protokol Noise/Signal), sedangkan frontend **React + Vite** (`web/dist`) di-embed langsung ke dalam binary menggunakan `rust-embed`.
- **Zero-Retention & No History Sync:** Secara sengaja menonaktifkan sinkronisasi riwayat percakapan (`skip_history_sync` + `require_full_sync = false`), tidak menyimpan payload/secret pesan di session store (`sessions/`), dan otomatis membersihkan antrian setelah terkirim. Pesan berstatus `processing` tetap dipulihkan saat startup jika aplikasi restart.
- **Keamanan & Integrasi:**
  - Login Web UI memakai cookie `HttpOnly` dengan hashing password **PBKDF2-HMAC-SHA256** (API Key tidak dapat dipakai login ke dashboard).
  - Multi API Key (`X-API-Key` / `Authorization: Bearer`) disimpan sebagai hash **SHA-256**, mendukung role **Full API (Master)** maupun **Scoped** (dibatasi ke satu atau beberapa nomor WA).
  - **Stateless Webhook Forward:** Pesan masuk diteruskan langsung dari memori per akun WA dengan dukungan **Webhook URL**, **Bearer Token / API Key**, dan **HMAC-SHA256 Secret** (`X-Webhook-Signature-256`).
- **Detail Engine Anti-Ban:**
  - *Triangular Random Jitter* untuk jeda kirim (termasuk variasi panjang pesan).
  - *Active Hours* berbasis timezone IANA (mis. `Asia/Jakarta`) dengan bypass untuk pesan `priority >= 10`.
  - Pengirim terkunci secara default (mencocokkan `device_id` via ID perangkat atau nomor WA, atau fallback ke `Default Device ID` / perangkat aktif pertama), dengan opt-in `auto_failover: true` per request saat perangkat utama terputus, timelock, error beruntun, atau kuota harian habis.
  - Simulasi mengetik (`composing`/`paused`), cek registrasi nomor WhatsApp, dan cooldown pengamanan otomatis saat server WhatsApp mengembalikan nack `463` / `429` (`reachout_timelock`).

### Menjalankan dari Source

1. Build Web UI terlebih dahulu:
   ```bash
   cd web && npm install && npm run build && cd ..
   ```
2. Jalankan server Rust (tanpa perlu menyalin atau mengedit `.env`):
   ```bash
   cargo run --release
   ```
3. Buka `http://localhost:16969` untuk menjalankan **First-Time Setup Wizard**.

### Cross-Build Linux x86_64 (`amd64`) & ARM64 (`aarch64`)

Gunakan skrip [build.sh](build.sh) untuk mem-build aset Web UI sekaligus mengompilasi binary statis (`musl`) untuk `amd64` dan `arm64`:

```bash
./build.sh              # Build x86_64 & arm64 (output di dist/)
./build.sh --archive    # Sekalian buat arsip .tar.gz + SHA256SUMS
./build.sh --deb        # Build binary + paket .deb (amd64 & arm64) di dist/
./build.sh --deb-only   # Kemas binary di dist/ menjadi .deb tanpa compile ulang
./build.sh --target arm64 --deb        # Paket .deb hanya untuk arm64
./build.sh --target arm64 --libc gnu   # Target tertentu / glibc
```

### Instalasi Manual Paket `.deb` & Struktur `systemd`

Paket `.deb` (`dist/al-blaster_<versi>_amd64.deb` dan `dist/al-blaster_<versi>_arm64.deb`) menginstal aplikasi ke `/etc/al-blaster` dan mendaftarkan `al-blaster.service`:

- **Binary:** `/etc/al-blaster/al-blaster` (symlink `/usr/bin/al-blaster`)
- **Konfigurasi:** `/etc/al-blaster/.env` (`conffile`, terjaga saat upgrade) & `/etc/al-blaster/.env.example`
- **Database SQLite:** `/etc/al-blaster/al-blaster.db`
- **Session WhatsApp:** `/etc/al-blaster/sessions/`
- **Unit systemd:** `/usr/lib/systemd/system/al-blaster.service`

#### Install / Update Manual dari File `.deb`

```bash
# Install baru (pilih amd64 atau arm64)
sudo apt install ./dist/al-blaster_0.1.0_amd64.deb

# Update manual (disarankan backup database terlebih dahulu)
sudo cp /etc/al-blaster/al-blaster.db /etc/al-blaster/al-blaster.db.bak
sudo apt install ./dist/al-blaster_0.2.0_amd64.deb

# Jika build ulang di versi yang sama (mis. tetap 0.1.0), gunakan --reinstall:
sudo apt install --reinstall ./dist/al-blaster_0.1.0_amd64.deb
```

Saat proses upgrade `.deb`:
- `/etc/al-blaster/.env` tidak ditimpa secara diam-diam (jika muncul prompt `conffile`, pilih pertahankan versi lokal).
- Database `/etc/al-blaster/al-blaster.db` tetap aman dan migrasi skema baru otomatis dijalankan saat startup.
- `al-blaster.service` otomatis di-reload dan di-restart oleh skrip `postinst`.
- Jika sebelumnya menjalankan binary manual di `/etc/al-blaster` tanpa `.deb`, hentikan proses lama terlebih dahulu sebelum install `.deb` agar hak akses folder dan database otomatis disesuaikan ke user sistem `al-blaster`.

### Setup Awal Publish APT di GitHub (Sekali Saja bagi Maintainer)

Skrip [install.sh](install.sh) memasang GPG key ke `/etc/apt/keyrings/al-blaster.gpg` dan mendaftarkan repository di `/etc/apt/sources.list.d/al-blaster.list`. Repository APT tersebut dipublikasikan otomatis ke GitHub Pages oleh workflow [.github/workflows/release-apt.yml](.github/workflows/release-apt.yml):

1. Aktifkan **GitHub Pages** pada repository ini (*Settings -> Pages -> Build and deployment -> Source: **GitHub Actions***).
2. Buat pasangan GPG key khusus penandatanganan APT secara lokal lalu export private key-nya menjadi base64:
   ```bash
   gpg --quick-generate-key "al-blaster APT Signing <apt@example.com>" rsa4096 sign never
   FPR="$(gpg --list-secret-keys --with-colons "al-blaster APT Signing" | awk -F: '/^sec:/ {need=1} need && /^fpr:/ {f=$10; need=0} END {print f}')"
   gpg --armor --export-secret-keys "$FPR" | base64 -w0; echo
   ```
3. Simpan hasil export ke *Settings -> Secrets and variables -> Actions*:
   - `APT_GPG_PRIVATE_KEY`: isi string base64 (atau ASCII-armored private key) dari langkah 2.
   - `APT_GPG_PASSPHRASE` *(opsional)*: isi passphrase jika kunci GPG memakai passphrase.
4. Untuk rilis pertama (`0.1.0`), jalankan workflow **Release & Publish APT Repository** lewat tab **Actions -> Run workflow**. Untuk rilis selanjutnya, naikkan `version` di [Cargo.toml](Cargo.toml) lalu push tag baru (mis. `git tag v0.1.1 && git push origin v0.1.1`).

### Ringkasan Endpoint API

| Method | Endpoint | Keterangan |
| :--- | :--- | :--- |
| `GET` | `/api/health` | Status kesehatan layanan & status setup |
| `GET` / `POST` | `/api/setup` & `/api/setup/complete` | Setup awal satu kali melalui Web UI (termasuk password admin) |
| `POST` | `/api/auth/login` & `/api/auth/logout` | Login & logout sesi Web Dashboard berbasis password (`HttpOnly` cookie) |
| `PUT` | `/api/auth/password` | Ubah password Dashboard Web admin |
| `GET` / `POST` / `PATCH` / `DELETE` | `/api/keys` & `/api/keys/{id}` | Kelola banyak API Key REST API (`master` atau `scoped` per akun WA) |
| `POST` | `/api/messages` | Masukkan 1 pesan ke antrian (dukung `device_id` ID/nomor WA, `auto_failover`, `priority`, `idempotency_key`, `scheduled_at`) |
| `POST` | `/api/messages/bulk` | Buat campaign & masukkan banyak penerima sekaligus (dukung `device_id`, `auto_failover`) |
| `GET` | `/api/messages` | Daftar antrian aktif yang menunggu jeda anti-ban (pesan selesai otomatis dihapus) |
| `POST` | `/api/queue/pause` / `resume` | Jeda / lanjutkan antrian global |
| `GET` / `POST` | `/api/devices` | Daftar & tambah perangkat WhatsApp baru (mulai pairing QR) |
| `PATCH` / `DELETE` | `/api/devices/{id}` | Atur kuota, Webhook URL/Secret, atau hapus perangkat |
| `POST` | `/api/devices/{id}/test-webhook` | Uji pengiriman webhook ke endpoint akun WA |
| `POST` | `/api/devices/{id}/pair-code` | Minta kode pairing 8 karakter untuk menautkan via nomor HP |
| `GET` | `/api/devices/{id}/pairing` | Ambil status pairing & QR SVG terbaru |
| `POST` | `/api/devices/{id}/connect` / `disconnect` / `logout` | Kontrol koneksi & logout sesi WhatsApp perangkat |
| `GET` / `PUT` | `/api/settings` | Baca & ubah seluruh konfigurasi gateway serta aturan anti-ban |
