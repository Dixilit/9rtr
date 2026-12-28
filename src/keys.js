import crypto from "node:crypto";

const keyPrefixLen = 11;
const scryptOpts = { N: 16384, r: 8, p: 1 };

function derive(key, saltHex, pepper = "") {
  const input = pepper ? `${pepper}:${key}` : key;
  return crypto.scryptSync(input, Buffer.from(saltHex, "hex"), 64, scryptOpts);
}

/** Buat API key baru. Plaintext key hanya dikembalikan sekali; DB hanya menyimpan hash + salt. */
export function createKey(db, rawName, now = new Date(), pepper = "") {
  const name = String(rawName || "").trim();
  const key = `9r_${crypto.randomBytes(24).toString("base64url")}`;
  const keyPrefix = key.slice(0, keyPrefixLen);
  const salt = crypto.randomBytes(16).toString("hex");
  const keyHash = derive(key, salt, pepper).toString("hex");
  const id = crypto.randomUUID();
  const createdAt = now.toISOString();
  db.prepare(
    "INSERT INTO api_keys (id, name, keyPrefix, salt, keyHash, createdAt) VALUES (?, ?, ?, ?, ?, ?)",
  ).run(id, name, keyPrefix, salt, keyHash, createdAt);
  return { id, name, prefix: keyPrefix, key, createdAt };
}

/** Verifikasi API key terhadap hash scrypt di SQLite (dengan pepper apiSecret). */
export function verifyKey(db, rawKey, now = new Date(), pepper = "") {
  if (typeof rawKey !== "string") return null;
  const key = rawKey.trim();
  if (!/^9r_[A-Za-z0-9_-]{20,}$/.test(key)) return null;
  const keyPrefix = key.slice(0, keyPrefixLen);
  const rows = db
    .prepare("SELECT id, name, keyPrefix, salt, keyHash FROM api_keys WHERE keyPrefix = ? AND revokedAt IS NULL")
    .all(keyPrefix);
  let matched = null;
  for (const row of rows) {
    const expected = Buffer.from(row.keyHash, "hex");
    const actual = derive(key, row.salt, pepper);
    if (expected.length === actual.length && crypto.timingSafeEqual(expected, actual)) {
      matched = row;
      break;
    }
  }
  if (!matched) {
    // Samakan biaya kerja untuk prefix yang tidak ada (hindari kebocoran timing).
    if (rows.length === 0) derive(key, "00".repeat(16), pepper);
    return null;
  }
  db.prepare("UPDATE api_keys SET lastUsedAt = ?, useCount = useCount + 1 WHERE id = ?").run(
    now.toISOString(),
    matched.id,
  );
  return { id: matched.id, name: matched.name, prefix: matched.keyPrefix };
}

export function listKeys(db) {
  const rows = db
    .prepare(
      "SELECT id, name, keyPrefix, createdAt, lastUsedAt, revokedAt, useCount FROM api_keys ORDER BY createdAt DESC, id DESC",
    )
    .all();
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    prefix: row.keyPrefix,
    createdAt: row.createdAt,
    lastUsedAt: row.lastUsedAt,
    revokedAt: row.revokedAt,
    useCount: Number(row.useCount || 0),
    active: !row.revokedAt,
  }));
}

export function revokeKey(db, id, now = new Date()) {
  const existing = db.prepare("SELECT id, revokedAt FROM api_keys WHERE id = ?").get(id);
  if (!existing) return null;
  if (!existing.revokedAt) {
    db.prepare("UPDATE api_keys SET revokedAt = ? WHERE id = ?").run(now.toISOString(), id);
    return { id, revokedAt: now.toISOString() };
  }
  return { id, revokedAt: existing.revokedAt };
}

export function countKeys(db) {
  const row = db.prepare("SELECT COUNT(*) AS total, SUM(CASE WHEN revokedAt IS NULL THEN 1 ELSE 0 END) AS active FROM api_keys").get();
  return { total: Number(row.total || 0), active: Number(row.active || 0) };
}
