import { inflateSync } from "node:zlib";
import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { createRequisitionWithLine, seedOrg } from "@/lib/testing/seed";
import { createPurchaseOrder, decideApproval, submitRequisition } from "./p2p";

/** An approved order. Pass the org of an earlier order to get a second one beside it. */
export async function approvedPoId(existing?: Awaited<ReturnType<typeof seedOrg>>) {
  const org = existing ?? (await seedOrg());
  const req = await createRequisitionWithLine(
    org.requester.id,
    org.supplier.id,
    org.cc.id,
    4,
    44900,
  );
  await submitRequisition(req.id, org.requester.id);
  const approvalRows = (
    await db.execute(sql`SELECT id, approver_role FROM approvals WHERE requisition_id = ${req.id} ORDER BY sequence`)
  ).rows as { id: string; approver_role: string }[];
  for (const a of approvalRows) {
    const decider = a.approver_role === "FINANCE" ? org.finance.id : org.manager.id;
    await decideApproval(a.id, decider, "approve");
  }
  const po = await createPurchaseOrder(req.id, org.manager.id);
  return { org, poId: po.purchaseOrderId, totalMinor: po.totalMinor };
}

/** Text of a one-font PDF, one entry per drawn line, read through its ToUnicode
 *  map. A built-in font has no such map, so it yields no text. A "\r" before
 *  "\nendstream" is the last byte of the data, not part of a line end. */
export function pdfText(pdf: Buffer): string[] {
  const streams = [...pdf.toString("latin1").matchAll(/stream\n([\s\S]*?)\nendstream/g)].flatMap((m) => {
    try {
      return [inflateSync(Buffer.from(m[1], "latin1")).toString("latin1")];
    } catch {
      return [];
    }
  });
  const range = streams.join("").match(/beginbfrange\s*<0000> <[0-9a-f]+> \[([^\]]*)\]/);
  const glyphs = [...(range?.[1].matchAll(/<([0-9a-f ]*)>/g) ?? [])].map((m) =>
    String.fromCharCode(...(m[1].match(/[0-9a-f]{4}/g) ?? []).map((h) => parseInt(h, 16))),
  );
  return streams
    .flatMap((s) => [...s.matchAll(/\[([^\]]*)\] TJ/g)])
    .map((tj) =>
      [...tj[1].matchAll(/<([0-9a-f]+)>/g)]
        .flatMap((m) => m[1].match(/.{4}/g)!)
        .map((id) => glyphs[parseInt(id, 16)] ?? "")
        .join(""),
    );
}
