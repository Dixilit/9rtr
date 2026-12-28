import crypto from "node:crypto";

export const cookieName = "9r_session";
const sessionTtlSec = 12 * 60 * 60;

function sign(payload, secret) {
  return crypto.createHmac("sha256", secret).update(payload).digest("base64url");
}

function safeEqual(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  if (left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

/** Password admin dibandingkan constant-time lewat sha256 (panjang input tidak bocor). */
export function verifyAdminPassword(config, input) {
  if (!config.adminPassword || typeof input !== "string") return false;
  const expected = crypto.createHash("sha256").update(config.adminPassword).digest();
  const actual = crypto.createHash("sha256").update(input).digest();
  return crypto.timingSafeEqual(expected, actual);
}

export function createSession(config, now = Date.now()) {
  const iat = Math.floor(now / 1000);
  const exp = iat + sessionTtlSec;
  const payload = Buffer.from(JSON.stringify({ sub: "admin", iat, exp })).toString("base64url");
  const token = `${payload}.${sign(payload, config.sessionSecret)}`;
  return { token, expiresAt: exp * 1000, maxAgeSec: sessionTtlSec };
}

export function verifySession(config, token, now = Date.now()) {
  if (typeof token !== "string") return null;
  const [payload, signature] = token.split(".");
  if (!payload || !signature) return null;
  if (!safeEqual(signature, sign(payload, config.sessionSecret))) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (data?.sub !== "admin") return null;
    if (typeof data.exp !== "number" || data.exp * 1000 <= now) return null;
    return data;
  } catch {
    return null;
  }
}

function isSecure(config) {
  return String(config.baseUrl || "").startsWith("https://");
}

export function buildSessionCookie(config, token, maxAgeSec = sessionTtlSec) {
  const parts = [`${cookieName}=${token}`, "Path=/", "HttpOnly", "SameSite=Lax", `Max-Age=${maxAgeSec}`];
  if (isSecure(config)) parts.push("Secure");
  return parts.join("; ");
}

export function buildClearCookie(config) {
  const parts = [`${cookieName}=`, "Path=/", "HttpOnly", "SameSite=Lax", "Max-Age=0"];
  if (isSecure(config)) parts.push("Secure");
  return parts.join("; ");
}
