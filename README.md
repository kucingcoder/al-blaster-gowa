# al-blaster

A lightweight, standalone **WhatsApp Gateway & Bulk Message Blaster** built in pure Rust with a modern **Web Dashboard**, strict **zero-retention privacy** (never stores chat history), and a built-in **anti-ban engine** to keep your WhatsApp numbers safe.

> **For End Users:** Follow the quick install & getting-started guide below (no coding required).  
> **For Developers & Contributors:** See [For Developers & Maintainers](#for-developers--maintainers) for building from source, `.deb` packaging, and the REST API reference.

---

## Web Dashboard Preview

| Overview & 7-Day Activity | First-Time Setup Wizard |
| :---: | :---: |
| ![Gateway Overview](docs/screenshots/overview.png) | ![Initial Setup Wizard](docs/screenshots/setup.png) |

| Devices & Webhooks | Server-Side Outbound Queue |
| :---: | :---: |
| ![WhatsApp Devices](docs/screenshots/devices.png) | ![Outbound Queue DataTable](docs/screenshots/queue.png) |

| Bulk Campaigns | Gateway & Anti-Ban Settings |
| :---: | :---: |
| ![Bulk Campaigns](docs/screenshots/campaigns.png) | ![Gateway Settings](docs/screenshots/settings.png) |

---

## Quick Install & Usage (End Users)

### 1. Install on Linux Server / Desktop (Ubuntu & Debian)

Supports `amd64` (x86_64) and `arm64` (ARM64 / Raspberry Pi). Run this single command in your terminal:

```bash
curl -fsSL https://kucingcoder.github.io/al-blaster-gowa/install.sh | sudo sh
```

This automatically registers the signed APT repository, installs `al-blaster`, and starts it as a `systemd` background service.

### Alternative: Run with Docker (Alpine Linux)

Compact multi-arch Alpine images (`linux/amd64` & `linux/arm64`, built from stripped static `musl` binaries on `alpine:3.21`) are published to GitHub Container Registry on every release:

```bash
docker run -d \
  --name al-blaster \
  --restart unless-stopped \
  -p 16969:16969 \
  -v al_blaster_data:/data \
  ghcr.io/kucingcoder/al-blaster:latest
```

Or using [docker-compose.yml](docker-compose.yml):

```bash
docker compose up -d
```

All database files and WhatsApp sessions are persisted in `/data` inside the container.

### 2. Initial Setup via Browser

1. Open your browser and visit `http://<SERVER-IP>:16969` (or `http://localhost:16969` locally).
2. Complete the 2-step **Setup Wizard** to set your gateway name, country code, and timezone, then create your dashboard password and choose a delivery pacing profile.
3. No manual `.env` or configuration file editing is required.

### 3. Link Your WhatsApp Number

1. Sign in to the Web Dashboard using your admin password.
2. Open **Devices**, add a device, and link it via **QR Code Scan** or an **8-character Pairing Code** from WhatsApp on your phone (*Linked Devices*).

## How to Update

The Web Dashboard automatically checks for new releases and displays a clickable **Update** indicator in the top bar (and sidebar version footer) with the exact command for your environment:

- **Ubuntu / Debian (APT):** updates only the `al-blaster` package without touching other system packages:
  ```bash
  sudo apt-get update && sudo apt-get install --only-upgrade al-blaster
  ```
- **Docker Compose:**
  ```bash
  docker compose pull && docker compose up -d
  ```

---

## Key Features

- **Native Multi-Device WhatsApp (Multi-Account):** Connect multiple WhatsApp numbers simultaneously using **QR Code** (auto-rotates during pairing) or **8-character Pairing Code** — zero Node.js or external third-party gateway processes required.
- **Privacy-First Zero-Retention & Auto-Pruning:** Explicitly disables chat history synchronization, deletes finished outbound queue records automatically, and retains only the **last 7 days of Activity Logs** (older entries are automatically purged to keep storage compact).
- **Clean, Modal-First Web Dashboard:** Guided 2-step Setup Wizard, clean modal dialogs for Devices, Campaigns, API Keys, and confirmation prompts, categorized Settings layout, `dd/mm/yyyy` timestamp formatting, and built-in automatic update notifications.
- **Deploy Anywhere (Ubuntu/Debian APT or Tiny Alpine Docker):** Install in one command as a native `systemd` service via APT, or run the multi-arch `alpine:3.21` Docker container (`amd64` & `arm64`, well under 100 MB).
- **Smart Anti-Ban Engine:**
  - **Human-Like Randomized Delays:** Uses triangular random jitter plus message-length variance to avoid bot-like timing patterns.
  - **Automatic Batch Cooldowns:** Automatically pauses for a randomized cooldown period after sending a configured batch size.
  - **Active Sending Hours & OTP Priority:** Restricts bulk campaigns to configured IANA timezone hours while allowing urgent/OTP messages (`priority >= 10`) to dispatch immediately.
  - **Message Variations (*Spintax* & Variables):** Supports nested spintax `{Hello|Hi|Good {morning|afternoon}}` and per-recipient variables `{{name}}` so every message is unique.
  - **Daily Quotas & Safety Guards:** Enforces per-device daily caps, optional typing simulation and WhatsApp number registration checks, opt-in `auto_failover` to backup devices, and automatic timelock/rate-limit cooldowns.
- **Integration-Ready:** Issue multiple scoped or full-access API Keys and configure per-device inbound Webhooks with HMAC-SHA256 signatures. Full interactive examples are built into the **API Docs** tab in the Web Dashboard.

---

## For Developers & Maintainers

### Architecture & Technical Details

- **Single Binary (Pure Rust):** Backend powered by **Axum + SQLite (WAL mode) + `whatsapp-rust`** (direct multi-device Noise/Signal protocol), with the **React + Vite** frontend (`web/dist`) embedded directly into the binary via `rust-embed`.
- **Zero-Retention & No History Sync:** Intentionally disables history sync (`skip_history_sync` + `require_full_sync = false`), strips message payloads/secrets from the session store (`sessions/`), and deletes outbound rows upon completion. In-flight `processing` rows are safely recovered to `queued` on startup.
- **Security & Auth Separation:**
  - Web UI sessions use `HttpOnly` cookies backed by **PBKDF2-HMAC-SHA256** password hashing (API Keys cannot be used to log into the Web Dashboard).
  - Multiple API Keys (`X-API-Key` / `Authorization: Bearer`) are stored as **SHA-256** hashes, supporting both **Full API (Master)** and **Scoped** roles (restricted to specific WA device IDs).
  - **Stateless Webhook Forwarding:** Incoming messages are forwarded directly from memory per WA device with support for **Webhook URL**, **Bearer Token / API Key**, and **HMAC-SHA256 Secret** (`X-Webhook-Signature-256`).
- **Anti-Ban Engine Internals:**
  - Triangular random jitter for inter-message delays (including subtle length-based variance).
  - IANA timezone-aware active hours with bypass support for `priority >= 10` or `bypass_active_hours: true`.
  - Strict sender pinning by default (resolving `device_id` by ID or WA phone number, or falling back to `Default Device ID` / first enabled device), with opt-in `auto_failover: true` per request on disconnect, timelock, consecutive errors, or daily quota exhaustion.
  - Typing indicator simulation (`composing`/`paused`), WhatsApp registration pre-check, and automatic timelock enforcement on `463` / `429` (`reachout_timelock`) server nacks.

### Running from Source

1. Build the Web UI first:
   ```bash
   cd web && npm install && npm run build && cd ..
   ```
2. Run the Rust server (no `.env` copy or manual edits needed):
   ```bash
   cargo run --release
   ```
3. Open `http://localhost:16969` to complete the **First-Time Setup Wizard**.

### Cross-Building for Linux x86_64 (`amd64`) & ARM64 (`aarch64`)

Use [build.sh](build.sh) to build the Web UI assets and cross-compile static (`musl`) binaries for `amd64` and `arm64`:

```bash
./build.sh                          # Build x86_64 & arm64 binaries (output in dist/)
./build.sh --archive                # Also create .tar.gz archives + SHA256SUMS
./build.sh --deb                    # Build binaries + .deb packages (amd64 & arm64) in dist/
./build.sh --deb-only               # Package existing dist/ binaries into .deb without recompiling
./build.sh --target arm64 --deb     # Build .deb package for arm64 only
./build.sh --target arm64 --libc gnu # Target glibc instead of musl
```

### Manual `.deb` Installation & `systemd` Layout

The `.deb` packages (`dist/al-blaster_<version>_amd64.deb` and `dist/al-blaster_<version>_arm64.deb`) install to `/etc/al-blaster` and register `al-blaster.service`:

- **Binary:** `/etc/al-blaster/al-blaster` (symlinked at `/usr/bin/al-blaster`)
- **Configuration:** `/etc/al-blaster/.env` (`conffile`, preserved across upgrades) & `/etc/al-blaster/.env.example`
- **SQLite Database:** `/etc/al-blaster/al-blaster.db`
- **WhatsApp Sessions:** `/etc/al-blaster/sessions/`
- **systemd Unit:** `/usr/lib/systemd/system/al-blaster.service`

#### Manual Install / Upgrade from `.deb`

```bash
# Fresh install (pick amd64 or arm64)
sudo apt install ./dist/al-blaster_1.0.0_amd64.deb

# Manual upgrade (backing up the database first is recommended)
sudo cp /etc/al-blaster/al-blaster.db /etc/al-blaster/al-blaster.db.bak
sudo apt install ./dist/al-blaster_1.0.1_amd64.deb

# If reinstalling the same version (e.g. 1.0.0), pass --reinstall:
sudo apt install --reinstall ./dist/al-blaster_1.0.0_amd64.deb
```

During `.deb` upgrades:
- `/etc/al-blaster/.env` is not silently overwritten (choose to keep your local version if `dpkg` prompts on `conffile`).
- `/etc/al-blaster/al-blaster.db` is preserved and any new schema migrations run automatically on startup.
- `al-blaster.service` is automatically reloaded and restarted by `postinst`.
- If you previously ran a manual binary in `/etc/al-blaster` without `.deb`, stop the old process before installing the `.deb` so directory and database ownership is cleanly migrated to the `al-blaster` system user.

### One-Time APT Publishing Setup on GitHub (Maintainers)

[install.sh](install.sh) installs the GPG key to `/etc/apt/keyrings/al-blaster.gpg` and registers the repository in `/etc/apt/sources.list.d/al-blaster.list`. The APT repository is automatically built and published to GitHub Pages by [.github/workflows/release-apt.yml](.github/workflows/release-apt.yml):

1. Enable **GitHub Pages** on this repository (*Settings -> Pages -> Build and deployment -> Source: **GitHub Actions***).
2. Generate a dedicated APT signing GPG keypair locally and export the private key as base64:
   ```bash
   gpg --quick-generate-key "al-blaster APT Signing <apt@example.com>" rsa4096 sign never
   FPR="$(gpg --list-secret-keys --with-colons "al-blaster APT Signing" | awk -F: '/^sec:/ {need=1} need && /^fpr:/ {f=$10; need=0} END {print f}')"
   gpg --armor --export-secret-keys "$FPR" | base64 -w0; echo
   ```
3. Save the exported key in *Settings -> Secrets and variables -> Actions*:
   - `APT_GPG_PRIVATE_KEY`: base64-encoded (or ASCII-armored) private key from step 2.
   - `APT_GPG_PASSPHRASE` *(optional)*: passphrase if the GPG key is passphrase-protected.
4. Push a version tag matching `Cargo.toml` (e.g., `git tag -a v1.26.13 -m "Release v1.26.13" && git push origin v1.26.13`) or manually trigger **Release & Publish APT Repository** from **Actions -> Run workflow** to publish:
   - The GitHub Release (`.deb`, static binaries, `SHA256SUMS`, `al-blaster.gpg`, `install.sh`)
   - The signed APT Repository & end-user documentation on GitHub Pages
   - Multi-arch Alpine Docker images (`linux/amd64` & `linux/arm64`) on `ghcr.io/<owner>/al-blaster` (after the first push, set the GHCR package visibility to **Public** under GitHub Packages settings).

### REST API Endpoints Summary

| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `GET` | `/api/health` | Service health & setup completion status |
| `GET` / `POST` | `/api/setup` & `/api/setup/complete` | One-time initial setup via Web UI (including admin password) |
| `POST` | `/api/auth/login` & `/api/auth/logout` | Password-based Web Dashboard login & logout (`HttpOnly` cookie) |
| `PUT` | `/api/auth/password` | Update Web Dashboard admin password |
| `GET` / `POST` / `PATCH` / `DELETE` | `/api/keys` & `/api/keys/{id}` | Manage multiple REST API keys (`master` or `scoped` per WA device) |
| `POST` | `/api/messages` | Enqueue a single message (supports `device_id` ID/phone, `auto_failover`, `priority`, `idempotency_key`, `scheduled_at`) |
| `POST` | `/api/messages/bulk` | Create a campaign & enqueue bulk recipients (supports `device_id`, `auto_failover`) |
| `GET` | `/api/messages` | List active queued messages waiting for anti-ban delay (finished items are deleted automatically) |
| `GET` / `POST` | `/api/scheduled-messages` | List & create standalone one-time scheduled messages (requires RFC3339 `scheduled_at`) |
| `GET` / `PATCH` / `DELETE` | `/api/scheduled-messages/{id}` | Inspect, edit, or delete a scheduled message before it is sent (automatically removed after dispatch) |
| `POST` | `/api/queue/pause` / `resume` | Pause / resume the global dispatcher queue |
| `GET` / `POST` | `/api/devices` | List & add new WhatsApp devices (starts QR pairing) |
| `PATCH` / `DELETE` | `/api/devices/{id}` | Configure daily quota, Webhook URL/Secret, or delete a device |
| `POST` | `/api/devices/{id}/test-webhook` | Send a test webhook payload to the device's endpoint |
| `POST` | `/api/devices/{id}/pair-code` | Request an 8-character pairing code for linking via phone number |
| `GET` | `/api/devices/{id}/pairing` | Fetch latest pairing status & QR SVG |
| `POST` | `/api/devices/{id}/connect` / `disconnect` / `logout` | Control device WhatsApp connection & session logout |
| `GET` / `PUT` | `/api/settings` | Read & update gateway configuration and anti-ban rules |
| `GET` | `/api/logs` | Paginated activity logs (automatically pruned to the last 7 days) |
| `GET` | `/api/system/update` | Check if a newer release is available and return the platform update command |
