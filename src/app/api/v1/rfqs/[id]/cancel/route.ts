import { rfqAction } from "@/lib/api/rfq-routes";
import { cancelRfq } from "@/lib/services/sourcing";

export const POST = rfqAction(({ id, actor }) => cancelRfq(id, actor.id));
