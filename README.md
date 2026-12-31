# ZoomUsers — Privacy-Hardened NodeBB Stack

This repository contains the complete, auditable Docker configuration, NodeBB `v4.17.4` privacy patches, 72-hour ephemeral chat retention engine, custom light/dark theme toggle plugin, hardened Nginx reverse-proxy config, and automated privacy test suite powering ZoomUsers.

We publish this repository openly so community members and security reviewers can inspect exactly what runs on the server and verify our privacy claims independently.

---

## Realistic Threat Model

Please understand what this server hardening **does** and **does not** protect against:

- **Strong protection against post-hoc database or disk seizure:** The server does not log visitor IPs, does not store user IPs/User-Agents/emails/online timestamps/reading history in MongoDB or Redis, keeps sessions strictly in volatile RAM, strips EXIF metadata from uploaded images, and permanently purges chat messages after 72 hours.
- **Not a substitute for a VPN / Tor against network surveillance or live compromise:** Standard HTTPS protects content in transit, not the fact that your ISP sees a connection to our domain/IP. And no application patch can stop an adversary who gains live root control of a running server from capturing *future* network traffic.
- **Chats are NOT end-to-end encrypted (E2EE):** Forum DMs and chat rooms are auto-deleted after 72 hours, but are readable by the server while they exist. For sensitive private coordination, use dedicated E2EE tools (e.g. Signal or Session), and never share personal identities, phone numbers, or private VPN credentials/keys.

---

## Key Privacy & Security Architecture

| Layer | Implementation | Auditable File |
| :--- | :--- | :--- |
| **Pinned Core & Plugins** | Official `ghcr.io/nodebb/nodebb:4.17.4` + exact pinned versions of all 15 active plugins | [`Dockerfile`](Dockerfile) |
| **Zero-IP & Behavioral Privacy** | Fail-closed build-time patches forcing `req.ip`/`socket.ip` to `0.0.0.0`, stripping IP & User-Agent from Redis sessions, disabling `User.logIP`, IP lockouts, `lastonline`, `users:online`, `tids_read`, `tid:*:bookmarks`, `analytics:*`, `errors:*`, and `searchchat` | [`patches/apply-privacy-patches.js`](patches/apply-privacy-patches.js) |
| **72-Hour Ephemeral Chat** | Immediate read-time 72h cutoff + startup & 15-minute permanent purge of expired messages, reaction keys, chat notifications, unreferenced chat attachments, and empty inactive DM rooms | [`patches/messaging-retention.js`](patches/messaging-retention.js) |
| **Image EXIF Stripping** | All uploaded `.jpg`/`.jpeg`/`.png`/`.webp` files are re-encoded via `sharp` without metadata (removes GPS, camera model, serials) | [`patches/apply-privacy-patches.js`](patches/apply-privacy-patches.js) |
| **RAM-Only Redis & Auth'd MongoDB** | `redis:8.12.2-alpine` with `--save "" --appendonly no` (no disk persistence); `mongo:9.0.9` with `--auth`; zero-log Docker override | [`docker-compose.yml`](docker-compose.yml), [`docker-compose.prod.yml`](docker-compose.prod.yml) |
| **Hardened Nginx Reverse Proxy** | `access_log off`, strips all client/CDN IP headers (`X-Real-IP`, `X-Forwarded-For`, `Forwarded`, `CF-Connecting-IP`, `True-Client-IP`, etc.), opaque SID/cookie sticky sessions (no `ip_hash`), origin-locked CSP blocking external images/fonts/objects | [`nginx/zoomusers.com.conf`](nginx/zoomusers.com.conf) |
| **Light / Dark Mode Plugin** | First-party theme toggle restricting skins cleanly to Default & Darkly with zero third-party font/asset requests | [`nodebb-plugin-light-dark-toggle/`](nodebb-plugin-light-dark-toggle/) |
| **Automated Privacy Verification** | 17-point acceptance test suite testing zero-IP logins, multi-user non-collision, EXIF stripping, 72h read-time & permanent chat purge, multi-worker sticky polling, CSP/headers, and downtime recovery | [`scripts/privacy-test.mjs`](scripts/privacy-test.mjs) |

---

## Quick Start (Local Audit / Development)

1. Copy `.env.example` to `.env` and fill in strong random values:
   ```sh
   cp .env.example .env
   ```
2. Build and start the stack:
   ```sh
   docker compose build nodebb
   docker compose up -d
   ```
3. For production VPS deployment (disables Docker host JSON logging):
   ```sh
   cp config.production.json config.json
   docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d
   ```
4. Install [`nginx/zoomusers.com.conf`](nginx/zoomusers.com.conf) into `/etc/nginx/sites-available/` with your TLS certificates.

See [`AGENTS.md`](AGENTS.md) for contributor guidelines and privacy invariants.
