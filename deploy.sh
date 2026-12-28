#!/usr/bin/env bash
set -euo pipefail

# Deploy update 9r dari Git tanpa menyentuh .env / data / logs.
# Pakai: ./deploy.sh
# Override: branch=main serviceName=9r healthUrl=http://127.0.0.1:3000/health ./deploy.sh

branch="${branch:-main}"
serviceName="${serviceName:-9r}"
healthUrl="${healthUrl:-http://127.0.0.1:3000/health}"
repoDir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$repoDir"

if [[ ! -f .env ]]; then
  echo "ERROR: .env tidak ada di $repoDir. Buat dulu dari .env.example." >&2
  exit 1
fi

if ! git diff --quiet || ! git diff --cached --quiet; then
  echo "ERROR: ada perubahan lokal yang belum di-commit. Commit/stash dulu (script tidak membuang perubahan)." >&2
  exit 1
fi

currentBranch="$(git rev-parse --abbrev-ref HEAD)"
if [[ "$currentBranch" != "$branch" ]]; then
  echo "ERROR: branch sekarang '$currentBranch', harus '$branch'." >&2
  exit 1
fi

previous="$(git rev-parse HEAD)"
echo "==> Fetch origin/$branch"
git fetch origin "$branch"
echo "==> Fast-forward ke origin/$branch"
git merge --ff-only "origin/$branch"
current="$(git rev-parse HEAD)"
if [[ "$previous" == "$current" ]]; then
  echo "==> Tidak ada commit baru."
fi

if git diff --quiet "$previous" "$current" -- package.json package-lock.json; then
  echo "==> package.json/package-lock.json tidak berubah; skip npm ci."
else
  echo "==> Dependency berubah; jalankan npm ci --omit=dev"
  npm ci --omit=dev
fi

echo "==> Jalankan migrasi database"
npm run migrate

echo "==> Restart service $serviceName"
sudo systemctl restart "$serviceName"
sleep 1

echo "==> Cek health: $healthUrl"
ok=0
for attempt in 1 2 3 4 5 6 7 8 9 10; do
  if curl -fsS --max-time 5 "$healthUrl" >/dev/null 2>&1; then
    ok=1
    break
  fi
  sleep 1
done

if [[ "$ok" -ne 1 ]]; then
  echo "ERROR: health check gagal setelah deploy." >&2
  echo "Cek log:  sudo journalctl -u $serviceName -n 100 --no-pager" >&2
  echo "Rollback: sudo systemctl stop $serviceName && git reset --hard $previous && sudo systemctl start $serviceName" >&2
  exit 1
fi

echo "==> Deploy sukses: $previous -> $current"
sudo systemctl status "$serviceName" --no-pager || true
