import { describe, it, expect } from "vitest";
import { seedOrg, truncateAll } from "./seed";

describe("truncateAll", () => {
  // A hook that times out does not cancel its truncateAll: the next test's call then runs beside it.
  it("overlapping calls do not deadlock", async () => {
    await seedOrg();
    await expect(Promise.all([truncateAll(), truncateAll(), truncateAll()])).resolves.toBeDefined();
  });
});
