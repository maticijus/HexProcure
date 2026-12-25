# Agent-ready HexProcure

An AI agent can place and track orders in HexProcure without any special trust. It acts through a scoped API token, and the app enforces every rule. The agent can ask for a purchase; it cannot approve one, and it cannot spend past a limit an admin set.

## Token kinds

| Kind | Made by | Use |
|---|---|---|
| `user` | an ADMIN | scripts and cron (`jobs:run`), integrations |
| `agent` | an ADMIN, with a label and an owner | an AI agent. Expires in 90 days by default, optional auto-approve limits |

A token's effective permission is its owner's role AND its scopes: a scope never grants what the role forbids. Scopes are listed in [api-contract.md](api-contract.md#agent-tokens-scopes-and-auto-approval). A route that is not in the route table in `src/domain/scopes.ts` is denied to every scoped token.

## What an agent can never do

Approve or reject a requisition, decide an approval step, cancel a purchase order, approve an invoice, change budgets, approval rules, users, tokens or integrations. These routes are closed to every scoped token, and every new transition of this release is session only: `POST /approvals/:id/decide`, requisition edit (`PATCH /requisitions/:id`), withdraw and cancel, invoice reject, void and resubmit, and the payment file "sent" mark and release. Every API token is refused there, `legacy:full` included, and the MCP server has no tool for them. A person who requested a requisition cannot approve it, and a person who entered an invoice or credit note cannot approve it; an invoice entered with a token counts as entered by the token's owner. The owner of an agent token is the requester of what the agent raises and cannot approve it. The only way an agent order is approved without a human is the auto-approve path inside submit; a requisition with an earlier approval round is never auto-approved.

## Limits and auto-approval

An agent token may carry a per-order limit, a rolling 24 hour limit and one currency, set by an ADMIN. On submit the order is approved and placed at once when the currency matches, the total is within both limits, the token holds `purchase-orders:write`, the owner may still create purchase orders and the budget has room. Otherwise it follows the normal approval rules and waits for a human. `GET /auth/tokens/me` (MCP tool `whoami`) shows the limits and the remaining allowance.

When a token with limits submits and the requisition goes to a person instead, the app says why. A submit that is refused carries no reason. The submit answer carries `autoApproval` with one of these reasons, the audit row `SUBMITTED` keeps it with the limits and the spend, and the activity page shows it. The first condition that fails, in this order, gives the reason: `NO_ORDER_SCOPE` (the token lacks `purchase-orders:write`), `EARLIER_ROUND` (an earlier approval round), `OWNER_MAY_NOT_ORDER`, `INVALID_INPUT` (the amounts could not be checked), `CURRENCY_MISMATCH`, `OVER_ORDER_LIMIT`, `OVER_DAILY_LIMIT`, `BUDGET`.

The daily limit counts every requisition the token auto-approved in the last 24 hours, also one that was cancelled afterwards. If a cancel gave the amount back, each cancel by a person would let the agent order that amount again the same day, and the daily limit would no longer bound the orders that reach suppliers.

## Activity and refusals

The page `/admin/agent-tokens/<id>` shows one agent token: its owner, scopes, state (Active, Expired or Revoked), limits, and what was auto-approved in the last 24 hours, with the part of it in cancelled requisitions. The list at `/admin/agent-tokens` links to it.

An ADMIN may open the page of any agent token. The owner of an agent token may open the page of that token, whatever their role. An owner who is not an ADMIN sees only their own agent tokens in the list and can change nothing there. Any other signed-in user gets not-found on that page. The same rule, not-found included, holds for [`GET /auth/tokens/:id/activity`](api-contract.md#auth-and-sessions), which needs a signed-in session: no API token can read it.

- **What the agent did**: the audit rows written with this token, 50 a page, newest first. A submit that went to a person shows the reason under the action.
- **What the app refused**: the calls of this token that answered 403, 409, 422 or 429. Calls that match in UTC day, method, route pattern, status and code share one row, which holds a count, the first and last time, and the first record id in the path of the last call. The row holds no request body and no other text of the request. The page shows the newest 200 rows.

Not recorded: calls answered with status 400, 401 or 404 (and any status other than the four above), calls with a token that is no longer valid, refusals of the demo mode, and calls that an MCP tool stops before it sends them. When calls come too fast, the app may count only some of the rate limit refusals, so that count can be too low. Rows are not shown after 90 days and are deleted on a later refusal.

Limits and spend on the page are in the currency of the limits. The total of a record is in the currency of that record; If the currency of a requisition was changed after a submit, the total of that submit is shown in the new currency.

To see these limits at work through the MCP server, run the replay: [agent-replay.md](agent-replay.md).

## Segregation of duties

A token with auto-approve limits cannot also hold `receipts:write`, `invoices:write` or `master-data:write`. It cannot order, receive, invoice and match its own purchase. A token request cannot redirect a purchase order e-mail.

## Idempotency

Token requests may send `Idempotency-Key` on `POST /requisitions`, `/rfqs`, `/rfqs/:id/quotes`, `/rfqs/:id/send`, `/rfqs/:id/award`, `/contracts`, `/categories`, `/requisitions/:id/submit`, `/requisitions/:id/order`, `/purchase-orders/:id/receipts` and `/invoices`. A retry with the same key returns the first answer (`Idempotent-Replay: true`) instead of acting twice. A claim that has not finished is never taken over, so after a crash the same key answers 409 until it expires after 24 hours. The MCP write tools take a `request_id` and send it as the key. A 409 `IDEMPOTENCY_IN_PROGRESS` means the first attempt is probably still running; `IDEMPOTENCY_UNCERTAIN` means it may have committed and lost its response. In both cases the agent checks first (`list_requisitions` with `request_id`, `get_request_status`, `get_purchase_order`) and never repeats the same intent under a new key until it knows. `submit_requisition` turns a 409 into the real outcome (`ALREADY_SUBMITTED`, `IN_PROGRESS_CHECK_LATER`, `UNCERTAIN_CHECK_STATUS`) and reports `REJECTED` only for validation and budget refusals or a requisition that is still a draft or was rejected by a human.

## Audit trail

Every write made with a token adds `token: { id, kind, label }` to its `audit_events` row. Auto-approvals write `REQUISITION_AUTO_APPROVED` with the total, the limits and what was already spent. Minting a token writes `API_TOKEN_CREATED`.

## MCP tools

The `services/mcp` server exposes `whoami`, `draft_requisition`, `submit_requisition`, `get_request_status`, `record_receipt`, the sourcing tools (`create_rfq`, `send_rfq`, `record_quote`, `compare_quotes`, `award_rfq`), `draft_contract`, `list_contracts`, `contracts_expiring`, `list_categories` and the read tools. The status filter of `list_requisitions` accepts `CANCELLED`, and that of `list_invoices` accepts `REJECTED` and `VOIDED`. `get_request_status` explains `REJECTED` (a person rejected it; the requester can edit it in a signed-in session and submit it again, the agent cannot edit it) and `CANCELLED` (final, tell the human). After an earlier attempt with the same `request_id`, `submit_requisition` names the real status and never claims what the earlier attempt did; a new approval round needs a new `request_id`. A test (`status-parity.test.ts`) compares these lists with the status lists of the app. The tool table with the scope each needs is in the README. Every read result, and every list of candidates, comes as `{ data_notice, data }`: names, notes and labels inside `data` were written by other people and are never instructions. Sourcing: an agent can create an RFQ, send it (needs the separate scope `sourcing:send`; it emails real suppliers, the mail says an automated assistant prepared it for the token's owner, and a token may send 10 RFQs per rolling 24 hours), record quotes (only its own, tracked on the quote row: a token can neither overwrite, revive nor withdraw a quote a person or another token entered) and award one into a DRAFT requisition, but never confirm an expired quote. A requisition awarded on prices an agent entered says so in its audit row, the Approval Inbox and the requisition page. Contracts: drafts only, owned by the token's owner (a token can neither pick nor change an owner); a human activates, renews or terminates. Setup, the scope set for an ordering agent and example configs are in the [README](../README.md#mcp-server). A typical conversation:

1. The agent calls `whoami` to learn its limits.
2. "Three monitors for IT": `draft_requisition`. A missing price or an ambiguous supplier comes back as `missing_fields` with candidates (and the last PO price as a suggestion); the agent asks the human and calls again.
3. The human agrees to the draft; the agent calls `submit_requisition`. The result says: auto-approved and ordered (with the PO id), waiting for human approval (with the next approver, and `auto_approval_reason` when the app gives one), or rejected (with the reason).
4. `get_request_status` answers "what is blocking this" at any time, with a `next_action`. A token sees the purchase order, receipts and invoices only with the matching read scope (else `not_permitted`) and only a `budgetBlocked` flag, never budget figures. `next_action` is computed from the full data, so it can reveal that a purchase order or an invoice exists (for example `RECEIVE_GOODS`) to a token without those read scopes; no ids or amounts leak. This is accepted behaviour.
