import { getPaymentFile, getPaymentFileContent } from "@/lib/services/payment-files";
import { assertUuid } from "@/lib/services/reads";
import { errorToResponse, getActor } from "@/lib/api/helpers";

/** The stored bytes, FINANCE or ADMIN session only. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const actor = await getActor(request);
    const { id } = await params;
    assertUuid(id);
    const bytes = await getPaymentFileContent(id, actor.id);
    const { executionDate } = await getPaymentFile(id, actor.id);
    return new Response(new Uint8Array(bytes), {
      headers: {
        "content-type": "application/xml",
        "content-disposition": `attachment; filename="pain001-${executionDate}-${id.slice(0, 8)}.xml"`,
        "x-content-type-options": "nosniff",
        "cache-control": "no-store",
      },
    });
  } catch (error) {
    return errorToResponse(error);
  }
}
