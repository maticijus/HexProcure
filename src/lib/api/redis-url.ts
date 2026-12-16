const MESSAGE = "REDIS_URL must be a redis:// or rediss:// URL";

/** Null when REDIS_URL is unset or empty (in-memory limits). Throws on a malformed value;
 *  the error never contains the value, which may hold a password. */
export function getRedisUrl(): string | null {
  const raw = process.env.REDIS_URL;
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(MESSAGE);
  }
  const protocolOk = url.protocol === "redis:" || url.protocol === "rediss:";
  const pathOk = url.pathname === "" || url.pathname === "/" || /^\/\d+$/.test(url.pathname);
  if (!protocolOk || !url.hostname || !pathOk) throw new Error(MESSAGE);
  return raw;
}
