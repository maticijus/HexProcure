import { rfqAction } from "@/lib/api/rfq-routes";
import { closeRfq } from "@/lib/services/sourcing";

export const POST = rfqAction(({ id, actor }) => closeRfq(id, actor.id));
