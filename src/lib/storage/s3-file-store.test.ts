import { afterEach, describe, expect, it, vi } from "vitest";
import { S3FileStore, type S3Sender } from "./s3-file-store";
import { createFileStoreFromEnv } from "./create-file-store";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const BUCKET = "bkt-private-name";

function fakeClient(failWith?: string) {
  const objects = new Map<string, Uint8Array>();
  const calls: { op: string; key?: string }[] = [];
  const client: S3Sender = {
    async send(command) {
      const op = command.constructor.name;
      const input = command.input as { Key?: string; Body?: Uint8Array };
      calls.push({ op, key: input.Key });
      if (failWith) throw Object.assign(new Error(`${BUCKET} at https://s3.internal.example detail`), { name: failWith });
      if (op === "PutObjectCommand") {
        objects.set(input.Key!, input.Body!);
        return {};
      }
      if (op === "GetObjectCommand") {
        const body = objects.get(input.Key!);
        if (!body) throw Object.assign(new Error("gone"), { name: "NoSuchKey" });
        return { Body: { transformToByteArray: async () => body } };
      }
      objects.delete(input.Key!);
      return {};
    },
  };
  return { client, objects, calls };
}

afterEach(() => vi.restoreAllMocks());

describe("S3FileStore", () => {
  it("put stores the buffer under prefix plus a new UUID and returns the UUID", async () => {
    const { client, objects } = fakeClient();
    const store = new S3FileStore({ client, bucket: BUCKET, prefix: "uploads/" });
    const key = await store.put(Buffer.from([1, 2, 3]), "a.pdf");
    expect(key).toMatch(UUID);
    expect([...objects.keys()]).toEqual([`uploads/${key}`]);
    expect(Buffer.from(objects.get(`uploads/${key}`)!)).toEqual(Buffer.from([1, 2, 3]));
  });

  it("get returns the stored bytes", async () => {
    const store = new S3FileStore({ client: fakeClient().client, bucket: BUCKET });
    const key = await store.put(Buffer.from([9, 8, 250]));
    expect(await store.get(key)).toEqual(Buffer.from([9, 8, 250]));
  });

  it("get of a missing object throws File not found", async () => {
    const store = new S3FileStore({ client: fakeClient().client, bucket: BUCKET });
    await expect(store.get("11111111-1111-4111-8111-111111111111")).rejects.toThrow(/^File not found for key: /);
  });

  it("delete of a missing object does not throw", async () => {
    const store = new S3FileStore({ client: fakeClient().client, bucket: BUCKET });
    await expect(store.delete("11111111-1111-4111-8111-111111111111")).resolves.toBeUndefined();
  });

  it("get and delete refuse a key that is not a UUID before any request", async () => {
    const { client, calls } = fakeClient();
    const store = new S3FileStore({ client, bucket: BUCKET });
    await expect(store.get("../etc/passwd")).rejects.toThrow("Invalid storage key");
    await expect(store.delete("a/b")).rejects.toThrow("Invalid storage key");
    expect(calls).toEqual([]);
  });

  it("an SDK error surfaces with the operation and the error name only", async () => {
    const store = new S3FileStore({ client: fakeClient("AccessDenied").client, bucket: BUCKET });
    const key = "11111111-1111-4111-8111-111111111111";
    await expect(store.put(Buffer.from("x"))).rejects.toThrow(new Error("S3 put failed: AccessDenied"));
    await expect(store.get(key)).rejects.toThrow(new Error("S3 get failed: AccessDenied"));
    await expect(store.delete(key)).rejects.toThrow(new Error("S3 delete failed: AccessDenied"));
  });

  it("never logs bucket, endpoint or credentials", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => {}));
    const store = new S3FileStore({ client: fakeClient("AccessDenied").client, bucket: BUCKET });
    await store.put(Buffer.from("x")).catch(() => {});
    await store.get("11111111-1111-4111-8111-111111111111").catch(() => {});
    const logged = JSON.stringify(spies.flatMap((s) => s.mock.calls));
    expect(logged).not.toContain(BUCKET);
    expect(logged).not.toContain("s3.internal.example");
  });
});

describe.skipIf(!process.env.TEST_S3_ENDPOINT)("S3 live", () => {
  it("round trip against an S3-compatible server: put, get, delete, get fails", async () => {
    const bucket = `hpg-test-${Date.now()}`;
    const { S3Client, CreateBucketCommand } = await import("@aws-sdk/client-s3");
    const endpoint = process.env.TEST_S3_ENDPOINT!;
    await new S3Client({
      region: "us-east-1",
      endpoint,
      forcePathStyle: true,
      credentials: { accessKeyId: "test", secretAccessKey: "test" },
    }).send(new CreateBucketCommand({ Bucket: bucket }));
    const store = createFileStoreFromEnv({
      S3_BUCKET: bucket,
      S3_REGION: "us-east-1",
      S3_ENDPOINT: endpoint,
      S3_FORCE_PATH_STYLE: "true",
      S3_ACCESS_KEY_ID: "test",
      S3_SECRET_ACCESS_KEY: "test",
    });
    const key = await store.put(Buffer.from([0, 1, 2, 255]));
    expect(await store.get(key)).toEqual(Buffer.from([0, 1, 2, 255]));
    await store.delete(key);
    await expect(store.get(key)).rejects.toThrow("File not found");
  });
});
