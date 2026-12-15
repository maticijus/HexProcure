import "dotenv/config";
import { assertDemoDatabase } from "../src/lib/demo/guard";

// Fixture password for the demo users. The default is for a local demo only.
const DEFAULT_PASSWORD = "password123";

async function main() {
  const name = assertDemoDatabase(process.env);
  // Imported after the guard so a refused run never opens a connection.
  const { runDemoSeed } = await import("../src/lib/demo/demo-seed");
  const { pool } = await import("../src/lib/db");
  try {
    const { agentToken } = await runDemoSeed({ password: process.env.HEXPROCURE_DEMO_PASSWORD || DEFAULT_PASSWORD });
    console.log(`Demo data loaded into "${name}". Logins: rita, max, fiona, admin @hexprocure.dev`);
    console.log("Agent token for the Procurement agent (shown once, not saved anywhere):");
    console.log(agentToken);
  } finally {
    await pool.end();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
