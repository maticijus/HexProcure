# Procurement orchestration: category scan and an SME slice proposal, 2026-12-04

All vendor pages below were read on 2026-12-04 unless a different date is given. "Inferred" marks my reading, not a vendor statement. Third-party pages are labelled as such and are used only where the vendor publishes nothing (pricing, company size). Codebase facts are from the `docs/orchestration-research` worktree at `844b73b`.

## 1. What "orchestration" means in the category

Every vendor below describes the same shape: one front door for any request, routing by rules, steps that call out to other systems (legal, security, finance, IT, supplier onboarding, risk), and AI agents that fill in or clear steps. The distinguishing claim is that the layer sits above systems the customer already owns.

ORO states it directly: it "does not replace ERP, sourcing, or contract management systems" and "acts as an orchestration layer" over SAP, Oracle, Coupa, Ariba, DocuSign and risk systems (orolabs.ai/platform). Its own definition: "Coordinating what happens, when it happens, and who or what needs to act next" (orolabs.ai).

## 2. Vendor comparison

| Vendor | What orchestration is in the product | Customer size | Published price | API, MCP, agents |
|---|---|---|---|---|
| ORO Labs | AskORO AI intake that picks category, channel and suppliers; no-code workflow and agent builders; supplier onboarding, risk orchestration, process mining; 200+ integrations claimed by a third party. Sources: orolabs.ai, orolabs.ai/platform | Pitched at "global enterprises" (orolabs.ai). Third party G2 reviewer mix: 3.5% small, 17.5% mid-market, 78.9% enterprise (g2.com compare page via search, not opened in full) | None. `orolabs.ai/pricing` returned not found. A third-party comparison page (spendflo.com/alternative/oro-labs, a competitor) says no price on G2, Capterra or Vendr | "MCP-enabled AI framework", "Call ORO from anywhere", Claude and Copilot and Slack named; bring your own LLM and agents (orolabs.ai/platform) |
| Zip | Intake-to-Procure, P2P, contract, sourcing, risk, supplier onboarding as separate modules; five "Superagents" announced 2026-06-02 including an Intake Superagent that routes, prefills and extracts quote details (zip.com blog) | Enterprise: OpenAI, T-Mobile, Snowflake named (ziphq.com) | None found. `ziphq.com/pricing` not found | Hosted MCP, OAuth scoped to the user, "50+ native actions" (zip.com/products/mcp). REST API with per-key permissions "down to the resource, action, and user role" (zip.com/integrations). Claude connector lists lookup tools (claude.com/marketplace/connectors/zip). Whether MCP writes: not documented by Zip; a third-party page (thefinancestack.com, 2026-10-21) says the same |
| Tonkean | AI Front Door for plain-language intake, drag-and-drop orchestration, agents that "create purchase orders, conduct supplier analysis, draft contracts"; wraps 250+ apps (tonkean.com) | Enterprise (tonkean.com) | No list price. Custom quote built on Monthly Tracked Users, a platform fee and optional services (tonkean.com/pricing) | Agents and Slack, Teams, email as channels; no MCP statement found on pages read |
| Levelpath | "Ranger" agents run sourcing events, contract Q and A, risk monitoring, invoice matching. "Configurable Autonomy": define where agents act and where they escalate (levelpath.com) | Enterprise (inferred from named integrations: Oracle Fusion, NetSuite, Coupa) | None on the page read; `/pricing` not found | Audit log of every agent action; no MCP or API statement found on the page read |
| Omnea | Unified intake, approvals, renewals, supplier CLM, PO and AP; "agentic operating system"; 200+ integrations (omnea.co) | Mid to large; customers quoted manage "billions in indirect spend" (omnea.co) | None on the page read | "Supplier data in Claude, ChatGPT and Copilot" (omnea.co); no API detail read |
| Opstream | Autonomous vendor-lifecycle workflows: onboarding, renewals, periodic supplier checks, with steps for FP&A, legal, infosec and AI-usage review, writing back to ERP and CLM (opstream.ai) | Pricing form starts at "Under 200" employees (opstream.ai/pricing), so it quotes small firms; the price is not shown | None; form then "personalized pricing" | Not stated on pages read |
| Pivot | Guided intake form, conditional and parallel routing, Auto-Approver (claims about 60% of routine steps cleared), Deduplicator, Benchmarker, Slack, Teams and email intake (pivotapp.ai/platform/intake-orchestration) | Mid-market and up; competitor page says 84.6% of G2 reviewers are mid-market (spendflo.com/alternative/pivot, third party) | None. "Not per seat", basis unpublished | Agents "connect through MCP" on the customer's chosen model, "open API layer" (pivotapp.ai/platform/ai-studio) |

Smaller-company intake and approval tools, all with published prices (read 2026-12-04 from the vendors' own pricing pages):

| Vendor | Orchestration content | Price |
|---|---|---|
| BuyFlow (buyflow.dev/pricing) | Request, approve, forward in Slack; QuickBooks Online or Xero sync; receipt attach. States it does not enforce budgets or run multi-department policies | Free for 10 approved requests a month, then 49 USD a month flat |
| Procurer (procurer.io/pricing) | Request to PO, rules by amount and department, Slack and Teams approvals from the Business tier, RFQs and contracts on the Scale tier, API and webhooks on Scale | 149 USD a month (Team) up to 699 USD a month (Scale), monthly billing, per company |
| ControlHub (controlhub.com/pricing) | Approvals plan with unlimited requesters and custom approval flows | 249 USD a month and up |
| Precoro (precoro.com/pricing) | PR, PO, 3-way match, intake forms, "AI Crews" including an Intake Agent that "turns a quick message into a compliant and complete PR", API on mid tier | From 499 USD a month; 999 USD for the tier with intake forms and agents |
| ProcureDesk (procuredesk.com/pricing) | Requests, POs, receiving, 3-way match for under 100 employees | 830 USD a month billed annually, 10 users |
| Zapro (zapro.ai) | "Prompt to buy" requests, approvals, Slack | 699 USD a month for startups (page excerpt) |

Findings:

1. The enterprise tier does not publish prices and sells through a demo and a services-led rollout. A third-party review aggregator puts ORO implementation at about 5 months (spendflo.com, competitor, 2026-11-12), so treat it as unverified.
2. The agent story converged on two parts: an agent as an intake front door, and MCP as the way outside assistants reach the system. ORO, Zip, Pivot and Omnea each name MCP or Claude on their own pages. Only Zip documents permission scoping (OAuth per user, per-key API permissions).
3. Nobody in the SME price band has an orchestration product. BuyFlow and Procurer sell approvals and POs. The agent features in that band are Precoro's intake agent and Zapro's "prompt to buy".
4. "Orchestration" in these products mostly buys one thing for the customer: not having to build cross-system plumbing. An SME has no cross-system estate, so most of the category does not transfer.

## 3. What a 5 to 200 person company needs

Inferred from the above and from the repo's own scope:

- One place to say "I need X", by chat, email or an agent, with the missing fields asked for. No requester knows supplier ids or cost centers (`docs/ai-roadmap.md`, lane 3).
- A handful of routing rules: amount, category, who owns the budget, new supplier or known supplier, software or hardware or services.
- Reviews that are people, not systems: the founder, an IT person for software, finance for new suppliers. Often the same two people.
- Agents doing the legwork: fill the form, find the last PO for the same item, chase a quote, draft the request, nudge a stuck approver.
- A clear record that the agent acted within limits.

## 4. What the codebase already covers

Read directly:

| Need | Exists |
|---|---|
| Requisition lifecycle, amount-band approval chain, budgets, PO, receipts, 3-way match, audit events | Yes (`src/domain`, `src/lib/services/p2p`) |
| Notifications and outbound events: transactional outbox, email, signed webhook, CSV, QuickBooks | Yes (README, Integrations) |
| Machine API tokens `hxp_...` acting with the role of a user | Yes (`src/lib/services/api-tokens.ts`; no scope field found in that file) |
| Read-only MCP server over the REST API, 7 tools, 2 resources | Yes (`services/mcp`) |
| Recurring orders from templates | Yes (`src/lib/services/recurring.ts`) |
| Requisition drafting from free text | Designed, not built (`docs/ai-roadmap.md` lane 3) |
| Sourcing, contracts, token scopes with auto-approve limits, MCP write tools | Planned per the lead's brief; not in `844b73b` |

Gaps relative to the category: routing is amount-only, there is no category or supplier-state condition (`approval-rules` are bands); no intake object before a requisition; no non-approval steps (review tasks for IT or legal); no agent-visible policy.

## 5. Where "agents take orders" changes the picture

In the enterprise products the intake form is the front door and the AI sits behind it. For HexProcure the agent can be the front door. An employee tells Claude or another assistant "we need three monitors for Brno"; the assistant calls MCP write tools; HexProcure holds the rules. That makes the MCP tool surface the orchestration surface: its tools, their scopes and the auto-approve limit are the policy. Zip describes the same direction (governance "wherever employees work", zip.com blog 2026-06-02) but publishes no write tools, so the open ground is a documented, scoped, auditable write surface that a small company can self-host.

Implication: the orchestration layer is not a workflow builder UI. It is a small rules table plus tool contracts, both visible to an agent.

## 6. Build candidates, ranked

Each is one vertical slice. Entry friction in brackets.

1. **Draft requisition from a request, via MCP (low).** MCP tool `draft_requisition(text or structured lines)` creates a DRAFT, with deterministic lookups of supplier, cost center and last price from past PO lines (the lane 3 design). Never submits. Output carries `missing_fields` so an agent can ask the human. Reuses MCP server, api-tokens, existing requisition service.
2. **Routing rules beyond amount (low to medium).** Extend `approval_rules` conditions with category, new-supplier flag and a third outcome, `auto_approve`, bounded by a per-token and per-rule limit. Reuses `domain/approval.ts`; the change is the matcher and a migration.
3. **Request status and "what is blocking" tool (low).** `get_request_status` returns next approver, age, and the exact rule that matched. Read-only, immediate value for the stuck-approval nudge, and it is what Zip's MCP page sells first (zip.com/products/mcp).
4. **Review tasks as steps (medium).** An approval step kind `review` for named people (IT for software, legal for contracts) with a short checklist and a due date. Same table as approvals plus a `kind` column. Gives the "legal, security, finance, IT" fan-out without integrations.
5. **Agent audit view (medium).** Show per token: calls, drafts made, auto-approvals, with the rule that allowed each. Builds on `audit_events` by recording token id as actor.
6. **Chat intake channel for humans, Slack or email (high).** Pivot and BuyFlow both lead with Slack. It needs OAuth, a bot, identity mapping and an inbound mail parser. Defer until 1 to 3 exist.

## 7. Recommendation

Build slice 1 first, with slice 3 alongside it because the two share the tool contract. Together they prove the claim that an agent can be the intake channel, need no schema change beyond a DRAFT source marker, and can be demonstrated in one sitting. Slice 2 follows once the first requests show which conditions people actually need.

Skip for now: a visual workflow builder (the enterprise products need one because customers have many systems; an SME has a table of rules), supplier risk feeds beyond the VAT check already planned, process mining, a bring-your-own-agent builder, and any Slack bot. Do not copy per-seat or per-MTU pricing models; the SME tools above price per company or per approved request.

## 8. Sources that failed or were not fully read

- `orolabs.ai/pricing`, `ziphq.com/pricing`, `levelpath.com/pricing`: not found.
- `omnea.co/platform/intake-orchestration`: not found. Omnea read from its homepage only.
- Zip help-centre MCP article and `developer.zip.com`: not opened; Zip's tool list claim rests on its product page and the Claude connector page.
- G2 pages were read only as search excerpts, not opened in full.
- Third-party pages (spendflo.com, thefinancestack.com, itechguides.com) are used for price absence and size mix only, and spendflo.com sells a competing product.

## 9. Status after the 2026-12-04 build

Section 4 describes the codebase at `844b73b`, before the same day's work landed. Since then:

- Slice 1 (draft requisition via MCP) and slice 3 (request status) are built as MCP tools `draft_requisition`, `submit_requisition` and `get_request_status`.
- Token scopes and per-token auto-approve limits (per order and per rolling 24 hours) are built. Slice 2 is therefore partly covered: the auto-approve outcome exists per token, while rule conditions by category or new supplier are not built.
- Slice 5 (agent audit view) is built as the admin audit log page, which marks rows that came from an agent token.
- Sourcing, contracts and category management are built, with MCP tools for each.
- Not built: slice 4 (review tasks as steps) and slice 6 (chat intake channel).
