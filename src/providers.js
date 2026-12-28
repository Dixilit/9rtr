import fs from "node:fs";
import { fileURLToPath } from "node:url";

const providersPath = fileURLToPath(new URL("../config/providers.json", import.meta.url));

/** Daftar preset provider upstream (didaftarkan ke 9Router, bukan langsung dipanggil app). */
export function loadProviders() {
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(providersPath, "utf8"));
  } catch {
    return [];
  }
  const list = Array.isArray(parsed?.providers) ? parsed.providers : [];
  return list
    .filter((item) => item && item.id && item.name && item.prefix && item.baseUrl)
    .map((item) => ({
      id: String(item.id),
      name: String(item.name),
      prefix: String(item.prefix),
      apiType: item.apiType === "responses" ? "responses" : "chat",
      baseUrl: String(item.baseUrl).replace(/\/+$/, ""),
      keyEnv: item.keyEnv ? String(item.keyEnv) : "",
      defaultModel: item.defaultModel ? String(item.defaultModel) : "",
    }));
}

/** Bentuk provider yang aman ditampilkan di API/dashboard (tanpa key). */
export function publicProvider(provider) {
  return {
    id: provider.id,
    name: provider.name,
    prefix: provider.prefix,
    apiType: provider.apiType,
    baseUrl: provider.baseUrl,
    keyEnv: provider.keyEnv,
    defaultModel: provider.defaultModel,
    modelExample: provider.defaultModel ? `${provider.prefix}/${provider.defaultModel}` : null,
  };
}
