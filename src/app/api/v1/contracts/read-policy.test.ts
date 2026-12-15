import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { pool } from "@/lib/db";
import { SESSION_COOKIE } from "@/lib/auth";
import { apiRequest, bearerRequest, idParams, sessionCookie } from "@/lib/testing/api";
import { createApiToken } from "@/lib/services/api-tokens";
import { createContract } from "@/lib/services/contracts";
import { startSession } from "@/lib/services/sessions";
import { seedOrg, truncateAll } from "@/lib/testing/seed";
import { GET as list } from "./route";
import { GET as expiring } from "./expiring/route";
import { GET as getOne } from "./[id]/route";

vi.mock("@/lib/timezone", async (original) => ({
  ...(await original<typeof import("@/lib/timezone")>()),
  todayIso: () => "2026-06-15",
}));

let org: Awaited<ReturnType<typeof seedOrg>>;
let contractId: string;
beforeEach(async () => {
  await truncateAll();
  org = await seedOrg();
  const created = await createContract(
    {
      supplierId: org.supplier.id, title: "Office cleaning", type: "SERVICE", startDate: "2026-01-01", endDate: "2026-07-31",
      noticePeriodDays: 30, autoRenew: false, renewalTermMonths: null, totalValueMinor: 1_200_000, currency: "EUR",
      ownerUserId: org.finance.id, costCenterId: org.cc.id, notes: "Secret rate card",
    },
    org.finance.id,
  );
  contractId = created.id;
  await pool.query("UPDATE contracts SET status = 'ACTIVE' WHERE id = $1", [contractId]);
});
afterAll(async () => {
  await pool.end();
});

const SECRET = ["totalValueMinor", "currency", "notes", "terminationReason", "costCenterId"] as const;
const asUser = async (id: string) => `${SESSION_COOKIE}=${await startSession(id)}`;

async function allShapes(cookie: string) {
  const one = await (await getOne(apiRequest(cookie), idParams(contractId))).json();
  const many = (await (await list(apiRequest(cookie))).json()).contracts[0];
  const soon = (await (await expiring(apiRequest(cookie, "GET", undefined, "http://x/api/v1/contracts/expiring?days=90"))).json()).contracts[0];
  return [one, many, soon];
}

describe("contract read policy on the API", () => {
  it.each(["REQUESTER", "MANAGER"] as const)("%s sees the contract exists but not value, notes or cost center", async (role) => {
    for (const c of await allShapes(await sessionCookie(role))) {
      expect(c).toMatchObject({ number: expect.stringMatching(/^CTR-\d{4}$/), title: "Office cleaning", supplierName: org.supplier.name, effectiveStatus: "EXPIRING", restricted: true });
      expect(c.noticeDeadline).toBe("2026-07-01");
      expect(c.ownerName).toBeTruthy();
      for (const field of SECRET) expect(c).not.toHaveProperty(field);
    }
  });

  it("gives ADMIN, FINANCE and the owner the full shape", async () => {
    const owner = await asUser(org.manager.id);
    await pool.query("UPDATE contracts SET owner_user_id = $1", [org.manager.id]);
    for (const cookie of [await sessionCookie("ADMIN"), await sessionCookie("FINANCE"), owner]) {
      for (const c of await allShapes(cookie)) {
        expect(c).toMatchObject({ totalValueMinor: 1_200_000, currency: "EUR", notes: "Secret rate card", restricted: false });
      }
    }
  });

  it("makes a token follow its user's role: contracts:read never widens it", async () => {
    const { plaintext } = await createApiToken({ name: "m", userId: org.manager.id, kind: "agent", agentLabel: "Bot", scopes: ["contracts:read"] });
    const read = async (path: string) => (await (path === "" ? list : expiring)(bearerRequest(plaintext, "GET", undefined, `http://x/api/v1/contracts${path}`))).json();
    expect((await read("")).contracts[0]).toMatchObject({ restricted: true });
    expect((await read("")).contracts[0]).not.toHaveProperty("totalValueMinor");
    const one = await (await getOne(bearerRequest(plaintext, "GET", undefined, "http://x/api/v1/contracts/x"), idParams(contractId))).json();
    expect(one).not.toHaveProperty("notes");

    await pool.query("UPDATE contracts SET owner_user_id = $1", [org.manager.id]);
    const owned = await (await getOne(bearerRequest(plaintext, "GET", undefined, "http://x/api/v1/contracts/x"), idParams(contractId))).json();
    expect(owned).toMatchObject({ notes: "Secret rate card", restricted: false });
  });
});
