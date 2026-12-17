import { randomUUID } from "node:crypto";
import type { FileStore } from "./file-store";

type SdkCommand = { input: unknown };
export interface S3Sender {
  send(command: SdkCommand): Promise<unknown>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function errorName(e: unknown): string {
  return e instanceof Error ? e.name : "Error";
}

export class S3FileStore implements FileStore {
  private readonly client: S3Sender;
  private readonly bucket: string;
  private readonly prefix: string;

  constructor(opts: { client: S3Sender; bucket: string; prefix?: string }) {
    this.client = opts.client;
    this.bucket = opts.bucket;
    this.prefix = opts.prefix ?? "";
  }

  private objectKey(key: string): string {
    if (!UUID.test(key)) throw new Error("Invalid storage key");
    return this.prefix + key;
  }

  async put(content: Buffer, _filenameHint?: string): Promise<string> {
    void _filenameHint;
    const key = randomUUID();
    const { PutObjectCommand } = await import("@aws-sdk/client-s3");
    try {
      await this.client.send(new PutObjectCommand({ Bucket: this.bucket, Key: this.objectKey(key), Body: content }));
    } catch (e) {
      throw new Error(`S3 put failed: ${errorName(e)}`);
    }
    return key;
  }

  async get(key: string): Promise<Buffer> {
    const objectKey = this.objectKey(key);
    const { GetObjectCommand } = await import("@aws-sdk/client-s3");
    try {
      const out = (await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: objectKey }))) as {
        Body?: { transformToByteArray(): Promise<Uint8Array> };
      };
      if (!out.Body) throw Object.assign(new Error("empty"), { name: "NoSuchKey" });
      return Buffer.from(await out.Body.transformToByteArray());
    } catch (e) {
      if (errorName(e) === "NoSuchKey") throw new Error(`File not found for key: ${key}`);
      throw new Error(`S3 get failed: ${errorName(e)}`);
    }
  }

  async delete(key: string): Promise<void> {
    const objectKey = this.objectKey(key);
    const { DeleteObjectCommand } = await import("@aws-sdk/client-s3");
    try {
      await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: objectKey }));
    } catch (e) {
      if (errorName(e) === "NoSuchKey") return;
      throw new Error(`S3 delete failed: ${errorName(e)}`);
    }
  }
}
