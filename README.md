# 9r — REST API + Web Dashboard untuk 9Router

Aplikasi Node.js ringan (tanpa dependency npm runtime) yang membungkus **9Router** (gateway AI OpenAI-compatible) dengan REST API, web dashboard, autentikasi API key, SQLite, rate limit, dokumentasi OpenAPI, dan preset provider **Inferway**.

Dirancang untuk VPS kecil: RAM 1–1,5 GB dan **storage 1 GB**. Lihat [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) untuk panduan deployment lengkap dan budget disk.

---

## Fitur

- **REST API JSON konsisten** dengan format error seragam: `{ "error": { "code": "...", "message": "..." } }`.
- **API key** untuk klien API: disimpan sebagai **hash scrypt + salt** di SQLite (tidak pernah plaintext), bisa dibuat, dilihat prefix-nya, dan dicabut (revoke).
- **Sesi admin** untuk dashboard: cookie HMAC `HttpOnly`, `SameSite=Lax`, otomatis `Secure` jika `baseUrl` HTTPS.
- **Rate limit** per API key (admin per IP), limiter khusus login, batas ukuran body, timeout upstream.
- **CORS allowlist** eksplisit (wildcard `*` ditolak saat config dimuat).
- **Health check** `GET /health`, **OpenAPI 3.0** `/openapi.json`, **Swagger UI** `/docs`.
- **SQLite** memakai `node:sqlite` bawaan Node.js + migrasi berversi (`PRAGMA user_version`), tanpa dependency native.
- **Structured log JSON** ke stdout dan file dengan rotasi ukuran (hemat disk).
- **9Router integration**: `GET /api/models` dan `POST /api/chat` (JSON maupun streaming SSE). API key 9Router hanya hidup di sisi server.
- **Provider Inferway**: preset di `config/providers.json` + script `npm run setup:9router` untuk mendaftarkannya ke 9Router.
- **Web dashboard** static (tanpa build step) yang di-serve aplikasi yang sama.
- **Graceful shutdown** (`SIGTERM`/`SIGINT`), **systemd unit**, `deploy.sh`, dan script backup SQLite (`VACUUM INTO`).

## Arsitektur

```text
Internet
  │  HTTPS
  ▼
Cloudflare DNS + Cloudflare Tunnel (cloudflared)
  │  http://127.0.0.1:3000
  ▼
9r (satu proses Node.js)
  ├── REST API (/api/*) + /health + /openapi.json + /docs
  ├── Web dashboard (/)
  ├── SQLite (/opt/9r/data/9r.sqlite)
  └── 9Router client (routerUrl, routerKey) ──► 127.0.0.1:20128/v1
                                                     │
                                                     ▼
                                            Inferway (https://api.inferway.ai/v1)
                                            prefix model: inferway/
```

9Router adalah service terpisah. Aplikasi ini **tidak** memanggil provider AI langsung dan tidak pernah menerima API key provider.

## Kebutuhan

- Node.js **>= 22.5** (LTS 22; memakai `node:sqlite` dan `process.loadEnvFile`).
- npm (untuk lockfile & script); tidak ada dependency runtime.
- 9Router terpasang dan berjalan terpisah (default `http://127.0.0.1:20128/v1`).
- Storage untuk aplikasi ini < 1 MB. Untuk budget lengkap VPS 1 GB, lihat [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md#2-budget-storage-1-gb).

## Struktur proyek

```text
9r/
├── .env.example                 # template konfigurasi (semua nama env camelCase)
├── .gitignore
├── .nvmrc
├── README.md
├── package.json                 # type module, scripts start/dev/test/migrate/setup:9router/backup
├── package-lock.json
├── deploy.sh                    # update deploy dari Git (fast-forward + migrate + restart + health)
├── config/
│   └── providers.json           # preset provider: inferway
├── deploy/
│   ├── 9r.service               # systemd unit
│   └── cloudflared.yml          # contoh config Cloudflare Tunnel
├── docs/
│   └── DEPLOYMENT.md            # panduan deployment lengkap (VPS 1 GB)
├── public/                      # dashboard + Swagger UI shell (static, tanpa build)
│   ├── index.html
│   ├── app.js
│   ├── styles.css
│   ├── docs.html
│   ├── docs.js
│   └── favicon.svg
├── scripts/
│   ├── setup-9router.mjs        # daftarkan provider (inferway) ke 9Router
│   └── backup-db.mjs            # backup SQLite konsisten (VACUUM INTO)
├── src/
│   ├── server.js                # entry point: load .env, listen, signal handling
│   ├── app.js                   # routing, handlers, rate limit, auth, log
│   ├── config.js                # parsing & validasi env
│   ├── db.js                    # koneksi SQLite + migrasi
│   ├── keys.js                  # create/verify/list/revoke API key (scrypt)
│   ├── auth.js                  # sesi admin, password check, cookie
│   ├── requests.js              # riwayat request (auto-prune)
│   ├── nine-router.js           # client 9Router (timeout, error mapping)
│   ├── providers.js             # baca config/providers.json
│   ├── validate.js              # validasi input & whitelist body chat
│   ├── openapi.js               # spesifikasi OpenAPI 3.0
│   ├── ratelimit.js             # limiter in-memory
│   ├── logger.js                # JSON log + rotasi
│   ├── errors.js                # AppError & format error response
│   ├── http.js                  # helper JSON, cookie, IP, CORS, security headers
│   └── migrate.js               # jalankan migrasi DB saja
└── test/                         # test node:test (API, auth, chat, setup, backup)
```

## Mulai cepat (lokal)

```bash
git clone https://github.com/Dixilit/9rtr.git /opt/9r
cd /opt/9r

# tidak ada dependency runtime; lockfile tetap tersedia
npm ci --omit=dev

cp .env.example .env
chmod 600 .env

# isi secret (contoh generate)
openssl rand -hex 32   # sessionSecret
openssl rand -hex 32   # apiSecret
```

Isi minimal di `.env` untuk lokal:

```dotenv
nodeEnv=development
port=3000
host=127.0.0.1
baseUrl=http://127.0.0.1:3000
databasePath=./data/9r.sqlite
logDir=./logs
adminPassword=admin-lokal-kuat
routerUrl=http://127.0.0.1:20128/v1
routerKey=9router-api-key-dari-dashboard
```

Jalankan:

```bash
npm run migrate     # opsional; migrasi juga otomatis saat start
npm start
```

- Health: <http://127.0.0.1:3000/health>
- Dashboard: <http://127.0.0.1:3000> (login dengan `adminPassword`)
- API docs (Swagger UI): <http://127.0.0.1:3000/docs>
- OpenAPI JSON: <http://127.0.0.1:3000/openapi.json>

## Konfigurasi `.env`

Semua nama env memakai **camelCase** (maks. 2 kata). Kolom terakhir adalah padanan nama contoh di dokumen deployment guide asli.

| Env | Default | Keterangan | Padanan di guide |
| --- | --- | --- | --- |
| `nodeEnv` | `development` | `production` mengaktifkan validasi ketat & wajib secret. | `NODE_ENV` |
| `port` | `3000` | Port HTTP aplikasi. | `PORT` |
| `host` | `127.0.0.1` | Bind address; jangan `0.0.0.0` jika pakai Cloudflare Tunnel. | `HOST` |
| `baseUrl` | `http://<host>:<port>` | URL publik; dipakai untuk origin cookie/CSRF. `.env.example` memakai `https://api.example.com`. | `APP_BASE_URL` |
| `databasePath` | `./data/9r.sqlite` | Lokasi SQLite. Di VPS: `/opt/9r/data/9r.sqlite`. | `DATABASE_PATH` |
| `logDir` | `./logs` | Folder log JSON. | — |
| `logLevel` | `info` | `info` \| `warn` \| `error` \| `silent`. | — |
| `logSize` | `5242880` | Ukuran maksimum 1 file log (byte) sebelum rotasi (5 MB). | — |
| `logFiles` | `3` | Jumlah file log yang disimpan (termasuk `app.log`). | — |
| `usageRows` | `2000` | Maksimal baris riwayat request di SQLite. | — |
| `backupKeep` | `5` | Jumlah backup lokal yang disimpan `npm run backup`. | — |
| `sessionSecret` | — | **Wajib di production**, min 32 karakter. Menandatangani cookie sesi. | `SESSION_SECRET` |
| `apiSecret` | — | **Wajib di production**, min 32 karakter. Pepper untuk hash API key — jangan diganti setelah ada key aktif (key lama jadi tidak valid). | `API_KEY_SECRET` |
| `adminPassword` | — | **Wajib di production**, min 8 karakter. Password login dashboard. | — |
| `corsOrigin` | kosong | Origin tambahan dipisah koma. `*` ditolak. | — |
| `trustProxy` | `false` | `true` jika di belakang Cloudflare Tunnel/reverse proxy (ambil IP dari `cf-connecting-ip`/`x-forwarded-for`). | — |
| `bodyMax` | `1048576` | Batas ukuran body JSON (byte). | — |
| `rateMax` | `60` | Maksimal request per window untuk tiap API key / admin IP. | — |
| `rateWindow` | `60000` | Panjang window rate limit (ms). | — |
| `aiTimeout` | `60000` | Timeout request ke 9Router (ms). | — |
| `routerUrl` | `http://127.0.0.1:20128/v1` | Base URL OpenAI-compatible 9Router (termasuk `/v1`). Atau `--router` saat setup. | `NINE_ROUTER_BASE_URL` |
| `routerKey` | — | API key 9Router (dibuat di dashboard 9Router). Tidak pernah dikembalikan ke client/log. | `NINE_ROUTER_API_KEY` |
| `inferwayKey` | — | API key provider Inferway, dipakai `npm run setup:9router` (alternatif `--key-file`). | — |
| `routerPassword` | — | Password dashboard 9Router untuk `npm run setup:9router` (alternatif CLI token `~/.9router`). | — |
| `routerData` | `~/.9router` | Opsional: lokasi `DATA_DIR` 9Router untuk membaca CLI token. | — |

Di `nodeEnv=production`, aplikasi menolak start jika `sessionSecret`/`apiSecret` < 32 karakter atau `adminPassword` < 8 karakter.

## API

Format error selalu:

```json
{ "error": { "code": "invalid_api_key", "message": "API key tidak valid atau sudah dicabut." } }
```

| Method | Path | Auth | Fungsi |
| --- | --- | --- | --- |
| `GET` | `/health` | publik | Status aplikasi, DB, apakah 9Router terkonfigurasi. |
| `POST` | `/api/auth/login` | publik (rate limit ketat) | Login admin; set cookie `9r_session`. |
| `POST` | `/api/auth/logout` | publik | Hapus cookie sesi. |
| `GET` | `/api/auth/session` | publik | `{ authenticated, expiresAt }`. |
| `GET` | `/api/keys` | cookie admin | Daftar API key (tanpa hash/plaintext). |
| `POST` | `/api/keys` | cookie admin | Buat API key baru `{ name }`; plaintext `key` dikembalikan sekali. |
| `DELETE` | `/api/keys/{id}` | cookie admin | Revoke API key. |
| `GET` | `/api/models` | API key **atau** cookie admin | Daftar model dari 9Router. |
| `POST` | `/api/chat` | API key **atau** cookie admin | Chat completion lewat 9Router (`stream: true` → SSE). |
| `GET` | `/api/stats` | cookie admin | Statistik memori, DB, disk, status 9Router, daftar provider. |
| `GET` | `/api/usage?limit=20` | cookie admin | Riwayat request terakhir. |
| `GET` | `/api/providers` | cookie admin | Preset provider dari `config/providers.json` (tanpa key). |

Autentikasi API key:

```http
Authorization: Bearer 9r_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
```

atau header `X-API-Key: 9r_...`.

### Contoh alur curl

```bash
# 1. login admin (simpan cookie)
curl -sS -c cookies.txt http://127.0.0.1:3000/api/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"password":"admin-lokal-kuat"}'

# 2. buat API key (plaintext "key" hanya muncul di sini)
curl -sS -b cookies.txt http://127.0.0.1:3000/api/keys \
  -H 'Content-Type: application/json' \
  -d '{"name":"laptop"}'

# 3. daftar model lewat API key
curl -sS http://127.0.0.1:3000/api/models \
  -H "Authorization: Bearer 9r_..."

# 4. chat non-stream
curl -sS http://127.0.0.1:3000/api/chat \
  -H "Authorization: Bearer 9r_..." \
  -H 'Content-Type: application/json' \
  -d '{"model":"inferway/qwen/qwen4-35b-a3b-uncensored","messages":[{"role":"user","content":"Halo, jawab singkat."}]}'

# 5. chat streaming (SSE)
curl -N http://127.0.0.1:3000/api/chat \
  -H "Authorization: Bearer 9r_..." \
  -H 'Content-Type: application/json' \
  -d '{"model":"inferway/qwen/qwen4-35b-a3b-uncensored","messages":[{"role":"user","content":"Halo"}],"stream":true}'
```

Header rate limit pada `/api/models` dan `/api/chat`: `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset` (epoch detik), dan `Retry-After` saat HTTP 429.

## Dashboard

Dashboard di `GET /` (static dari `public/`, tanpa build step) berisi:

- **Ringkasan**: uptime, status 9Router (online/offline/latency/jumlah model), jumlah API key aktif, total request tercatat, RSS memori, sisa disk data.
- **API Keys**: buat key, copy key baru (hanya sekali), lihat prefix/last used/use count, revoke.
- **Playground**: pilih model dari 9Router (default ke model Inferway jika ada), kirim chat dengan system prompt opsional, opsi stream SSE, tampilkan latency & token usage.
- **Models**: daftar model dari 9Router; model berprefix `inferway/` di-highlight.
- **Usage**: 20 request terakhir (waktu, method/path, status, latency, actor, model, tokens).
- **Providers**: preset `Inferway` dari `config/providers.json` + contoh perintah setup.

## 9Router + provider Inferway

9Router dianggap service lokal terpisah. Default-nya: dashboard `http://localhost:20128`, API OpenAI-compatible `http://localhost:20128/v1`, data di `~/.9router`.

1. Jalankan 9Router terpisah (disarankan bind localhost, mis. `9router -H 127.0.0.1`, dan ganti password default dashboard).
2. Buat API key di dashboard 9Router → isi `routerKey` di `.env` aplikasi ini.
3. Isi `routerUrl=http://127.0.0.1:20128/v1` (sesuaikan port aktual 9Router).
4. Daftarkan provider **Inferway** ke 9Router:

   ```bash
   # otomatis (CLI token lokal ~/.9router atau password dashboard lewat routerPassword)
   npm run setup:9router -- --key-file ~/.secrets/inferway-key

   # atau jika API key ada di env inferwayKey
   npm run setup:9router
   ```

   Script melakukan:
   - `GET/POST {router}/api/provider-nodes` → node OpenAI-compatible:
     `name=Inferway`, `prefix=inferway`, `apiType=chat`, `baseUrl=https://api.inferway.ai/v1`.
   - `GET/POST {router}/api/providers` → menempelkan API key Inferway ke node tersebut.
   - Idempotent: kalau node/connection sudah ada, tidak membuat duplikat.
   - Tidak pernah mencetak API key atau password.
   - Autentikasi ke API admin 9Router: pakai `x-9r-cli-token` dari `~/.9router` (machine-id + auth/cli-secret), atau `routerPassword` / `--password` (login cookie `auth_token`), atau `--data-dir` untuk lokasi `DATA_DIR` lain.
   - `--dry-run` untuk melihat rencana tanpa mengubah 9Router.

5. Alternatif manual di dashboard 9Router: **Providers → Add OpenAI Compatible** dengan Name `Inferway`, Prefix `inferway`, API type `chat`, Base URL `https://api.inferway.ai/v1`, lalu tambahkan connection berisi API key Inferway.

Nama model di request ke 9Router/9r adalah `<prefix>/<model>`, contoh:

```text
inferway/qwen/qwen4-35b-a3b-uncensored
```

Daftar model Inferway (diverifikasi 2026-12-28 lewat `GET https://api.inferway.ai/v1/models`, 29 model):

```text
anthropic/claude-fable-5.2
anthropic/claude-haiku-5.5
anthropic/claude-opus-5.5
anthropic/claude-opus-5.6
anthropic/claude-sonnet-5.5
anthropic/claude-sonnet-5.6
deepseek/deepseek-v4.1-flash-1214
deepseek/deepseek-v4.1-flash-1214-zdr
deepseek/deepseek-v4.1-uncensored
inferway/qwen3.8-27b-uncensored
meta/muse-ember-1.1
minimax/minimax-m3.1-flash
minimax/minimax-m4
moonshotai/kimi-k3.1-pro
moonshotai/kimi-k3.1-pro-uncensored
moonshotai/kimi-k3.2-flash
openai/gpt-6-luna
openai/gpt-6.1-terra
openai/gpt-6.2-sol
openai/gpt-6.3-astra
qwen/qwen4-35b-a3b
qwen/qwen4-35b-a3b-uncensored
xiaomi/mimo-v2.6-flash
z-ai/glm-5.3
z-ai/glm-5.3-flash
z-ai/glm-5.3-flash-uncensored
z-ai/glm-5.3-uncensored
z-ai/glm-5.4
z-ai/glm-5.4-uncensored
```

Preset provider ada di `config/providers.json` dan dibaca oleh script setup, endpoint `GET /api/providers`, serta dashboard.

## Deploy (ringkas)

Untuk panduan lengkap langkah demi langkah (termasuk budget disk 1 GB, Cloudflare Tunnel, systemd, firewall, checklist), baca **[docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)**.

Ringkasan di VPS:

```bash
# sebagai root / sudo
sudo adduser --system --group --home /opt/9r 9r
sudo git clone https://github.com/Dixilit/9rtr.git /opt/9r
sudo chown -R 9r:9r /opt/9r
cd /opt/9r
sudo -u 9r npm ci --omit=dev
sudo -u 9r cp .env.example .env
sudo -u 9r bash -c 'umask 077; openssl rand -hex 32; openssl rand -hex 32'  # isi ke sessionSecret & apiSecret
sudo editor /opt/9r/.env
sudo chmod 600 /opt/9r/.env && sudo chown 9r:9r /opt/9r/.env
sudo -u 9r mkdir -p data logs && sudo chown -R 9r:9r data logs
sudo -u 9r npm run migrate
sudo cp deploy/9r.service /etc/systemd/system/9r.service
sudo systemctl daemon-reload
sudo systemctl enable --now 9r
curl -fsS http://127.0.0.1:3000/health
```

Cloudflare Tunnel: contoh konfigurasi ada di `deploy/cloudflared.yml` (hostname → `http://127.0.0.1:3000`). Jangan buka port aplikasi ke internet.

## Backup & restore SQLite

Backup konsisten (aman saat aplikasi berjalan, memakai `VACUUM INTO`):

```bash
npm run backup                 # ke data/backups/9r-YYYYMMDD-HHMMSS-SSS.sqlite
npm run backup -- /path/dir   # folder lain
```

- Jumlah backup lokal dibatasi `backupKeep` (default 5) agar disk 1 GB aman.
- Simpan salinan backup di luar VPS secara berkala (backup berisi hash API key, bukan plaintext, tapi tetap sensitif).

Restore:

```bash
sudo systemctl stop 9r
cd /opt/9r
sudo cp data/9r.sqlite data/9r.sqlite.sebelum-restore-$(date +%s) 2>/dev/null || true
sudo cp data/backups/9r-YYYYMMDD-HHMMSS-SSS.sqlite data/9r.sqlite
sudo rm -f data/9r.sqlite-wal data/9r.sqlite-shm
sudo chown 9r:9r data/9r.sqlite
sudo systemctl start 9r
curl -fsS http://127.0.0.1:3000/health
```

## Update & rollback

Setelah deploy manual pertama berhasil, update bisa lewat `deploy.sh`:

```bash
./deploy.sh
```

Yang dilakukan `deploy.sh`: cek `.env`, cek working tree bersih, pastikan branch sesuai (`branch`, default `main`), `git fetch` + `git merge --ff-only`, `npm ci --omit=dev` hanya jika `package.json`/`package-lock.json` berubah, `npm run migrate`, `sudo systemctl restart 9r`, lalu cek `healthUrl` (default `http://127.0.0.1:3000/health`). Script tidak membuang perubahan lokal.

Rollback manual (tidak menghapus `.env`, `data/`, `logs/`):

```bash
cd /opt/9r
git reset --hard <commit-sebelumnya>
sudo systemctl restart 9r
curl -fsS http://127.0.0.1:3000/health
```

Jika perlu restore database, ikuti langkah restore di atas.

## Keamanan

- Jangan commit `.env`; `.gitignore` sudah mengecualikan `.env`, database, log, backup.
- Di VPS: `chmod 600 .env`; jalankan service sebagai user non-root `9r`.
- API key 9r di-hash dengan scrypt + salt unik; plaintext tidak pernah disimpan di DB.
- API key 9Router (`routerKey`) tidak pernah dikembalikan ke browser/client, tidak ditulis ke log, dan tidak disimpan di DB.
- CORS hanya origin di `corsOrigin`; wildcard ditolak.
- Dashboard memakai CSP `default-src 'self'` (tanpa inline script/style).
- Login dibatasi 10 percobaan per 10 menit per IP.
- Production tidak membocorkan stack trace; error internal dibalas `internal_error`.
- 9Router dashboard/admin tidak boleh dibuka ke publik lewat tunnel tanpa autentikasi kuat.

## Testing

```bash
npm test
```

Test memakai `node:test` dan mencakup: health/static/OpenAPI/docs, proteksi endpoint, login/session/logout, lifecycle API key + hash at rest (DB & WAL tidak berisi plaintext), proxy models/chat JSON & SSE, validasi body, error/timeout/9Router mati, rate limit per key, CORS allowlist, origin/CSRF check, script setup Inferway ke 9Router (CLI token & password, idempotent), dan script backup SQLite.

## Budget storage 1 GB

Angka di bawah adalah perkiraan; ukur sendiri dengan `df -h` & `du -sh`.

| Komponen | Perkiraan |
| --- | --- |
| OS minimal (Debian/Ubuntu cloud image) | ~0,4–0,8 GB |
| Node.js 22 | ~0,1 GB |
| 9Router (npm global + data `~/.9router`) | ~0,08–0,15 GB |
| cloudflared | ~0,04 GB |
| Repo 9r (tanpa dependency) | < 0,001 GB |
| Log aplikasi (5 MB × 3) | ≤ 0,015 GB |
| SQLite 9r + backup (2000 baris, keep 5) | < 0,01 GB |

Jaga selalu tersisa ≥ 100 MB. Detail langkah penghematan ada di [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md#2-budget-storage-1-gb).
