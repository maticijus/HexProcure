import { isDemo } from "@/lib/demo/mode";
import { LocalFileStore, type FileStore } from "./file-store";
import { S3FileStore, type S3Sender } from "./s3-file-store";

type Env = Record<string, string | undefined>;

export interface S3Config {
  bucket: string;
  region: string;
  endpoint?: string;
  forcePathStyle: boolean;
  prefix: string;
  credentials?: { accessKeyId: string; secretAccessKey: string };
}

/** Returns null when S3_BUCKET is unset. Throws naming the variables, never a value. */
export function readS3Config(env: Env): S3Config | null {
  const bucket = env.S3_BUCKET || undefined;
  if (!bucket || isDemo(env)) return null;
  const problems: string[] = [];
  if (!env.S3_REGION) problems.push("S3_REGION is missing");
  const accessKeyId = env.S3_ACCESS_KEY_ID || undefined;
  const secretAccessKey = env.S3_SECRET_ACCESS_KEY || undefined;
  if (accessKeyId && !secretAccessKey) problems.push("S3_SECRET_ACCESS_KEY is missing (S3_ACCESS_KEY_ID is set)");
  if (secretAccessKey && !accessKeyId) problems.push("S3_ACCESS_KEY_ID is missing (S3_SECRET_ACCESS_KEY is set)");
  if (problems.length) throw new Error(`Invalid S3 configuration: ${problems.join("; ")}`);
  return {
    bucket,
    region: env.S3_REGION!,
    endpoint: env.S3_ENDPOINT || undefined,
    forcePathStyle: env.S3_FORCE_PATH_STYLE === "true",
    prefix: env.S3_PREFIX ?? "",
    credentials: accessKeyId && secretAccessKey ? { accessKeyId, secretAccessKey } : undefined,
  };
}

function lazyClient(config: S3Config): S3Sender {
  let client: Promise<S3Sender> | null = null;
  return {
    async send(command) {
      client ??= import("@aws-sdk/client-s3").then(
        ({ S3Client }) =>
          new S3Client({
            region: config.region,
            endpoint: config.endpoint,
            forcePathStyle: config.forcePathStyle,
            credentials: config.credentials,
          }) as unknown as S3Sender,
      );
      return (await client).send(command);
    },
  };
}

export function createFileStoreFromEnv(env: Env = process.env): FileStore {
  const config = readS3Config(env);
  if (!config) return new LocalFileStore(env.DATA_DIR ?? ".data/uploads");
  return new S3FileStore({ client: lazyClient(config), bucket: config.bucket, prefix: config.prefix });
}
