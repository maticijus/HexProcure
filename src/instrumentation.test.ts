import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { integrationEvents } from "@/lib/db/schema";
import { clearConnectors } from "@/lib/integrations/dispatch";
import { register } from "./instrumentation";

describe("instrumentation scheduler", () => {
  const fetchMock = vi.fn(async () => new Response("ok", { status: 200 }));

  beforeEach(async () => {
    await db.execute(sql`TRUNCATE integration_events CASCADE`);
    clearConnectors();
    vi.stubEnv("NEXT_RUNTIME", "nodejs");
    vi.stubEnv("INTEGRATION_DISPATCH_INTERVAL_MS", "20");
    vi.stubEnv("INTEGRATION_WEBHOOK_URL", "https://example.test/hook");
    vi.stubEnv("INTEGRATION_CSV_DIR", "");
    vi.stubGlobal("fetch", fetchMock);
    vi.spyOn(console, "log").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    clearConnectors();
  });

  it("delivers a PENDING event in a fresh process without the route being called", async () => {
    const [event] = await db
      .insert(integrationEvents)
      .values({ eventType: "PO_CREATED", payload: { purchaseOrderId: "p1" } })
      .returning();

    await register();

    await vi.waitFor(async () => {
      const [after] = await db.select().from(integrationEvents).where(eq(integrationEvents.id, event.id));
      expect(after.status).toBe("DELIVERED");
    });
    expect(fetchMock).toHaveBeenCalled();
  });
});

describe("instrumentation S3 validation", () => {
  beforeEach(() => {
    vi.stubEnv("NEXT_RUNTIME", "nodejs");
    vi.stubEnv("INTEGRATION_DISPATCH_INTERVAL_MS", "");
  });
  afterEach(() => vi.unstubAllEnvs());

  it("fails at startup when S3_BUCKET is set without S3_REGION", async () => {
    vi.stubEnv("S3_BUCKET", "some-bucket");
    vi.stubEnv("S3_REGION", "");
    await expect(register()).rejects.toThrow(/S3_REGION/);
  });

  it("fails at startup when only one S3 credential variable is set", async () => {
    vi.stubEnv("S3_BUCKET", "some-bucket");
    vi.stubEnv("S3_REGION", "eu-central-1");
    vi.stubEnv("S3_ACCESS_KEY_ID", "AKIAEXAMPLEONLY");
    vi.stubEnv("S3_SECRET_ACCESS_KEY", "");
    const err = await register().catch((e: Error) => e);
    expect((err as Error).message).toMatch(/S3_SECRET_ACCESS_KEY/);
    expect((err as Error).message).not.toContain("AKIAEXAMPLEONLY");
  });

  it("starts with no S3 variable set", async () => {
    vi.stubEnv("S3_BUCKET", "");
    await expect(register()).resolves.toBeUndefined();
  });
});
