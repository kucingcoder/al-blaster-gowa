---
name: project-map
description: Peta arsitektur ringkas proyek al-blaster (Rust + React/Vite). WAJIB dibaca pertama kali saat new chat.
---

# Project Map — Al-Blaster

## Stack & Entry Points
- **Backend (Rust):** `Cargo.toml`, entry `src/main.rs`, DB SQLite + SQL migrations (`migrations/0001_init.sql` s.d. `0005_no_message_storage.sql`).
- **Frontend (React + Vite + TS):** `web/package.json`, `web/vite.config.ts`, `web/src/main.tsx`, `web/src/App.tsx`.
- **Build & Packaging:** `build.sh`, `install.sh`, `Dockerfile`, `Dockerfile.cross`, `docker-compose.yml`, `packaging/{apt,deb,docker}/`.

## Peta Modul Inti
- **Rust `src/`:**
  - `main.rs` (bootstrap server) | `config.rs` | `db.rs` | `models.rs` | `error.rs`
  - `auth.rs` (password & multi API key)
  - `routes/mod.rs`, `routes/api.rs` (HTTP endpoints)
  - `worker.rs` (queue/campaign worker) | `wa_gateway.rs` (integrasi WA) | `anti_ban.rs` (throttling/failover) | `webhook.rs`
- **Frontend `web/src/`:** `App.tsx`, `api.ts`, `types.ts`, `utils.ts`, `styles.css`, `components/`, `hooks/`.

## Aturan Hemat Token Khusus Repo Ini
- **JANGAN** baca/grep `target/`, `web/node_modules/`, `web/dist/`, `web/package-lock.json`, `web/tsconfig.tsbuildinfo`, `Cargo.lock`, `sessions/`, `docs/screenshots/`, atau `al-blaster.db*`.
- **JANGAN** baca penuh `README.md` (13,6 KB) di awal sesi; cari bagian spesifik saja jika perlu.
- Cek cepat Rust pakai `cargo check` (bungkus `rtk err cargo check` jika log panjang); frontend pakai `npm --prefix web run build` atau `npx --prefix web tsc --noEmit`.
