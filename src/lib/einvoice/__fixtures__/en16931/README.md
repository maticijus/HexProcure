# Official EN 16931 test files

Third party test data. No code of the app imports these files; only tests read them.

- Source repository: https://github.com/ConnectingEurope/eInvoicing-EN16931
- Release tag: `validation-1.3.17` (README date 2026-10-09)
- Commit: `d0dea7300c2ad60d50af4a4f31e122fdbf7c0ed3`
- Date of the copy: 2026-12-20
- Licence line of the source: "Licensed under European Union Public Licence (EUPL) version 1.2."
  The unchanged `LICENSE.txt` of the source is in this folder.
- The files in this folder are licensed under the EUPL 1.2, not under the Apache License of
  this repository.

Every file here, except this `README.md`, is an unmodified copy of a file of that release. To
check, compare each file with the file of the same name in a checkout of the tag with `cmp`.

| Folder | Source folder in the release | Files |
|---|---|---|
| `unit-ubl-invoice/` | `test/Invoice-unit-UBL/` | 206 |
| `unit-ubl-creditnote/` | `test/CreditNote-unit-UBL/` | 71 |
| `unit-cii/` | `test/cii/` | 2 |
| `examples-ubl/` | `ubl/examples/` | 18 |
| `examples-cii/` | `cii/examples/` | 15 |
| `documents-ubl/` | `test/testfiles/` | 29 |

That is 341 files, plus `LICENSE.txt` and this `README.md`.

Left out: `ubl/examples/FT G2G_TD01 con Allegato, Bonifico e Split Payment.xml` (about 3.3 MB, an
attachment encoded in base64).

Not copied: the `edifact/` folder, the Schematron, XSLT and schema files, and the code list files.
