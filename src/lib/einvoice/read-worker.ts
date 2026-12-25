import { parentPort } from "node:worker_threads";
import { runReadJob, type ReadMode } from "./read-job";

parentPort?.on("message", ({ bytes, mode }: { bytes: Uint8Array; mode: ReadMode }) => {
  parentPort?.postMessage(runReadJob(bytes, mode));
});
// The pool tells "cannot start" from "ended during a job" by this message: it is sent after every import loaded.
parentPort?.postMessage("ready");
