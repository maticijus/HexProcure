import { describe, expect, it, vi } from "vitest";
import { retryDeadlock } from "./retry";

const pg = (code: string) => Object.assign(new Error("Failed query"), { cause: { code } });

describe("retryDeadlock", () => {
  it("reruns once after 40P01, on the error or on its cause", async () => {
    for (const first of [pg("40P01"), Object.assign(new Error("x"), { code: "40P01" })]) {
      const run = vi.fn().mockRejectedValueOnce(first).mockResolvedValue("ok");
      await expect(retryDeadlock(run)).resolves.toBe("ok");
      expect(run).toHaveBeenCalledTimes(2);
    }
  });

  it("lets a second 40P01 through after two runs", async () => {
    const run = vi.fn().mockRejectedValue(pg("40P01"));
    await expect(retryDeadlock(run)).rejects.toMatchObject({ cause: { code: "40P01" } });
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("does not rerun any other error", async () => {
    for (const other of [pg("23505"), Object.assign(new Error("no"), { code: "INVALID_STATE" })]) {
      const run = vi.fn().mockRejectedValue(other);
      await expect(retryDeadlock(run)).rejects.toBe(other);
      expect(run).toHaveBeenCalledTimes(1);
    }
  });
});
