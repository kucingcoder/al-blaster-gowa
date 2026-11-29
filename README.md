# al-blaster

WhatsApp Gateway + Sistem manajemen antrian, penjadwalan cerdas, dan *anti-ban engine* yang **100% mandiri (Pure Rust)** berbasis **Axum + SQLite + `whatsapp-rust`** dengan **Web UI (React + Vite)** ter-embed dalam satu binary — tanpa dependensi Node.js runtime maupun aplikasi pihak ketiga (seperti GoWA).

## Fitur Utama

- **Built-in Pure-Rust WhatsApp Gateway (Tanpa Sync Percakapan & Tanpa Simpan Pesan):**
  - Koneksi langsung multi-device ke server WhatsApp menggunakan Noise/Signal protocol (`whatsapp-rust`), mendukung **Scan QR Code (SVG)** dan **Pairing Code 8 karakter** langsung dari Web UI maupun REST API, dengan penyimpanan kredensial Signal/session terisolasi per perangkat (`sessions/`).
  - **Zero-Retention & No History Sync:** Secara sengaja menonaktifkan sinkronisasi riwayat/isi percakapan WhatsApp (`skip_history_sync` + `require_full_sync = false`), tidak menulis payload pesan maupun secret pesan ke store sesi, dan otomatis menghapus antrian pesan begitu selesai diproses sehingga tidak ada riwayat pesan maupun chat yang tersimpan di database.
- **100% Web-Managed + First-Time Setup Wizard:** Tidak perlu mengedit `.env` saat pertama kali menjalankan atau meng-install `.deb`. Saat Web UI pertama kali dibuka, *Setup Wizard* memandu pengaturan nama gateway WhatsApp, zona waktu, **Password Admin Dashboard** (cookie `HttpOnly` PBKDF2-HMAC-SHA256), profil anti-ban, serta akun WA & API Key pertama.
- **Pemisahan Login Dashboard vs Multi API Keys & Webhook Pass-Through per Akun:**
  - **Login Dashboard** memakai Password Admin (API Key tidak dapat digunakan untuk masuk ke Web UI).
  - **Multi API Keys (`X-API-Key` / `Authorization: Bearer`):** Buat banyak API Key sekaligus di menu **API Keys** (tersimpan sebagai hash SHA-256), mendukung role **Full API (Master)** maupun **Scoped** (dibatasi ke 1 atau gabungan beberapa nomor WhatsApp), lengkap dengan toggle aktif/nonaktif & hapus.
  - **Webhook Forward Langsung per Akun (Stateless):** Setiap nomor WhatsApp dapat memiliki **Webhook URL**, **Webhook API Key / Bearer Token**, dan **HMAC-SHA256 Secret** (`X-Webhook-Signature-256`) untuk meneruskan pesan masuk langsung dari memori ke Web API eksternal secara real-time tanpa menyimpannya ke database.
- **Antrian Persisten SQLite (WAL Mode):** Pesan tetap aman saat aplikasi restart; pesan berstatus `processing` otomatis dipulihkan saat startup.
- **Smart Anti-Ban Engine:**
  - **Jeda Acak Manusiawi (*Triangular Random Jitter*):** Menjaga jeda antar pesan di rentang minimal–maksimal (plus variasi panjang pesan) agar tidak terlihat seperti bot.
  - **Batch Cooldown Otomatis:** Setelah mengirim *N* pesan pada satu perangkat, perangkat beristirahat otomatis sesuai rentang *cooldown*.
  - **Jam Kirim Aktif (*Active Hours*):** Membatasi blast pada jam kerja (mengikuti timezone IANA seperti `Asia/Jakarta`), dengan opsi bypass khusus untuk pesan **Urgent / OTP** (`priority >= 10`).
  - **Spintax & Variabel Personal:** Mendukung nested spintax `{Halo|Hai|Selamat {pagi|siang}}` dan substitusi `{{name}}` agar isi blast bervariasi.
  - **Pengirim Terkunci & Opt-in Failover + Kuota Harian:** Secara default mengirim lewat nomor/akun pilihan (atau `Default Device ID` / perangkat aktif pertama) tanpa pindah nomor; mendukung pencocokan `device_id` via ID perangkat maupun nomor WA, serta opsi `auto_failover: true` per request untuk berpindah otomatis hanya saat perangkat utama bermasalah (terputus, timelock, error beruntun, atau kuota harian habis).
  - **Simulasi Mengetik & Cek Nomor:** Opsional mengirim indikator mengetik (`composing`/`paused`) serta memeriksa registrasi WhatsApp sebelum mengirim.
  - **Deteksi Timelock & Rate Limit Otomatis:** Saat server WhatsApp merespons nack `463` / `429` (`reachout_timelock`), perangkat otomatis diberi masa jeda pengamanan.
- **Single Binary:** Hasil build Vite (`web/dist`) di-embed langsung ke dalam binary Rust menggunakan `rust-embed`.

## Menjalankan Aplikasi

1. Build Web UI terlebih dahulu:
   ```bash
   cd web && npm install && npm run build && cd ..
   ```
2. Jalankan server Rust (tanpa perlu menyalin atau mengedit `.env`):
   ```bash
   cargo run --release
   ```
3. Buka dashboard di `http://localhost:16969`, ikuti **First-Time Setup Wizard**, lalu tautkan nomor WhatsApp menggunakan **QR Code** atau **Pairing Code 8 karakter** di tab **Perangkat WA**. Dokumentasi lengkap REST API & contoh verifikasi Webhook tersedia langsung di menu **Dokumentasi API** pada Web UI.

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

### Instalasi Cepat & Update Otomatis (`curl` + `apt-get`)

Untuk Ubuntu / Debian (`amd64` dan `arm64`), Anda dapat memasang `al-blaster` sebagai service `systemd` cukup dengan satu baris perintah:

```bash
curl -fsSL https://kucingcoder.github.io/al-blaster-gowa/install.sh | sudo sh
```

Skrip [install.sh](install.sh) akan menambahkan kunci GPG resmi ke `/etc/apt/keyrings/al-blaster.gpg`, mendaftarkan APT repository di `/etc/apt/sources.list.d/al-blaster.list`, lalu menginstall `al-blaster`.

#### Update ke Versi Baru

Setelah terpasang lewat skrip di atas, proses pembaruan cukup menjalankan:

```bash
sudo apt-get update && sudo apt-get upgrade
```

Konfigurasi `/etc/al-blaster/.env` (`conffiles`) dan database `/etc/al-blaster/al-blaster.db` otomatis dipertahankan, lalu service `al-blaster.service` di-restart secara otomatis.

#### Setup Awal Publish APT di GitHub (Sekali Saja bagi Maintainer)

Workflow [.github/workflows/release-apt.yml](.github/workflows/release-apt.yml) otomatis mem-build paket `.deb`, menandatangani repository APT, dan mem-publish ke GitHub Pages:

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
4. Untuk merilis versi pertama (`0.1.0`), jalankan workflow **Release & Publish APT Repository** lewat tab **Actions -> Run workflow**. Untuk rilis selanjutnya, naikkan `version` di `Cargo.toml` lalu push tag baru (mis. `git tag v0.1.1 && git push origin v0.1.1`).

---

### Instalasi Manual Paket `.deb` & Daemon (`systemd`)

Paket `.deb` (`dist/al-blaster_<versi>_amd64.deb` dan `dist/al-blaster_<versi>_arm64.deb`) menginstal aplikasi ke `/etc/al-blaster` dan otomatis mendaftarkan service `al-blaster.service`:

- Binary: `/etc/al-blaster/al-blaster` (symlink `/usr/bin/al-blaster`)
- Konfigurasi: `/etc/al-blaster/.env` (tercatat sebagai `conffile`, terjaga saat upgrade) & `/etc/al-blaster/.env.example`
- Database SQLite: `/etc/al-blaster/al-blaster.db`
- Session WhatsApp: `/etc/al-blaster/sessions/`
- Unit systemd: `/usr/lib/systemd/system/al-blaster.service`

#### 1. Instalasi Baru

```bash
# Pilih sesuai arsitektur server (amd64 untuk x86_64, arm64 untuk ARM64)
sudo apt install ./dist/al-blaster_0.1.0_amd64.deb

# Cek status daemon dan log
sudo systemctl status al-blaster
sudo journalctl -u al-blaster -f
```

Setelah aktif, buka `http://<IP-SERVER>:16969` di browser dan selesaikan **Setup Wizard** awal langsung dari website (tanpa perlu mengedit `/etc/al-blaster/.env`).

#### 2. Update / Upgrade yang Sudah Terinstall

Jika di server Anda menjalankan build dari repo ini, tarik perubahan terbaru lalu build ulang paket `.deb` (`./build.sh --deb`), kemudian install ke server:

```bash
# Backup database sebelum update (opsional, disarankan)
sudo cp /etc/al-blaster/al-blaster.db /etc/al-blaster/al-blaster.db.bak

# Jika versi di Cargo.toml naik (mis. 0.1.0 -> 0.2.0):
sudo apt install ./dist/al-blaster_0.2.0_amd64.deb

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
