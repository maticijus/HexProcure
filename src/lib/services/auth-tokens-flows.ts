import { and, eq, gt, isNull, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { sessions, users } from "@/lib/db/schema";
import { authTokens } from "@/lib/db/schema/auth-tokens";
import { hashPassword } from "@/lib/auth";
import { audit, DomainError } from "./p2p/shared";
import { defaultMailTransport, type MailTransportLike } from "./po-document";
import { hashAuthToken, issueAuthToken, parsePassword, redeemAuthToken } from "./auth-tokens";

const RESET_MAILS_PER_HOUR = 3;
const HOUR_MS = 60 * 60 * 1000;
const MAX_EMAIL = 254;

// Fixed lines: an address, a token or a link must never reach a log, whatever failed.
const LOG_NOT_CONFIGURED = "[auth] password reset requested but mail or APP_BASE_URL is not configured; no token created";
const LOG_MAIL_FAILED = "[auth] auth mail could not be sent";

const invalidLink = () => new DomainError("VALIDATION", "This link is invalid or has expired");

/** The only source of a link's origin. Never built from Host, Origin or X-Forwarded-* headers. */
export function appBaseOrigin(): string | null {
  const raw = process.env.APP_BASE_URL;
  if (!raw) return null;
  try {
    const url = new URL(raw);
    return url.protocol === "https:" || url.protocol === "http:" ? url.origin : null;
  } catch {
    return null;
  }
}

const resolveTransport = (given: MailTransportLike | null | undefined) => (given === undefined ? defaultMailTransport() : given);

/** Runs after the reset response is sent, so every request costs the caller the same. Never throws. */
export async function requestPasswordReset(email: unknown, transport?: MailTransportLike | null): Promise<void> {
  try {
    const send = resolveTransport(transport);
    const origin = appBaseOrigin();
    if (!send || !origin) {
      console.warn(LOG_NOT_CONFIGURED);
      return;
    }
    if (typeof email !== "string" || email.length > MAX_EMAIL) return;
    const issued = await db.transaction(async (tx) => {
      // The row lock makes the count and the insert one step per user, so parallel requests cannot pass the cap.
      const [user] = await tx
        .select({ id: users.id, email: users.email, passwordHash: users.passwordHash, deactivatedAt: users.deactivatedAt })
        .from(users)
        .where(eq(users.email, email.trim().toLowerCase()))
        .for("update");
      if (!user || user.deactivatedAt || !user.passwordHash) return null;
      // Counts used rows too, so voiding an older token never resets the cap.
      const [{ n }] = await tx
        .select({ n: sql<number>`count(*)::int` })
        .from(authTokens)
        .where(
          and(
            eq(authTokens.userId, user.id),
            eq(authTokens.purpose, "PASSWORD_RESET"),
            gt(authTokens.createdAt, new Date(Date.now() - HOUR_MS)),
          ),
        );
      if (n >= RESET_MAILS_PER_HOUR) return null;
      const { token } = await issueAuthToken(tx, user.id, "PASSWORD_RESET");
      return { to: user.email, token };
    });
    if (!issued) return;
    await send({
      to: [issued.to],
      subject: "Reset your HexProcure password",
      text: [
        "Someone asked to reset the password of your HexProcure account.",
        "Open this link within 60 minutes to choose a new password:",
        "",
        `${origin}/reset-password#token=${issued.token}`,
        "",
        "If you did not ask for this, ignore this mail. Your password stays as it is.",
      ].join("\n"),
    });
  } catch {
    console.error(LOG_MAIL_FAILED);
  }
}

/** A driver error carries the query parameters, which include the password hash; keep it out of logs. */
async function settingPassword(work: () => Promise<void>): Promise<void> {
  try {
    await work();
  } catch (error) {
    if (error instanceof DomainError) throw error;
    throw new Error("Password could not be set");
  }
}

export async function confirmPasswordReset(input: { token?: unknown; password?: unknown }): Promise<void> {
  const passwordHash = hashPassword(parsePassword(input.password));
  await settingPassword(() =>
    db.transaction(async (tx) => {
      const userId = await redeemAuthToken(tx, input.token, "PASSWORD_RESET");
      if (!userId) throw invalidLink();
      const [user] = await tx
        .update(users)
        .set({ passwordHash })
        .where(and(eq(users.id, userId), isNull(users.deactivatedAt)))
        .returning({ id: users.id });
      if (!user) throw invalidLink();
      await tx
        .update(sessions)
        .set({ revokedAt: new Date() })
        .where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt)));
      await audit(tx, "user", userId, "PASSWORD_RESET_COMPLETED", userId, {});
    }),
  );
}

export async function sendInvitation(actor: { id: string; role: string }, userId: string, transport?: MailTransportLike | null): Promise<void> {
  if (actor.role !== "ADMIN") throw new DomainError("FORBIDDEN", "Requires ADMIN role");
  const send = resolveTransport(transport);
  const origin = appBaseOrigin();
  if (!send || !origin) throw new DomainError("INVALID_STATE", "Mail is not configured");

  const issued = await db.transaction(async (tx) => {
    const [user] = await tx
      .select({ email: users.email, passwordHash: users.passwordHash, deactivatedAt: users.deactivatedAt })
      .from(users)
      .where(eq(users.id, userId))
      .for("update");
    if (!user) throw new DomainError("NOT_FOUND", "User not found");
    if (user.deactivatedAt) throw new DomainError("INVALID_STATE", "User is deactivated");
    if (user.passwordHash) throw new DomainError("INVALID_STATE", "User already has a password");
    const { token } = await issueAuthToken(tx, userId, "INVITATION", actor.id);
    return { to: user.email, token };
  });
  try {
    await send({
      to: [issued.to],
      subject: "You are invited to HexProcure",
      text: [
        "You have been invited to HexProcure.",
        "Open this link within 7 days to choose your password:",
        "",
        `${origin}/accept-invite#token=${issued.token}`,
      ].join("\n"),
    });
  } catch {
    await db.update(authTokens).set({ usedAt: new Date() }).where(eq(authTokens.tokenHash, hashAuthToken(issued.token)));
    console.error(LOG_MAIL_FAILED);
    throw new DomainError("INVALID_STATE", "Invitation mail could not be sent");
  }
  await audit(db, "user", userId, "USER_INVITED", actor.id, {});
}

export async function acceptInvitation(input: { token?: unknown; password?: unknown }): Promise<void> {
  const passwordHash = hashPassword(parsePassword(input.password));
  await settingPassword(() =>
    db.transaction(async (tx) => {
      const userId = await redeemAuthToken(tx, input.token, "INVITATION");
      if (!userId) throw invalidLink();
      const [user] = await tx
        .update(users)
        .set({ passwordHash })
        .where(and(eq(users.id, userId), isNull(users.passwordHash), isNull(users.deactivatedAt)))
        .returning({ id: users.id });
      if (!user) throw invalidLink();
      await audit(tx, "user", userId, "INVITATION_ACCEPTED", userId, {});
    }),
  );
}
