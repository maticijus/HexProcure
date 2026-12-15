# Pirate English (`en-x-pirate`)

A complete, optional locale. Switch it on with `HEXPROCURE_LOCALE=pirate`. Terms live in [GLOSSARY.md](GLOSSARY.md); read it before you touch a string.

Contribution rules:

1. Translate every key, keep every `{placeholder}` and rich-text slot exactly as in English. Coverage is tested.
2. The instruction comes first, the flavour second: an error message must still say what is wrong and what to do. Keep buttons as short as the English ones.
3. Keep the searchable document nouns (Purchase order, Invoice, Receipt, RFQ, Contract, Budget) in headings and nav, use plain ASCII apostrophes, no em dash, and stay family friendly.

Adding a real language? Copy this folder, rename it, swap the glossary, and register it in `src/lib/i18n/index.ts`.
