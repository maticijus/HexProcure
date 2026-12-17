import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from "vitest";
import { db, pool } from "@/lib/db";
import { users } from "@/lib/db/schema";
import { truncateAll } from "@/lib/testing/seed";
import { apiRequest, idParams, sessionCookie } from "@/lib/testing/api";
import { login } from "@/lib/services/auth";
import { POST as createUser } from "@/app/api/v1/users/route";
import { POST as invite } from "@/app/api/v1/users/[id]/invitation/route";
import { POST as accept } from "./route";

type Mail = { to: string[]; subject: string; text: string };
const h = vi.hoisted(() => ({ sent: [] as Mail[] }));
vi.mock("@/lib/services/po-document", () => ({
  defaultMailTransport: () =>
    process.env.SMTP_URL
      ? async (m: Mail) => {
          h.sent.push(m);
        }
      : null,
}));

const ORIGIN = "https://procure.example.com";
const acceptWith = (body: unknown) =>
  accept(new Request(`${ORIGIN}/api/v1/auth/invitations/accept`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));

beforeEach(async () => {
  await truncateAll();
  h.sent.length = 0;
  vi.stubEnv("SMTP_URL", "smtp://mail.invalid:25");
  vi.stubEnv("APP_BASE_URL", ORIGIN);
});
afterEach(() => vi.unstubAllEnvs());
afterAll(async () => {
  await pool.end();
});

describe("invitations over the API", () => {
  it("accepting an invitation lets the user sign in", async () => {
    const admin = await sessionCookie("ADMIN");
    const created = await createUser(apiRequest(admin, "POST", { name: "Mia", email: "mia@hex.test", role: "MANAGER" }));
    expect(created.status).toBe(201);
    const mia = await created.json();
    expect(mia).toMatchObject({ email: "mia@hex.test", hasPassword: false });

    expect((await invite(apiRequest(admin, "POST"), idParams(mia.id))).status).toBe(200);
    expect(h.sent[0].to).toEqual(["mia@hex.test"]);
    const token = /#token=([A-Za-z0-9_-]+)/.exec(h.sent[0].text)![1];
    expect(h.sent[0].text).toContain(`${ORIGIN}/accept-invite#token=`);

    expect((await acceptWith({ token, password: "short" })).status).toBe(400);
    expect((await acceptWith({ token, password: "my-new-password" })).status).toBe(200);
    expect(await login("mia@hex.test", "my-new-password")).toBeTruthy();
    expect((await acceptWith({ token, password: "my-new-password" })).status).toBe(400);
  });

  it("an invitation is refused for a user who has a password", async () => {
    const admin = await sessionCookie("ADMIN");
    const created = await createUser(apiRequest(admin, "POST", { name: "Mia", email: "mia@hex.test", role: "MANAGER", password: "initial-pass-1" }));
    const mia = await created.json();
    expect(mia.hasPassword).toBe(true);
    const res = await invite(apiRequest(admin, "POST"), idParams(mia.id));
    expect(res.status).toBe(409);
    expect(h.sent).toHaveLength(0);
  });

  it("answers 409 Mail is not configured without SMTP_URL, and 403 for a non-admin", async () => {
    const admin = await sessionCookie("ADMIN");
    const [pending] = await db.insert(users).values({ name: "P", email: "p@hex.test" }).returning();
    expect((await invite(apiRequest(await sessionCookie("MANAGER"), "POST"), idParams(pending.id))).status).toBe(403);
    expect((await invite(apiRequest(null, "POST"), idParams(pending.id))).status).toBe(403);
    expect((await invite(apiRequest(admin, "POST"), idParams("not-a-uuid"))).status).toBe(400);
    vi.stubEnv("SMTP_URL", "");
    const res = await invite(apiRequest(admin, "POST"), idParams(pending.id));
    expect(res.status).toBe(409);
    expect((await res.json()).error.message).toBe("Mail is not configured");
  });
});
