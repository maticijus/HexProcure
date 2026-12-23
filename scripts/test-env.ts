import { config } from "dotenv";
config({ path: ".env.test" });

import { beforeEach } from "vitest";

// A static import is hoisted above config(), so anything that may read the environment is imported here.
const { clearActorContext } = await import("../src/lib/services/actor-context");

beforeEach(() => clearActorContext());
