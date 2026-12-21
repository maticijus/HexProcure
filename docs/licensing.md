# Licensing

The repository has two licences: since 2026-12-04 the core is Apache-2.0 (MIT
before), and `ee/` carries its own licence.

| Part | Licence | File |
|---|---|---|
| Everything outside `ee/` and `src/lib/einvoice/__fixtures__/en16931/` | Apache License, Version 2.0 (open source) | [`LICENSE`](../LICENSE), [`NOTICE`](../NOTICE) |
| `ee/` | HexProcure Commercial Licence (source-available, not open source) | [`ee/LICENSE`](../ee/LICENSE) |
| `src/lib/einvoice/__fixtures__/en16931/` | European Union Public Licence (EUPL) version 1.2: unmodified third-party test files | [`LICENSE.txt`](../src/lib/einvoice/__fixtures__/en16931/LICENSE.txt) |
| `services/ocr/` | Our code: Apache-2.0. Depends on PyMuPDF: GNU AGPL 3.0 | see below |

Third-party dependencies keep their own licences. One to know about: the OCR
service (`services/ocr`) installs PyMuPDF, which is licensed under the GNU
AGPL 3.0. Whoever distributes a container image that includes it must meet
the AGPL 3.0 for that image. Because `services/ocr/main.py` imports PyMuPDF,
those terms may extend to it. The main app only calls the OCR service over
HTTP.

## The open-source core: Apache-2.0

You may use, copy, modify and redistribute the core, in source or compiled
form, and build products on it, commercial ones included (sections 2 and 4).

When you redistribute it, section 4 asks you to:

- give recipients a copy of the licence (4(a));
- mark the files you modified with a prominent notice that you changed them (4(b));
- keep the copyright, patent, trademark and attribution notices in the source
  form (4(c));
- carry the attribution notices from `NOTICE` in a NOTICE file, in the source
  or documentation, or in a display your product generates where such
  third-party notices normally appear (4(d)). You may add your own notices
  next to ours.

The licence does not require a credit in your user interface.

Each contributor also grants a patent licence for the patent claims their own
contribution necessarily infringes, alone or combined with the work. Anyone who
sues claiming the work infringes a patent loses the patent licences granted to
them for it (section 3).

The licence grants no right to use the HexProcure name or logo beyond
describing where the code comes from and reproducing the `NOTICE` file
(section 6). "Built on HexProcure" is fine. Naming your product HexProcure,
or suggesting we endorse it, is not covered by the licence.

## Credit request

Beyond the licence, we ask (we do not require) that a product built on
HexProcure says so in its README or about page, for example:

> Built on [HexProcure](https://github.com/maticijus/hexprocure).

## `ee/`: commercial

Code in `ee/` is not covered by the Apache licence. You can read, modify and
contribute to it; production use of a paid feature needs a licence key. Terms: `ee/LICENSE`,
overview: `ee/README.md`. A fork of the core may leave `ee/` out.

## Earlier versions stay MIT

Up to the commit that switched the licence, the core was published under the
MIT licence, including the `v0.1.0` tag. The MIT licence has no termination
clause, and this switch does not withdraw it: a copy of those versions stays
available under MIT. The switch applies to versions published from the
switch onward.

## Contributing

A contribution to the core is licensed under Apache-2.0 on the same terms,
with no additional terms (section 5). We ask for no CLA. Every commit carries
a Developer Certificate of Origin sign-off (`git commit -s`), which records
that you have the right to submit it; see [`CONTRIBUTING.md`](../CONTRIBUTING.md).
Without a CLA, contributors keep their copyright and license contributions to
us under Apache-2.0 like everyone else. We may ship them in commercial
products on those terms, but changing the core's licence again needs each
contributor's consent.
Contributions to `ee/` follow `ee/LICENSE`.

## Package metadata

The root `package.json` declares `(Apache-2.0 AND LicenseRef-HexProcure-Commercial)`
because the package contains `ee/`. `services/mcp/package.json` declares
`Apache-2.0`.
