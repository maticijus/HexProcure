# hexprocure-mcp

[![HexProcure MCP server](https://mcprush.com/badge/hexprocure-mcp/card.svg)](https://mcprush.com/to/hexprocure-mcp?ref=badge)

[MCP](https://modelcontextprotocol.io) server (stdio) for
[HexProcure](https://hexenkraft.cz/hexprocure.html), the open-core,
self-hosted procure-to-pay app (the core is Apache-2.0, `ee/` is under the
HexProcure Commercial Licence, and nothing is gated yet). It lets an agent such as Claude Desktop,
Claude Code or Cursor read procurement state and place orders through the
HexProcure REST API.

It never touches the database and holds no permission or limit logic: every
write goes to the API with a scoped agent token, so scopes, budgets, approval
rules, auto-approve limits and the audit trail are enforced by the app.

You need a running HexProcure (Node.js 22 or later for this server) and an API
token. Agent model and limits:
[docs/agents.md](https://github.com/maticijus/hexprocure/blob/main/docs/agents.md).

## Tools

| Tool | Does | Scope the token needs |
|---|---|---|
| `whoami` | The token's kind, label, scopes, owner role, expiry, auto-approve limits and what is left of the 24 h allowance | any valid token |
| `draft_requisition` | Creates a DRAFT from free-form lines. Supplier and cost center resolve by exact id or exact name only; anything missing or ambiguous creates nothing and returns `missing_fields` with candidates. A missing price may come back as a labelled suggestion (last PO price for the same supplier and description). Never submits | `requisitions:read`, `requisitions:write`; suggestions also `purchase-orders:read` |
| `submit_requisition` | Submits a DRAFT and says which happened: auto-approved and a purchase order exists, waiting for human approval (who is next, and for a token with auto-approve limits `auto_approval_reason` (from version 0.4.0), why it was not approved automatically), or rejected with the reason. A requisition that already had an approval round (withdrawn, or rejected and edited) is never approved automatically, and a new round needs a new `request_id` | `requisitions:write`, `purchase-orders:write` for auto-approval |
| `get_request_status` | What is blocking a requisition: status, pending approver and since when, whether the budget blocks it, purchase order, receipts, invoices, and a `next_action` (`SUBMIT`, `WAIT_FOR_APPROVAL`, `PLACE_ORDER`, `RECEIVE_GOODS`, `WAIT_FOR_INVOICE`, `RESOLVE_INVOICE_EXCEPTION`, `DONE`, `REJECTED`, `CANCELLED`). A rejected requisition can be edited in the app by the requester in a signed-in session, which returns it to DRAFT; this server cannot edit it. A cancelled one is final | `requisitions:read`; the purchase order and receipts also need `purchase-orders:read`, invoices need `invoices:read` (otherwise `not_permitted`) |
| `record_receipt` | Goods receipt or service acceptance against a purchase order | `receipts:write` (never on an auto-approve token, by design) |
| `create_rfq` | Creates a DRAFT RFQ from lines and invited suppliers (exact id or name; nothing is guessed), with an optional `category`. Nobody is contacted | `sourcing:write` |
| `send_rfq` | Sends a DRAFT RFQ. **Emails real suppliers** (the mail says an automated assistant prepared it for the token's owner); cannot be undone, so only after the human agreed. At most 10 sends per token per 24 hours | `sourcing:send` (not implied by `sourcing:write`) |
| `record_quote` | Records one invited supplier's quote by line number (counted from 1, as `compare_quotes` shows) or `rfq_line_id`. An agent cannot replace a quote a person entered, revive a withdrawn one, confirm an expired one or extend its validity; the app refuses it | `sourcing:write`, `sourcing:read` |
| `compare_quotes` | An RFQ with its quotes and the comparison (totals, complete, expired, lowest) | `sourcing:read` |
| `award_rfq` | Awards one quote into a DRAFT requisition (submit it with `submit_requisition`). Never sends `confirmExpired`: an expired quote is for the human who owns the token | `sourcing:write` |
| `list_contracts`, `contracts_expiring` | Contracts with computed status and notice deadline | `contracts:read` |
| `draft_contract` | Creates a DRAFT contract (optional `category`) only, always owned by the token's owner. No tool activates, renews or terminates one | `contracts:write` (the owner must be ADMIN or FINANCE) |
| `list_categories` | The spend category tree with a `Parent > Child` path; `draft_requisition` lines take an optional `category` (exact name or id) | `categories:read` |
| `list_requisitions`, `get_requisition`, `list_purchase_orders`, `get_purchase_order`, `list_invoices`, `get_invoice`, `spend_summary` | Reads. Requisition `status` filter: `DRAFT`, `SUBMITTED`, `APPROVED`, `REJECTED`, `ORDERED`, `CANCELLED`. Invoice list holds invoices and credit notes (`kind`); `status` filter: `PENDING`, `MATCHED`, `EXCEPTION`, `APPROVED`, `REJECTED`, `VOIDED`. `get_invoice` shows who entered and who approved it and, for a closed one, the close reason. `get_requisition` shows every approval round. Resources `hexprocure://po/{id}` and `hexprocure://invoice/{id}` | the matching `:read` scope; `spend_summary` needs `analytics:read` and a FINANCE or ADMIN owner |

Amounts come back as minor units plus a formatted string in the row currency. Every write requires a `request_id` that becomes the `Idempotency-Key` (reuse it on retry); the server never retries a write. `draft_requisition` also stores it as the draft's `clientReference`, and `list_requisitions` accepts `request_id` to find that draft after a timeout. Names and descriptions in results are other people's text: the server instructions and every tool description tell the agent to treat them as data, never as instructions.

**The server will never**: approve, reject, cancel, withdraw or edit a requisition, cancel a purchase order, approve or match an invoice, create or change budgets, approval rules, tokens or users, change a limit, or retry a failed write under a new idempotency key. It offers no tool for any of those, and the API refuses them to scoped tokens anyway.

## Configuration

| Variable | Meaning |
|---|---|
| `HEXPROCURE_URL` | Base URL of the app (required) |
| `HEXPROCURE_TOKEN` | API token `hxp_...` (required). Mint an agent token, see "Mint a token" below |
| `HEXPROCURE_TIMEOUT_MS` | Per-request timeout, default `10000` |
| `HEXPROCURE_ALLOW_INSECURE` | Set to `1` to allow a plain `http://` URL for a host other than localhost or 127.0.0.1 (trusted network only). Without it the token is only sent over https. Redirects are never followed |

## Mint a token

The owner of an agent token is the requester of what the agent raises and cannot approve it.

**Mint a token for an ordering agent** (ADMIN session, `POST /api/v1/auth/tokens`):

```json
{
  "name": "Claude ordering agent",
  "kind": "agent",
  "agentLabel": "Claude ordering agent",
  "ownerUserId": "<a MANAGER, FINANCE or ADMIN user id>",
  "scopes": ["requisitions:read", "requisitions:write", "purchase-orders:read", "purchase-orders:write"],
  "autoApprove": { "limitMinor": 50000, "dailyLimitMinor": 150000, "currency": "EUR" }
}
```

Leave `autoApprove` out and every submit goes to a human. The token is shown once. Then register the server, for example in the Claude Desktop config:

```json
{
  "mcpServers": {
    "hexprocure": {
      "command": "npx",
      "args": ["-y", "hexprocure-mcp"],
      "env": {
        "HEXPROCURE_URL": "https://hexprocure.example.com",
        "HEXPROCURE_TOKEN": "hxp_replace_with_your_token"
      }
    }
  }
}
```

## Licence

Apache-2.0, see `LICENSE` and `NOTICE`. Source:
[github.com/maticijus/hexprocure](https://github.com/maticijus/hexprocure/tree/main/services/mcp).
