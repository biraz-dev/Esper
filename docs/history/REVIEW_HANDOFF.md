# Esper: accepted v9 and development review handoff

**Start here. Initial work is review only.** This private handoff contains accepted v9 source plus documentation. Do not merge, deploy, change repository visibility or access, or silently adopt an experimental branch. No reviewer inherits the earlier conversation; this guide and the linked evidence define the project direction and limits.

## Accepted entrypoint and state

- Accepted runtime: **an earlier commit**.
- Review branch: **a working branch**, rooted directly in that commit. Its added files and README banner are documentation only.
- [Current and future recommendations](../CURRENT_AND_FUTURE.md) and [annotated research index](../RESEARCH_INDEX.md) separate hypotheses from approved scope.
- [Chronological development history](DEVELOPMENT_HISTORY.md) explains the sequence, decisions and rejected approaches.
- Complete branch/checkpoint index and machine-readable index preserve all 44 original local branch tips. Commits already in v9 remain reachable; other lines have separate a working branch branches.
- Diagnostic source archive preserves 89 research/harness source files. These retain executor-specific absolute paths and may modify local artifacts or run costly workloads. Read first; adapt only into isolated checkouts. They are not production code or a test suite to run wholesale.

The published private test Site is version 9 and runs the accepted runtime, not this documentation commit or research candidates. Its owner-only access, browser storage origin and version history were not changed for this handoff. GitHub is source/history distribution; pushing these review branches does not update the Site. Public production, main, the development branch and a pull request remain untouched. No Claude account contact or access grant is performed by this handoff.

## Product direction: Cast Iron Core

“Constantly useful, simple and dependable” is the goal behind the **Singer Sewing Machine / Cast Iron Core** analogy. It is not a request to model a sewing machine.

- Stability and predictable interaction before expansion. Preserve the established interface and valid-input behavior.
- CPU-first, suitable for modest machines and integrated graphics. No assumption of a discrete GPU, heavy new dependency or renderer rewrite.
- Modeling uses objects and deformers, not a brush workflow.
- Protect the user-confirmed camera experience and primitive improvements. Device feedback described camera motion as excellent and v9 primitives as markedly better; Suzanne/imported-mesh blending remained slow. This feedback is useful but is not controlled device benchmarking.
- Keep coherent geometry, exact command readiness, undo, Drop to Floor, instances, modifiers, memory bounds and failure recovery intact.
- One developmental step at a time. No silent quality reduction, sampling-grid change, approximate field replacement or unbounded cache to make benchmarks look better.

## Accepted implementation and evidence

The existing engine already combines Rust/Wasm geometry, TypeScript orchestration and a C++/Wasm CPU NanoVDB path. Analytic shapes and mesh-derived Suzanne do not have identical costs. The latter's extended source-distance queries are the demonstrated hot path. Normals derive from the sampled field; nearest source-triangle identities are not exported.

V9 retained **Rust release `opt-level = 3`**, with LTO already enabled and no unsafe fast-math, plus a one-time analytic worker-fallback notice. The compiler comparison showed useful analytic gains and exact tested output; user feedback corroborated improvement in primitives. This does not establish a Suzanne or universal hardware speedup. See [compiler evidence](a working branch.md) and [fallback notice](a working branch.md).

At accepted v9, recorded validation was **591 Node tests, 30 Rust debug tests, 30 Rust release tests**, production/standalone build and TypeScript, native CPU tests, Rust formatting and Clippy. These are historical passed checks, **not fresh handoff reruns**. Handoff documentation does not alter runtime inputs. CI is not being claimed as passed: the metadata API returned Forbidden during preparation, and no bypass or retry was attempted. Existing Pages workflows trigger on main pushes or manual dispatch; review branches are not deployment targets.

Cloud browser WebGL was disabled. A previous local Chromium sandbox launch also failed; neither limitation was bypassed. Startup-failure UI was checked separately in the cloud, but modeling, blending and iGPU smoothness were not validated there. Unit/numerical tests do not prove hands-on smoothness.

## Current performance decision

Later A/A tests ran **identical v9 binaries** under two labels and found substantial variation. A recent bounded gate completed only 56/96 planned jobs before its 240-second admission deadline; an unchanged-v9 lattice job took 21.73 seconds. Earlier A/A completed 96 jobs but also failed a tail screen. The cause is unresolved; do not assert GC, code layout or host contention without correlated evidence. More medians alone cannot establish a reliable gain.

The archive separates:

- **Rejected query-bound reuse:** promising median results, but unacceptable/unresolved mixed-scene tails. Do not merge it into v9.
- **Seeded nearest search:** diagnostic shadows matched observed distance bits and reduced Suzanne triangle work around 14.76%, but this is not a speedup claim or general proof. Closest-triangle tie identities are **not externally observable** and need not match; that earlier gate was corrected. Signed Float32 outputs, sign/error semantics and derived geometry remain the contract. General finite-precision pruning equivalence remains unresolved.
- **Edge precomputation:** observed scalar/grid/geometry equivalence and a narrow arithmetic argument, but adds 48 bytes/triangle. Timing acceptance failed to complete, cold/near-budget/lifetime tradeoffs are not established, and no runtime patch was retained.
- Older fixed-grid, widened-band, root-refinement and presentation-compensation attempts: rejected, limited or superseded for the reasons linked in the history. They are references, not current product direction.

## Deferred work and explicit exclusions

After the responsiveness step is reviewed, the queued scale-tool work is:

1. Reduce overly sensitive drag behavior on laptop trackpads; cause remains tentative.
2. Object gizmo dragging must not cross zero accidentally or reflect an object. Preserve the starting sign for an already-negative axis, while intentional negative scale remains available through numeric channels/symmetry.
3. **Lattice component editing is different:** exact zero must remain available to flatten selected points through the active pivot in the active coordinate frame. Do not apply a global nonzero object-scale clamp to component coordinates. Test undo and downstream degeneracy separately.

Crisp cylinder edges/hard-surface extraction are deferred until interaction work is completed and reviewed. Normal smoothing is not a substitute for fixing silhouette geometry. Group/numeric-channel behavior already exists; prioritize regression protection over adding UI. **Freeze/Unfreeze transforms and Nudge are out of scope.** Tauri/native Rust/Bevy and Android were explored, not approved as migrations. Naming changes and new shape operators are not part of this handoff.

## Build and focused inspection

Use the repository README and pinned dependency files. Typical setup requires Node/npm, Rust with the Wasm target, a native C++ compiler, and the pinned WASI SDK. `scripts/build-volume.mjs` verifies vendored headers and can fetch its pinned SDK when absent; inspect before permitting downloads. Do not substitute an untrusted compiler or install new dependencies to run research scripts.

```sh
npm ci
npm run build
npm test
cargo test --release --manifest-path rust/Cargo.toml
npm run test:volume:native
cargo fmt --manifest-path rust/Cargo.toml --check
cargo clippy --manifest-path rust/Cargo.toml --all-targets -- -D warnings
```

`npm run build` includes Wasm builds, TypeScript and web/standalone packaging. `npm run test:browser` requires a genuinely supported browser environment. Do not weaken sandbox/security to force it to run. Commands are review instructions, not checks executed during handoff preparation.

Useful entrypoints: `volume/cpu.cpp`, `src/volume.ts`, `src/volume-kernel.ts`, `rust/src/sdf.rs`, `src/sdf-worker-client.ts`, `src/progressive-sdf.ts`, `src/display-snapshots.ts`, and the readiness/export paths in `src/main.ts`. Check linked reports before assuming a candidate is new.

## First reviewer deliverable

1. Verify runtime differences from an earlier commit are absent on this branch; identify source changes only on isolated archive refs.
2. Read the chronological guide and relevant reports before proposing another experiment. Challenge numerical, memory and measurement assumptions.
3. Return prioritized findings with code references, reproduction evidence, severity and what remains untested. Distinguish correctness defects from performance hypotheses and environmental noise.
4. Propose one bounded next step preserving the observable contract. Do not implement a migration, blend approximations or a deferred feature during initial review.
5. Do not merge, deploy or contact others. A review recommendation is not publication authority.

## “Absorb but respect”

Learn from contributors without treating references as permission to copy code. Preserve licenses and attribution; check the exact version and license before any later adoption. Suzanne's CC0 provenance is in asset credits; NanoVDB's pinned release/hashes and Apache license are under vendor/nanovdb. Runtime notices remain in `src/public/licenses`. The vendor README has historical budget wording; use current source/configuration for actual limits.

Research links and licensing cautions are indexed in the development history. No CGAL, Xiamo or other restricted implementation was copied into the new diagnostic work. No private unrelated conversations, user scenes, screenshots, medical/financial information, credentials or hosting source are included. Pattern scanning is not a guarantee that no possible secret exists; investigate any concern without printing sensitive values.
