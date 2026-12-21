# E-invoice test fixtures

The five documents in this folder and the files in `attacks/` were written by hand for this
repository and are under the Apache-2.0 licence of the core. All parties, numbers and addresses
are invented. None of these files copies a sample from a specification or from another project.

The folder `en16931/` holds third party files under their own licence; see its `README.md`.

The files in `attacks/` are hostile inputs that the reader must refuse.

`own-cases/` holds 154 small XML fragments written by hand for this repository, in four folders (`core/` 28, `calc/` 70, `vat/` 24, `codes/` 32), each a failing or a passing case of one rule of `src/domain/en16931/rules/`. They carry the rules for which the official files hold no case, and cases in CII, for which the official files hold few. `base-drafts.json` holds the drafts the mapper gave for the five documents before the tax category and the allowance sums were added; a test checks that the answer differs from it only by added fields. `pdf/` holds the PDF files made by a script; see its own README.
