import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createReadPool, type ReadWorker } from "./read-pool";

/** Stand-in for the worker thread: the test decides when it is ready and when it answers. */
class FakeWorker extends EventEmitter implements ReadWorker {
  posted: string[] = [];
  terminated = false;
  postMessage(message: { bytes: Uint8Array }) {
    this.posted.push(new TextDecoder().decode(message.bytes));
  }
  terminate() {
    this.terminated = true;
  }
  unref() {}
  ready() {
    this.emit("message", "ready");
  }
  /** Answers the newest job with its own bytes, so a mixed up result shows. */
  answer() {
    this.emit("message", `read ${this.posted.at(-1)}`);
  }
}

const bytes = (text: string) => new TextEncoder().encode(text);
let workers: FakeWorker[];
const spawn = () => {
  const worker = new FakeWorker();
  workers.push(worker);
  return worker;
};
const makePool = () => createReadPool({ spawn, limitMs: () => 1000 });

beforeEach(() => {
  workers = [];
  vi.useFakeTimers();
});
afterEach(() => vi.useRealTimers());

const done = (text: string) => ({ status: "done", value: `read ${text}` });

describe("read pool", () => {
  it("runs two jobs of one user one after the other, on one worker", async () => {
    const pool = makePool();
    const first = pool.read("a", bytes("a1"), "import");
    const second = pool.read("a", bytes("a2"), "import");
    workers[0].ready();
    expect(workers[0].posted).toEqual(["a1"]);
    workers[0].answer();
    expect(workers[0].posted).toEqual(["a1", "a2"]);
    workers[0].answer();
    expect(await first).toEqual(done("a1"));
    expect(await second).toEqual(done("a2"));
    expect(workers).toHaveLength(1);
  });

  it("does not place a second user's job behind the first user's second job", async () => {
    const pool = makePool();
    const jobs = [pool.read("a", bytes("a1"), "import"), pool.read("a", bytes("a2"), "import"), pool.read("b", bytes("b1"), "import")];
    workers[0].ready();
    workers[0].answer();
    workers[0].answer();
    workers[0].answer();
    expect(workers[0].posted).toEqual(["a1", "b1", "a2"]);
    expect(await Promise.all(jobs)).toEqual([done("a1"), done("a2"), done("b1")]);
  });

  it("refuses the 17th waiting job and still finishes the 16 before it", async () => {
    const pool = makePool();
    const running = pool.read("u0", bytes("j0"), "import");
    // Half are one user's parked jobs: they count as waiting too.
    const waiting = Array.from({ length: 16 }, (_, i) => pool.read(i < 8 ? "u0" : `u${i}`, bytes(`j${i + 1}`), "import"));
    expect(await pool.read("late", bytes("j17"), "import")).toEqual({ status: "busy" });
    workers[0].ready();
    for (let i = 0; i < 17; i++) workers[0].answer();
    expect(await running).toEqual(done("j0"));
    expect(await Promise.all(waiting)).toEqual(Array.from({ length: 16 }, (_, i) => done(`j${i + 1}`)));
    const after = pool.read("late", bytes("j18"), "import");
    workers[0].answer();
    expect(await after).toEqual(done("j18"));
  });

  it("refuses a job past the time limit, ends the worker, and gives the next job a new one", async () => {
    const pool = makePool();
    const slow = pool.read("a", bytes("slow"), "import");
    const next = pool.read("b", bytes("next"), "import");
    workers[0].ready();
    await vi.advanceTimersByTimeAsync(1000);
    expect(await slow).toEqual({ status: "limit" });
    expect(workers[0].terminated).toBe(true);
    expect(workers).toHaveLength(2);
    // A late answer of the ended worker reaches nobody.
    workers[0].emit("message", "read slow");
    workers[1].ready();
    workers[1].answer();
    expect(await next).toEqual(done("next"));
  });

  it("never gives a result of one job to another job's caller, also when the ended worker answers late", async () => {
    const pool = makePool();
    const first = pool.read("a", bytes("a1"), "import");
    workers[0].ready();
    await vi.advanceTimersByTimeAsync(1000);
    const second = pool.read("b", bytes("b1"), "import");
    workers[1].ready();
    workers[0].emit("message", "read a1");
    workers[1].answer();
    expect(await first).toEqual({ status: "limit" });
    expect(await second).toEqual(done("b1"));
  });

  it.each([
    ["exits", (w: FakeWorker) => w.emit("exit", 1)],
    ["throws", (w: FakeWorker) => w.emit("error", new RangeError("boom"))],
  ])("ends the job when the worker %s, and the next job gets a new worker", async (_, end) => {
    const pool = makePool();
    const lost = pool.read("a", bytes("a1"), "import");
    workers[0].ready();
    end(workers[0]);
    expect(await lost).toEqual({ status: "limit" });
    const next = pool.read("a", bytes("a2"), "import");
    workers[1].ready();
    workers[1].answer();
    expect(await next).toEqual(done("a2"));
  });

  it("replaces a worker that ended while it had no job", async () => {
    const pool = makePool();
    const first = pool.read("a", bytes("a1"), "import");
    workers[0].ready();
    workers[0].answer();
    await first;
    workers[0].emit("exit", 1);
    const second = pool.read("a", bytes("a2"), "import");
    workers[1].ready();
    workers[1].answer();
    expect(await second).toEqual(done("a2"));
  });

  it("rejects with the error when the worker cannot start, and tries again for the next job", async () => {
    const pool = makePool();
    const failed = pool.read("a", bytes("a1"), "import");
    workers[0].emit("error", new SyntaxError("no chunk"));
    await expect(failed).rejects.toThrow(SyntaxError);
    const next = pool.read("a", bytes("a2"), "import");
    workers[1].ready();
    workers[1].answer();
    expect(await next).toEqual(done("a2"));
  });

  it("rejects when the worker never gets ready", async () => {
    const pool = makePool();
    const failed = expect(pool.read("a", bytes("a1"), "import")).rejects.toThrow("did not start");
    await vi.advanceTimersByTimeAsync(60_000);
    await failed;
    expect(workers[0].terminated).toBe(true);
  });

  it("rejects when starting the worker throws", async () => {
    const pool = createReadPool({
      spawn: () => {
        throw new TypeError("no threads");
      },
      limitMs: () => 1000,
    });
    await expect(pool.read("a", bytes("a1"), "import")).rejects.toThrow(TypeError);
    await expect(pool.read("a", bytes("a2"), "import")).rejects.toThrow(TypeError);
  });
});
