# Czech (`cs`)

This pack is machine translated. No native speaker has read it.

Choose "Čeština" in the language switch, or set `HEXPROCURE_LOCALE=cs` for the whole instance. The EN 16931 rule sentences and the invoice rule template texts stay English.

With Czech as the instance language, the labels of the purchase order PDF also lose letters (`Označení`, `Středisko`, the footer) until its font is replaced. See `docs/limits.md`.

To correct a string:

1. Find its key in the area file of this folder. The file names are the same as in `src/lib/i18n/en/`.
2. Check the term in [GLOSSARY.md](GLOSSARY.md). Change the glossary first if the term itself is wrong.
3. Keep every `{placeholder}` as in English. Say no more and no less than the English string says.
4. Run `npx vitest run src/lib/i18n`.
