# PDF fixtures

Every `.pdf` file in this folder and in `attacks/` was made by the script
`src/lib/einvoice/pdf-fixture.test-support.ts`, not by hand and not copied from any
other project. The test `pdf-fixtures.test.ts` rebuilds each file and compares it
byte for byte with the committed one, so a checkout that changes a line ending
(and with it an offset) fails that test. To rebuild after a change of the script:

    PDF_FIXTURES_WRITE=1 npx vitest run src/lib/einvoice/pdf-fixtures

The invoice inside is the repository's own `cii-invoice.xml` (or `cii-credit-note.xml`
for the incremental update). Each file is under 200 kB. A file of 10 MiB plus one
byte is made inside the test and is not committed.
