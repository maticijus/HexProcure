import { DomainError } from "@/lib/services/p2p";

export const SMALL_JSON_LIMIT = 16_384;

/** Reads a JSON body of at most 16384 bytes. The size is checked on the text before any parse. */
export async function readSmallJson(request: Request): Promise<unknown> {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > SMALL_JSON_LIMIT) throw tooBig();
  const text = await request.text();
  if (Buffer.byteLength(text, "utf8") > SMALL_JSON_LIMIT) throw tooBig();
  try {
    return JSON.parse(text);
  } catch {
    throw new DomainError("VALIDATION", "The body must be JSON");
  }
}

const tooBig = () => new DomainError("VALIDATION", `The body is over ${SMALL_JSON_LIMIT} bytes`);
