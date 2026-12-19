import { DomainError } from "@/lib/services/p2p";

export const SMALL_JSON_LIMIT = 16_384;

const tooBig = () => new DomainError("VALIDATION", `The body is over ${SMALL_JSON_LIMIT} bytes`);

/** Reads a JSON body of at most 16384 bytes. The stream is cut as soon as the count passes the limit,
 *  so a chunked body without a Content-Length is not buffered whole. The size is checked before any parse. */
export async function readSmallJson(request: Request): Promise<unknown> {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > SMALL_JSON_LIMIT) throw tooBig();
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (request.body) {
    const reader = request.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > SMALL_JSON_LIMIT) {
        await reader.cancel();
        throw tooBig();
      }
      chunks.push(value);
    }
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new DomainError("VALIDATION", "The body must be JSON");
  }
}
