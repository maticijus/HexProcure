export type FileState = "CANCELLED" | "SENT" | "LIVE";

interface FileFacts {
  cancelledAt: Date | null;
  sentAt: Date | null;
}

const MAY_ACT = new Set(["FINANCE", "ADMIN"]);

export function fileState(file: FileFacts): FileState {
  if (file.cancelledAt) return "CANCELLED";
  return file.sentAt ? "SENT" : "LIVE";
}

export const mayCancel = (file: FileFacts, role: string) => MAY_ACT.has(role) && fileState(file) === "LIVE";

export const mayMarkSent = (file: FileFacts, role: string) => MAY_ACT.has(role) && fileState(file) === "LIVE";

export type ReleaseRefusal = "WRONG_ROLE" | "CANCELLED" | "NOT_SENT" | "RELEASED" | "PAID" | "NOT_SCHEDULED";

/** One invoice leaves a file only after the file is marked as sent, while its payment is still SCHEDULED. */
export function mayRelease(
  file: FileFacts,
  item: { releasedAt: Date | null },
  invoice: { paymentStatus: string },
  role: string,
): { ok: true } | { ok: false; reason: ReleaseRefusal } {
  const no = (reason: ReleaseRefusal) => ({ ok: false as const, reason });
  if (!MAY_ACT.has(role)) return no("WRONG_ROLE");
  const state = fileState(file);
  if (state === "CANCELLED") return no("CANCELLED");
  if (state !== "SENT") return no("NOT_SENT");
  if (item.releasedAt) return no("RELEASED");
  if (invoice.paymentStatus === "PAID") return no("PAID");
  if (invoice.paymentStatus !== "SCHEDULED") return no("NOT_SCHEDULED");
  return { ok: true };
}
