# Graphite UI handoff for Claude

This folder publishes the reviewed Graphite UI design and asset package for integration into Esper.

**Preserve Esper's working functionality first.** If a UI proposal conflicts with working functionality, preserve the functionality, adapt the proposal and explain the tradeoff. The refined multi-deformer is excluded.

## Read first

1. [Claude implementation prompt](CLAUDE_PROMPT.txt)
2. [Start here](START_HERE.md)
3. [Preserve functionality](docs/07-preserve-functionality.md)
4. [Integration sequence](docs/04-integration-plan.md)
5. [Acceptance and studio trial](docs/05-acceptance-and-studio-trial.md)

## Assets and references

- [Icon catalog](icons/catalog.html): 165 original glyphs; open locally to browse.
- [Icon renderer and compatibility adapter](icons/integration/): actual TypeScript assets.
- [Theme](theme/): canonical Graphite tokens and compact controls.
- [Contracts](contracts/): 113 command/keyboard mappings, 49 contextual mappings, proposed workspace and palette defaults.
- [UI reference specimen](reference/graphite-reference.html): local HTML reference, not the modeling engine.
- [Validation status](validation/README.md): package checks passed; live application integration is not yet tested.

## Publication baseline

Published on 5 November 2026 from main an earlier commit (after a pull request). The archived package was prepared against icon/UI audit an earlier commit and rechecked at an earlier commit.

Those historical references are provenance, **not instructions to revert or replace current source**. Main has 17 further commits after the package's last check, including newer project serialization, STL export, conversion, selection-outline and grid/worker improvements. Keep those changes. Compare current handlers and source before integrating.

This publication only adds this folder. It does not import the theme, install icons into the running app, change commands, alter model behavior or modify deployment configuration. The package's existing checksums still describe the original package files; this repository README is an added publication note.

Run from this folder with Node 24+:

```sh
node tools/validate-package.mjs
node icons/validation/validate.mjs
```

Implement in small reviewable increments, run the application's relevant regressions, then pause at the agreed studio-trial version. Do not merge known regressions introduced by the UI work.
