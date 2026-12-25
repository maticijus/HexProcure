import { NextResponse } from "next/server";
import { getAgentActivity } from "@/lib/services/agent-activity";
import { errorToResponse, getSessionAdmin } from "@/lib/api/helpers";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    await getSessionAdmin(request);
    const { id } = await params;
    return NextResponse.json(await getAgentActivity(id, new URL(request.url).searchParams));
  } catch (error) {
    return errorToResponse(error);
  }
}
