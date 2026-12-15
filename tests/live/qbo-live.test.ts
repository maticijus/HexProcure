import { describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { integrationEvents, qboSyncMap } from "@/lib/db/schema";
import { seedOrg, truncateAll } from "@/lib/testing/seed";
import { upsertQboConnection } from "@/lib/integrations/qbo-connection";
import { createQboConnector } from "@/lib/integrations/qbo-connector";
import {
  isQboLiveRequired,
  isTestDatabaseUrl,
  qboLivePreflight,
} from "@/lib/integrations/qbo-live-preflight";

const pre = qboLivePreflight(process.env);
const refuseLive = process.env.QBO_SANDBOX === "false";
const required = isQboLiveRequired(process.env.QBO_LIVE_REQUIRED);

/** Acceptance criterion 2 against the real Intuit sandbox. Run by hand via
 *  `npm run test:qbo-live`; never part of the default suite. Missing env skips
 *  the suite with a printed reason (exit 0); QBO_LIVE_REQUIRED=1 turns that
 *  skip into a failure. QBO_SANDBOX=false and a DATABASE_URL that is not hexprocure_test* are
 *  always failures (the smoke truncates its database). */
if (refuseLive) {
  describe("QBO sandbox contract smoke", () => {
    it("refuses to run against live QBO", () => {
      throw new Error("Refusing to run the smoke against live QBO");
    });
  });
} else if (!pre.run && required) {
  describe("QBO sandbox contract smoke", () => {
    it("has the required env", () => {
      throw new Error(
        `QBO live smoke FAILED (QBO_LIVE_REQUIRED=1): missing env ${pre.missing.join(", ")}`,
      );
    });
  });
} else if (!pre.run) {
  describe("QBO sandbox contract smoke", () => {
    it("is skipped without env", (ctx) => {
      console.log(pre.message);
      ctx.skip();
    });
  });
} else if (!isTestDatabaseUrl(process.env.DATABASE_URL)) {
  describe("QBO sandbox contract smoke", () => {
    it("refuses a database that is not a test database", () => {
      throw new Error(
        "Refusing to run the smoke: DATABASE_URL must name a hexprocure_test* database",
      );
    });
  });
} else {
  registerSmoke();
}

function registerSmoke() {
  describe("QBO sandbox contract smoke", () => {
    it("refreshes the stored token, resolves the vendor, pushes a PO once and skips the second dispatch", async () => {
      await truncateAll();
      const s = await seedOrg();
      await upsertQboConnection({
        realmId: process.env.QBO_LIVE_REALM_ID!,
        accessToken: "expired-placeholder",
        refreshToken: process.env.QBO_LIVE_REFRESH_TOKEN!,
        accessExpiresIn: 0,
        userId: s.requester.id,
      });
      const [row] = await db
        .insert(integrationEvents)
        .values({
          eventType: "PO_CREATED",
          payload: {
            purchaseOrderId: crypto.randomUUID(),
            supplier: s.supplier.name,
            supplierId: s.supplier.id,
            costCenter: "IT",
            currency: "USD",
            issuedOn: new Date().toISOString().slice(0, 10),
            totalMinor: 10000,
            lines: [
              {
                description: "Contract smoke",
                quantity: 1,
                unitPriceMinor: 10000,
              },
            ],
          },
        })
        .returning();
      const event = {
        id: row.id,
        type: "PO_CREATED" as const,
        payload: row.payload,
      };
      const connector = createQboConnector();

      const first = await connector.deliver(event);
      expect(first).toMatchObject({ ok: true });
      const second = await connector.deliver(event);
      expect(second).toMatchObject({ ok: true, response: { skipped: true } });
      const rows = await db.select().from(qboSyncMap);
      expect(rows.map((r) => r.entityType).sort()).toEqual(["PO", "VENDOR"]);
    });
  });
}
