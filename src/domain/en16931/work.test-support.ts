/** Counts the work of a call, so a cost bound does not depend on the clock or the heap: every read of a property named
 *  in `keys` anywhere in `tree`, plus every Map.set and Set.add. Quadratic code exceeds a linear bound by orders of
 *  magnitude. */
export function countWork<T>(tree: object, keys: string[], run: () => T): { result: T; reads: number; writes: number } {
  let reads = 0;
  let writes = 0;
  const seen = new Set<object>();
  const stack: object[] = [tree];
  while (stack.length > 0) {
    const node = stack.pop() as Record<string, unknown>;
    if (seen.has(node)) continue;
    seen.add(node);
    for (const [key, value] of Object.entries(node)) {
      if (typeof value === "object" && value !== null) stack.push(value);
      if (!keys.includes(key)) continue;
      Object.defineProperty(node, key, { enumerable: true, configurable: true, get: () => (reads++, value) });
    }
  }
  const { set } = Map.prototype;
  const { add } = Set.prototype;
  Map.prototype.set = function (key, value) {
    writes++;
    return set.call(this, key, value);
  };
  Set.prototype.add = function (value) {
    writes++;
    return add.call(this, value);
  };
  try {
    const result = run();
    return { result, reads, writes };
  } finally {
    Map.prototype.set = set;
    Set.prototype.add = add;
  }
}
