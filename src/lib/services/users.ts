import { and, asc, eq, isNull } from "drizzle-orm";
import { db } from "@/lib/db";
import { sessions, users } from "@/lib/db/schema";
import { hashPassword } from "@/lib/auth";
import { audit, DomainError, pgError } from "./p2p/shared";

type Role = typeof users.$inferSelect.role;
const ROLES: readonly Role[] = ["REQUESTER", "MANAGER", "FINANCE", "ADMIN"];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_NAME = 120;

/** Never select or return the password hash. */
const PUBLIC = {
  id: users.id,
  name: users.name,
  email: users.email,
  role: users.role,
  deactivatedAt: users.deactivatedAt,
};

export type PublicUser = { id: string; name: string; email: string; role: Role; deactivatedAt: Date | null };
export type UserAdmin = { id: string; role: string };

const bad = (message: string): never => {
  throw new DomainError("VALIDATION", message);
};

function parseName(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) return bad("name is required");
  if (value.trim().length > MAX_NAME) return bad(`name must be at most ${MAX_NAME} characters`);
  return value.trim();
}

function parseRole(value: unknown): Role {
  return ROLES.includes(value as Role) ? (value as Role) : bad(`role must be one of ${ROLES.join(", ")}`);
}

export async function listUsers(): Promise<PublicUser[]> {
  return db.select(PUBLIC).from(users).orderBy(asc(users.name), asc(users.id));
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** Locks every active ADMIN row in id order, so two concurrent changes queue instead of both
 *  seeing the other admin as still active. The caller must still be one of them. */
async function lockActiveAdmins(tx: Tx, actor: UserAdmin): Promise<Set<string>> {
  const rows = await tx
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.role, "ADMIN"), isNull(users.deactivatedAt)))
    .orderBy(asc(users.id))
    .for("update");
  const ids = new Set(rows.map((r) => r.id));
  if (actor.role !== "ADMIN") throw new DomainError("FORBIDDEN", "Requires ADMIN role");
  return ids;
}

function assertActorStillAdmin(admins: Set<string>, actor: UserAdmin) {
  if (!admins.has(actor.id)) throw new DomainError("FORBIDDEN", "Requires an active ADMIN");
}

export async function createUser(
  actor: UserAdmin,
  input: { name?: unknown; email?: unknown; role?: unknown; password?: unknown },
): Promise<PublicUser> {
  if (actor.role !== "ADMIN") throw new DomainError("FORBIDDEN", "Requires ADMIN role");
  const name = parseName(input.name);
  const role = parseRole(input.role);
  if (typeof input.email !== "string" || !EMAIL_RE.test(input.email)) return bad("A valid email is required");
  if (typeof input.password !== "string" || input.password.length < 8) return bad("Password must be at least 8 characters");
  const email = input.email.toLowerCase();
  const passwordHash = hashPassword(input.password);

  try {
    return await db.transaction(async (tx) => {
      assertActorStillAdmin(await lockActiveAdmins(tx, actor), actor);
      const [existing] = await tx.select({ id: users.id }).from(users).where(eq(users.email, email));
      if (existing) throw new DomainError("INVALID_STATE", "Email already registered");
      const [user] = await tx.insert(users).values({ name, email, role, passwordHash }).returning(PUBLIC);
      await audit(tx, "user", user.id, "USER_CREATED", actor.id, { email, role });
      return user;
    });
  } catch (error) {
    if (pgError(error).code === "23505") throw new DomainError("INVALID_STATE", "Email already registered");
    throw error;
  }
}

export interface UserChanges {
  name?: unknown;
  role?: unknown;
  /** false deactivates, true reactivates. */
  active?: unknown;
}

export async function updateUser(actor: UserAdmin, id: string, changes: UserChanges): Promise<PublicUser> {
  if (actor.role !== "ADMIN") throw new DomainError("FORBIDDEN", "Requires ADMIN role");
  const name = changes.name === undefined ? undefined : parseName(changes.name);
  const role = changes.role === undefined ? undefined : parseRole(changes.role);
  if (changes.active !== undefined && typeof changes.active !== "boolean") return bad("active must be true or false");
  const active = changes.active as boolean | undefined;
  if (name === undefined && role === undefined && active === undefined) return bad("Nothing to change: send name, role or active");

  return db.transaction(async (tx) => {
    const admins = await lockActiveAdmins(tx, actor);
    const [target] = await tx.select(PUBLIC).from(users).where(eq(users.id, id)).for("update");
    if (!target) throw new DomainError("NOT_FOUND", "User not found");

    const roleChanges = role !== undefined && role !== target.role;
    const deactivates = active === false && target.deactivatedAt === null;
    const reactivates = active === true && target.deactivatedAt !== null;
    if (active === false && !deactivates) throw new DomainError("INVALID_STATE", "User is already deactivated");
    if (active === true && !reactivates) throw new DomainError("INVALID_STATE", "User is not deactivated");

    if (target.id === actor.id && (roleChanges || deactivates)) {
      throw new DomainError("INVALID_STATE", "You cannot change your own role or deactivate yourself");
    }
    const losesAdmin = admins.has(target.id) && (deactivates || (roleChanges && role !== "ADMIN"));
    if (losesAdmin && admins.size <= 1) {
      throw new DomainError("INVALID_STATE", "Cannot demote or deactivate the last active ADMIN");
    }
    assertActorStillAdmin(admins, actor);

    const set: Partial<typeof users.$inferInsert> = {};
    if (name !== undefined) set.name = name;
    if (roleChanges) set.role = role;
    if (deactivates) set.deactivatedAt = new Date();
    if (reactivates) set.deactivatedAt = null;
    const [updated] = await tx.update(users).set(set).where(eq(users.id, id)).returning(PUBLIC);

    if (roleChanges || deactivates) {
      await tx
        .update(sessions)
        .set({ revokedAt: new Date() })
        .where(and(eq(sessions.userId, target.id), isNull(sessions.revokedAt)));
    }
    if (roleChanges) await audit(tx, "user", target.id, "USER_ROLE_CHANGED", actor.id, { from: target.role, to: role });
    if (deactivates) await audit(tx, "user", target.id, "USER_DEACTIVATED", actor.id, {});
    if (reactivates) await audit(tx, "user", target.id, "USER_REACTIVATED", actor.id, {});
    return updated;
  });
}

export const deactivateUser = (actor: UserAdmin, id: string) => updateUser(actor, id, { active: false });
export const reactivateUser = (actor: UserAdmin, id: string) => updateUser(actor, id, { active: true });
