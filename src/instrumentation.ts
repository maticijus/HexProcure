import { getAuthSecret } from "@/lib/auth-secret";
import { getRedisUrl } from "@/lib/api/redis-url";
import { appTimeZone } from "@/lib/timezone";
import { readS3Config } from "@/lib/storage/create-file-store";

export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  getAuthSecret();
  readS3Config(process.env);
  if (getRedisUrl() && process.env.TRUST_PROXY !== "true") {
    console.warn(
      "[rate-limit] REDIS_URL is set but TRUST_PROXY is not true: every client shares one rate-limit bucket across all nodes",
    );
  }
  appTimeZone();
  if (process.env.HEXPROCURE_FIRST_ADMIN_EMAIL && process.env.HEXPROCURE_FIRST_ADMIN_PASSWORD) {
    const { startFirstAdmin } = await import("@/lib/services/first-admin");
    // Not awaited: every request waits for register(), so a database fault here would stop the site.
    void startFirstAdmin();
  }

  const intervalMs = Number(process.env.INTEGRATION_DISPATCH_INTERVAL_MS);
  if (!Number.isInteger(intervalMs) || intervalMs <= 0) return;

  const { startDispatchScheduler } = await import("@/lib/integrations/scheduler");
  const { dispatchPendingEvents } = await import("@/lib/integrations/dispatch");
  const { registerConfiguredConnectors } = await import("@/lib/integrations/registry");
  const { alertExpiringContracts } = await import("@/lib/services/contracts");
  startDispatchScheduler({
    intervalMs,
    run: async () => {
      const alerts = await alertExpiringContracts().catch((err) => {
        console.error(`[dispatch-scheduler] contract alerts failed: ${String(err)}`);
        return 0;
      });
      if (alerts > 0) console.log(`[dispatch-scheduler] contract alerts queued=${alerts}`);
      registerConfiguredConnectors();
      const { delivered, failed, skipped } = await dispatchPendingEvents(100);
      if (delivered + failed + skipped > 0) {
        console.log(`[dispatch-scheduler] delivered=${delivered} failed=${failed} skipped=${skipped}`);
      }
    },
  });
}
