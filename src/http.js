import { AppError } from "./errors.js";

export function sendJson(res, status, body, headers = {}) {
  if (res.writableEnded) return;
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload),
    "Cache-Control": "no-store",
    ...headers,
  });
  res.end(payload);
}

/** Baca body JSON dengan batas ukuran (byte). */
export async function readJson(req, { maxBytes = 1024 * 1024 } = {}) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) {
      throw new AppError(413, "payload_too_large", `Body melebihi batas ${maxBytes} byte.`);
    }
    chunks.push(chunk);
  }
  if (size === 0) return {};
  const text = Buffer.concat(chunks).toString("utf8");
  try {
    return JSON.parse(text);
  } catch {
    throw new AppError(400, "invalid_json", "Body harus JSON yang valid.");
  }
}

export function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseCookies(req) {
  const out = {};
  const header = req.headers.cookie || "";
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const name = part.slice(0, idx).trim();
    const raw = part.slice(idx + 1).trim();
    if (!name) continue;
    try {
      out[name] = decodeURIComponent(raw);
    } catch {
      out[name] = raw;
    }
  }
  return out;
}

export function getClientIp(req, { trustProxy = false } = {}) {
  const socketIp = String(req.socket?.remoteAddress || "unknown").replace(/^::ffff:/, "");
  if (!trustProxy) return socketIp;
  const cfIp = req.headers["cf-connecting-ip"];
  const forwarded = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
  const candidate = String(cfIp || forwarded || "").replace(/^::ffff:/, "").trim();
  if (candidate && candidate.length <= 64) return candidate;
  return socketIp;
}

export function setBaseHeaders(res) {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
}

/** Set header CORS hanya untuk origin yang terdaftar. Tidak pernah wildcard. */
export function applyCors(req, res, corsOrigins) {
  const origin = req.headers.origin;
  if (!origin || !corsOrigins.includes(origin)) return;
  res.setHeader("Access-Control-Allow-Origin", origin);
  res.setHeader("Access-Control-Allow-Credentials", "true");
  res.setHeader("Vary", "Origin");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, X-API-Key");
  res.setHeader("Access-Control-Max-Age", "600");
}
