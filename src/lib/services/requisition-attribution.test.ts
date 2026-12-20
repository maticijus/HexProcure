import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { db, pool } from "@/lib/db";
import { auditEvents, requisitionLines, requisitions } from "@/lib/db/schema";
import { seedOrg, truncateAll } from "@/lib/testing/seed";
import { agentSubmitters, requisitionSummaries } from "./requisition-attribution";

beforeEach(truncateAll);
afterAll(() => pool.end());

const TOKEN = { id: "11111111-2222-3333-4444-555555555555", kind: "agent", label: "Procurement agent" };

async function req(org: Awaited<ReturnType<typeof seedOrg>>, lines: [string, number][]) {
  const [r] = await db.insert(requisitions).values({ requesterId: org.requester.id, supplierId: org.supplier.id, costCenterId: org.cc.id, status: "SUBMITTED" }).returning();
  await db.insert(requisitionLines).values(lines.map(([description, quantity]) => ({ requisitionId: r.id, description, quantity, unitPriceMinor: 1000 })));
  return r.id;
}

describe("agentSubmitters", () => {
  it("names the agent that submitted a requisition, and only that one", async () => {
    const org = await seedOrg();
    const byAgent = await req(org, [["Standing desk", 1]]);
    const byPerson = await req(org, [["Chair", 1]]);
    const byUserToken = await req(org, [["Lamp", 1]]);
    await db.insert(auditEvents).values([
      { entityType: "requisition", entityId: byAgent, action: "SUBMITTED", actorUserId: org.requester.id, payload: { total: 1000, token: TOKEN } },
      { entityType: "requisition", entityId: byPerson, action: "SUBMITTED", actorUserId: org.requester.id, payload: { total: 1000 } },
      { entityType: "requisition", entityId: byUserToken, action: "SUBMITTED", actorUserId: org.requester.id, payload: { token: { ...TOKEN, kind: "user", label: null } } },
    ]);
    const map = await agentSubmitters([byAgent, byPerson, byUserToken]);
    expect(map.get(byAgent)).toEqual({ label: "Procurement agent", submitted: true });
    expect(map.has(byPerson)).toBe(false);
    expect(map.has(byUserToken)).toBe(false);
  });

  it("also names an agent that only drafted it, and shows an auto-approved order's agent", async () => {
    const org = await seedOrg();
    const drafted = await req(org, [["Desk", 1]]);
    const auto = await req(org, [["Desk", 1]]);
    await db.insert(auditEvents).values([
      { entityType: "requisition", entityId: drafted, action: "CREATED", actorUserId: org.requester.id, payload: { token: TOKEN } },
      { entityType: "requisition", entityId: auto, action: "SUBMITTED", actorUserId: org.requester.id, payload: { token: TOKEN } },
      { entityType: "requisition", entityId: auto, action: "REQUISITION_AUTO_APPROVED", actorUserId: org.requester.id, payload: { token: TOKEN } },
    ]);
    const map = await agentSubmitters([drafted, auto]);
    expect(map.get(drafted)).toEqual({ label: "Procurement agent", submitted: false });
    expect(map.get(auto)).toEqual({ label: "Procurement agent", submitted: true });
  });

  it("is empty for no ids", async () => {
    expect((await agentSubmitters([])).size).toBe(0);
  });
});

describe("agentSubmitters: created versus submitted", () => {
  it("an agent-created draft nobody submitted reads created, and stays created when a person submits it", async () => {
    const org = await seedOrg();
    const draft = await req(org, [["Desk", 1]]);
    const personSubmitted = await req(org, [["Desk", 1]]);
    await db.insert(auditEvents).values([
      { entityType: "requisition", entityId: draft, action: "CREATED", actorUserId: org.requester.id, payload: { token: TOKEN } },
      { entityType: "requisition", entityId: personSubmitted, action: "CREATED", actorUserId: org.requester.id, payload: { token: TOKEN } },
      { entityType: "requisition", entityId: personSubmitted, action: "SUBMITTED", actorUserId: org.requester.id, payload: { total: 1000 } },
    ]);
    const map = await agentSubmitters([draft, personSubmitted]);
    expect(map.get(draft)?.submitted).toBe(false);
    expect(map.get(personSubmitted)).toEqual({ label: "Procurement agent", submitted: false });
  });
  it("a person-created requisition that an agent submits reads submitted", async () => {
    const org = await seedOrg();
    const r = await req(org, [["Desk", 1]]);
    await db.insert(auditEvents).values([
      { entityType: "requisition", entityId: r, action: "CREATED", actorUserId: org.requester.id, payload: {} },
      { entityType: "requisition", entityId: r, action: "SUBMITTED", actorUserId: org.requester.id, payload: { token: TOKEN } },
    ]);
    expect((await agentSubmitters([r])).get(r)).toEqual({ label: "Procurement agent", submitted: true });
  });
});

describe("requisitionSummaries", () => {
  it("gives the first line and how many more", async () => {
    const org = await seedOrg();
    const many = await req(org, [["Standing desk", 4], ["Desk lamp", 2], ["Cable tray", 1]]);
    const one = await req(org, [["Chair", 1]]);
    const map = await requisitionSummaries([many, one]);
    expect(map.get(many)).toEqual({ first: "Cable tray", more: 2 });
    expect(map.get(one)).toEqual({ first: "Chair", more: 0 });
  });
});

describe("agentSubmitters: the last submit", () => {
  it("the agent label goes away after a human resubmit", async () => {
    const org = await seedOrg();
    const r = await req(org, [["Desk", 1]]);
    const t0 = Date.now();
    await db.insert(auditEvents).values([
      { entityType: "requisition", entityId: r, action: "SUBMITTED", actorUserId: org.requester.id, payload: { token: TOKEN }, createdAt: new Date(t0 - 3000) },
      { entityType: "requisition", entityId: r, action: "WITHDRAWN", actorUserId: org.requester.id, payload: {}, createdAt: new Date(t0 - 2000) },
      { entityType: "requisition", entityId: r, action: "SUBMITTED", actorUserId: org.requester.id, payload: { total: 1000 }, createdAt: new Date(t0 - 1000) },
    ]);
    expect((await agentSubmitters([r])).has(r)).toBe(false);
  });
  it("the label stays when the agent submitted last", async () => {
    const org = await seedOrg();
    const r = await req(org, [["Desk", 1]]);
    const t0 = Date.now();
    await db.insert(auditEvents).values([
      { entityType: "requisition", entityId: r, action: "SUBMITTED", actorUserId: org.requester.id, payload: { total: 1000 }, createdAt: new Date(t0 - 3000) },
      { entityType: "requisition", entityId: r, action: "SUBMITTED", actorUserId: org.requester.id, payload: { token: TOKEN }, createdAt: new Date(t0 - 1000) },
    ]);
    expect((await agentSubmitters([r])).get(r)).toEqual({ label: "Procurement agent", submitted: true });
  });
});
