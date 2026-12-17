import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { assertDemoDatabase } from "./guard";

describe("assertDemoDatabase", () => {
  const ok = { HEXPROCURE_DEMO_SEED: "1", DATABASE_URL: "postgres://u:p@localhost:5432/hexprocure_demo" };
  it("accepts the flag plus a database with demo in its name", () => {
    expect(assertDemoDatabase(ok)).toBe("hexprocure_demo");
  });
  it("refuses without the flag", () => {
    expect(() => assertDemoDatabase({ ...ok, HEXPROCURE_DEMO_SEED: undefined })).toThrow(/HEXPROCURE_DEMO_SEED=1/);
    expect(() => assertDemoDatabase({ ...ok, HEXPROCURE_DEMO_SEED: "true" })).toThrow(/HEXPROCURE_DEMO_SEED=1/);
  });
  it("refuses a database whose name has no demo in it, and a missing URL", () => {
    expect(() => assertDemoDatabase({ ...ok, DATABASE_URL: "postgres://u:p@localhost/hexprocure_dev" })).toThrow(/demo/);
    expect(() => assertDemoDatabase({ ...ok, DATABASE_URL: undefined })).toThrow(/DATABASE_URL/);
  });
  it("never echoes the connection string", () => {
    try {
      assertDemoDatabase({ ...ok, DATABASE_URL: "postgres://u:hunter2@localhost/prod" });
    } catch (e) {
      expect(String(e)).not.toContain("hunter2");
    }
  });
});

const SCRATCH = `hexprocure_demo_test_${process.pid}_${Math.random().toString(36).slice(2, 8)}`;
const admin = new pg.Client({ connectionString: process.env.DATABASE_URL });
const dataDir = mkdtempSync(join(tmpdir(), "hexprocure-demo-"));
let scratchUrl = "";
const originalUrl = process.env.DATABASE_URL;

beforeAll(async () => {
  await admin.connect();
  await admin.query(`CREATE DATABASE ${SCRATCH}`);
  const u = new URL(originalUrl!);
  u.pathname = `/${SCRATCH}`;
  scratchUrl = u.toString();
  execFileSync("node", ["scripts/migrate.mjs"], { env: { ...process.env, DATABASE_URL: scratchUrl }, stdio: "ignore" });
  process.env.DATABASE_URL = scratchUrl;
  process.env.DATA_DIR = dataDir;
}, 120_000);

afterAll(async () => {
  const { pool } = await import("@/lib/db");
  const { endPoolAndWait } = await import("@/lib/testing/pool-teardown");
  await endPoolAndWait(pool);
  process.env.DATABASE_URL = originalUrl;
  await admin.query(`DROP DATABASE IF EXISTS ${SCRATCH} WITH (FORCE)`);
  await admin.end();
  rmSync(dataDir, { recursive: true, force: true });
}, 120_000);

const PASSWORD = "demo-fixture-pw";

describe("runDemoSeed on a scratch demo database", () => {
  it("builds the dataset the module videos need, and builds it again after a reset", async () => {
    const { runDemoSeed } = await import("./demo-seed");
    const { db } = await import("@/lib/db");
    const { sql } = await import("drizzle-orm");
    const { verifyPassword } = await import("@/lib/auth");
    const { listContracts } = await import("@/lib/services/contracts");
    const { spendByGroup } = await import("@/lib/services/analytics");
    const { getRfq, listRfqs } = await import("@/lib/services/sourcing");
    const { listAttachments } = await import("@/lib/services/attachments");

    const count = async (query: string) =>
      Number(((await db.execute(sql.raw(`SELECT count(*)::int AS n FROM (${query}) q`))).rows[0] as { n: number }).n);

    const first = await runDemoSeed({ password: PASSWORD });
    expect(first.agentToken).toMatch(/^[\w-]{20,}$/);
    const second = await runDemoSeed({ password: PASSWORD });
    expect(second.agentToken).not.toBe(first.agentToken);
    const numbers = async (table: string) =>
      ((await db.execute(sql.raw(`SELECT number FROM ${table} ORDER BY number`))).rows as { number: string }[]).map((r) => r.number);
    expect(await numbers("rfqs")).toEqual(["RFQ-0001", "RFQ-0002"]);
    expect(await numbers("contracts")).toEqual(["CTR-0001", "CTR-0002", "CTR-0003", "CTR-0004", "CTR-0005"]);
    expect(await count("SELECT 1 FROM contracts WHERE number = 'CTR-0004' AND title LIKE 'Rope%'")).toBe(1);

    // people and master data
    expect(await count("SELECT 1 FROM users")).toBe(4);
    const [{ password_hash }] = (await db.execute(sql`SELECT password_hash FROM users WHERE email = 'rita@hexprocure.dev'`)).rows as { password_hash: string }[];
    expect(verifyPassword(PASSWORD, password_hash)).toBe(true);
    expect(await count("SELECT 1 FROM suppliers")).toBe(5);
    expect(await count("SELECT 1 FROM cost_centers")).toBe(3);
    expect(await count("SELECT 1 FROM approval_rules")).toBe(2);
    expect(await count(`SELECT 1 FROM budgets WHERE year_month = '${new Date().toISOString().slice(0, 7)}'`)).toBe(3);

    // core p2p
    expect(await count("SELECT 1 FROM requisitions r WHERE status = 'APPROVED' AND NOT EXISTS (SELECT 1 FROM purchase_orders p WHERE p.requisition_id = r.id)")).toBe(1);
    expect(await count("SELECT 1 FROM purchase_orders p WHERE status = 'OPEN' AND requisition_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM receipts r WHERE r.purchase_order_id = p.id)")).toBe(1);
    expect(await count("SELECT 1 FROM invoices WHERE status = 'MATCHED'")).toBe(1);
    expect(await count("SELECT 1 FROM invoices WHERE status = 'EXCEPTION' AND jsonb_array_length(exceptions) > 0")).toBe(1);
    expect(await count("SELECT 1 FROM budget_reservations")).toBeGreaterThanOrEqual(3);

    // sourcing
    const rfqs = await listRfqs({ limit: 50, offset: 0 });
    expect(rfqs).toHaveLength(2);
    const withQuotes = rfqs.find((r) => r.quoteCount === 3)!;
    expect(rfqs.some((r) => r.quoteCount === 0)).toBe(true);
    const detail = await getRfq(withQuotes.id);
    const today = new Date().toISOString().slice(0, 10);
    const total = (q: (typeof detail.quotes)[number]) =>
      detail.lines.reduce((sum, l) => sum + l.quantity * q.prices[l.id], 0);
    const expired = detail.quotes.filter((q) => q.validUntil !== null && q.validUntil < today);
    expect(expired).toHaveLength(1);
    const cheapest = [...detail.quotes].sort((a, b) => total(a) - total(b))[0];
    expect(cheapest.id).toBe(expired[0].id);

    // contracts: three healthy, two inside the warning window, one already past its notice date
    const contracts = await listContracts({}, today);
    expect(contracts).toHaveLength(5);
    expect(contracts.filter((c) => c.effectiveStatus === "ACTIVE")).toHaveLength(3);
    const warned = contracts.filter((c) => c.effectiveStatus === "EXPIRING");
    expect(warned).toHaveLength(2);
    expect(warned.filter((c) => c.noticeDeadline! < today)).toHaveLength(1);
    const inWindow = warned.find((c) => c.noticeDeadline! >= today)!;
    expect(inWindow.currentEnd! > inWindow.noticeDeadline!).toBe(true);
    expect(new Set(contracts.map((c) => c.ownerName)).size).toBe(2);
    const files = await listAttachments({ id: contracts[0].ownerUserId, role: "ADMIN" });
    expect(files.filter((f) => f.entityId === inWindow.id && f.mimeType === "application/pdf")).toHaveLength(2);

    // every contract is filed under a category, both seeded RFQs too
    expect(await count("SELECT 1 FROM contracts WHERE category_id IS NOT NULL")).toBe(5);
    expect(await count("SELECT 1 FROM rfqs WHERE category_id IS NOT NULL")).toBe(2);

    expect(await count("SELECT 1 FROM contracts WHERE category_id IS NULL OR cost_center_id IS NULL")).toBe(0);
    expect(await count("SELECT 1 FROM invoices WHERE number NOT SIMILAR TO '[A-Z]+-[0-9]{4}-[0-9]{4}' AND number <> 'BLUE-7731'")).toBe(0);

    // categories and spend
    expect(await count("SELECT 1 FROM categories WHERE parent_id IS NULL")).toBe(3);
    expect(await count("SELECT 1 FROM categories WHERE parent_id IS NOT NULL")).toBe(7);
    expect(await count("SELECT 1 FROM categories WHERE owner_user_id IS NULL")).toBe(0);
    expect(await count("SELECT category_id FROM category_suppliers WHERE preferred GROUP BY category_id HAVING count(*) BETWEEN 1 AND 3")).toBe(10);
    const spend = (await spendByGroup({ groupBy: "category", level: "leaf" })).filter((r) => r.totalMinor > 0);
    expect(spend.length).toBeGreaterThanOrEqual(5);
    const sorted = spend.map((r) => r.totalMinor).sort((a, b) => b - a);
    expect(sorted[0]).toBeGreaterThan(sorted[1] * 1.5);
    expect(await count("SELECT date_trunc('month', created_at) FROM invoices WHERE status = 'APPROVED' GROUP BY 1")).toBe(3);

    // agent token
    const tokens = (await db.execute(sql`SELECT agent_label, auto_approve_limit_minor AS per_order, auto_approve_daily_limit_minor AS per_day, scopes, revoked_at FROM api_tokens`)).rows as {
      agent_label: string; per_order: number; per_day: number; scopes: string[]; revoked_at: Date | null;
    }[];
    expect(tokens).toHaveLength(1);
    expect(tokens[0]).toMatchObject({ agent_label: "Procurement agent", per_order: 50_000, per_day: 100_000, revoked_at: null });
    expect(tokens[0].scopes).toEqual(
      expect.arrayContaining(["requisitions:read", "requisitions:write", "purchase-orders:read", "purchase-orders:write", "sourcing:read", "sourcing:write", "sourcing:send", "contracts:read", "categories:read"]),
    );
    expect(tokens[0].scopes).not.toEqual(expect.arrayContaining(["receipts:write"]));
  }, 120_000);
});
