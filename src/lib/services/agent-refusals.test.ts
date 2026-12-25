import { describe, it, expect, beforeEach, afterAll, vi } from "vitest";
import { db, pool } from "@/lib/db";
import { agentRefusals } from "@/lib/db/schema";
import { seedOrg, truncateAll } from "@/lib/testing/seed";
import { createApiToken } from "@/lib/services/api-tokens";
import { beginActorContext } from "./actor-context";
import { recordRefusal, requestFacts, resetRefusalState } from "./agent-refusals";

beforeEach(async () => {
  await truncateAll();
  resetRefusalState();
});
afterAll(async () => {
  await pool.end();
});

const UUID = "6b0e8c3e-1d5a-4a57-9a8a-3f5f1d2b7c11";

async function caller(kind: "agent" | "user" = "agent") {
  const s = await seedOrg();
  const { id } = await createApiToken({
    name: "bot", userId: s.manager.id, scopes: ["requisitions:read"], ...(kind === "agent" ? { kind, agentLabel: "Bot" } : {}),
  });
  return { id, kind };
}

/** Synchronous: the holder only reaches the caller's later steps when it is opened in them. */
function arm({ id, kind }: { id: string; kind: "agent" | "user" }) {
  const holder = beginActorContext();
  holder.caller = { token: { id, kind, label: "Bot" }, facts: requestFacts("POST", `http://x/api/v1/approvals/${UUID}/decide?secret=1`) };
}

describe("requestFacts", () => {
  it("keeps closed values only", () => {
    expect(requestFacts("post", `http://x/api/v1/approvals/${UUID}/decide?q=1`)).toEqual({ method: "POST", route: "/approvals/:id/decide", entityId: UUID });
    expect(requestFacts("BREW", "http://x/api/v1/requisitions")).toEqual({ method: "OTHER", route: "(unlisted)", entityId: null });
    expect(requestFacts("HEAD", "http://x/api/v1/requisitions")).toEqual({ method: "OTHER", route: "/requisitions", entityId: null });
    expect(requestFacts("GET", "http://x/api/v1/no/such/thing")).toEqual({ method: "GET", route: "(unlisted)", entityId: null });
    expect(requestFacts("GET", "http://x/dashboard")).toEqual({ method: "GET", route: "(unlisted)", entityId: null });
  });
});

describe("recordRefusal", () => {
  it("writes nothing without a token and nothing for a user token", async () => {
    await recordRefusal(403, "SCOPE");
    arm(await caller("user"));
    await recordRefusal(403, "SCOPE");
    expect(await db.select().from(agentRefusals)).toEqual([]);
  });

  it("removes rows older than 90 days, at most once an hour", async () => {
    const bot = await caller();
    arm(bot);
    const old = (daysAgo: number) => ({
      tokenId: bot.id, day: new Date(Date.now() - daysAgo * 86_400_000).toISOString().slice(0, 10),
      method: "GET", route: `/x${daysAgo}`, status: 403, code: "SCOPE",
    });
    const routes = async () => (await db.select().from(agentRefusals)).map((r) => r.route).sort();
    await db.insert(agentRefusals).values([old(92), old(89)]);
    await recordRefusal(403, "SCOPE");
    expect(await routes()).toEqual(["/approvals/:id/decide", "/x89"]);
    await db.insert(agentRefusals).values(old(93));
    await recordRefusal(403, "SCOPE");
    expect(await routes()).toContain("/x93");
    vi.setSystemTime(Date.now() + 3_600_001);
    await recordRefusal(403, "SCOPE");
    vi.useRealTimers();
    expect(await routes()).not.toContain("/x93");
  });

  it("never throws, and logs the code or name of an error and not its message", async () => {
    arm(await caller());
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const insert = vi.spyOn(db, "insert").mockImplementation(() => {
      throw Object.assign(new Error("connect to secret-host failed"), { code: "ECONNREFUSED" });
    });
    await expect(recordRefusal(403, "SCOPE")).resolves.toBeUndefined();
    expect(JSON.stringify(log.mock.calls)).toContain("ECONNREFUSED");
    expect(JSON.stringify(log.mock.calls)).not.toContain("secret-host");
    insert.mockRestore();
    log.mockRestore();
  });
});
