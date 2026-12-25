import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createReadPool, readLimitMs, type ReadWorker } from "./read-pool";

/** Stand-in for the worker thread: the test decides when it is ready and when it answers. */
class FakeWorker extends EventEmitter implements ReadWorker {
  posted: string[] = [];
  terminated = false;
  unrefed = false;
  postMessage(message: { bytes: Uint8Array }) {
    this.posted.push(new TextDecoder().decode(message.bytes));
  }
  /** As a real worker: `exit` follows later, and once. */
  terminate() {
    if (this.terminated) return;
    this.terminated = true;
    queueMicrotask(() => this.emit("exit", 1));
  }
  unref() {
    this.unrefed = true;
  }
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
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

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

  it("refuses the 9th unfinished job of one user and finishes the 8 before it", async () => {
    const pool = makePool();
    const jobs = Array.from({ length: 8 }, (_, i) => pool.read("a", bytes(`a${i + 1}`), "import"));
    const ninth = pool.read("a", bytes("a9"), "import");
    workers[0].ready();
    for (let i = 0; i < 9; i++) workers[0].answer();
    expect(await ninth).toEqual({ status: "busy" });
    expect(await Promise.all(jobs)).toEqual(Array.from({ length: 8 }, (_, i) => done(`a${i + 1}`)));
  });

  it("takes a second user's job while one user holds 8, ahead of that user's parked jobs", async () => {
    const pool = makePool();
    for (let i = 1; i <= 8; i++) void pool.read("a", bytes(`a${i}`), "import");
    const other = pool.read("b", bytes("b1"), "import");
    workers[0].ready();
    workers[0].answer();
    workers[0].answer();
    expect(await other).toEqual(done("b1"));
    expect(workers[0].posted).toEqual(["a1", "b1", "a2"]);
  });

  it("takes one more job of a user after one of the 8 finished, and no second one", async () => {
    const pool = makePool();
    for (let i = 1; i <= 8; i++) void pool.read("a", bytes(`a${i}`), "import");
    workers[0].ready();
    workers[0].answer();
    const more = pool.read("a", bytes("a9"), "import");
    const tooMany = pool.read("a", bytes("a10"), "import");
    for (let i = 0; i < 9; i++) workers[0].answer();
    expect(await tooMany).toEqual({ status: "busy" });
    expect(await more).toEqual(done("a9"));
  });

  it("refuses the 17th waiting job of three users together and still finishes the 16 before it", async () => {
    const pool = makePool();
    // One job runs. 16 wait: 7 more of "a", 8 of "b", 1 of "c".
    const users = [..."a".repeat(8), ..."b".repeat(8), "c"];
    const jobs = users.map((user, i) => pool.read(user, bytes(`j${i}`), "import"));
    expect(await pool.read("c", bytes("late"), "import")).toEqual({ status: "busy" });
    workers[0].ready();
    for (let i = 0; i < 17; i++) workers[0].answer();
    expect(await Promise.all(jobs)).toEqual(users.map((_, i) => done(`j${i}`)));
    const after = pool.read("c", bytes("after"), "import");
    workers[0].answer();
    expect(await after).toEqual(done("after"));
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

  it("does not end the next job with the timer of a finished job", async () => {
    const pool = makePool();
    const first = pool.read("a", bytes("a1"), "import");
    workers[0].ready();
    await vi.advanceTimersByTimeAsync(900);
    workers[0].answer();
    const second = pool.read("b", bytes("b1"), "import");
    await vi.advanceTimersByTimeAsync(900);
    expect(workers[0].terminated).toBe(false);
    workers[0].answer();
    expect(await first).toEqual(done("a1"));
    expect(await second).toEqual(done("b1"));
  });

  it("does not end a healthy worker 30 s after its start", async () => {
    const pool = makePool();
    const first = pool.read("a", bytes("a1"), "import");
    workers[0].ready();
    workers[0].answer();
    await first;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(workers[0].terminated).toBe(false);
    const second = pool.read("a", bytes("a2"), "import");
    workers[0].answer();
    expect(await second).toEqual(done("a2"));
    expect(workers).toHaveLength(1);
  });

  it("keeps the new worker and its job when the exit of the old worker arrives late", async () => {
    const pool = makePool();
    const slow = pool.read("a", bytes("slow"), "import");
    const next = pool.read("b", bytes("next"), "import");
    workers[0].ready();
    await vi.advanceTimersByTimeAsync(1000);
    expect(await slow).toEqual({ status: "limit" });
    expect(workers[1].terminated).toBe(false);
    workers[1].ready();
    workers[1].answer();
    expect(await next).toEqual(done("next"));
  });

  it("does not let an idle worker hold the process open", async () => {
    const pool = makePool();
    const first = pool.read("a", bytes("a1"), "import");
    workers[0].ready();
    workers[0].answer();
    await first;
    expect(workers[0].unrefed).toBe(true);
  });
});

describe("read pool log", () => {
  const spyOnLog = () => vi.spyOn(console, "error").mockImplementation(() => {});
  const coded = () => Object.assign(new Error("MARKER-file-value"), { code: "ERR_WORKER_OUT_OF_MEMORY" });

  it.each([
    ["an error", (w: FakeWorker) => [w.emit("error", coded()), w.emit("exit", 1)], "ERR_WORKER_OUT_OF_MEMORY"],
    ["an error without a code", (w: FakeWorker) => w.emit("error", new RangeError("MARKER-file-value")), "RangeError"],
    ["an exit", (w: FakeWorker) => w.emit("exit", 1), "Error"],
  ])("writes one line for %s during a read, and one more for the next such read", async (_, end, label) => {
    const log = spyOnLog();
    const pool = makePool();
    for (const [index, user] of ["a", "b"].entries()) {
      const lost = pool.read(user, bytes("x"), "import");
      workers[index].ready();
      end(workers[index]);
      expect(await lost).toEqual({ status: "limit" });
    }
    const line = ["E-invoice worker ended during a read", label];
    expect(log.mock.calls).toEqual([line, line]);
  });

  it("writes nothing for a read over its time limit, or for a worker that ended without a read", async () => {
    const log = spyOnLog();
    const pool = makePool();
    const slow = pool.read("a", bytes("slow"), "import");
    workers[0].ready();
    await vi.advanceTimersByTimeAsync(1000);
    expect(await slow).toEqual({ status: "limit" });
    const next = pool.read("a", bytes("a2"), "import");
    workers[1].ready();
    workers[1].answer();
    await next;
    workers[1].emit("exit", 1);
    expect(log).not.toHaveBeenCalled();
  });

  it.each([
    ["has an error code", Object.assign(new Error("MARKER"), { code: "MODULE_NOT_FOUND" }), "MODULE_NOT_FOUND"],
    ["has a class name only", new SyntaxError("MARKER"), "SyntaxError"],
  ])("names the worker in the error of a start that %s", async (_, cause, label) => {
    const pool = makePool();
    const failed = pool.read("a", bytes("a1"), "import");
    workers[0].emit("error", cause);
    await expect(failed).rejects.toMatchObject({ name: `EInvoiceWorkerError(${label})` });
  });

  it("names the worker when starting it throws", async () => {
    const pool = createReadPool({
      spawn: () => {
        throw new TypeError("no threads");
      },
      limitMs: () => 1000,
    });
    for (const user of ["a", "b"]) {
      await expect(pool.read(user, bytes("x"), "import")).rejects.toMatchObject({ name: "EInvoiceWorkerError(TypeError)" });
    }
  });
});

describe("read limit variable", () => {
  it.each([
    ["1", 1],
    ["200", 200],
    ["2147483647", 2147483647],
  ])("takes %j", (value, expected) => expect(readLimitMs(value)).toBe(expected));

  it.each([undefined, "", "0", "-1", "1.5", "text", "Infinity", "2147483648"])("gives 5000 for %j", (value) =>
    expect(readLimitMs(value)).toBe(5000),
  );
});
