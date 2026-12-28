# Deployment Guide — 9r (REST API + Web Dashboard + 9Router + Inferway)

Target: **VPS Linux kecil** — RAM 1–1,5 GB, **storage hosting 1 GB**.

Repo: <https://github.com/Dixilit/9rtr.git>

Dokumen ini adalah rencana & prosedur deployment. Aplikasi di repo ini sudah berupa file kode siap jalan, tetapi deployment ke VPS (systemd, Cloudflare Tunnel, `.env` produksi) tetap harus dijalankan bertahap di VPS yang sebenarnya dan tiap hasilnya dilaporkan.

Ringkasan konstanta yang dipakai di seluruh dokumen:

| Hal | Nilai |
| --- | --- |
| Repo & folder deploy | `/opt/9r` |
| User & group service | `9r` |
| Nama service systemd | `9r` |
| Port aplikasi | `3000` (hanya `127.0.0.1`) |
| Database SQLite | `/opt/9r/data/9r.sqlite` |
| Log aplikasi | `/opt/9r/logs/app.log` |
| 9Router (default) | `http://127.0.0.1:20128/v1` |
| Provider upstream | **Inferway** → `https://api.inferway.ai/v1`, prefix `inferway` |
| Domain publik (contoh) | `api.example.com` via Cloudflare Tunnel |

---

## 0. Tujuan dan asumsi

- Build & deploy aplikasi Node.js yang dikelola lewat GitHub di VPS kecil.
- Alur pertama kali: clone repo → install dependency → konfigurasi `.env` → migrasi DB → start service.
- Update berikutnya: `git pull` → install dependency jika lockfile berubah → migrasi → restart.
- Akses publik: domain kustom lewat **Cloudflare Tunnel**.
- Admin privat: SSH, opsional Tailscale.
- **9Router** adalah service lokal terpisah yang sudah ada atau diinstall terpisah. Aplikasi memanggil endpoint OpenAI-compatible-nya lewat `routerUrl` + `routerKey`.
- Provider **Inferway** didaftarkan ke 9Router (bukan dipanggil langsung oleh aplikasi ini).
- Jangan asumsikan port/kredensial 9Router tanpa memeriksa konfigurasi yang terpasang.

---

## 1. Arsitektur target

```text
Internet
  │  HTTPS api.example.com
  ▼
Cloudflare DNS + Cloudflare Tunnel (cloudflared)
  │  http://127.0.0.1:3000
  ▼
9r — satu proses Node.js (/opt/9r)
  ├── REST API: /api/*, /health, /openapi.json, /docs
  ├── Web dashboard: /
  ├── SQLite: /opt/9r/data/9r.sqlite
  └── 9Router client (Authorization: Bearer <routerKey>)
        │  http://127.0.0.1:20128/v1
        ▼
      9Router (service terpisah, OpenAI-compatible)
        └── Provider: Inferway (prefix "inferway")
              │  https://api.inferway.ai/v1
              ▼
            Model Inferway, mis. qwen/qwen4-35b-a3b-uncensored
            → dipanggil dari aplikasi sebagai:
              inferway/qwen/qwen4-35b-a3b-uncensored
```

Semua service internal bind ke `127.0.0.1`. Jangan publish dashboard 9Router, API key provider, atau database ke internet.

---

## 2. Budget storage 1 GB

Storage hosting hanya **1 GB**, jadi ini constraint paling ketat. Aplikasi 9r sendiri dibuat sangat kecil:

- **Nol dependency npm runtime** (`package.json` tidak punya `dependencies`; `node_modules` tidak terisi).
- Static dashboard kecil, tanpa build step, tanpa gambar/font eksternal.
- Log dirotasi: maksimum `logSize × logFiles` = 5 MB × 3 = **15 MB**.
- Riwayat request dipangkas otomatis: `usageRows=2000` baris (biasanya < 1 MB).
- Backup lokal dibatasi `backupKeep=5` (satu backup SQLite untuk 2000 baris biasanya < 1 MB).

Perkiraan kasar pemakaian disk:

| Komponen | Perkiraan | Catatan |
| --- | --- | --- |
| OS minimal (Debian/Ubuntu cloud image) | ~0,4–0,8 GB | Ukur dengan `df -h /`; Ubuntu server penuh bisa > 1 GB |
| Node.js 22 | ~0,1 GB | Binary Node 22 di mesin build ~117 MB |
| 9Router (`npm install -g 9router`) | ~0,05–0,15 GB | Paket 9router 0.6.5 unpacked ~53 MB + dependency kecil |
| Data 9Router (`~/.9router`) | ~0,05–0,2 GB | SQLite + log request (set `ENABLE_REQUEST_LOGS=false`) |
| cloudflared | ~0,04 GB | Binary linux-amd64 ~38,8 MB |
| Repo 9r + kode | < 0,001 GB | Tanpa `node_modules` |
| Database 9r | < 0,01 GB | Awal ~95 KB (main + WAL) |
| Log 9r | ≤ 0,015 GB | `logSize=5242880`, `logFiles=3` |
| Backup 9r | ≤ 0,005 GB | `backupKeep=5` |

Jika total disk VPS benar-benar 1 GB, kombinasi OS + Node + 9Router + cloudflared bisa mepet/over. Langkah mitigasi wajib jika ruang kurang:

1. Hapus cache npm setelah install: `sudo npm cache clean --force` dan `rm -rf ~/.npm/_cacache` (cache bisa ratusan MB — di mesin build saja `~/.npm` ~998 MB).
2. `sudo apt-get clean && sudo rm -rf /var/lib/apt/lists/*`.
3. Batasi journal: `sudo journalctl --vacuum-size=50M` dan set `SystemMaxUse=50M` di `/etc/systemd/journald.conf`, lalu `sudo systemctl restart systemd-journald`.
4. Kecilkan pengaturan di `.env`: `logSize=2097152` (2 MB), `logFiles=3`, `usageRows=1000`, `backupKeep=2`.
5. Matikan request log 9Router: `ENABLE_REQUEST_LOGS=false` saat menjalankan 9Router.
6. Jangan pakai Docker di VPS 1 GB (image + overlay makan ratusan MB).
7. Simpan backup di luar VPS (upload ke penyimpanan lain), jangan menumpuk backup lokal.
8. Jika masih tidak cukup: jalankan **9Router di mesin lain** (mis. laptop/server di jaringan privat Tailscale), lalu isi `routerUrl` aplikasi ke IP privat 9Router. REST API 9r tetap di VPS kecil.
9. Terakhir: minta upgrade disk VPS.

Cek cepat kapan saja:

```bash
df -h /
du -sh /opt/9r /opt/9r/data /opt/9r/logs /opt/9r/.secrets 2>/dev/null
du -sh ~/.9router ~/.npm 2>/dev/null || true
sudo journalctl --disk-usage
```

Jaga selalu sisa **≥ 100 MB** (idealnya ≥ 10% disk).

---

## 3. Yang harus disiapkan

### A. VPS

- Linux VPS (Ubuntu 22.04/24.04 LTS atau Debian 12).
- RAM 1 GB minimal (1,5–2 GB lebih nyaman).
- **Storage 1 GB** — baca Section 2.
- SSH + sudo.
- Akses internet keluar untuk GitHub, registry npm, dan Cloudflare.
- IPv4 publik tidak wajib dibuka untuk aplikasi jika memakai Cloudflare Tunnel.

### B. GitHub

- Repo: `https://github.com/Dixilit/9rtr.git`, branch produksi `main`.
- `.gitignore` sudah mengecualikan `node_modules/`, `.env`, `data/`, `logs/`, `backups/`, `*.sqlite`, `*.log`, `.secrets/`.
- `package-lock.json` sudah ada (lockfile npm).
- **Jangan pernah commit** `.env`, API key, password, token, database, atau backup.

### C. Domain dan Cloudflare

- Domain terdaftar, akun Cloudflare.
- Domain diarahkan nameserver-nya ke Cloudflare.
- Cloudflare Tunnel dengan hostname (contoh `api.example.com`) → `http://127.0.0.1:3000`.
- Opsional: subdomain terpisah untuk dashboard/docs; tidak wajib karena satu aplikasi melayani API + dashboard + docs.

### D. Konfigurasi `.env` produksi

Nama env aplikasi ini camelCase. Padanan dengan nama contoh di deployment guide asli:

| Env 9r | Padanan guide | Nilai produksi contoh |
| --- | --- | --- |
| `nodeEnv` | `NODE_ENV` | `production` |
| `port` | `PORT` | `3000` |
| `host` | `HOST` | `127.0.0.1` |
| `baseUrl` | `APP_BASE_URL` | `https://api.example.com` |
| `databasePath` | `DATABASE_PATH` | `/opt/9r/data/9r.sqlite` |
| `sessionSecret` | `SESSION_SECRET` | hasil `openssl rand -hex 32` |
| `apiSecret` | `API_KEY_SECRET` | hasil `openssl rand -hex 32` |
| `routerUrl` | `NINE_ROUTER_BASE_URL` | `http://127.0.0.1:20128/v1` |
| `routerKey` | `NINE_ROUTER_API_KEY` | API key dari dashboard 9Router |
| `adminPassword` | — (baru) | password login dashboard admin, min 8 karakter |
| `inferwayKey` | — (baru) | API key Inferway untuk `npm run setup:9router` (atau pakai `--key-file`) |
| `routerPassword` | — (baru) | password dashboard 9Router untuk setup provider (opsional jika CLI token `~/.9router` terbaca) |

Detail lengkap semua variabel ada di `README.md` dan `.env.example`. Di `nodeEnv=production`, aplikasi menolak start jika `sessionSecret`/`apiSecret` < 32 karakter atau `adminPassword` < 8 karakter.

---

## 4. Software yang disarankan

Wajib / hampir pasti:

- `git`, `curl`, `ca-certificates`
- Node.js LTS 22 (minimal 22.5, untuk `node:sqlite`)
- npm (sudah termasuk Node.js)
- `systemd` (supervisi proses)
- `cloudflared` (Cloudflare Tunnel)
- 9Router (service terpisah)

Opsional (hanya jika perlu):

- Tailscale untuk SSH/admin privat.
- Nginx/Caddy hanya jika butuh reverse proxy lokal tambahan.
- **Jangan** memasang PM2 dan systemd untuk proses yang sama.
- **Jangan** memasang Docker di VPS 1 GB ini.

---

## 5. Setup VPS pertama kali

Jalankan sebagai root / user dengan sudo. Laporkan hasil tiap langkah.

### 5.1 Cek OS & resource

```bash
cat /etc/os-release
uname -m
free -h
df -h
ss -lntup
```

### 5.2 Install paket dasar

```bash
sudo apt-get update
sudo apt-get install -y git curl ca-certificates
```

### 5.3 Install Node.js 22 LTS

Salah satu cara resmi (NodeSource):

```bash
curl -fsSL https://deb.nodesource.com/setup_22.x -o /tmp/nodesource_setup.sh
sudo bash /tmp/nodesource_setup.sh
sudo apt-get install -y nodejs
node --version   # harus >= v22.5.0
npm --version
```

Alternatif: download binary resmi Node.js 22 dari nodejs.org dan taruh di `/usr/local`. Yang penting systemd (`ExecStart=/usr/bin/node`) menunjuk ke binary yang benar — cek `which node`.

### 5.4 Buat user aplikasi & clone repo

```bash
sudo adduser --system --group --home /opt/9r --shell /usr/sbin/nologin 9r
sudo git clone https://github.com/Dixilit/9rtr.git /opt/9r
sudo chown -R 9r:9r /opt/9r
```

### 5.5 Inspeksi repo sebelum install

```bash
cd /opt/9r
ls -la
cat package.json
cat .env.example
git remote -v
```

Tidak ada dependency runtime; `package-lock.json` tetap tersedia untuk `npm ci`.

### 5.6 Install dependency

```bash
cd /opt/9r
sudo -u 9r npm ci --omit=dev
```

Karena nol dependency, `node_modules` tidak terisi. Bersihkan cache npm agar hemat disk:

```bash
sudo -u 9r npm cache clean --force 2>/dev/null || true
sudo rm -rf /opt/9r/.npm
```

### 5.7 Buat folder data, log, rahasia

```bash
sudo -u 9r mkdir -p /opt/9r/data /opt/9r/logs /opt/9r/.secrets
sudo chmod 700 /opt/9r/.secrets
sudo chown -R 9r:9r /opt/9r/data /opt/9r/logs /opt/9r/.secrets
```

### 5.8 Buat `.env` produksi

```bash
cd /opt/9r
sudo -u 9r cp .env.example .env
sudo chmod 600 .env
sudo chown 9r:9r .env

# generate 2 secret
openssl rand -hex 32
openssl rand -hex 32
```

Edit `/opt/9r/.env` (contoh isi penting):

```dotenv
nodeEnv=production
port=3000
host=127.0.0.1
baseUrl=https://api.example.com
databasePath=/opt/9r/data/9r.sqlite
logDir=/opt/9r/logs
logLevel=info
logSize=5242880
logFiles=3
usageRows=2000
backupKeep=5
sessionSecret=<64 hex>
apiSecret=<64 hex>
adminPassword=<password admin dashboard>
corsOrigin=
trustProxy=true
bodyMax=1048576
rateMax=60
rateWindow=60000
aiTimeout=60000
routerUrl=http://127.0.0.1:20128/v1
routerKey=<API key dari dashboard 9Router>
inferwayKey=
routerPassword=
```

Pastikan permission tetap aman:

```bash
sudo chown 9r:9r /opt/9r/.env
sudo chmod 600 /opt/9r/.env
sudo ls -la /opt/9r/.env
```

### 5.9 Inisialisasi / migrasi database

```bash
sudo -u 9r -H bash -c 'cd /opt/9r && npm run migrate'
```

Output contoh: `Database siap: /opt/9r/data/9r.sqlite (schema v2)`. Jangan pernah menghapus database produksi untuk mengulang migrasi.

### 5.10 Setup 9Router + provider Inferway

Lihat Section 9. Ringkasnya:

1. Pastikan 9Router berjalan di `127.0.0.1:20128` dan punya API key.
2. Isi `routerKey` di `.env`.
3. Daftarkan Inferway: `sudo -u 9r -H bash -c 'cd /opt/9r && npm run setup:9router -- --key-file /opt/9r/.secrets/inferway-key'` (lihat Section 9 untuk cara membuat file key).

### 5.11 Start service systemd

Lihat Section 7.

### 5.12 Verifikasi lokal sebelum tunnel

```bash
curl -fsS http://127.0.0.1:3000/health
ss -lntp | grep 3000            # harus 127.0.0.1:3000, bukan 0.0.0.0:3000
```

---

## 6. Requirement aplikasi & peta implementasi

| Requirement guide | Implementasi di repo ini |
| --- | --- |
| REST API + JSON konsisten | `src/app.js` (routing/handler), error format `{error:{code,message}}` di `src/errors.js` |
| Input validation & HTTP status benar | `src/validate.js` (`validateKeyName`, `validateChatRequest`, `validateLimit`), `src/http.js` (`readJson`) |
| Authentication untuk endpoint terproteksi | `src/auth.js` (sesi admin HMAC), `src/keys.js` (API key) |
| API-key hashing at rest | `src/keys.js` — scrypt + salt acak, kolom `keyHash` & `salt`; plaintext tidak pernah disimpan |
| Rate limiting | `src/ratelimit.js` — per API key untuk `/api/models` & `/api/chat`, khusus login 10 percobaan/10 menit/IP |
| Request size limits & timeout | `bodyMax` (default 1 MB), `aiTimeout` (default 60 detik), `server.headersTimeout`, `server.requestTimeout` |
| CORS terbatas | `applyCors` di `src/http.js`, allowlist `corsOrigin`; wildcard ditolak saat config load |
| Centralized error handling | `toErrorResponse` di `src/errors.js`; error internal dibalas `internal_error` tanpa stack trace |
| Health endpoint | `GET /health` (`handleHealth` di `src/app.js`) |
| OpenAPI + Swagger UI | `src/openapi.js` → `/openapi.json`, `/docs` (`public/docs.html`, `public/docs.js`) |
| SQLite di luar build dir | `databasePath`, default `/opt/9r/data/9r.sqlite` |
| Migrasi + backup/restore | `src/db.js` (`PRAGMA user_version`), `scripts/backup-db.mjs` (`VACUUM INTO`) |
| Structured log + rotasi | `src/logger.js` (JSON line, stdout + `/opt/9r/logs/app.log`, rotasi `logSize`×`logFiles`) |
| Graceful shutdown | `src/server.js` (`SIGTERM`/`SIGINT` → `app.close()`), `app.js` `close()` |
| Dashboard served from same app | `public/` static, tanpa build step |
| 9Router integration | `src/nine-router.js`, `GET /api/models`, `POST /api/chat` (JSON & SSE) |
| Provider Inferway | `config/providers.json` preset + `scripts/setup-9router.mjs` + docs ini |
| 1 GB storage | Zero dependency, log/usage/backup dibatasi, tanpa build artifact |

---

## 7. systemd service

File unit sudah ada di repo: `deploy/9r.service`.

```ini
[Unit]
Description=9r REST API + Dashboard (gateway 9Router)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=9r
Group=9r
WorkingDirectory=/opt/9r
EnvironmentFile=/opt/9r/.env
ExecStart=/usr/bin/node --disable-warning=ExperimentalWarning /opt/9r/src/server.js
Restart=on-failure
RestartSec=5
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=full
ProtectHome=true
ReadWritePaths=/opt/9r/data /opt/9r/logs
LimitNOFILE=4096
MemoryMax=512M

[Install]
WantedBy=multi-user.target
```

Install & start:

```bash
sudo cp /opt/9r/deploy/9r.service /etc/systemd/system/9r.service
sudo systemctl daemon-reload
sudo systemctl enable --now 9r
sudo systemctl status 9r --no-pager
```

Log:

```bash
sudo journalctl -u 9r -n 100 --no-pager
sudo journalctl -u 9r -f
```

Cek bind address: aplikasi harus listen di `127.0.0.1:3000`, bukan `0.0.0.0:3000`.

```bash
ss -lntp | grep 3000
```

---

## 8. Cloudflare Tunnel dan domain kustom

1. Tambahkan domain ke Cloudflare dan arahkan nameserver di registrar.
2. Install `cloudflared` sesuai dokumentasi resmi Linux Cloudflare:
   <https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/>
   (binary linux-amd64 ~38,8 MB — pantau disk).
3. Login dan buat named tunnel:

   ```bash
   cloudflared tunnel login
   cloudflared tunnel create 9r
   cloudflared tunnel route dns 9r api.example.com
   ```

4. Buat `/etc/cloudflared/config.yml` (contoh ada di `deploy/cloudflared.yml`):

   ```yaml
   tunnel: TUNNEL-ID
   credentials-file: /root/.cloudflared/TUNNEL-ID.json

   ingress:
     - hostname: api.example.com
       service: http://127.0.0.1:3000
     - service: http_status:404
   ```

5. Install/run tunnel sebagai service:

   ```bash
   sudo cp /opt/9r/deploy/cloudflared.yml /etc/cloudflared/config.yml   # lalu edit TUNNEL-ID
   sudo cloudflared service install
   sudo systemctl enable --now cloudflared
   sudo systemctl status cloudflared --no-pager
   ```

6. Verifikasi dari jaringan luar:

   ```bash
   curl -fsS https://api.example.com/health
   curl -s -o /dev/null -w '%{http_code}\n' https://api.example.com/api/keys   # harus 401
   ```

Jangan copy command cloudflared lama mentah-mentah; cek dokumentasi resmi di atas. Jangan membuka port 3000 ke internet hanya agar tunnel bekerja.

---

## 9. 9Router + provider Inferway

### 9.1 Cek 9Router yang terpasang

Sebelum mengubah apa pun, cek:

```bash
which 9router || true
npm ls -g --depth=0 2>/dev/null | grep -i 9router || true
ss -lntp | grep 20128 || true
ls -la ~/.9router 2>/dev/null || true
```

Tentukan: apakah terpasang di VPS ini atau mesin lain, alamat/port aktual, apakah OpenAI-compatible, apakah butuh auth, dan bagaimana disupervisi (systemd/Docker/proses lain).

### 9.2 Install/run 9Router jika belum ada

Contoh (cek dokumentasi resmi 9Router untuk versi terbaru):

```bash
sudo npm install -g 9router
sudo npm cache clean --force   # hemat disk
```

Jalankan 9Router sebagai service terpisah, bind ke localhost, dan jangan pakai password default. Contoh variabel yang penting:

```bash
DATA_DIR=/root/.9router        # atau DATA_DIR lain milik user service
PORT=20128
HOSTNAME=127.0.0.1             # atau flag: 9router --host 127.0.0.1
INITIAL_PASSWORD=<password kuat dashboard 9Router>
JWT_SECRET=<secret>
ENABLE_REQUEST_LOGS=false      # hemat disk
```

Catatan dari source 9Router (dicek 2026-12-28):
- Default dashboard: `http://localhost:20128`, API OpenAI-compatible: `http://localhost:20128/v1`.
- Default dashboard password fallback `123456` jika `INITIAL_PASSWORD` tidak di-set — **wajib ganti**.
- Tanpa flag host, 9Router bisa listen `0.0.0.0` — batasi ke `127.0.0.1`.
- Data (SQLite, providers, API keys) ada di `DATA_DIR` (default `~/.9router`).
- Custom provider OpenAI-compatible diambil modelnya dari `{baseUrl}/models` (timeout 5 detik). Inferway `GET https://api.inferway.ai/v1/models` berjalan normal dengan `Authorization: Bearer <key>`.

Jika 9Router sudah berjalan dengan systemd/Docker/PM2, **jangan** install process manager kedua.

### 9.3 Set `routerKey` di aplikasi

1. Buka dashboard 9Router → buat API key.
2. Isi di `/opt/9r/.env`:

   ```dotenv
   routerUrl=http://127.0.0.1:20128/v1
   routerKey=<API key 9Router>
   ```

3. Restart: `sudo systemctl restart 9r`

### 9.4 Tambahkan provider Inferway ke 9Router

Preset ada di `config/providers.json`:

```json
{
  "providers": [
    {
      "id": "inferway",
      "name": "Inferway",
      "prefix": "inferway",
      "apiType": "chat",
      "baseUrl": "https://api.inferway.ai/v1",
      "keyEnv": "inferwayKey",
      "defaultModel": "qwen/qwen4-35b-a3b-uncensored"
    }
  ]
}
```

**Cara A — script otomatis (disarankan)**

Simpan API key Inferway di file privat (jangan di repo):

```bash
sudo -u 9r mkdir -p -m 700 /opt/9r/.secrets
sudo -u 9r bash -c 'umask 077; cat > /opt/9r/.secrets/inferway-key'
# paste API key Inferway lalu tekan Ctrl-D
sudo chmod 600 /opt/9r/.secrets/inferway-key
sudo chown 9r:9r /opt/9r/.secrets/inferway-key
```

Jalankan:

```bash
sudo -u 9r -H bash -c 'cd /opt/9r && npm run setup:9router -- --key-file /opt/9r/.secrets/inferway-key'
```

Atau lewat env `inferwayKey` di `.env`:

```bash
sudo -u 9r -H bash -c 'cd /opt/9r && npm run setup:9router'
```

Apa yang dilakukan script (`scripts/setup-9router.mjs`):
- Membaca preset `inferway` dari `config/providers.json`.
- Membaca API key dari `--key-file` atau env `inferwayKey`.
- Autentikasi ke API admin 9Router:
  - CLI token lokal `x-9r-cli-token` dari `~/.9router/machine-id` + `~/.9router/auth/cli-secret` (default), atau `--data-dir <DATA_DIR>`;
  - atau login dashboard `POST {router}/api/auth/login` dengan `routerPassword` / `--password` (untuk 9Router di mesin lain / Docker);
  - atau `--router http://host:20128`.
- `GET/POST /api/provider-nodes` → buat node `type=openai-compatible`, `name=Inferway`, `prefix=inferway`, `apiType=chat`, `baseUrl=https://api.inferway.ai/v1` (atau memakai node yang sudah ada dengan prefix sama).
- `GET/POST /api/providers` → menempelkan API key Inferway ke node tersebut (idempotent: tidak duplikat jika sudah ada).
- Tidak pernah mencetak API key/password.
- `--dry-run` untuk melihat rencana tanpa mengubah 9Router.

Output contoh:

```text
9Router : http://127.0.0.1:20128
Auth     : CLI token lokal
Provider : Inferway (prefix: inferway)
Node ID  : openai-compatible-chat-xxxx
Endpoint : https://api.inferway.ai/v1
Node     : dibuat
Koneksi  : dibuat
Model    : inferway/qwen/qwen4-35b-a3b-uncensored
```

**Cara B — manual di dashboard 9Router**

Providers → **Add OpenAI Compatible**:

| Field | Nilai |
| --- | --- |
| Name | `Inferway` |
| Prefix | `inferway` |
| API type | `chat` |
| Base URL | `https://api.inferway.ai/v1` |
| API Key | API key Inferway (di modal connection) |

### 9.5 Nama model

Format 9Router: `<prefix>/<model-id>`. Contoh:

- `inferway/qwen/qwen4-35b-a3b-uncensored` (default)
- `inferway/deepseek/deepseek-v4.1-uncensored`
- `inferway/z-ai/glm-5.4-uncensored`
- `inferway/anthropic/claude-opus-5.6`

Daftar model Inferway saat dokumen ini dibuat (diverifikasi 2026-12-28, 29 model):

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

### 9.6 Verifikasi

```bash
# Dari 9Router langsung (ganti <9router-key>):
curl -sS http://127.0.0.1:20128/v1/models \
  -H 'Authorization: Bearer <9router-key>' | grep -o 'inferway/[^"]*' | head

# Lewat 9r (buat API key dulu lewat dashboard / POST /api/keys):
curl -sS http://127.0.0.1:3000/api/chat \
  -H 'Authorization: Bearer 9r_...' \
  -H 'Content-Type: application/json' \
  -d '{"model":"inferway/qwen/qwen4-35b-a3b-uncensored","messages":[{"role":"user","content":"Halo, jawab singkat."}]}'
```

Aturan keamanan:

- Jangan pernah hardcode API key Inferway atau `routerKey` di kode.
- Jangan pernah mengembalikan upstream key ke browser / response API (aplikasi ini tidak melakukannya; hanya `configured: true/false` yang diekspos).
- Jangan publish dashboard 9Router lewat tunnel publik.
- `.secrets/` sudah masuk `.gitignore`.

Catatan resource: menjalankan 9Router + 9r di VPS 1 GB RAM bisa mepet. Ukur dengan `free -h` dan `ps aux --sort=-%mem | head`. Jika tidak cukup, pindahkan 9Router ke mesin lain dan hubungkan privat (Tailscale).

---

## 10. Firewall dan keamanan

- Batasi SSH (key-based, user/password kuat, fail2ban opsional).
- Jika memakai Cloudflare Tunnel, port 3000/20128 **tidak perlu** dibuka di firewall publik.
- UFW contoh:

  ```bash
  sudo ufw allow OpenSSH
  sudo ufw enable
  sudo ufw status
  ```

  (Jangan `ufw allow 3000` atau `ufw allow 20128`.)
- Jangan expose SQLite, `.env`, log, backup, source map.
- HTTPS di edge Cloudflare; cookie sesi otomatis `Secure` jika `baseUrl` diawali `https://`.
- Lindungi route admin dengan login; rate limit dan validasi aktif.
- Rotasi kredensial jika bocor.
- Update OS & dependency berkala.
- Backup SQLite dengan mekanisme backup SQLite (`VACUUM INTO`), bukan copy file saat ada write.
- Jangan log header Authorization, API key, password, atau body sensitif.

---

## 11. Git update / deploy workflow

### 11.1 Deploy manual

```bash
cd /opt/9r
git status --short
git fetch origin
git pull --ff-only origin main
# hanya jika lockfile/package berubah:
sudo -u 9r npm ci --omit=dev
sudo -u 9r -H bash -c 'cd /opt/9r && npm run migrate'
sudo systemctl restart 9r
sudo systemctl status 9r --no-pager
curl -fsS http://127.0.0.1:3000/health
```

Gunakan `--ff-only` agar tidak membuat merge commit tak terduga di server. Jangan menimpa `.env` atau data persisten.

### 11.2 Pakai `deploy.sh`

`deploy.sh` di root repo:

1. Pastikan `.env` ada.
2. Pastikan working tree bersih (tidak membuang perubahan lokal).
3. Pastikan branch sesuai (`branch=main`, bisa di-override).
4. `git fetch` + `git merge --ff-only origin/<branch>`.
5. `npm ci --omit=dev` hanya jika `package.json`/`package-lock.json` berubah.
6. `npm run migrate`.
7. `sudo systemctl restart 9r`.
8. Cek `healthUrl` (`http://127.0.0.1:3000/health`) sampai 10 kali.
9. Jika gagal: tampilkan perintah cek log & rollback (tidak otomatis reset).

Jalankan:

```bash
cd /opt/9r
./deploy.sh
```

### 11.3 Rollback

Tidak menghapus `.env`, `data/`, `logs/`:

```bash
cd /opt/9r
git log --oneline -5
git reset --hard <commit-sebelumnya>
sudo systemctl restart 9r
curl -fsS http://127.0.0.1:3000/health
```

Migrasi bersifat aditif; rollback kode tidak menghapus tabel. Jika data perlu dikembalikan, restore backup SQLite (Section 13).

---

## 12. Manajemen resource (1 GB RAM + 1 GB storage)

Untuk VPS 1 GB RAM:

- Satu proses aplikasi Node.js (9r) sudah cukup — RSS idle ~60 MB (diukur di Node v22.23.5).
- Hindari banyak service berat dan container Docker.
- Static dashboard di-serve dari proses yang sama.
- SQLite untuk single-server, workload modest.
- Log rotasi: `logSize=5242880`, `logFiles=3` (maks ±15 MB).
- Riwayat request: `usageRows=2000`.
- Backup lokal: `backupKeep=5`, bisa dikurangi jadi 2.
- Swap kecil hanya untuk darurat (mis. 256 MB), tapi memakan storage 1 GB — pertimbangkan trade-off.
- Pantau memory, disk, CPU:

```bash
free -h
df -h /
top
ps aux --sort=-%mem | head
systemctl --type=service --state=running
sudo journalctl -u 9r -n 100 --no-pager
```

Jika 9Router + aplikasi tidak muat di RAM/disk: taruh 9Router di mesin lain, arahkan `routerUrl` ke IP privat (Tailscale), atau upgrade VPS.

---

## 13. Backup & restore SQLite

Backup konsisten (aman saat aplikasi berjalan):

```bash
cd /opt/9r
sudo -u 9r -H bash -c 'cd /opt/9r && npm run backup'
# atau ke folder lain:
sudo -u 9r -H bash -c 'cd /opt/9r && npm run backup -- /opt/9r/backups'
```

Hasil: `data/backups/9r-YYYYMMDD-HHMMSS-SSS.sqlite` (memakai `VACUUM INTO`). Backup lokal lama dihapus otomatis sesuai `backupKeep`.

Cek integritas backup:

```bash
node --disable-warning=ExperimentalWarning -e '
const { DatabaseSync } = require("node:sqlite");
const db = new DatabaseSync(process.argv[1]);
console.log(db.prepare("PRAGMA integrity_check").get());
console.log("api_keys:", db.prepare("SELECT COUNT(*) AS n FROM api_keys").get());
db.close();' /opt/9r/data/backups/9r-XXXXXXXX-XXXXXX-XXX.sqlite
```

Restore (hentikan service dulu):

```bash
sudo systemctl stop 9r
cd /opt/9r
sudo cp data/9r.sqlite data/9r.sqlite.sebelum-restore-$(date +%s) 2>/dev/null || true
sudo cp data/backups/9r-YYYYMMDD-HHMMSS-SSS.sqlite data/9r.sqlite
sudo rm -f data/9r.sqlite-wal data/9r.sqlite-shm
sudo chown 9r:9r data/9r.sqlite
sudo chmod 600 data/9r.sqlite
sudo systemctl start 9r
curl -fsS http://127.0.0.1:3000/health
```

Simpan juga salinan backup di luar VPS secara berkala.

---

## 14. Acceptance checklist

- [ ] OS & resource VPS dicek: `cat /etc/os-release && uname -m && free -h && df -h`
- [ ] Repo di-clone dari `https://github.com/Dixilit/9rtr.git` ke `/opt/9r`: `git -C /opt/9r remote -v`
- [ ] Node.js >= 22.5: `node --version`
- [ ] Dependency terinstall dari lockfile: `sudo -u 9r npm ci --omit=dev` (nol dependency)
- [ ] `.env` ada, owner `9r`, mode `600`: `sudo ls -la /opt/9r/.env`
- [ ] Tidak ada secret yang ter-commit: `git -C /opt/9r ls-files | grep -E '(^|/)(\.env|\.secrets)|\.sqlite$'` (harus kosong)
- [ ] Folder data & log ada: `sudo ls -la /opt/9r/data /opt/9r/logs`
- [ ] Migrasi DB berhasil: `sudo -u 9r -H bash -c 'cd /opt/9r && npm run migrate'`
- [ ] Service auto-start setelah reboot: `systemctl is-enabled 9r`
- [ ] Service aktif: `systemctl status 9r --no-pager`
- [ ] Listen hanya di localhost: `ss -lntp | grep 3000` → `127.0.0.1:3000`
- [ ] Health endpoint lokal: `curl -fsS http://127.0.0.1:3000/health`
- [ ] Cloudflare Tunnel service aktif: `systemctl is-active cloudflared`
- [ ] Domain & HTTPS bekerja: `curl -fsS https://api.example.com/health`
- [ ] Route terproteksi menolak tanpa auth: `curl -s -o /dev/null -w '%{http_code}\n' https://api.example.com/api/keys` → `401`
- [ ] Rate limit aktif: `for i in $(seq 1 70); do curl -s -o /dev/null -w '%{http_code}\n' -H "Authorization: Bearer 9r_..." http://127.0.0.1:3000/api/models; done | sort | uniq -c` → ada `429`
- [ ] Provider Inferway terdaftar di 9Router: `curl -s http://127.0.0.1:20128/v1/models -H 'Authorization: Bearer <routerKey>' | grep -o 'inferway/[^"]*' | head`
- [ ] 9Router admin/API key tidak publik (tidak ada rule tunnel ke port 20128)
- [ ] Dashboard 9Router tidak di-expose publik
- [ ] Log terbaca & tidak bocor secret: `sudo journalctl -u 9r -n 100 --no-pager`
- [ ] Backup & restore terdokumentasi & diuji: `sudo -u 9r -H bash -c 'cd /opt/9r && npm run backup'`
- [ ] Update Git bisa deploy tanpa menghapus `.env`/data: `./deploy.sh`
- [ ] Rollback procedure tersedia (Section 11.3)
- [ ] Sisa disk >= 100 MB: `df -h /`

---

## 15. Troubleshooting cepat

| Gejala | Cek |
| --- | --- |
| Service gagal start `Konfigurasi production belum lengkap` | Isi `sessionSecret`, `apiSecret`, `adminPassword` di `.env` (min 32/32/8 karakter) |
| `router_not_configured` (503) | Isi `routerUrl` & `routerKey` di `.env`, restart |
| `router_unavailable` (502) | 9Router mati / `routerUrl` salah. Cek `ss -lntp \| grep 20128` dan `systemctl status` 9Router |
| `router_timeout` (504) | Naikkan `aiTimeout` (ms) atau cek beban 9Router |
| `invalid_api_key` (401) | API key salah/dicabut; buat key baru di dashboard 9r |
| `unauthorized` (401) di dashboard | Login ulang (sesi 12 jam) |
| Login 429 | Tunggu 10 menit atau restart service (limiter in-memory) |
| `setup:9router` gagal auth | Pakai `--password`/`routerPassword` atau `--data-dir` sesuai `DATA_DIR` 9Router |
| Disk penuh | Section 2 mitigasi; bersihkan cache npm/journal, kurangi `logSize`/`usageRows`/`backupKeep`, pindahkan 9Router |
| Swagger UI kosong | Browser butuh akses ke `cdn.jsdelivr.net`; alternatif buka `/openapi.json` |
