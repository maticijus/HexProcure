import { rfqAction } from "@/lib/api/rfq-routes";
import { sendRfq } from "@/lib/services/sourcing";

export const POST = rfqAction(({ id, actor }) => sendRfq(id, actor.id), 200, true);
