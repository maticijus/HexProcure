import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { pool } from "@/lib/db";
import { seedOrg, truncateAll, createRequisitionWithLine } from "@/lib/testing/seed";
import { bearerRequest, sessionCookie, apiRequest } from "@/lib/testing/api";
import { createApiToken, verifyApiToken } from "@/lib/services/api-tokens";
import { submitRequisition } from "@/lib/services/p2p";
import { GET } from "./route";

beforeEach(async () => {
  await truncateAll();
});
afterAll(async () => {
  await pool.end();
});

const call = (plaintext: string) => GET(bearerRequest(plaintext, "GET", undefined, "http://x/api/v1/auth/tokens/me"));

describe("GET /auth/tokens/me", () => {
  it("returns the caller's own agent token metadata with the remaining 24h allowance, never the hash", async () => {
    const s = await seedOrg();
    const { plaintext } = await createApiToken({
      name: "bot", userId: s.manager.id, kind: "agent", agentLabel: "Buyer Bot",
      scopes: ["requisitions:read", "requisitions:write", "purchase-orders:write"],
      autoApprove: { limitMinor: 10_000, dailyLimitMinor: 15_000, currency: "EUR" },
    });
    const ctx = (await verifyApiToken(plaintext))!.token;
    const r = await createRequisitionWithLine(s.manager.id, s.supplier.id, s.cc.id, 1, 6_000);
    await submitRequisition(r.id, s.manager.id, ctx);

    const res = await call(plaintext);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({
      kind: "agent",
      label: "Buyer Bot",
      scopes: ["requisitions:read", "requisitions:write", "purchase-orders:write"],
      ownerRole: "MANAGER",
      autoApprove: { limitMinor: 10_000, dailyLimitMinor: 15_000, currency: "EUR", spentLast24hMinor: 6_000, remainingTodayMinor: 9_000 },
    });
    expect(typeof body.expiresAt).toBe("string");
    expect(JSON.stringify(body)).not.toMatch(/hash|hxp_/i);
  });

  it("has no autoApprove block for a token without limits, and a null expiry when none is set", async () => {
    const s = await seedOrg();
    const { plaintext } = await createApiToken({ name: "u", userId: s.manager.id, scopes: ["invoices:read"] });
    await createApiToken({ name: "someone else", userId: s.finance.id, kind: "agent", agentLabel: "Other Bot", scopes: ["invoices:read"] });
    const body = await (await call(plaintext)).json();
    expect(JSON.stringify(body)).not.toContain("Other Bot");
    expect(body).toMatchObject({ kind: "user", label: null, autoApprove: null, expiresAt: null });
  });

  it("is for token requests only: a session cookie is refused", async () => {
    const cookie = await sessionCookie("ADMIN");
    const res = await GET(apiRequest(cookie, "GET", undefined, "http://x/api/v1/auth/tokens/me"));
    expect(res.status).toBe(403);
  });

  it("refuses an unknown token", async () => {
    expect((await call("hxp_nope")).status).toBe(403);
  });
});
