import { isValidIsoDate } from "@/domain/dates";
import { SUPPORTED_CURRENCIES } from "@/lib/format";
import { isUuid } from "@/lib/ids";
import { DomainError } from "@/lib/services/p2p/shared";

/** Hand-rolled body validation shared by the master data routes. Each check
 *  pushes a readable message into `errors` and returns the cleaned value, so a
 *  route reports every problem at once. In partial mode (PATCH) absent keys are
 *  skipped. */
/** Largest value of a Postgres integer column. */
export const MAX_PG_INT = 2_147_483_647;

const CONTROL = /[\u0000-\u0008\u000a-\u001f\u007f]/;

export class BodyReader {
  readonly errors: string[] = [];
  private readonly body: Record<string, unknown>;

  constructor(raw: unknown, private readonly partial = false) {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
      throw new DomainError("VALIDATION", "Body must be a JSON object");
    }
    this.body = raw as Record<string, unknown>;
  }

  private skip(field: string): boolean {
    return this.partial && !(field in this.body);
  }

  string(field: string, max = 200): string | undefined {
    if (this.skip(field)) return undefined;
    const value = this.body[field];
    if (typeof value !== "string" || !value.trim()) {
      this.errors.push(`${field} is required`);
      return undefined;
    }
    if (value.trim().length > max) {
      this.errors.push(`${field} must be at most ${max} characters`);
      return undefined;
    }
    return value.trim();
  }

  /** Text that can reach a mail header: tabs become spaces, any other control character (CR and LF included) is refused. */
  singleLine(field: string, max = 200): string | undefined {
    const value = this.string(field, max);
    if (value === undefined) return undefined;
    const text = value.replace(/\t/g, " ").trim();
    if (CONTROL.test(text)) {
      this.errors.push(`${field} must not contain control characters`);
      return undefined;
    }
    return text;
  }

  email(field: string): string | null | undefined {
    if (this.skip(field)) return undefined;
    const value = this.body[field];
    if (value === undefined || value === null || value === "") return null;
    if (typeof value !== "string" || value.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim())) {
      this.errors.push(`${field} must be a valid email address`);
      return undefined;
    }
    return value.trim().toLowerCase();
  }

  currency(field: string): string | undefined {
    if (this.skip(field)) return undefined;
    const value = this.body[field];
    if (!(SUPPORTED_CURRENCIES as readonly unknown[]).includes(value)) {
      this.errors.push(`${field} must be one of ${SUPPORTED_CURRENCIES.join(", ")}`);
      return undefined;
    }
    return value as string;
  }

  yearMonth(field: string): string | undefined {
    if (this.skip(field)) return undefined;
    const value = this.body[field];
    if (typeof value !== "string" || !/^\d{4}-(0[1-9]|1[0-2])$/.test(value)) {
      this.errors.push(`${field} must look like 2026-01`);
      return undefined;
    }
    return value;
  }

  nonNegativeInt(field: string, max = MAX_PG_INT): number | undefined {
    if (this.skip(field)) return undefined;
    const value = this.body[field];
    if (!Number.isSafeInteger(value) || (value as number) < 0) {
      this.errors.push(`${field} must be a whole number of at least 0`);
      return undefined;
    }
    if ((value as number) > max) {
      this.errors.push(`${field} must be at most ${max}`);
      return undefined;
    }
    return value as number;
  }

  /** null clears the value (an open-ended approval band). */
  optionalNonNegativeInt(field: string, max = MAX_PG_INT): number | null | undefined {
    if (this.skip(field)) return undefined;
    const value = this.body[field];
    if (value === undefined || value === null) return null;
    return this.nonNegativeInt(field, max);
  }

  /** Free text that may be left empty; empty or null clears it. */
  optionalString(field: string, max = 2000): string | null | undefined {
    if (this.skip(field)) return undefined;
    const value = this.body[field];
    if (value === undefined || value === null || value === "") return null;
    if (typeof value !== "string" || value.length > max) {
      this.errors.push(`${field} must be text of at most ${max} characters`);
      return undefined;
    }
    return value.trim() || null;
  }

  boolean(field: string): boolean | undefined {
    if (this.skip(field)) return undefined;
    const value = this.body[field];
    if (typeof value !== "boolean") {
      this.errors.push(`${field} must be true or false`);
      return undefined;
    }
    return value;
  }

  /** A real calendar date as YYYY-MM-DD. */
  isoDate(field: string): string | undefined {
    if (this.skip(field)) return undefined;
    const value = this.body[field];
    if (typeof value !== "string" || !isValidIsoDate(value)) {
      this.errors.push(`${field} must be a date like 2026-01-31`);
      return undefined;
    }
    return value;
  }

  /** null clears the date (an open-ended contract). */
  optionalIsoDate(field: string): string | null | undefined {
    if (this.skip(field)) return undefined;
    const value = this.body[field];
    if (value === undefined || value === null) return null;
    return this.isoDate(field);
  }

  uuid(field: string): string | undefined {
    if (this.skip(field)) return undefined;
    const value = this.body[field];
    if (typeof value !== "string" || !isUuid(value)) {
      this.errors.push(`${field} must be a valid id`);
      return undefined;
    }
    return value;
  }

  /** The array under `field`; each item is validated by the caller. */
  items(field: string, max: number): unknown[] {
    const value = this.body[field];
    if (!Array.isArray(value)) throw new DomainError("VALIDATION", `${field} must be a list`);
    if (value.length > max) throw new DomainError("VALIDATION", `${field} may have at most ${max} entries`);
    return value;
  }

  optionalBool(field: string): boolean | undefined {
    if (this.skip(field)) return undefined;
    const value = this.body[field];
    if (value === undefined || value === null) return undefined;
    if (typeof value !== "boolean") {
      this.errors.push(`${field} must be true or false`);
      return undefined;
    }
    return value;
  }

  /** Optional single-line text; null or an empty string clears it. */
  optionalSingleLine(field: string, max = 200): string | null | undefined {
    if (this.skip(field)) return undefined;
    const value = this.body[field];
    if (value === undefined || value === null || value === "") return null;
    return this.singleLine(field, max);
  }

  /** null clears the reference. */
  optionalUuid(field: string): string | null | undefined {
    if (this.skip(field)) return undefined;
    const value = this.body[field];
    if (value === undefined || value === null) return null;
    return this.uuid(field);
  }

  oneOf<T extends string>(field: string, allowed: readonly T[]): T | undefined {
    if (this.skip(field)) return undefined;
    const value = this.body[field];
    if (!(allowed as readonly unknown[]).includes(value)) {
      this.errors.push(`${field} must be one of ${allowed.join(", ")}`);
      return undefined;
    }
    return value as T;
  }

  /** Throws one VALIDATION error listing every problem found so far. */
  done(): void {
    if (this.errors.length > 0) {
      throw new DomainError("VALIDATION", this.errors.join("; "), { errors: this.errors });
    }
  }
}

/** Drops undefined keys so a PATCH only touches the fields that were sent. */
export function definedOnly<T extends Record<string, unknown>>(values: T): Partial<T> {
  return Object.fromEntries(Object.entries(values).filter(([, v]) => v !== undefined)) as Partial<T>;
}
