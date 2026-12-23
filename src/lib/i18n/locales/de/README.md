# German (`de`)

This pack was machine translated. No native speaker has read it.

Pick "Deutsch" in the language switch, or set `HEXPROCURE_LOCALE=de` for the whole instance. Terms live in [GLOSSARY.md](GLOSSARY.md); read it before you touch a string.

To correct a string:

1. Find its key in `src/lib/i18n/en/`, then edit the same key in the file of the same name here.
2. Keep every `{placeholder}` and keep the decimal point in example amounts and rates, because the input fields accept only that.
3. Run `npx vitest run src/lib/i18n`.

The EN 16931 rule sentences and the rule template texts stay in English.
