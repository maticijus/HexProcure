import { rfqAction } from "@/lib/api/rfq-routes";
import { DomainError } from "@/lib/services/p2p/shared";
import { awardRfq, parseAwardInput } from "@/lib/services/sourcing";

export const POST = rfqAction(async ({ id, actor, body }) => {
  const { quoteId, costCenterId, confirmExpired } = parseAwardInput(await body());
  if (confirmExpired && actor.token) {
    throw new DomainError("FORBIDDEN", "An agent cannot confirm an expired quote. Ask the person who owns this token to confirm it.");
  }
  return awardRfq(id, quoteId, actor.id, { costCenterId, confirmExpired });
}, 201, true);
