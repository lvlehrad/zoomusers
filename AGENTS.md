# Agent & Contributor Guide (`AGENTS.md`)

This repository is collaboratively maintained using multiple coding agents (Antigravity, Codex) and human contributors. **Read this file before modifying code, Docker configs, plugins, or Nginx rules.**

## 1. Stack Architecture
- **NodeBB:** Official `ghcr.io/nodebb/nodebb:4.17.4` built via `Dockerfile` with **exact pinned versions** of all 15 active plugins (`--save-exact`) and fail-closed privacy patches (`patches/apply-privacy-patches.js`).
- **MongoDB:** `mongo:9.0.9` LTS with `--auth` enabled (`FCV 9.0`), `--wiredTigerCacheSizeGB 1`.
- **Redis:** `redis:8.12.2-alpine` running strictly **RAM-only** (`--save "" --appendonly no`, no volume mount).
- **Custom Plugin:** `nodebb-plugin-light-dark-toggle/` mounted read-only into NodeBB (`./nodebb-plugin-light-dark-toggle:/usr/src/app/node_modules/nodebb-plugin-light-dark-toggle:ro`).
- **Reverse Proxy:** `nginx/zoomusers.com.conf` (2 workers on `127.0.0.1:4567-4568`, opaque `express.sid`/`?sid=` sticky sessions, zero access logs, full IP-header stripping, origin-locked CSP).

## 2. Non-Negotiable Privacy & Security Invariants

Never break any of the following invariants when adding features (especially login, registration, chat, uploads, or plugins):

1. **Zero IP Collection & Zero Forwarding:**
   - Nginx must overwrite `X-Real-IP` and `X-Forwarded-For` with `0.0.0.0` and clear `Forwarded`, `CF-Connecting-IP`, `CF-Connecting-IPv6`, `True-Client-IP`, `X-Client-IP`, `X-Forwarded-Host` on every HTTP and WebSocket location.
   - NodeBB must never store client IPs in MongoDB (`ip:*`, `uid:*:ip`, `event:*`, `post:*`, `message:*`, `registration:queue`), Redis sessions (`req.session.meta.ip`), or logs.
   - **No IP-based global lockouts:** Because `req.ip` is forced to `0.0.0.0`, never re-introduce `lockout:ip:*` or IP-keyed rate limits inside NodeBB—use per-account (`uid`) limits in NodeBB or RAM-only Nginx `limit_req_zone`.
2. **No Email Requirement & Minimal Session Metadata:**
   - Users register and log in with **username + password only** (`requireEmailAddress: 0`). Never add mandatory email fields or email-based tracking.
   - Redis sessions must not store `ip`, `browser`, `platform`, or `version` (User-Agent fingerprinting).
   - Redis must remain RAM-only (`--save "" --appendonly no`).
3. **Zero Ongoing Behavioral Tracking:**
   - Do not persist `lastonline`, `users:online`, `uid:*:tids_read`, `tid:*:bookmarks`, `analytics:*`, `errors:*`, or post edit diffs (`diff:*`).
4. **Mandatory 72-Hour Chat Retention:**
   - Private chats, group chats, and public chat rooms remain **enabled**, with immediate **read-time 72-hour enforcement** and **15-minute + startup permanent purge** (`patches/messaging-retention.js`), zero `searchchat` indexing, empty notification `bodyLong`, and unreferenced chat attachment cleanup.
5. **Strict Self-Hosted Assets & CSP:**
   - Never load third-party scripts, fonts (e.g., Google Fonts), CDNs, Gravatar, or external CAPTCHAs. Everything must work under the strict CSP in `nginx/zoomusers.com.conf` (`img-src 'self' data: blob:`, `font-src 'self' data:`, `object-src 'none'`, origin-locked `connect-src`).
6. **Image EXIF Stripping:**
   - All uploaded raster images (`.jpg`, `.jpeg`, `.png`, `.webp`) must continue to be re-encoded without metadata via `sharp`.
7. **Reproducible Builds & Fail-Closed Patches:**
   - Never use `@latest` in `Dockerfile`—always pin exact plugin versions.
   - All NodeBB core modifications must live in `patches/` (or a dedicated plugin directory), never edited manually inside a running container.
   - `patches/apply-privacy-patches.js` is fail-closed; if you modify login/register/core files, ensure `docker compose build nodebb` still passes cleanly.

## 3. Secrets & Data Safety
- **NEVER commit** `.env`, `mongo-data*`, `redis-data`, `uploads`, `build`, `*.gz`, or SSL keys/certs.
- Always run `git status` and check for secrets before committing or pushing.

## 4. Required Verification After Changes
1. Rebuild image and verify all fail-closed patches pass:
   ```sh
   docker compose build nodebb
   ```
2. Run the plugin unit tests (if touching `nodebb-plugin-light-dark-toggle`):
   ```sh
   cd nodebb-plugin-light-dark-toggle && node --test
   ```
3. Run the automated 17-point privacy & reliability acceptance test suite (`scripts/privacy-test.mjs`) against a **separate test database** (`MONGO_DATA_DIR=./mongo-data-test`)—never run synthetic tests against the clean final database (`mongo-data-final/`).
4. Commit with a clear message summarizing what changed and what tests were run so other agents have full context via `git log`.
