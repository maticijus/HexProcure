import { rfqAction } from "@/lib/api/rfq-routes";
import { parseQuoteInput, recordQuote } from "@/lib/services/sourcing";

export const POST = rfqAction(async ({ id, actor, body }) => {
  const { supplierId, ...quote } = parseQuoteInput(await body());
  return recordQuote(id, supplierId, quote, actor.id);
}, 201, true);
