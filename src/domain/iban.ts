const SHAPE = /^[A-Z]{2}[0-9]{2}[A-Z0-9]{11,30}$/;

export const normalizeIban = (input: string) => input.replace(/\s+/g, "").toUpperCase();

// ponytail: shape and mod 97 only, no per-country length table and no SEPA country list. Upgrade: a length table keyed by country if a typo with valid check digits ever slips through.
export function isValidIban(input: string): boolean {
  const iban = normalizeIban(input);
  if (!SHAPE.test(iban)) return false;
  let rest = 0;
  for (const ch of iban.slice(4) + iban.slice(0, 4)) {
    const digits = ch >= "A" ? String(ch.charCodeAt(0) - 55) : ch;
    for (const d of digits) rest = (rest * 10 + Number(d)) % 97;
  }
  return rest === 1;
}

export const maskIban = (iban: string) => `****${iban.slice(-4)}`;
