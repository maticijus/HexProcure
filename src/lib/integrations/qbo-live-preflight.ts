export const QBO_LIVE_REQUIRED_ENV = [
  "QBO_CLIENT_ID",
  "QBO_CLIENT_SECRET",
  "QBO_LIVE_REALM_ID",
  "QBO_LIVE_REFRESH_TOKEN",
  "INTEGRATION_ENC_KEY",
] as const;

export type QboLivePreflight = {
  run: boolean;
  missing: string[];
  message: string;
};

export function qboLivePreflight(
  env: Record<string, string | undefined>,
): QboLivePreflight {
  const missing = QBO_LIVE_REQUIRED_ENV.filter((name) => !env[name]);
  if (missing.length === 0) return { run: true, missing: [], message: "" };
  return {
    run: false,
    missing: [...missing],
    message: `QBO live smoke SKIPPED: missing env ${missing.join(", ")}`,
  };
}

export function isQboLiveRequired(value: string | undefined): boolean {
  return value === "1" || value?.toLowerCase() === "true";
}

/** The smoke truncates its database, so only hexprocure_test* names (or another given prefix) are allowed. */
export function isTestDatabaseUrl(url: string | undefined, prefix = "hexprocure_test"): boolean {
  if (!url) return false;
  try {
    return new URL(url).pathname.startsWith(`/${prefix}`);
  } catch {
    return false;
  }
}
