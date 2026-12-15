const DEFAULT_ZONE = "UTC";

/** The zone that decides what "today" means for contracts. Validated, so a typo fails at startup. */
export function appTimeZone(env: Record<string, string | undefined> = process.env): string {
  const zone = env.HEXPROCURE_TIMEZONE?.trim() || DEFAULT_ZONE;
  try {
    new Intl.DateTimeFormat("en-CA", { timeZone: zone });
  } catch {
    throw new Error(`HEXPROCURE_TIMEZONE "${zone}" is not an IANA time zone name such as Europe/Prague`);
  }
  return zone;
}

export function todayIso(now: Date = new Date(), zone: string = appTimeZone()): string {
  // en-CA formats as YYYY-MM-DD
  return new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}
