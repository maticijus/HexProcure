# Roadmap to 1.0

Written 20 December 2026, against `main` after the invoice rule templates were merged.
This page says what 1.0 means, what is planned between the current release and 1.0,
and what is not planned for 1.0. It is a plan, not a promise: order and content can
change, and a change is made here in a commit so the history shows it.

Shipped work is in the [changelog](../CHANGELOG.md). What is not built yet is in the
README under [Known gaps](../README.md#known-gaps), and the exact behaviour of each
feature at its edges is in [limits.md](limits.md). The AI lanes have their own
page, [ai-roadmap.md](ai-roadmap.md).

## What 1.0 means

1.0 is the release where a small company can run its purchasing on HexProcure and
upgrade without surprises. Five conditions, all required:

1. **A stable contract.** The REST API, the MCP tools and the upgrade path are covered
   by a written versioning policy. After 1.0 no field, status or tool is removed or
   renamed without a deprecation period that the policy names.
2. **No dead ends in the loop.** Every document in the procure-to-pay loop can be
   corrected, rejected, resubmitted or reversed through the app, without a database
   edit.
3. **Used in production.** At least three organisations have run a full month-end
   close on it, and the defects they found are fixed. Today no production install is
   known to us.
4. **Safe to depend on.** Two-factor login exists. Upgrades are tested from every
   earlier release that is still supported. A restore from backup is tested, not only
   documented. An independent party has reviewed the security of the app.
5. **Claims that are checked.** Imported e-invoices are validated against EN 16931.
   The invoice rule templates for the EU, the UK and the US have been read by a tax
   professional for each region. The README, the website and the package metadata
   describe the licence the same way: an Apache-2.0 core, with `ee/` under the
   HexProcure Commercial Licence.

## Releases on the way

Each release is cut only when its content is on `main` with green CI. The work first
planned as 0.4.0 and 0.5.0 shipped together as 0.4.0, so the later numbers moved up by one.

### 0.4.0: close the loop, European e-invoices (released 2026-12-21)

- Invoice rule templates for the EU, the UK and the US that an ADMIN applies and then
  edits.
- Reject of an invoice without an order and of a credit note; void of a credit note;
  withdraw, edit, cancel and resubmit of a requisition; the payment file "sent" mark
  and the release of one invoice from a sent file.
- A rejected invoice goes back to the person who entered it, who edits and resubmits
  it; reject for an invoice that has a purchase order; a requester cannot approve
  their own requisition, and the person who entered an invoice or a credit note
  cannot approve it; a paid invoice shows zero open; the MCP server knows every
  status the app has; the README says how the project uses AI coding agents.
- 206 of the 223 EN 16931 business rules of release 1.3.17 run on an imported file and on
  an attached XML or PDF, with the failed rules shown on the invoice; 17 code list rules,
  the syntax binding rules and a schema check are not run (see [einvoice.md](einvoice.md)).
- Reading the XML that is embedded in a PDF invoice.

### 0.5.0: proof (released 2026-12-25)

- An install from one command, run by CI on a fresh runner.
- Czech and German language packs beside English, machine translated.
- A release workflow for a signed container image and a software bill of materials. 0.5.0 is the first release with a signed image.
- An automated check of 44 page loads on 2026-12-23, published with the rules that passed; none is open in that scan (1280 px wide) ([accessibility-check.md](accessibility-check.md)). It is one scan, not a review by a person.
- A demo profile with a one-command reset.

### 0.6.0: agents under limits (released 2026-12-26)

- A page that shows what each agent token did and what the app refused.
- A scripted example that anyone can replay: an agent raises requisitions, the daily
  cap stops it, a person approves.
- E-invoice files are read in a worker thread, one at a time, with a time limit.

### 0.7.0: the rest of the loop

- A public demo instance that resets every night, first planned for 0.6.0. The repository has the demo profile; no public demo runs.
- Returns to a supplier.
- A change to a purchase order after it was issued.
- A credit for a price-only rebate on order goods.
- Two-factor login.

### 0.8.0: freeze

- The versioning and deprecation policy, and the API, MCP and schema contract frozen
  under it.
- Upgrade tests from every supported release, and a tested restore.
- The independent security review, with its findings fixed or listed.
- Release candidates for the first production users.

### 1.0.0

Cut when the five conditions above hold. The date depends on condition 3: the code
work can be planned, a month-end close at three organisations cannot be hurried.

## Not planned for 1.0

These are not rejected; they wait until a user asks for them.

- Approval routing by cost center or to a named person.
- A second payment file format or a currency other than EUR in the payment file.
- Sending a payment file to a bank, bank connections, statement import.
- Single sign-on.
- The AI lanes in [ai-roadmap.md](ai-roadmap.md) that are not built yet.
- Sanctions screening of suppliers, which that page proposes as one of its lanes.

## How to change this page

Open an issue that names the need and who has it. A production user's need moves an
item up. The maintainer changes this page in a pull request, so the reason is on
record.
