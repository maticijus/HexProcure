import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { pool } from "@/lib/db";
import { sessionCookie } from "@/lib/testing/api";
import { truncateAll } from "@/lib/testing/seed";
import { POST } from "./route";

let cookie: string;
beforeEach(async () => {
  await truncateAll();
  cookie = await sessionCookie("ADMIN");
});
afterAll(async () => {
  await pool.end();
});

const post = (body: BodyInit, contentType: string) =>
  POST(new Request("http://x/api/v1/attachments", { method: "POST", headers: { cookie, "content-type": contentType }, body }));

describe("attachment upload request checks", () => {
  it("a CR LF in a quoted multipart file name answers 400", async () => {
    const body = ['--B', 'Content-Disposition: form-data; name="file"; filename="a\r\nb.txt"', "", "x", "--B--", ""].join("\r\n");
    const res = await post(body, "multipart/form-data; boundary=B");
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatchObject({ code: "VALIDATION", message: "Invalid multipart body" });
  });

  it("an empty entityId answers 400", async () => {
    const form = new FormData();
    form.set("file", new File(["x"], "a.txt", { type: "text/plain" }));
    form.set("entityType", "invoice");
    form.set("entityId", "");
    const res = await POST(new Request("http://x/api/v1/attachments", { method: "POST", headers: { cookie }, body: form }));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatchObject({ code: "VALIDATION", message: "entityId must be a UUID" });
  });
});
