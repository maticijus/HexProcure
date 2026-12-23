import { config } from "dotenv";
config({ path: ".env.test" });

import { beforeEach } from "vitest";

// A static import is hoisted above config(), so anything that may read the environment is imported here.
const { clearActorContext } = await import("../src/lib/services/actor-context");

const { isTestDatabaseUrl } = await import("../src/lib/integrations/qbo-live-preflight");
// An exported DATABASE_URL wins over .env.test, and the suite empties whatever database it names.
if (!isTestDatabaseUrl(process.env.DATABASE_URL)) {
  throw new Error("Tests only run against a database named hexprocure_test (or a name that starts with it). Unset the exported DATABASE_URL or set it in .env.test.");
}

beforeEach(() => clearActorContext());
