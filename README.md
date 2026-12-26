# al-blaster

A lightweight, standalone **WhatsApp Gateway & Bulk Message Blaster** built in pure Rust with a modern **Web Dashboard**, strict **zero-retention privacy** (never stores chat history), and a built-in **anti-ban engine** to keep your WhatsApp numbers safe.

> **For Web UI Users:** Start with [Quick Install & Update](#quick-install--update-end-users) and [Web UI Guide & Prerequisites](#web-ui-guide--prerequisites) (no coding required).  
> **For API Developers:** Jump to [REST API Reference](#rest-api-reference), [Webhooks](#webhooks), and [Real-Time Events (SSE)](#real-time-events-sse).  
> **For Maintainers:** See [For Developers & Maintainers](#for-developers--maintainers) for building from source, `.deb` packaging, and APT publishing.

---

## Table of Contents

- [Web Dashboard Preview](#web-dashboard-preview)
- [Quick Install & Update (End Users)](#quick-install--update-end-users)
- [Key Features](#key-features)
- [Web UI Guide & Prerequisites](#web-ui-guide--prerequisites)
  - [Before You Call the API (Step-by-Step Setup)](#before-you-call-the-api-step-by-step-setup)
  - [Dashboard Pages Overview](#dashboard-pages-overview)
- [REST API Reference](#rest-api-reference)
  - [Base URL, Authentication & Roles](#base-url-authentication--roles)
  - [Complete Endpoint Matrix](#complete-endpoint-matrix)
  - [Core JSON Request & Response Schemas](#core-json-request--response-schemas)
  - [List Query & Pagination Parameters](#list-query--pagination-parameters)
  - [Message Formatting (Spintax & Variables)](#message-formatting-spintax--variables)
  - [Error Response Format](#error-response-format)
- [Webhooks](#webhooks)
  - [Setup in Web UI](#setup-in-web-ui)
  - [Delivery, Filtering & Retries](#delivery-filtering--retries)
  - [Outgoing HTTP Headers](#outgoing-http-headers)
  - [Payload Schema](#payload-schema)
  - [Verifying Signatures & API Keys](#verifying-signatures--api-keys)
- [Real-Time Events (SSE)](#real-time-events-sse)
- [Environment Variables](#environment-variables)
- [For Developers & Maintainers](#for-developers--maintainers)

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

## Quick Install & Update (End Users)

### 1. Install on Linux Server / Desktop (Ubuntu & Debian)

Supports `amd64` (x86_64) and `arm64` (ARM64 / Raspberry Pi). Run this single command in your terminal:

```bash
curl -fsSL https://kucingcoder.github.io/al-blaster-gowa/install.sh | sudo sh
```

This automatically registers the signed APT repository, installs `al-blaster`, and starts it as a `systemd` background service on port `16969`.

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
2. Complete the 2-step **Setup Wizard** to set your gateway name, default country code, IANA timezone, dashboard admin password, and delivery pacing profile (optionally generating your first API key).
3. No manual `.env` editing is required.

### 3. How to Update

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

- **Native Multi-Device WhatsApp (Multi-Account):** Connect multiple WhatsApp numbers simultaneously using **QR Code** (auto-rotates during pairing) or **8-character Pairing Code** — zero Node.js or external gateway processes required.
- **Privacy-First Zero-Retention & Auto-Pruning:** Explicitly disables chat history synchronization, deletes finished outbound queue records automatically, omits message bodies from `/api/messages` & `/api/campaigns` responses, and retains only the **last 7 days of Activity Logs**.
- **Standalone Scheduled Messages:** Create one-time scheduled messages via UI or REST API (`RFC3339` `scheduled_at`), edit or delete them before they are sent, and let the worker dispatch and automatically remove them afterward.
- **Bulk Campaigns with CSV/TXT Import:** Launch broadcasts for up to **10,000 recipients** per request with nested spintax `{Hello|Hi}`, per-recipient variables `{{name}}`, media URL attachments, and pause/resume/cancel controls.
- **Smart Anti-Ban Engine:**
  - **Human-Like Randomized Delays:** Triangular random jitter plus message-length variance.
  - **Automatic Batch Cooldowns:** Randomized cooldown pauses after a configured batch size.
  - **Active Sending Hours & OTP Priority:** Restricts bulk traffic to configured IANA timezone hours while urgent/OTP messages (`priority >= 10` or `bypass_active_hours: true`) dispatch immediately.
  - **Daily Quotas & Safety Guards:** Per-device daily caps, optional typing simulation, WhatsApp number registration pre-check, opt-in `auto_failover` to backup devices, and automatic timelock/rate-limit cooldowns.
- **Direct In-Memory Webhooks & Real-Time SSE:** Per-device inbound Webhook forwarding with HMAC-SHA256 signatures and API key headers (never persisted to SQLite), plus Server-Sent Events for live dashboard and integration updates.
- **Built-In API Docs:** Interactive **API Docs** tab in the Web Dashboard with live device/key selectors and copy-paste `cURL`, JavaScript, PHP, and JSON examples.

---

## Web UI Guide & Prerequisites

### Before You Call the API (Step-by-Step Setup)

Follow these steps in the Web Dashboard before integrating external apps or webhooks:

1. **Complete the First-Time Setup Wizard**
   - Visit `http://<HOST>:16969`.
   - Set **Gateway Name**, **Default Country Code** (e.g., `62`), and **Timezone** (IANA format, e.g., `Asia/Jakarta`).
   - Create an **Admin Password** (minimum 6 characters). This password is **only** for Web Dashboard login — API keys cannot be used to log into the UI.
   - Choose a delivery pacing profile and optionally create your first **API Key** (if generated here, copy it immediately; it is shown only once).

2. **Add & Link a WhatsApp Device**
   - Sign in to the Web Dashboard and open **Devices**.
   - Click **Add Device**, enter a label (and optional custom device ID).
   - Link the number using either:
     - **QR Code Scan** *(WhatsApp on phone → Linked Devices → Link a device)*, or
     - **8-Character Pairing Code** (enter phone number with country code to generate a code).
   - Wait until the device status turns **connected** (`logged_in`). Sending API calls while no device is connected will remain queued until a healthy device is available.

3. **Create API Keys (for REST API Access)**
   - Open **API Keys** and click **Create Key**.
   - Choose a role:
     - **Full Access (`master`):** Access to all devices, settings, campaigns, pairing, logs, and queue controls.
     - **Scoped (`scoped`):** Restricted strictly to the WhatsApp device IDs you select.
   - Copy the generated `alb_...` key immediately (only a SHA-256 hash and masked prefix are stored).

4. *(Recommended)* **Review Anti-Ban & Gateway Settings**
   - Open **Settings** to adjust:
     - **General:** Gateway name, default sender device ID, default country code, IANA timezone, and global **Webhook Timeout** (`3–60` seconds, default `15s`).
     - **Anti-Ban & Delivery:** Min/max delay (`ms`), batch size, batch cooldown (`sec`), daily limit per device, active sending hours, high-priority bypass (`priority >= 10`), simulate typing, check WhatsApp number before send, max retries, and auto-pause error threshold.
     - **Security:** Update the Web Dashboard admin password.

5. *(Optional — Required for Inbound Messages)* **Configure Per-Device Webhook**
   - Open **Devices** and click the **Integration / Webhook** button on the target device.
   - Toggle **Webhook Enabled**, enter your **Webhook URL** (`http://` or `https://`).
   - Optionally set a **Webhook API Key** and **HMAC Secret** for endpoint authentication & signature verification.
   - Toggle **Include Groups** and/or **Include From Me** as needed.
   - Save settings and click **Test Webhook** to send a `webhook.test` event and verify your receiver returns `2xx`.

6. **Verify via Built-In API Docs or Quick Send**
   - Use **Quick Send** from the Overview/header to test sending a single message immediately.
   - Open **API Docs** in the sidebar to inspect live request payloads pre-filled with your device ID and API key.

### Dashboard Pages Overview

| Page | Purpose |
| :--- | :--- |
| **Overview** | Worker state, daily sent/failed counters, webhook counters, 7-day activity chart, connected devices summary, and **Quick Send** modal. |
| **Queue** | Live server-side table of active queued/processing messages waiting for anti-ban delay. Pause/resume global queue, retry failed items, cancel queued items, or clear finished rows. |
| **Scheduled** | Manage standalone one-time scheduled messages. Create, inspect full content, edit (`PATCH`), or delete before `scheduled_at` arrives. |
| **Campaigns** | Create bulk broadcasts with nested spintax, `{{variable}}` templates, media URL attachments, and `.csv` / `.txt` import (`phone,name,...`). Pause, resume, cancel, or delete campaigns. |
| **Devices** | Add/sync/remove WhatsApp accounts, pair via QR or 8-char code, connect/disconnect/logout, set per-device daily quota overrides, clear cooldown/timelock, and configure **Webhooks** & device API keys. |
| **Logs** | Paginated activity log viewer (filter by level, category, device, search). Automatically pruned to the **last 7 days**. |
| **API Keys** | Create, enable/disable, inspect `last_used_at`, update scopes, or delete external REST API keys. |
| **Settings** | Configure gateway identity, default sender, anti-ban pacing rules, active hours, webhook timeout, and admin password. |
| **API Docs** | Built-in interactive API reference with device/key preview and copy-paste `cURL`, JavaScript, PHP, and JSON examples. |

---

## REST API Reference

### Base URL, Authentication & Roles

- **Base URL:** `http://<HOST>:16969` (all API routes are prefixed with `/api`).
- **Content-Type:** `application/json`.
- **Dashboard Login vs API Keys:** Web Dashboard sessions use an `HttpOnly`, `SameSite=Lax` cookie issued by `POST /api/auth/login` (PBKDF2-HMAC-SHA256). API keys are **rejected** by `/api/auth/login` and `/api/auth/status`.

Pass an API key on protected routes using any of:

```http
X-API-Key: alb_<YOUR_KEY>
```
```http
Authorization: Bearer alb_<YOUR_KEY>
```
```http
GET /api/events?api_key=alb_<YOUR_KEY>
```
*(The `?api_key=` query parameter is primarily useful for browser `EventSource` connections to `/api/events`, which cannot set custom headers.)*

| Access Level | Allowed Credentials |
| :--- | :--- |
| **Public** | No authentication required. |
| **Web Admin Only** | Valid Web Dashboard session cookie only (API keys return `403 Forbidden`). |
| **Master** | Web Dashboard session cookie **or** `master` (Full Access) API Key. |
| **Scoped / Master** | Web Dashboard session cookie, `master` API Key, **or** `scoped` API Key (restricted to `allowed_device_ids`). |

> Legacy upgraded installs still honor `AL_API_KEY` (as `master`) and per-device `device_api_key` (as `scoped` to that device).

---

### Complete Endpoint Matrix

#### Public, Setup & Auth

| Method | Endpoint | Access | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/health` | Public | Service health, version, setup status, and device counts. |
| `GET` | `/api/auth/status` | Public | Web session status (`setup_completed`, `password_required`, `authenticated`, `api_keys_count`). |
| `POST` | `/api/auth/login` | Public | Log in to Web Dashboard with `{ "password": "..." }` (sets `HttpOnly` cookie). |
| `POST` | `/api/auth/logout` | Public | Clear Web Dashboard session cookie. |
| `PUT` | `/api/auth/password` | Web Admin Only | Update dashboard admin password (`current_password`, `new_password`). |
| `GET` | `/api/setup` | Public | Fetch initial setup wizard status/defaults. |
| `POST` | `/api/setup/complete` | Public *(once)* | Complete one-time setup wizard (`409 Conflict` if already completed). |

#### API Key Management

| Method | Endpoint | Access | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/keys` | Web Admin Only | List API key metadata (never returns raw secret or hash). Supports pagination. |
| `POST` | `/api/keys` | Web Admin Only | Create a new API key (`201 Created`). Returns `raw_key` **once**. |
| `PATCH` | `/api/keys/{id}` | Web Admin Only | Update `name`, `role`, `allowed_device_ids`, or `enabled`. |
| `DELETE` | `/api/keys/{id}` | Web Admin Only | Delete an API key. |

#### Stats, Live Events, Settings, Logs & Updates

| Method | Endpoint | Access | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/stats` | Scoped / Master | Queue counts, worker snapshot, device readiness, daily webhook totals, 7-day chart. |
| `GET` | `/api/events` | Master | Server-Sent Events (SSE) stream for real-time updates. |
| `GET` | `/api/settings` | Master | Read public gateway & anti-ban settings (secrets masked as `has_*` booleans). |
| `PUT` | `/api/settings` | Master | Partial update of settings (`default_device_id` accepted as alias for `gowa_default_device_id`). |
| `GET` | `/api/logs` | Master | Activity logs (automatically pruned to 7 days). Supports filter & pagination. |
| `GET` | `/api/system/update` | Web Admin Only | Check latest release availability and return platform update command. |

#### Devices & Pairing

| Method | Endpoint | Access | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/devices` | Scoped / Master | List WhatsApp devices with state, quota, cooldown/timelock, and webhook status. |
| `POST` | `/api/devices` | Master | Create a new WA device (`201 Created`) and optionally start QR / pairing code session. |
| `POST` | `/api/devices/sync` | Master | Reconcile DB device states with live runtime gateway states. |
| `PATCH` | `/api/devices/{id}` | Master | Update label, enabled flag, daily quota override, webhook config, device API key, or clear cooldown/timelock/errors. |
| `DELETE` | `/api/devices/{id}` | Master | Delete a device and its local session. |
| `POST` | `/api/devices/{id}/connect` | Master | Start/resume a device's WhatsApp connection. |
| `POST` | `/api/devices/{id}/disconnect` | Master | Disconnect without logging out the WhatsApp session. |
| `POST` | `/api/devices/{id}/logout` | Master | Log out and unlink the WhatsApp session. |
| `POST` | `/api/devices/{id}/pair-code` | Master | Request an 8-character pairing code for a phone number. |
| `GET` | `/api/devices/{id}/pairing` | Scoped / Master | Fetch latest pairing status, `qr_svg`, `qr_code`, and `pair_code`. |
| `POST` | `/api/devices/{id}/test-webhook` | Master | Send a simulated `webhook.test` POST request to the device's configured webhook URL. |

#### Messages & Queue Control

| Method | Endpoint | Access | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/messages` | Scoped / Master | List active queued messages (message bodies are omitted; finished items are deleted automatically). |
| `POST` | `/api/messages` | Scoped / Master | Enqueue a single message (`201 Created`, or `200 OK` if duplicate `idempotency_key`). |
| `POST` | `/api/messages/bulk` | Scoped / Master | Create a campaign and enqueue up to 10,000 recipients (`201 Created`). |
| `DELETE` | `/api/messages/{id}` | Scoped / Master | Delete a message record (`204 No Content`). |
| `POST` | `/api/messages/{id}/retry` | Scoped / Master | Re-queue a failed message for retry. |
| `POST` | `/api/messages/{id}/cancel` | Scoped / Master | Cancel and immediately delete a queued message. |
| `POST` | `/api/queue/pause` | Master | Pause the global outbound dispatcher queue. |
| `POST` | `/api/queue/resume` | Master | Resume the global outbound dispatcher queue. |
| `POST` | `/api/queue/retry-failed` | Master | Re-queue all failed messages. |
| `DELETE` | `/api/queue/finished` | Master | Clear any remaining finished message records. |

#### Scheduled Messages (Standalone One-Time)

| Method | Endpoint | Access | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/scheduled-messages` | Scoped / Master | List pending scheduled messages (supports filter & pagination). |
| `POST` | `/api/scheduled-messages` | Scoped / Master | Create a one-time scheduled message (`201 Created`; requires RFC3339 `scheduled_at`). |
| `GET` | `/api/scheduled-messages/{id}` | Scoped / Master | Read a pending scheduled message including its editable content. |
| `PATCH` | `/api/scheduled-messages/{id}` | Scoped / Master | Edit recipient, message, media, variables, priority, sender, or `scheduled_at` before dispatch. |
| `DELETE` | `/api/scheduled-messages/{id}` | Scoped / Master | Delete a pending scheduled message (`204 No Content`). |

#### Campaigns

| Method | Endpoint | Access | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/campaigns` | Scoped / Master | List broadcast campaigns (supports filter & pagination). |
| `POST` | `/api/campaigns` | Scoped / Master | Create a broadcast campaign (`201 Created`). |
| `DELETE` | `/api/campaigns/{id}` | Master | Delete a campaign (`204 No Content`). |
| `POST` | `/api/campaigns/{id}/pause` | Master | Pause a running campaign. |
| `POST` | `/api/campaigns/{id}/resume` | Master | Resume a paused campaign. |
| `POST` | `/api/campaigns/{id}/cancel` | Master | Cancel a campaign and delete its remaining queued items. |

---

### Core JSON Request & Response Schemas

> For interactive copy-paste `cURL`, JavaScript, and PHP snippets pre-filled with your live server URL, device ID, and API key, open the **API Docs** tab in the Web Dashboard.

#### Enqueue Single Message — `POST /api/messages`

**Request Body:**

```json
{
  "phone": "081234567890",
  "message": "{Hello|Hi} {{name}}, your OTP code is {{otp}}",
  "message_type": "text",
  "media_url": "",
  "variables": { "name": "Alice", "otp": "482910" },
  "device_id": "wa-primary",
  "auto_failover": false,
  "priority": 10,
  "bypass_active_hours": false,
  "scheduled_at": null,
  "idempotency_key": "otp-alice-482910"
}
```

- `phone` *(required)*: normalized automatically using `default_country_code` if local format is given.
- `device_id` *(optional; aliases: `requested_device_id`, `sender`, `sender_phone`)*: accepts a device ID **or** connected WA phone number. Defaults to `gowa_default_device_id` or first enabled device.
- `auto_failover` *(default `false`)*: sending is strictly **pinned** to `device_id`. Set `true` to allow fallback to another healthy device on disconnect, timelock, consecutive errors, or daily quota exhaustion.
- `priority` *(default `0`)*: values `>= 10` are treated as urgent/OTP (can bypass active sending hours when `high_priority_bypass_hours` is enabled).
- `idempotency_key` *(optional)*: duplicate requests return the existing record with **`200 OK`** instead of **`201 Created`**.
- `message_type` *(default `"text"`)*: `"text"`, `"image"`, or `"file"` (supply `media_url` for media).
- `scheduled_at` *(optional)*: RFC3339 timestamp string.

**Response (`201 Created` / `200 OK`):**

```json
{
  "id": 42,
  "uuid": "5b726f3c-...",
  "campaign_id": null,
  "idempotency_key": "otp-alice-482910",
  "recipient": "6281234567890",
  "raw_recipient": "081234567890",
  "message_type": "text",
  "priority": 10,
  "bypass_active_hours": false,
  "requested_device_id": "wa-primary",
  "auto_failover": false,
  "device_id_used": null,
  "status": "queued",
  "attempts": 0,
  "max_attempts": 3,
  "scheduled_at": null,
  "next_retry_at": null,
  "gowa_message_id": null,
  "last_error": null,
  "created_at": "2026-12-26T03:00:00Z",
  "updated_at": "2026-12-26T03:00:00Z",
  "sent_at": null
}
```

> **Zero-Retention Note:** `template_text`, `rendered_text`, `variables_json`, and `media_url` are intentionally stripped from `/api/messages` and `/api/campaigns` responses, and completed message rows are deleted automatically.

#### Bulk Enqueue / Campaign — `POST /api/messages/bulk`

Maximum **10,000 recipients** per request. `POST /api/campaigns` uses the same core model (`name` instead of `campaign_name`, `media_type` instead of `message_type`).

**Request Body:**

```json
{
  "campaign_name": "End of Month Promo",
  "template_text": "{Hello|Good morning} {{name}}, invoice {{inv}} is due soon.",
  "message_type": "text",
  "media_url": "",
  "device_id": "wa-primary",
  "auto_failover": true,
  "priority": 0,
  "scheduled_at": null,
  "recipients": [
    { "phone": "6281234567890", "variables": { "name": "Alice", "inv": "#101" } },
    { "phone": "12", "variables": { "name": "Invalid" } }
  ]
}
```

**Response (`201 Created`):**

```json
{
  "campaign": {
    "id": "e1d84f2a-...",
    "name": "End of Month Promo",
    "media_type": "text",
    "priority": 0,
    "requested_device_id": "wa-primary",
    "auto_failover": true,
    "status": "running",
    "total_count": 1,
    "sent_count": 0,
    "failed_count": 0,
    "cancelled_count": 0,
    "scheduled_at": null,
    "created_at": "2026-12-26T03:00:00Z",
    "updated_at": "2026-12-26T03:00:00Z"
  },
  "enqueued": 1,
  "rejected": [
    { "phone": "12", "reason": "..." }
  ]
}
```

#### Standalone Scheduled Messages — `/api/scheduled-messages`

Unlike queued messages, scheduled messages **temporarily retain** their content until `scheduled_at` arrives so you can inspect, edit, or delete them beforehand. Once due, the worker moves them into the outbound queue and deletes the row automatically after dispatch.

**Create (`POST /api/scheduled-messages`) — `201 Created`:**

```json
{
  "phone": "081234567890",
  "message": "Hello {{name}}, reminder for your appointment today.",
  "message_type": "text",
  "media_url": "",
  "variables": { "name": "Budi" },
  "priority": 0,
  "bypass_active_hours": false,
  "device_id": "wa-primary",
  "auto_failover": false,
  "scheduled_at": "2027-01-15T09:00:00Z"
}
```

*(Note: `scheduled_at` is **required** and must be a valid RFC3339 timestamp.)*

**Update (`PATCH /api/scheduled-messages/{id}`):** Send any subset of the fields above. To unpin the sender device, pass `"clear_device_id": true`.

**Delete (`DELETE /api/scheduled-messages/{id}`):** Returns **`204 No Content`**.

#### Devices & Pairing — `/api/devices`

**Create Device (`POST /api/devices`) — `201 Created`:**

```json
{
  "id": "wa-sales",
  "label": "Sales WA",
  "phone_number": "6281234567890",
  "auto_connect": true,
  "device_api_key": "",
  "webhook_enabled": true,
  "webhook_url": "https://example.com/webhooks/wa",
  "webhook_api_key": "optional-key",
  "webhook_secret": "optional-hmac-secret"
}
```

*(All fields are optional; `id` is auto-generated if omitted.)*

**Request Pairing Code (`POST /api/devices/{id}/pair-code`):**

```json
{
  "phone_number": "6281234567890",
  "custom_code": null
}
```

**Update Device / Webhook (`PATCH /api/devices/{id}`):**

```json
{
  "label": "Sales WA",
  "enabled": true,
  "daily_limit_override": 250,
  "clear_cooldown": false,
  "clear_timelock": false,
  "reset_errors": false,
  "webhook_enabled": true,
  "webhook_url": "https://example.com/webhooks/wa",
  "webhook_api_key": "my-webhook-key",
  "clear_webhook_api_key": false,
  "webhook_secret": "my-hmac-secret",
  "clear_webhook_secret": false,
  "webhook_include_from_me": false,
  "webhook_include_groups": false
}
```

*(Empty secret fields leave existing values intact unless `clear_*` is `true`.)*

**Create API Key (`POST /api/keys`) — `201 Created` *(Web Admin Only)*:**

```json
{
  "name": "Backend Billing",
  "role": "scoped",
  "allowed_device_ids": ["wa-sales"]
}
```

- `role`: `"master"` (full access) or `"scoped"` (restricted to `allowed_device_ids`).
- Response returns `{ "key": { ... }, "raw_key": "alb_..." }`. Save `raw_key` immediately.

---

### List Query & Pagination Parameters

| Endpoint | Supported Query Parameters |
| :--- | :--- |
| `GET /api/messages` | `status`, `campaign_id`, `device_id`, `priority`, `search`, `sort_by`, `sort_dir`, `limit`, `offset` |
| `GET /api/scheduled-messages` | `device_id`, `priority`, `search`, `sort_by`, `sort_dir`, `limit`, `offset` |
| `GET /api/campaigns` | `status`, `search`, `sort_by`, `sort_dir`, `limit`, `offset`, `paginated` (`true`/`false`) |
| `GET /api/logs` | `level`, `category`, `device_id`, `search`, `sort_by`, `sort_dir`, `limit`, `offset`, `paginated` (`true`/`false`) |
| `GET /api/keys` | `role`, `enabled`, `search`, `sort_by`, `sort_dir`, `limit`, `offset`, `paginated` (`true`/`false`) |

Paginated list responses use:

```json
{
  "items": [],
  "total": 0,
  "limit": 25,
  "offset": 0
}
```

---

### Message Formatting (Spintax & Variables)

Messages support **nested spintax** and **per-recipient variables**:

```text
{Hello|Hi|Good {morning|afternoon}} {{name}}, your order {{order_id}} is ready.
```

Each recipient receives a randomly chosen variation with `{{key}}` substituted from their `variables` map.

---

### Error Response Format

All error responses return a uniform JSON object:

```json
{
  "error": {
    "code": "BAD_REQUEST",
    "message": "Validation failed: ..."
  }
}
```

| HTTP Status | `error.code` | Meaning |
| :--- | :--- | :--- |
| `400` | `BAD_REQUEST` | Validation error (invalid phone, missing field, bad RFC3339 timestamp, etc.). |
| `401` | `UNAUTHORIZED` | Missing/invalid session cookie or API key, or disabled API key. |
| `403` | `FORBIDDEN` | Valid credentials, but insufficient role (e.g. API key calling Web Admin endpoint or scoped key accessing another device). |
| `404` | `NOT_FOUND` | Requested resource or `/api/*` route does not exist. |
| `409` | `CONFLICT` | State conflict (e.g. calling `/api/setup/complete` after setup is already done). |
| `502` | `COURIER_ERROR` | Underlying WhatsApp gateway/session error. |
| `500` | `DATABASE_ERROR` / `INTERNAL_ERROR` | Unexpected server error. |

---

## Webhooks

### Setup in Web UI

1. Go to **Devices** and click the **Integration / Webhook** button on the device.
2. Enable **Webhook** and enter your **`http://` or `https://` URL**.
3. Optionally set **Webhook API Key** and **Webhook Secret** (HMAC-SHA256).
4. Choose whether to forward **Groups** (`webhook_include_groups`) and **From Me** (`webhook_include_from_me`) messages.
5. Save, then click **Test Webhook** to confirm your endpoint accepts `webhook.test` with HTTP `2xx`.

You can also configure these fields via `PATCH /api/devices/{id}` and trigger tests via `POST /api/devices/{id}/test-webhook`. Global HTTP timeout is set under **Settings** (`webhook_timeout_sec`, clamped to **`3–60` seconds**, default `15s`).

### Delivery, Filtering & Retries

- **Zero-Retention Forwarding:** Incoming messages are parsed and forwarded **directly from memory** — chat messages are never written to SQLite.
- **Automatically Ignored:** WhatsApp Status broadcasts and Newsletters are always skipped. `is_from_me` and `is_group` messages are skipped unless enabled on the device.
- **Retry Schedule:** Attempts run at **`0s`**, **`+2s`**, and **`+5s`**. Retries stop immediately on HTTP `4xx` responses **except** `408 Request Timeout` and `429 Too Many Requests`.
- **Delivery Status:** The device's last webhook status (e.g. `OK (200)` or `Failed: ...`) and timestamp are stored on the device record; failures are logged to Activity Logs (retained 7 days).

### Outgoing HTTP Headers

| Header | Always Sent | Description |
| :--- | :---: | :--- |
| `Content-Type` | Yes | `application/json` |
| `User-Agent` | Yes | `al-blaster/<version>` |
| `X-Webhook-Event` | Yes | `message.received` (inbound) or `webhook.test` (test button/API) |
| `X-Webhook-Device-Id` | Yes | Receiving WhatsApp device ID |
| `X-Webhook-Timestamp` | Yes | Unix timestamp in seconds |
| `X-Webhook-Signature-256` | If secret set | `sha256=<lowercase_hex_hmac_sha256>` over raw request body |
| `X-Hub-Signature-256` | If secret set | Same value as `X-Webhook-Signature-256` |
| `X-API-Key` | If API key set | Configured `webhook_api_key` |
| `X-Webhook-API-Key` | If API key set | Same value as `X-API-Key` |
| `Authorization` | If API key set | `Bearer <webhook_api_key>` |

### Payload Schema

```json
{
  "event": "message.received",
  "device_id": "wa-primary",
  "device_phone": "6281234567890",
  "device_label": "Primary WA",
  "timestamp": "2026-12-26T03:00:00.123456Z",
  "message": {
    "id": "3EB0A1B2C3D4E5F6",
    "chat_jid": "628111222333@s.whatsapp.net",
    "sender_jid": "628111222333@s.whatsapp.net",
    "sender_phone": "628111222333",
    "push_name": "Alice Smith",
    "is_group": false,
    "is_from_me": false,
    "is_offline": false,
    "type": "text",
    "text": "Hi support, what is the status of my order?",
    "caption": null,
    "timestamp": "2026-12-26T02:59:58Z"
  }
}
```

Supported `message.type` values: `text`, `image`, `video`, `audio`, `document`, `sticker`, `location`, `contact`, `reaction`, `other`.  
For `webhook.test` events, `"event"` is `"webhook.test"` and `message.is_offline` is omitted.

### Verifying Signatures & API Keys

1. Read the **raw UTF-8 request body** (before JSON parsing/re-serializing).
2. If `webhook_api_key` is configured, compare `X-Webhook-API-Key` (or `Authorization: Bearer ...`) against your stored key.
3. If `webhook_secret` is configured, compute `HMAC-SHA256(secret, raw_body)`, hex-encode in lowercase, prefix with `sha256=`, and compare against `X-Webhook-Signature-256` using a **constant-time comparison** function.

> Ready-to-copy Node.js (Express) and PHP verification snippets are available in the Web Dashboard under **API Docs → Inbound Webhooks**.

---

## Real-Time Events (SSE)

Connect to `GET /api/events` (Master API Key via header or `?api_key=...`, or Web Admin session cookie) to receive Server-Sent Events tagged by `type`:

| `type` | Payload Fields | Trigger |
| :--- | :--- | :--- |
| `worker_state` | `worker` (`state`, `detail`, `next_action_at`, `within_active_hours`, `queue_paused`) | Dispatcher state changes. |
| `message_updated` | `message_id`, `status` | A queued message changes status. |
| `queue_changed` | *(none)* | Queue items added, retried, cancelled, paused, or cleared. |
| `scheduled_changed` | *(none)* | Scheduled message created, updated, deleted, or dispatched. |
| `devices_changed` | *(none)* | Device added, updated, connected, disconnected, or webhook status changed. |
| `pairing_updated` | `pairing` (`device_id`, `status`, `qr_code`, `qr_svg`, `pair_code`, `expires_at`, `error`, `updated_at`) | QR code rotated, pairing code ready, or pairing completed. |
| `activity_logged` | `log` (`id`, `level`, `category`, `device_id`, `message`, `details_json`, `created_at`) | New activity log entry recorded. |

---

## Environment Variables

Most settings are configured through the Web UI and stored in SQLite. Optional environment variables (see [.env.example](.env.example)):

| Variable | Default | Description |
| :--- | :--- | :--- |
| `HOST` | `0.0.0.0` | HTTP bind address. |
| `PORT` | `16969` | HTTP listen port. |
| `DATABASE_URL` | `sqlite://al-blaster.db?mode=rwc` | SQLite database connection URL. |
| `SESSIONS_DIR` | `<db_dir>/sessions` | Directory for WhatsApp session SQLite files. |
| `WA_DEVICE_NAME` | `al-blaster` | Default linked-device name displayed in WhatsApp. |
| `DEFAULT_DEVICE_ID` | *(empty)* | Optional initial default sender device ID (alias: `GOWA_DEFAULT_DEVICE_ID`). |
| `AL_API_KEY` | *(empty)* | Optional legacy master API key bootstrap value. |

---

## For Developers & Maintainers

### Architecture & Technical Details

- **Single Binary (Pure Rust):** Backend powered by **Axum + SQLite (WAL mode) + `whatsapp-rust`** (direct multi-device Noise/Signal protocol), with the **React + Vite** frontend (`web/dist`) embedded directly into the binary via `rust-embed`.
- **Zero-Retention & No History Sync:** Intentionally disables history sync (`skip_history_sync` + `require_full_sync = false`), strips message payloads/secrets from the session store (`sessions/`), and deletes outbound rows upon completion. In-flight `processing` rows are safely recovered to `queued` on startup.
- **Security & Auth Separation:**
  - Web UI sessions use `HttpOnly` cookies backed by **PBKDF2-HMAC-SHA256** password hashing.
  - Multiple API keys are stored as **SHA-256** hashes with **Master** and **Scoped** roles.
  - Inbound messages are forwarded directly from memory per WA device with optional **API Key** and **HMAC-SHA256** headers.
- **Anti-Ban Engine Internals:**
  - Triangular random jitter for inter-message delays (including subtle length-based variance).
  - IANA timezone-aware active hours with bypass support for `priority >= 10` or `bypass_active_hours: true`.
  - Strict sender pinning by default, with opt-in `auto_failover: true` per request on disconnect, timelock, consecutive errors, or daily quota exhaustion.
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
sudo apt install ./dist/al-blaster_1.28.0_amd64.deb

# Manual upgrade (backing up the database first is recommended)
sudo cp /etc/al-blaster/al-blaster.db /etc/al-blaster/al-blaster.db.bak
sudo apt install ./dist/al-blaster_1.28.1_amd64.deb

# If reinstalling the same version, pass --reinstall:
sudo apt install --reinstall ./dist/al-blaster_1.28.0_amd64.deb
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
4. Push a version tag matching `Cargo.toml` (e.g., `git tag -a v1.28.0 -m "Release v1.28.0" && git push origin v1.28.0`) or manually trigger **Release & Publish APT Repository** from **Actions -> Run workflow** to publish:
   - The GitHub Release (`.deb`, static binaries, `SHA256SUMS`, `al-blaster.gpg`, `install.sh`)
   - The signed APT Repository & end-user documentation on GitHub Pages
   - Multi-arch Alpine Docker images (`linux/amd64` & `linux/arm64`) on `ghcr.io/<owner>/al-blaster` (after the first push, set the GHCR package visibility to **Public** under GitHub Packages settings).
