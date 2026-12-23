import { isTestDatabaseUrl } from "../integrations/qbo-live-preflight";

/** The Playwright suite empties its database. An exported DATABASE_URL wins over .env.e2e, so the name is checked. */
export function assertE2eDatabase(url: string | undefined): void {
  if (isTestDatabaseUrl(url, "hexprocure_e2e")) return;
  throw new Error("Playwright only runs against a database named hexprocure_e2e (or a name that starts with it). Unset the exported DATABASE_URL or set it in .env.e2e.");
}
