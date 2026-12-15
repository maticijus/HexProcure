import { CONTRACT_TYPES, type ContractType } from "@/domain/contracts";
import { BodyReader, definedOnly } from "@/lib/api/validate";
import { isUuid } from "@/lib/ids";
import { DomainError } from "@/lib/services/p2p/shared";
import { DEFAULT_LIMIT, MAX_LIMIT } from "./reads";

export interface ContractInput {
  supplierId: string;
  title: string;
  type: ContractType;
  startDate: string;
  endDate: string | null;
  noticePeriodDays: number | null;
  autoRenew: boolean;
  renewalTermMonths: number | null;
  totalValueMinor: number | null;
  currency: string;
  ownerUserId: string;
  costCenterId: string | null;
  notes: string | null;
  categoryId?: string | null;
}

const MAX_MINOR = Number.MAX_SAFE_INTEGER;

export function parseContractInput(body: unknown, partial = false): Partial<ContractInput> {
  const withDefaults =
    !partial && typeof body === "object" && body !== null && !Array.isArray(body)
      ? { autoRenew: false, currency: "EUR", ...body }
      : body;
  const r = new BodyReader(withDefaults, partial);
  const input = definedOnly({
    supplierId: r.uuid("supplierId"),
    title: r.singleLine("title"),
    type: r.oneOf("type", CONTRACT_TYPES),
    startDate: r.isoDate("startDate"),
    endDate: r.optionalIsoDate("endDate"),
    noticePeriodDays: r.optionalNonNegativeInt("noticePeriodDays", 3650),
    autoRenew: r.boolean("autoRenew"),
    renewalTermMonths: r.optionalNonNegativeInt("renewalTermMonths", 120),
    totalValueMinor: r.optionalNonNegativeInt("totalValueMinor", MAX_MINOR),
    currency: r.currency("currency"),
    ownerUserId: r.uuid("ownerUserId"),
    costCenterId: r.optionalUuid("costCenterId"),
    notes: r.optionalString("notes"),
    categoryId: r.optionalUuid("categoryId"),
  });
  r.done();
  return input;
}

export function parseRenewInput(body: unknown): string {
  const r = new BodyReader(body);
  const endDate = r.isoDate("endDate");
  r.done();
  return endDate!;
}

export function parseTerminateInput(body: unknown): string {
  const r = new BodyReader(body);
  const reason = r.string("reason", 1000);
  r.done();
  return reason!;
}

/** Same envelope as the other list routes: limit 1 to MAX_LIMIT (default DEFAULT_LIMIT), offset from 0. */
function pageFrom(params: URLSearchParams, errors: string[]) {
  return {
    limit: queryInt(params, "limit", 1, MAX_LIMIT, errors) ?? DEFAULT_LIMIT,
    offset: queryInt(params, "offset", 0, 1_000_000, errors) ?? 0,
  };
}

const EFFECTIVE_STATUSES = ["DRAFT", "ACTIVE", "EXPIRING", "EXPIRED", "TERMINATED"] as const;

function queryInt(params: URLSearchParams, name: string, min: number, max: number, errors: string[]) {
  const raw = params.get(name);
  if (raw === null) return undefined;
  const value = Number(raw);
  if (!/^\d+$/.test(raw) || value < min || value > max) {
    errors.push(`${name} must be a whole number from ${min} to ${max}`);
    return undefined;
  }
  return value;
}

export function parseContractFilters(params: URLSearchParams) {
  const errors: string[] = [];
  const status = params.get("status") ?? undefined;
  if (status && !(EFFECTIVE_STATUSES as readonly string[]).includes(status)) {
    errors.push(`status must be one of ${EFFECTIVE_STATUSES.join(", ")}`);
  }
  for (const name of ["supplierId", "ownerId", "categoryId"]) {
    const value = params.get(name);
    if (value && !isUuid(value)) errors.push(`${name} must be a valid id`);
  }
  const filters = {
    status: status as (typeof EFFECTIVE_STATUSES)[number] | undefined,
    supplierId: params.get("supplierId") || undefined,
    ownerId: params.get("ownerId") || undefined,
    categoryId: params.get("categoryId") || undefined,
    expiringWithinDays: queryInt(params, "expiringWithinDays", 0, 3650, errors),
    ...pageFrom(params, errors),
  };
  if (errors.length > 0) throw new DomainError("VALIDATION", errors.join("; "), { errors });
  return filters;
}

export function parseExpiring(params: URLSearchParams, fallbackDays: number) {
  const errors: string[] = [];
  const days = queryInt(params, "days", 0, 3650, errors);
  const page = pageFrom(params, errors);
  if (errors.length > 0) throw new DomainError("VALIDATION", errors.join("; "), { errors });
  return { days: days ?? fallbackDays, ...page };
}
