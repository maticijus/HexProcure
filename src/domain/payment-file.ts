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

/** One invoice leaves a file only after the file is marked as sent, while its payment is still SCHEDULED. */
export const mayRelease = (file: FileFacts, item: { releasedAt: Date | null }, invoice: { paymentStatus: string }, role: string) =>
  MAY_ACT.has(role) && fileState(file) === "SENT" && item.releasedAt === null && invoice.paymentStatus === "SCHEDULED";
