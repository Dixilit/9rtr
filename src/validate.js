import { AppError } from "./errors.js";
import { isPlainObject } from "./http.js";

export function validateKeyName(value) {
  if (typeof value !== "string") {
    throw new AppError(400, "bad_request", "name wajib berupa string.");
  }
  const name = value.trim();
  if (!name) throw new AppError(400, "bad_request", "name wajib diisi.");
  if (name.length > 80) throw new AppError(400, "bad_request", "name maksimal 80 karakter.");
  return name;
}

export function validateKeyId(value) {
  const id = String(value || "").trim();
  if (!id || id.length > 80 || !/^[A-Za-z0-9_-]+$/.test(id)) {
    throw new AppError(400, "bad_request", "id API key tidak valid.");
  }
  return id;
}

const modelPattern = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$/;
const allowedRoles = new Set(["system", "user", "assistant", "tool"]);

/** Validasi & whitelist body chat: hanya field yang dikenal yang diteruskan ke 9Router. */
export function validateChatRequest(body) {
  if (!isPlainObject(body)) {
    throw new AppError(400, "bad_request", "Body harus berupa objek JSON.");
  }
  const model = typeof body.model === "string" ? body.model.trim() : "";
  if (!model) {
    throw new AppError(
      400,
      "bad_request",
      "model wajib diisi (contoh: inferway/qwen/qwen4-35b-a3b-uncensored).",
    );
  }
  if (!modelPattern.test(model)) {
    throw new AppError(400, "bad_request", "model berisi karakter yang tidak diizinkan.");
  }
  const messages = body.messages;
  if (!Array.isArray(messages) || messages.length === 0) {
    throw new AppError(400, "bad_request", "messages harus array dengan minimal 1 item.");
  }
  if (messages.length > 100) {
    throw new AppError(400, "bad_request", "messages maksimal 100 item.");
  }
  let totalChars = 0;
  const cleanMessages = messages.map((msg, idx) => {
    if (!isPlainObject(msg)) {
      throw new AppError(400, "bad_request", `messages[${idx}] harus berupa objek.`);
    }
    if (!allowedRoles.has(msg.role)) {
      throw new AppError(
        400,
        "bad_request",
        `messages[${idx}].role harus salah satu dari: system, user, assistant, tool.`,
      );
    }
    const content = msg.content;
    if (typeof content === "string") {
      totalChars += content.length;
    } else if (Array.isArray(content)) {
      for (const part of content) {
        if (!isPlainObject(part) || typeof part.type !== "string") {
          throw new AppError(400, "bad_request", `messages[${idx}].content berisi part yang tidak valid.`);
        }
        totalChars += JSON.stringify(part).length;
      }
    } else {
      throw new AppError(400, "bad_request", `messages[${idx}].content harus string atau array part.`);
    }
    const clean = { role: msg.role, content };
    if (typeof msg.name === "string" && msg.name.trim()) {
      clean.name = msg.name.trim().slice(0, 64);
    }
    if (typeof msg.tool_call_id === "string") {
      clean.tool_call_id = msg.tool_call_id.slice(0, 128);
    }
    return clean;
  });
  if (totalChars > 400_000) {
    throw new AppError(400, "bad_request", "Total panjang messages terlalu besar (maks 400.000 karakter).");
  }

  const out = { model, messages: cleanMessages };
  if (body.temperature !== undefined) {
    if (typeof body.temperature !== "number" || body.temperature < 0 || body.temperature > 2) {
      throw new AppError(400, "bad_request", "temperature harus angka 0..2.");
    }
    out.temperature = body.temperature;
  }
  if (body.top_p !== undefined) {
    if (typeof body.top_p !== "number" || body.top_p < 0 || body.top_p > 1) {
      throw new AppError(400, "bad_request", "top_p harus angka 0..1.");
    }
    out.top_p = body.top_p;
  }
  if (body.max_tokens !== undefined) {
    if (!Number.isInteger(body.max_tokens) || body.max_tokens < 1 || body.max_tokens > 200_000) {
      throw new AppError(400, "bad_request", "max_tokens harus bilangan bulat 1..200000.");
    }
    out.max_tokens = body.max_tokens;
  }
  if (body.stream !== undefined) {
    if (typeof body.stream !== "boolean") {
      throw new AppError(400, "bad_request", "stream harus boolean.");
    }
    out.stream = body.stream;
  }
  return out;
}

export function validateLimit(value, fallback = 20, max = 100) {
  if (value === undefined || value === null || value === "") return fallback;
  const num = Number(value);
  if (!Number.isInteger(num) || num < 1) return fallback;
  return Math.min(num, max);
}
