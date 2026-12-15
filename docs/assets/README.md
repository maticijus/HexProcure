# Brand assets

Banner, social preview, module cards, YouTube thumbnails and avatar for HexProcure.

## AI-made illustrations

The illustrations (`pic-*.jpg`) were made with an AI image model (Grok Imagine) on 2026-12-04. They are stylized cartoons of three invented characters, not photos, and show no real person, product or brand. Prompts are in [PROMPTS.md](PROMPTS.md). The model was asked for pictures only; all text in the composed graphics is real HTML text added afterwards.

## Files

| File | Size | Use |
|---|---|---|
| `banner.jpg` | 1280x640 | README top |
| `social-preview.jpg` | 1280x640 | GitHub repo social preview (upload by hand in Settings) |
| `card-core.jpg`, `card-sourcing.jpg`, `card-contracts.jpg`, `card-categories.jpg`, `card-agents.jpg`, `card-pirate.jpg` | 1200x675 | README Modules block |
| `thumb-*.jpg` (same six names) | 1280x720 | YouTube thumbnails |
| `avatar.png` | 512x512 | Avatar (the hex mark from `logo.svg`) |
| `pic-*.jpg` | 1280x720 | Raw illustrations |

## Re-render

`items.json` holds the copy and picture per file, `src/template.html` the layout and brand colours (`#0E1726` ground, `#4C9BE8` accent, `#EAF0F8` text). The generated `src/*.html` files are the per-image sources.

```
node docs/assets/render.mjs            # all
node docs/assets/render.mjs sourcing   # only files whose name contains "sourcing"
```

Needs only Playwright with Chromium (repo devDependency). Composed graphics are JPEG at quality 90, which keeps every file under 500 KB without an image-shrink tool (a plain Playwright PNG screenshot came out at 500 to 730 KB); the avatar is PNG. The `src/*.html` files are generated, edit `items.json` or `src/template.html` instead.

## YouTube thumbnails: alt text and captions

Same six names, `thumb-<module>.jpg`. Alt text for the upload or any page that embeds them; caption is one line for the video description.

| File | Alt text | Caption |
|---|---|---|
| `thumb-core.jpg` | Title "Requisition to invoice" beside a cartoon of a colleague handing a request slip to a manager who stamps it, with three checked documents on the desk. | The procure-to-pay loop in HexProcure, from requisition to invoice match. |
| `thumb-sourcing.jpg` | Title "Quotes side by side" beside a cartoon of three colleagues at a table with three quotes, one marked with a gold star. | Request quotes, compare them side by side and award one in HexProcure. |
| `thumb-contracts.jpg` | Title "Renewal warnings" beside a cartoon of a filing cabinet with one red-tagged folder and an hourglass. | The HexProcure contract register and its renewal warnings. |
| `thumb-categories.jpg` | Title "Spend by category" beside a cartoon of three colleagues sorting goods into four flagged piles. | Category tree, owners and spend by category in HexProcure. |
| `thumb-agents.jpg` | Title "Agents with spend limits" beside a cartoon of a person holding a limit dial while a helper robot places a parcel on a shelf. | Scoped agent tokens with spend limits, and the HexProcure MCP server. |
| `thumb-pirate.jpg` | Title "Pirate demo" beside a cartoon of the three colleagues as a pirate crew on a ship's deck. | The Pirate English locale, a complete joke locale. Switch it on. |
