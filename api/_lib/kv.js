/**
 * Minimal KV store.
 * - Uses Upstash Redis REST when UPSTASH_REDIS_REST_URL/TOKEN are set (recommended).
 * - Falls back to in-memory Map for local dev (NOT durable on serverless).
 */

const mem = globalThis.__hashFaucetKv || (globalThis.__hashFaucetKv = new Map());

function hasUpstash() {
  return Boolean(process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN);
}

export function requireKv() {
  if (hasUpstash()) return;
  if (process.env.VERCEL) {
    throw new Error("KV not configured. Set UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN in Vercel.");
  }
}

async function upstash(command) {
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  const res = await fetch(`${url}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(command),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error || `Upstash error ${res.status}`);
  }
  return data?.result;
}

export async function kvGet(key) {
  if (!hasUpstash()) return mem.has(key) ? mem.get(key) : null;
  const v = await upstash(["GET", key]);
  if (v == null) return null;
  if (typeof v === "string") {
    try { return JSON.parse(v); } catch { return v; }
  }
  return v;
}

export async function kvSet(key, value) {
  const payload = JSON.stringify(value);
  if (!hasUpstash()) {
    mem.set(key, value);
    return "OK";
  }
  return upstash(["SET", key, payload]);
}

/**
 * Set key only if it does not exist. Returns true if set, false if already existed.
 * Used for atomic one-time bindings (tweet_id, wallet, author).
 */
export async function kvSetNX(key, value) {
  const payload = JSON.stringify(value);
  if (!hasUpstash()) {
    if (mem.has(key)) return false;
    mem.set(key, value);
    return true;
  }
  // SET key value NX -> "OK" or null
  const res = await upstash(["SET", key, payload, "NX"]);
  return res === "OK";
}

export function kvMode() {
  return hasUpstash() ? "upstash" : "memory";
}
