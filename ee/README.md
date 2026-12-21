# ee/

This directory holds the commercial licence, this README and `features.ts`
(with its test), the single map from feature id to the minimum tier that
unlocks it. The planned paid features are the AI lanes beyond
bring-your-own-key extraction, the Team and Business connector packs, MCP
webhooks for agent workflows, SSO and similar. The MCP server's read and write
tools in `services/mcp` are Apache-2.0 and stay free. Nothing is gated yet.
Everything outside `ee/` is Apache-2.0, except the test files in
`src/lib/einvoice/__fixtures__/en16931/`, which are licensed under the European
Union Public Licence (EUPL) version 1.2, and a release made under it stays
under it; third-party dependencies keep their own licences (see
`docs/licensing.md`).

The code here is source-available under the HexProcure Commercial Licence (see
`LICENSE`), licensor HEXENKRAFT s.r.o., Czech law. You can read it, modify it
and send contributions without a key. Production use of a paid feature needs a
valid licence key; running HexProcure with every paid feature off needs none.
In production the licence check in `src/lib/license.ts` must stay in place.

To get a key, pick a tier from `features.ts` and write to matic@hexenkraft.cz.
A free trial key, valid for up to 30 days, is available once per organisation
on request; under section 4 of the licence a trial needs no order. For a paid
key you receive a quote. The order you confirm names your legal entity, the
tier, the validity period and the fee, and carries this acceptance line, which
Czech law needs in writing for the defects waiver (Section 1916(2) of the Civil
Code) and, between entrepreneurs, for the venue clause (Section 89a of the
Civil Procedure Code):

> We accept the HexProcure Commercial Licence v1.0, including sections 8, 9,
> 10 and 11, and waive rights from defective performance as section
> 9 states, for the licence key issued under this order.

After payment you receive a signed token. Set it as `HEXPROCURE_LICENSE` and
restart. The key is checked offline against the Licensor's public key built
into `src/lib/license.ts`. Without a valid key (none, invalid or expired) the
app runs as Community.
