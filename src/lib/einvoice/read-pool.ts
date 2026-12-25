import { Worker } from "node:worker_threads";
import { runReadJob, type ReadMode, type ReadResults } from "./read-job";

const MAX_WAITING = 16;
const MAX_USER_JOBS = 8;
const DEFAULT_LIMIT_MS = 5000;
const START_LIMIT_MS = 30_000;

export interface ReadWorker {
  on(event: "message" | "error" | "exit", listener: (value: unknown) => void): unknown;
  postMessage(message: { bytes: Uint8Array; mode: ReadMode }): void;
  terminate(): unknown;
  unref(): void;
}

/** `limit`: the read ran over its time, or the worker ended during it. `busy`: the queue or the user's share is full. */
export type ReadOutcome<T> = { status: "done"; value: T } | { status: "limit" } | { status: "busy" };

interface Job {
  userId: string;
  bytes: Uint8Array;
  mode: ReadMode;
  resolve: (outcome: ReadOutcome<unknown>) => void;
  reject: (error: unknown) => void;
}

/** One worker, one job at a time. A user has at most one job in the queue or running; that user's
 *  further jobs are parked and join the end of the queue when it finishes. A user holds at most
 *  MAX_USER_JOBS unfinished jobs. */
export function createReadPool({ spawn, limitMs }: { spawn: () => ReadWorker; limitMs: () => number }) {
  const queue: Job[] = [];
  const parked: Job[] = [];
  let running: Job | null = null;
  let current: { worker: ReadWorker; ready: boolean } | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function settle(end: (job: Job) => void) {
    clearTimeout(timer);
    const job = running;
    if (!job) return;
    running = null;
    end(job);
    const next = parked.findIndex((p) => p.userId === job.userId);
    if (next >= 0) queue.push(...parked.splice(next, 1));
    pump();
  }

  /** Drops the worker. Before it was ready the job fails as an error, afterwards as a read over its limit. */
  function lose(slot: NonNullable<typeof current>, error: unknown) {
    if (current !== slot) return;
    current = null;
    void slot.worker.terminate();
    settle((job) => (slot.ready ? job.resolve({ status: "limit" }) : job.reject(error)));
  }

  function post(slot: NonNullable<typeof current>) {
    if (!running) return;
    timer = setTimeout(() => lose(slot, null), limitMs());
    slot.worker.postMessage({ bytes: running.bytes, mode: running.mode });
  }

  function start() {
    const slot = { worker: spawn(), ready: false };
    current = slot;
    slot.worker.on("message", (value) => {
      if (current !== slot) return;
      if (slot.ready) return settle((job) => job.resolve({ status: "done", value }));
      slot.ready = true;
      clearTimeout(timer);
      post(slot);
    });
    slot.worker.on("error", (error) => lose(slot, error));
    slot.worker.on("exit", () => lose(slot, new Error("The e-invoice worker exited")));
    // After the listeners: adding a message listener holds the process open again.
    slot.worker.unref();
    timer = setTimeout(() => lose(slot, new Error("The e-invoice worker did not start")), START_LIMIT_MS);
  }

  function pump() {
    if (running) return;
    running = queue.shift() ?? null;
    if (!running) return;
    try {
      if (!current) start();
      else if (current.ready) post(current);
    } catch (error) {
      if (current) void current.worker.terminate();
      current = null;
      settle((job) => job.reject(error));
    }
  }

  return {
    read<M extends ReadMode>(userId: string, bytes: Uint8Array, mode: M): Promise<ReadOutcome<ReadResults[M]>> {
      const held = [running, ...queue, ...parked].filter((job) => job?.userId === userId).length;
      if (held >= MAX_USER_JOBS || (running && queue.length + parked.length >= MAX_WAITING)) {
        return Promise.resolve({ status: "busy" });
      }
      return new Promise((resolve, reject) => {
        const job: Job = { userId, bytes, mode, resolve: resolve as Job["resolve"], reject };
        const holds = running?.userId === userId || queue.some((q) => q.userId === userId);
        (holds ? parked : queue).push(job);
        pump();
      });
    },
  };
}

const pool = createReadPool({
  spawn: () =>
    new Worker(new URL("./read-worker.ts", import.meta.url), { resourceLimits: { maxOldGenerationSizeMb: 256 } }),
  limitMs: () => Number(process.env.EINVOICE_READ_LIMIT_MS) || DEFAULT_LIMIT_MS,
});

export function readInWorker<M extends ReadMode>(
  userId: string,
  bytes: Uint8Array,
  mode: M,
): Promise<ReadOutcome<ReadResults[M]>> {
  // vitest cannot start the worker file. In a build NODE_ENV is "production", so no server reads in the calling thread.
  if (process.env.NODE_ENV === "test") return Promise.resolve({ status: "done", value: runReadJob(bytes, mode) });
  return pool.read(userId, bytes, mode);
}
