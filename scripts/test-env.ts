import { config } from "dotenv";
config({ path: ".env.test" });

import { beforeEach } from "vitest";
import { clearActorContext } from "../src/lib/services/actor-context";

beforeEach(() => clearActorContext());
