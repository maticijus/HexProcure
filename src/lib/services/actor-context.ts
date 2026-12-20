import { AsyncLocalStorage } from "node:async_hooks";

export interface TokenAttribution {
  id: string;
  kind: string;
  label: string | null;
}

interface Holder {
  token: TokenAttribution | null;
}

const storage = new AsyncLocalStorage<Holder>();

/** Opens the holder for the current request. Must run synchronously at the start
 *  of getActor (before any await) so the caller's continuation inherits it; the
 *  holder is filled in once the token is verified. Lets audit() attribute every
 *  write without threading the token through each service signature. */
export function beginActorContext(): Holder {
  const holder: Holder = { token: null };
  storage.enterWith(holder);
  return holder;
}

/** Drops the holder of the current async chain (the counterpart of beginActorContext).
 *  For the vitest setup (scripts/test-env.ts) only, never for a request path: it keeps a bearer
 *  call of one test from colouring a later test of the same file. */
export function clearActorContext(): void {
  storage.enterWith({ token: null });
}

export function currentTokenAttribution(): TokenAttribution | null {
  return storage.getStore()?.token ?? null;
}

/** Runs `fn` with the given token (or none) as the caller, and restores the previous caller afterwards.
 *  Unlike beginActorContext this never leaks past `fn`: on Node 22 a store set with enterWith stays
 *  visible to every later step of the same async chain, including later tests in one file. */
export function runWithToken<T>(token: TokenAttribution | null, fn: () => T): T {
  return storage.run({ token }, fn);
}
