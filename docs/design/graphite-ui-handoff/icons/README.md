# Esper Graphite Icons · 1.0

165 original SVG glyphs for the compact graphite-and-ember interface. Includes explicit coverage for 113 registered command / keyboard entries, 49 existing contextual actions, and 28 separately identified concept mappings. Several actions intentionally share one glyph. These counts describe mappings, not unique icons.

Open **catalog.html** locally to browse, search, compare sizes and download individual vectors. Read **Esper-Graphite-Icon-Guide.pdf** for the visual system and **CLAUDE_HANDOFF.md** for integration. No installation or network is required for the catalog.

## Contents

- `svg/24/`: 165 master vectors, 24 × 24 viewBox, 1.5-unit strokes.
- `svg/16/`: 165 optical small variants, 16px output / 24-unit viewBox, 1.875-unit strokes. Secondary construction lines are removed where tagged.
- `sprite-24.svg`, `sprite-16.svg`: matching named `<symbol>` collections.
- `manifest.json`, `command-map.csv`: exact command IDs, labels, glyph names, status and source links.
- `integration/graphite-icons.ts`: typed renderer, explicit maps and safe label escaping.
- `integration/menu-icons.ts`: compatibility replacement for current Esper exports.
- `tokens.css`: graphite colors, compact targets and restrained amber active states.
- `design-data.json`: editable vector source, icon family and design intent.
- `source-audit.json`: pinned application snapshot and source hashes.
- `validation/`: reproducible package checks and results.

The source baseline is `biraz-dev/esper`, an earlier commit (5 November 2026). This is an asset and integration kit. It does not change the repository or implement the concept commands.

## Use

Use 16px inside compact menu rows, 20px in 28px shelf targets, 24px in 32px dock targets, and 24–28px within the existing marking-menu targets. Do not tighten the marking gesture geometry to match the small glyphs. Labels remain in menus, tooltips and accessible button names.

Standalone SVGs inherit `currentColor` only when inserted inline. An SVG loaded through `<img>` will not inherit the host element's color; use the inline renderer or sprite. Do not embed the SVG title when its surrounding button already supplies an accessible name.

The 16px set is intended for final display sizes up to 18px. The runtime chooses it automatically. Both sets use `0 0 24 24`; do not change the viewBox to 16. External SVG sprite loading from `file://` can be browser restricted; the catalog embeds its own glyphs.
