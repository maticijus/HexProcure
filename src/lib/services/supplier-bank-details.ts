import { and, eq, isNull, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { supplierBankDetails, suppliers, users } from "@/lib/db/schema";
import { isValidIban, maskIban, normalizeIban } from "@/domain/iban";
import { assertSession, audit, DomainError, type Tx } from "./p2p/shared";

const SESSION_ONLY = "Bank details can only be read or changed in a signed-in session, not with an API token";

type Row = typeof supplierBankDetails.$inferSelect;

export interface BankDetails {
  iban: string;
  status: "UNCONFIRMED" | "CONFIRMED";
  changedByUserId: string;
  changedAt: Date;
  confirmedByUserId: string | null;
  confirmedAt: Date | null;
}

const present = (r: Row): BankDetails => ({
  iban: r.iban,
  status: r.confirmedAt ? "CONFIRMED" : "UNCONFIRMED",
  changedByUserId: r.changedByUserId,
  changedAt: r.changedAt,
  confirmedByUserId: r.confirmedByUserId,
  confirmedAt: r.confirmedAt,
});

/** A driver error can carry the statement parameters, an IBAN among them. Only the Postgres code leaves this module. */
async function withoutParams<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof DomainError) throw error;
    const e = error as { code?: unknown; cause?: { code?: unknown } };
    const code = [e?.cause?.code, e?.code].find((c) => typeof c === "string" && /^[0-9A-Z]{5}$/.test(c));
    throw new Error(`Bank details database error${code ? ` ${code}` : ""}`);
  }
}

async function roleOf(tx: Tx, userId: string) {
  const [u] = await tx.select({ role: users.role }).from(users).where(eq(users.id, userId));
  return u?.role;
}

async function requireFinanceOrAdmin(tx: Tx, userId: string) {
  const role = await roleOf(tx, userId);
  if (role !== "FINANCE" && role !== "ADMIN") throw new DomainError("FORBIDDEN", "Requires FINANCE or ADMIN role");
}

export async function getBankDetails(supplierId: string, actorUserId: string): Promise<BankDetails> {
  assertSession(SESSION_ONLY);
  return db.transaction(async (tx) => {
    await requireFinanceOrAdmin(tx, actorUserId);
    const [row] = await tx.select().from(supplierBankDetails).where(eq(supplierBankDetails.supplierId, supplierId));
    if (!row) throw new DomainError("NOT_FOUND", "No bank details for this supplier");
    return present(row);
  });
}

export async function setBankDetails(supplierId: string, input: { iban: unknown }, actorUserId: string): Promise<BankDetails> {
  assertSession(SESSION_ONLY);
  return withoutParams(() =>
    db.transaction(async (tx) => {
      await requireFinanceOrAdmin(tx, actorUserId);
      if (typeof input?.iban !== "string" || !isValidIban(input.iban)) throw new DomainError("VALIDATION", "IBAN is not valid");
      const iban = normalizeIban(input.iban);
      const [supplier] = await tx.select({ archivedAt: suppliers.archivedAt }).from(suppliers).where(eq(suppliers.id, supplierId)).for("update");
      if (!supplier) throw new DomainError("NOT_FOUND", "Supplier not found");
      if (supplier.archivedAt) throw new DomainError("INVALID_STATE", "Supplier is archived");
      const [current] = await tx.select().from(supplierBankDetails).where(eq(supplierBankDetails.supplierId, supplierId));
      if (current?.iban === iban) return present(current);
      const next = { iban, changedByUserId: actorUserId, changedAt: sql`now()`, confirmedByUserId: null, confirmedAt: null };
      const [saved] = await tx
        .insert(supplierBankDetails)
        .values({ supplierId, ...next })
        .onConflictDoUpdate({ target: supplierBankDetails.supplierId, set: next })
        .returning();
      await audit(tx, "supplier", supplierId, "BANK_DETAILS_CHANGED", actorUserId, {
        oldIban: current ? maskIban(current.iban) : null,
        newIban: maskIban(iban),
      });
      return present(saved);
    }),
  );
}

/** The confirm answer repeats no IBAN: the caller already holds the one it sent. */
export async function confirmBankDetails(supplierId: string, input: { iban: unknown }, actorUserId: string): Promise<Omit<BankDetails, "iban">> {
  assertSession(SESSION_ONLY);
  return withoutParams(() =>
    db.transaction(async (tx) => {
      if ((await roleOf(tx, actorUserId)) !== "ADMIN") throw new DomainError("FORBIDDEN", "Requires ADMIN role");
      if (typeof input?.iban !== "string" || !isValidIban(input.iban)) throw new DomainError("VALIDATION", "IBAN is not valid");
      const [current] = await tx.select().from(supplierBankDetails).where(eq(supplierBankDetails.supplierId, supplierId));
      if (!current) throw new DomainError("NOT_FOUND", "No bank details for this supplier");
      const [supplier] = await tx.select({ archivedAt: suppliers.archivedAt }).from(suppliers).where(eq(suppliers.id, supplierId));
      if (supplier?.archivedAt) throw new DomainError("INVALID_STATE", "Supplier is archived");
      if (current.changedByUserId === actorUserId) {
        throw new DomainError("FORBIDDEN", "Bank details must be confirmed by a second person");
      }
      const iban = normalizeIban(input.iban);
      const [confirmed] = await tx
        .update(supplierBankDetails)
        .set({ confirmedByUserId: actorUserId, confirmedAt: sql`now()` })
        .where(and(eq(supplierBankDetails.supplierId, supplierId), eq(supplierBankDetails.iban, iban), isNull(supplierBankDetails.confirmedAt)))
        .returning();
      if (!confirmed) throw new DomainError("INVALID_STATE", "Bank details changed; reload and check again");
      await audit(tx, "supplier", supplierId, "BANK_DETAILS_CONFIRMED", actorUserId, { iban: maskIban(iban) });
      return {
        status: "CONFIRMED",
        changedByUserId: confirmed.changedByUserId,
        changedAt: confirmed.changedAt,
        confirmedByUserId: confirmed.confirmedByUserId,
        confirmedAt: confirmed.confirmedAt,
      };
    }),
  );
}

/** Status only, never an IBAN: safe for list pages. */
export async function listBankDetailStatus(): Promise<{ supplierId: string; status: BankDetails["status"] }[]> {
  assertSession(SESSION_ONLY);
  const rows = await db.select({ supplierId: supplierBankDetails.supplierId, confirmedAt: supplierBankDetails.confirmedAt }).from(supplierBankDetails);
  return rows.map((r) => ({ supplierId: r.supplierId, status: r.confirmedAt ? "CONFIRMED" : "UNCONFIRMED" }));
}
