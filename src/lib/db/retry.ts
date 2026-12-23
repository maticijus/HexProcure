type MaybePg = { code?: string; cause?: { code?: string } };

/** Postgres aborts one side of a deadlock with 40P01 and rolls it back whole, so one rerun is safe.
 *  `run` must hold the whole transaction and nothing that takes effect outside it. */
export async function retryDeadlock<A extends unknown[], T>(run: (...args: A) => Promise<T>, ...args: A): Promise<T> {
  try {
    return await run(...args);
  } catch (error) {
    const e = error as MaybePg;
    if ((e?.code ?? e?.cause?.code) !== "40P01") throw error;
    return run(...args);
  }
}
