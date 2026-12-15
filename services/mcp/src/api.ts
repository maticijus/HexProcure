export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

export interface WriteResult {
  status: number;
  body: unknown;
  /** The API answered from a stored response for this Idempotency-Key instead of acting again. */
  replayed: boolean;
}

export interface ApiClient {
  get(path: string, query?: Record<string, string | number | undefined>): Promise<unknown>;
  post(path: string, body: unknown, options: { idempotencyKey: string }): Promise<WriteResult>;
}

const MAX_MESSAGE = 300;

/** Text from the API can carry other people's words: no control characters, one line. */
export const cleanText = (value: string, max: number): string =>
  value.replace(/[\u0000-\u001f\u007f-\u009f\s]+/g, " ").trim().slice(0, max);

interface ClientConfig {
  baseUrl: string;
  token: string;
  timeoutMs: number;
}

async function request(
  config: ClientConfig,
  fetchImpl: typeof fetch,
  url: URL,
  init: { method: string; headers?: Record<string, string>; body?: string },
): Promise<{ res: Response; body: unknown }> {
  let res: Response;
  try {
    res = await fetchImpl(url, {
      ...init,
      headers: { Authorization: `Bearer ${config.token}`, Accept: "application/json", ...init.headers },
      redirect: "error",
      signal: AbortSignal.timeout(config.timeoutMs),
    });
  } catch (error) {
    const timedOut = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
    if (/redirect/i.test(String((error as { cause?: { message?: unknown } })?.cause?.message ?? ""))) {
      throw new ApiError(0, "REDIRECT", "The server answered with a redirect; it is not followed so the token cannot leak to another host");
    }
    throw new ApiError(
      0,
      timedOut ? "TIMEOUT" : "NETWORK",
      timedOut ? `No answer within ${config.timeoutMs} ms` : "Could not reach the HexProcure server",
    );
  }
  const body: unknown = await res.json().catch(() => undefined);
  if (!res.ok) {
    const err = (body as { error?: { code?: unknown; message?: unknown; details?: unknown } } | undefined)?.error;
    throw new ApiError(
      res.status,
      typeof err?.code === "string" ? err.code : "UNKNOWN",
      typeof err?.message === "string" ? cleanText(err.message, MAX_MESSAGE) : res.statusText,
      err?.details,
    );
  }
  if (body === undefined) throw new ApiError(res.status, "BAD_RESPONSE", "Response was not valid JSON");
  return { res, body };
}

export function createApiClient(config: ClientConfig, fetchImpl: typeof fetch = fetch): ApiClient {
  const endpoint = (path: string) => new URL(`${config.baseUrl}/api/v1${path}`);
  return {
    async get(path, query = {}) {
      const url = endpoint(path);
      for (const [key, value] of Object.entries(query)) {
        if (value !== undefined) url.searchParams.set(key, String(value));
      }
      return (await request(config, fetchImpl, url, { method: "GET" })).body;
    },
    async post(path, body, { idempotencyKey }) {
      const headers: Record<string, string> = { "Idempotency-Key": idempotencyKey };
      if (body !== undefined) headers["Content-Type"] = "application/json";
      const { res, body: parsed } = await request(config, fetchImpl, endpoint(path), {
        method: "POST",
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: res.status, body: parsed, replayed: res.headers.get("idempotent-replay") === "true" };
    },
  };
}

export function describeError(error: unknown, options: { write?: boolean } = {}): string {
  if (!(error instanceof ApiError)) return "Unexpected error while calling HexProcure";
  if (error.code === "IDEMPOTENCY_UNCERTAIN" || error.code === "IDEMPOTENCY_IN_PROGRESS") {
    return `An earlier attempt with this request_id (HTTP 409, ${error.code}) may have completed or may still be running. Check before acting: a draft with list_requisitions (request_id filter), a submit with get_request_status, a receipt with get_purchase_order, an RFQ with compare_quotes, a contract with list_contracts. Never repeat the same intent under a new request_id until you know it did not happen.`;
  }
  if (error.status === 401) {
    return `Not authorised (HTTP 401, ${error.code}): ${error.message}. Check HEXPROCURE_TOKEN.`;
  }
  if (error.status === 403) {
    return `Not authorised (HTTP 403, ${error.code}): ${error.message}. The app refuses this for this token. Do not retry; ask a human to grant the missing scope or role.`;
  }
  if (error.status === 404) return `Not found (HTTP 404, ${error.code}): ${error.message}`;
  if (error.status === 429) return `Rate limited (HTTP 429, ${error.code}): ${error.message}. Retry later.`;
  if (error.status === 0) {
    const unknownOutcome = options.write
      ? " The write may or may not have happened. Check with get_request_status or the list tools before acting again; if you retry, reuse the same request_id so it cannot run twice."
      : "";
    return `Request failed (${error.code}): ${error.message}.${unknownOutcome}`;
  }
  const details = error.details === undefined ? "" : ` Details: ${cleanText(JSON.stringify(error.details), MAX_MESSAGE)}`;
  return `HexProcure API error (HTTP ${error.status}, ${error.code}): ${error.message}.${details}`.replace(/\.\.$/, ".");
}
