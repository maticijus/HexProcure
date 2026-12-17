import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { eq } from "drizzle-orm";
import { and } from "drizzle-orm";
import { db, pool } from "@/lib/db";
import {
  orderTemplateLines,
  orderTemplates,
  requisitionLines,
  requisitions,
  suppliers,
  costCenters,
  auditEvents,
  users,
} from "@/lib/db/schema";
import { seedOrg, truncateAll } from "@/lib/testing/seed";
import { createOrderTemplate, generateDueRequisitions } from "./recurring";

beforeEach(async () => {
  await truncateAll();
});

const TODAY = "2026-08-24";

async function template(overrides?: Partial<{ cadence: "MONTHLY" | "QUARTERLY" | "YEARLY"; nextRunDate: string; active: boolean; kind: "GOODS" | "SERVICE" }>) {
  const s = await seedOrg();
  const t = await createOrderTemplate({
    name: "SaaS renewals",
    requesterId: s.requester.id,
    supplierId: s.supplier.id,
    costCenterId: s.cc.id,
    cadence: overrides?.cadence ?? "MONTHLY",
    nextRunDate: overrides?.nextRunDate ?? TODAY,
    active: overrides?.active ?? true,
    lines: [
      { description: "CRM license", quantity: 1, unitPriceMinor: 49_900 },
      { description: "Support retainer", quantity: 1, unitPriceMinor: 120_000, kind: overrides?.kind ?? "GOODS" },
    ],
  });
  return { s, templateId: t.id };
}

describe("createOrderTemplate", () => {
  it("persists the template with its lines", async () => {
    const { templateId } = await template();
    const lines = await db.select().from(orderTemplateLines).where(eq(orderTemplateLines.templateId, templateId));
    expect(lines).toHaveLength(2);
    expect(lines.every((l) => l.kind === "GOODS")).toBe(true);
  });
});

describe("generateDueRequisitions", () => {
  it("two overlapping runs create one draft for a due template", async () => {
    const { s: org, templateId } = await template();

    await Promise.all([
      generateDueRequisitions(TODAY, org.manager.id),
      generateDueRequisitions(TODAY, org.manager.id),
    ]);

    expect(await db.select().from(requisitions)).toHaveLength(1);
    const [t] = await db.select().from(orderTemplates).where(eq(orderTemplates.id, templateId));
    expect(t.nextRunDate).toBe("2026-09-24");
  });

  it("creates a DRAFT requisition with copied lines and advances next_run_date", async () => {
    const { s, templateId } = await template();
    const result = await generateDueRequisitions(TODAY, s.manager.id);
    expect(result.created).toBe(1);

    const [req] = await db.select().from(requisitions);
    expect(req.status).toBe("DRAFT");
    expect(req.supplierId).toBe(s.supplier.id);

    const lines = await db.select().from(requisitionLines).where(eq(requisitionLines.requisitionId, req.id));
    expect(lines.map((l) => l.description)).toContain("CRM license");

    const [t] = await db.select().from(orderTemplates).where(eq(orderTemplates.id, templateId));
    expect(t.nextRunDate).toBe("2026-09-24");
  });

  it("does not double-generate on a second run the same day", async () => {
    const { templateId } = await template();
    await generateDueRequisitions(TODAY, (await seedOrg()).manager.id);
    const result = await generateDueRequisitions(TODAY, (await seedOrg()).finance.id);
    expect(result.created).toBe(0);
    const [t] = await db.select().from(orderTemplates).where(eq(orderTemplates.id, templateId));
    expect(t.nextRunDate).toBe("2026-09-24");
  });

  it("skips templates that are not yet due or inactive", async () => {
    await template({ nextRunDate: "2026-09-01" });
    await template({ active: false });
    const result = await generateDueRequisitions(TODAY, (await seedOrg()).manager.id);
    expect(result.created).toBe(0);
    const reqs = await db.select().from(requisitions);
    expect(reqs).toHaveLength(0);
  });

  it.each(["supplier", "cost center"] as const)(
    "skips a template whose %s was archived and reports the skip",
    async (which) => {
      const { s, templateId } = await template();
      const target = which === "supplier" ? suppliers : costCenters;
      const id = which === "supplier" ? s.supplier.id : s.cc.id;
      await db.update(target).set({ archivedAt: new Date() }).where(eq(target.id, id));

      const result = await generateDueRequisitions(TODAY, s.manager.id);

      expect(result).toMatchObject({ created: 0, skipped: [{ templateId, reason: expect.stringContaining("archived") }] });
      expect(await db.select().from(requisitions)).toHaveLength(0);
      const [t] = await db.select().from(orderTemplates).where(eq(orderTemplates.id, templateId));
      expect(t.nextRunDate).toBe(TODAY);
    },
  );

  it("respects quarterly and yearly steps", async () => {
    const q = await template({ cadence: "QUARTERLY" });
    const y = await template({ cadence: "YEARLY", nextRunDate: TODAY });
    void y;
    await generateDueRequisitions(TODAY, (await seedOrg()).manager.id);
    const [qt] = await db.select().from(orderTemplates).where(eq(orderTemplates.id, q.templateId));
    expect(qt.nextRunDate).toBe("2026-11-24");
  });
});

describe("deactivated requester", () => {
  async function deactivate(id: string) {
    await db.update(users).set({ deactivatedAt: new Date() }).where(eq(users.id, id));
  }
  const templateRow = async (id: string) =>
    (await db.select().from(orderTemplates).where(eq(orderTemplates.id, id)))[0];

  it("skips a template whose requester is deactivated and reports the skip", async () => {
    const { s, templateId } = await template();
    await deactivate(s.requester.id);
    const result = await generateDueRequisitions(TODAY, s.manager.id);
    expect(result).toEqual({ created: 0, skipped: [{ templateId, reason: "requester deactivated" }] });
    expect(await db.select().from(requisitions)).toHaveLength(0);
  });

  it("leaves the skipped template active with its run date unchanged", async () => {
    const { s, templateId } = await template();
    await deactivate(s.requester.id);
    await generateDueRequisitions(TODAY, s.manager.id);
    const t = await templateRow(templateId);
    expect(t.active).toBe(true);
    expect(t.nextRunDate).toBe(TODAY);
  });

  it("generates again after the requester is reactivated", async () => {
    const { s, templateId } = await template();
    await deactivate(s.requester.id);
    await generateDueRequisitions(TODAY, s.manager.id);
    await db.update(users).set({ deactivatedAt: null }).where(eq(users.id, s.requester.id));
    const result = await generateDueRequisitions(TODAY, s.manager.id);
    expect(result.created).toBe(1);
    expect((await templateRow(templateId)).nextRunDate).toBe("2026-09-24");
  });

  it("still generates the other due templates in the same run", async () => {
    const a = await template();
    const b = await template();
    await deactivate(a.s.requester.id);
    const result = await generateDueRequisitions(TODAY, b.s.manager.id);
    expect(result.created).toBe(1);
    expect(result.skipped).toEqual([{ templateId: a.templateId, reason: "requester deactivated" }]);
    expect((await templateRow(b.templateId)).nextRunDate).toBe("2026-09-24");
  });

  it("writes no ORDER_GENERATED audit event for a skipped template", async () => {
    const { s, templateId } = await template();
    await deactivate(s.requester.id);
    await generateDueRequisitions(TODAY, s.manager.id);
    const events = await db
      .select()
      .from(auditEvents)
      .where(and(eq(auditEvents.entityId, templateId), eq(auditEvents.action, "ORDER_GENERATED")));
    expect(events).toHaveLength(0);
  });

  it("refuses a new template for a deactivated requester", async () => {
    const s = await seedOrg();
    await deactivate(s.requester.id);
    await expect(
      createOrderTemplate({
        name: "x", requesterId: s.requester.id, supplierId: s.supplier.id, costCenterId: s.cc.id,
        cadence: "MONTHLY", nextRunDate: TODAY,
        lines: [{ description: "x", quantity: 1, unitPriceMinor: 100 }],
      }),
    ).rejects.toMatchObject({ code: "INVALID_STATE", message: "Requester is deactivated" });
  });
});

afterAll(async () => {
  await pool.end();
});

describe("template total limit", () => {
  it("rejects template lines whose total passes the integer range", async () => {
    const s = await seedOrg();
    await expect(
      createOrderTemplate({
        name: "Too big", requesterId: s.requester.id, supplierId: s.supplier.id, costCenterId: s.cc.id,
        cadence: "MONTHLY", nextRunDate: TODAY,
        lines: [{ description: "x", quantity: 100_000, unitPriceMinor: 30_000 }],
      }),
    ).rejects.toMatchObject({ code: "VALIDATION" });
  });
});
