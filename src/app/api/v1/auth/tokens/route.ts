import { NextResponse } from "next/server";
import { createApiToken, listApiTokens, type CreateApiTokenInput } from "@/lib/services/api-tokens";
import { isUuid } from "@/lib/ids";
import { errorToResponse, getActor, readJson } from "@/lib/api/helpers";

type TokenBody = Partial<Omit<CreateApiTokenInput, "userId" | "createdBy">> & { ownerUserId?: string };

export async function GET(request: Request) {
  try {
    const actor = await getActor(request);
    if (actor.role !== "ADMIN") {
      return NextResponse.json(
        { error: { code: "FORBIDDEN", message: "Requires ADMIN role" } },
        { status: 403 },
      );
    }
    return NextResponse.json({ tokens: await listApiTokens(actor.id, { includeAgents: true }) });
  } catch (error) {
    return errorToResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const actor = await getActor(request);
    if (actor.role !== "ADMIN") {
      return NextResponse.json(
        { error: { code: "FORBIDDEN", message: "Requires ADMIN role" } },
        { status: 403 },
      );
    }
    const body = await readJson<TokenBody>(request);
    if (!body.name?.trim()) {
      return NextResponse.json(
        { error: { code: "VALIDATION", message: "name is required" } },
        { status: 400 },
      );
    }
    const agent = body.kind === "agent";
    if (body.ownerUserId !== undefined && (!agent || !isUuid(body.ownerUserId))) {
      return NextResponse.json(
        { error: { code: "VALIDATION", message: "ownerUserId is only for agent tokens and must be a user id" } },
        { status: 400 },
      );
    }
    return NextResponse.json(
      await createApiToken({
        name: body.name,
        userId: body.ownerUserId ?? actor.id,
        createdBy: actor.id,
        kind: body.kind,
        agentLabel: body.agentLabel,
        scopes: body.scopes,
        autoApprove: body.autoApprove,
        expiresAt: body.expiresAt,
      }),
      { status: 201 },
    );
  } catch (error) {
    return errorToResponse(error);
  }
}
