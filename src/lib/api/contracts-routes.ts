import { NextResponse } from "next/server";
import { contractView } from "@/domain/contracts";
import { isUuid } from "@/lib/ids";
import {
  activateContract,
  contractAlertDays,
  createContract,
  deleteContract,
  expiringContracts,
  getContract,
  listContracts,
  renewContract,
  terminateContract,
  updateContract,
} from "@/lib/services/contracts";
import {
  parseContractFilters,
  parseContractInput,
  parseExpiring,
  parseRenewInput,
  parseTerminateInput,
  type ContractInput,
} from "@/lib/services/contracts-input";
import { DomainError } from "@/lib/services/p2p/shared";
import { withIdempotency } from "./idempotency";
import { errorToResponse, getActor, readJson } from "./helpers";
import { requireRole } from "./master-data-routes";

type Params = { params: Promise<{ id: string }> };

/** Every authenticated role reads, shaped by `contractView`; ADMIN and FINANCE change. */
const WRITE_ROLES = ["ADMIN", "FINANCE"] as const;

async function contractId({ params }: Params): Promise<string> {
  const { id } = await params;
  if (!isUuid(id)) throw new DomainError("NOT_FOUND", "Contract not found");
  return id;
}

function guarded<A extends unknown[]>(handler: (...args: A) => Promise<Response>) {
  return async (...args: A) => {
    try {
      return await handler(...args);
    } catch (error) {
      return errorToResponse(error);
    }
  };
}

export const collection = {
  GET: guarded(async (request: Request) => {
    const actor = await getActor(request);
    const filters = parseContractFilters(new URL(request.url).searchParams);
    const rows = await listContracts(filters);
    return NextResponse.json({ contracts: rows.map((c) => contractView(actor, c)), limit: filters.limit, offset: filters.offset });
  }),
  POST: guarded(async (request: Request) => {
    const actor = await requireRole(request, WRITE_ROLES);
    return withIdempotency(request, actor, async () => {
      const raw = await readJson<Record<string, unknown>>(request);
      if (actor.token) {
        if (raw.ownerUserId !== undefined && raw.ownerUserId !== actor.id) {
          throw new DomainError("VALIDATION", "A token's contracts are owned by the token's owner; ownerUserId cannot be another user");
        }
        raw.ownerUserId = actor.id;
      }
      const input = parseContractInput(raw) as ContractInput;
      return NextResponse.json(await createContract(input, actor.id), { status: 201 });
    });
  }),
};

export const expiring = {
  GET: guarded(async (request: Request) => {
    const actor = await getActor(request);
    const { days, limit, offset } = parseExpiring(new URL(request.url).searchParams, contractAlertDays());
    const rows = await expiringContracts(days, undefined, { limit, offset });
    return NextResponse.json({ days, contracts: rows.map((c) => contractView(actor, c)), limit, offset });
  }),
};

export const item = {
  GET: guarded(async (request: Request, ctx: Params) => {
    const actor = await getActor(request);
    return NextResponse.json(contractView(actor, await getContract(await contractId(ctx))));
  }),
  PATCH: guarded(async (request: Request, ctx: Params) => {
    const actor = await requireRole(request, WRITE_ROLES);
    const id = await contractId(ctx);
    const raw = await readJson<Record<string, unknown>>(request);
    if (actor.token && raw.ownerUserId !== undefined) throw new DomainError("FORBIDDEN", "A token cannot change a contract's owner; a person must do it");
    const patch = parseContractInput(raw, true);
    return NextResponse.json(await updateContract(id, patch, actor.id));
  }),
  DELETE: guarded(async (request: Request, ctx: Params) => {
    const actor = await requireRole(request, WRITE_ROLES);
    await deleteContract(await contractId(ctx), actor.id);
    return NextResponse.json({ ok: true });
  }),
};

export const activate = {
  POST: guarded(async (request: Request, ctx: Params) => {
    const actor = await requireRole(request, WRITE_ROLES);
    return NextResponse.json(await activateContract(await contractId(ctx), actor.id));
  }),
};

export const renew = {
  POST: guarded(async (request: Request, ctx: Params) => {
    const actor = await requireRole(request, WRITE_ROLES);
    const id = await contractId(ctx);
    return NextResponse.json(await renewContract(id, parseRenewInput(await readJson(request)), actor.id));
  }),
};

export const terminate = {
  POST: guarded(async (request: Request, ctx: Params) => {
    const actor = await requireRole(request, WRITE_ROLES);
    const id = await contractId(ctx);
    return NextResponse.json(await terminateContract(id, parseTerminateInput(await readJson(request)), actor.id));
  }),
};
