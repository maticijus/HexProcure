import type { Pool } from "pg";

// pool.end() resolves before the client sockets close, so a DROP DATABASE ... WITH (FORCE)
// right after it can still kill a live connection (57P01). pg-pool emits "remove" once a socket is closed.
export async function endPoolAndWait(pool: Pool): Promise<void> {
  let left = pool.totalCount;
  let done = () => {};
  const allRemoved = new Promise<void>((resolve) => {
    done = resolve;
  });
  const onRemove = () => {
    if (--left === 0) done();
  };
  pool.on("remove", onRemove);
  if (left === 0) done();
  await Promise.all([pool.end(), allRemoved]);
  pool.off("remove", onRemove);
}
