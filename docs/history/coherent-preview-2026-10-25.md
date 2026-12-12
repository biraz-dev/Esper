# Bounded SDF coherence investigation — 2026-10-25

Local branch: a working branch. No publication or preview changes.

## Reproduction and retained change

Deferred worker fixtures reproduced two independent source defects:

1. Moving one member of a joined surface by 0.1 carries its previous local mesh by 0.1 while its neighbor stays put. This remains unresolved in the retained change.
2. Splitting a joined group creates two worker jobs. Previously, completing only the first job published that new piece beside the other old piece. The retained change stages these results until both are valid.

Publication now uses connected components of previous and desired additive ownership. All affected completed pieces publish together; unrelated components remain independent. This does not alter extraction, normals, sampling density, the worker queue, object transforms, or drop-to-floor.

Latency tradeoff: the first completed split piece waits for its last dependent piece. There is no timer or global scene barrier. For example, deferred completions at 10 ms and 100 ms publish both at 100 ms, adding 90 ms to the first piece but no additional meshing work. This is a scheduling consequence, not a measured browser latency. A failed dependent piece retains the prior component until retry, a changed edit, or undo succeeds. Existing last-good geometry is already retained; no new vertex-buffer copies are introduced by this change. Membership bookkeeping deduplicates shared group arrays.

Regressions cover delayed split completion, failure/retry, undo during partial split, stale completion rejection, unrelated progress and deletion. Existing queue/cancellation/disposal tests continue to apply. Independent read-only review found no blocker in the reduced atomic-publication diff.

## Rejected presentation prototype

Preserved separately on a working branch, an earlier commit (not an ancestor of this branch). It rebased cached geometry against live transforms to keep the last completed world surface coherent, while allowing common group transforms immediately.

Independent review reproduced an untouched linked instance drifting from x=5.5 to x=5.400000006 when its source moved +0.1: presentation compensation leaked into the borrowed local shape. Arrays also regenerate when compensation creates a new geometry UUID. A mirrored-transform winding issue was fixed in the prototype, but that did not resolve the instance regression. Singular transforms cannot preserve the previous world surface via inverse compensation.

An exploratory nonindexed compensation run took roughly 36–107 ms median at resolutions 1–3 while other tests were running. These are confounded diagnostics, not reliable benchmark claims, and the live worker uses indexed geometry. No production performance conclusion relies on those timings. The correctness regression alone rejects this prototype. It is excluded completely from this branch.

The next transform-coherence solution needs a deliberate presentation boundary that does not change the modeling geometry borrowed by instances, export, picking or modifiers. Do not patch those consumers individually or describe this smaller pass as a full tearing fix. Deleting/hiding an owner can also remove its old surface immediately; the retained change does not render ghost owners.

## Cylinder source measurements

Run `node scripts/sdf-cylinder-report.mjs` after building. Fixture: analytic cylinder, radius 0.75, height 2, zero bevel/blend; unchanged CPU marching tetrahedra at four densities. Distances are model units; no screen-space or image interpretation is implied.

| Resolution | Triangles | Max vertex field residual | Max triangle-centroid residual | Nonmanifold edges |
| --- | ---: | ---: | ---: | ---: |
| 1 | 78,712 | 0.018723 | 0.017433 | 0 |
| 2 | 156,920 | 0.014512 | 0.012446 | 0 |
| 3 | 313,008 | 0.010962 | 0.008631 | 0 |
| 4 | 508,952 | 0.008382 | 0.006850 | 0 |

Interior cap vertices (radius <0.65, |y|>0.9) are exactly planar in this fixture. Maximum normal angle versus the nearest ideal cap/side is about 44.7–44.8 degrees near the rim; this metric excludes exact cap/side distance ties, where an ideal sharp normal is not unique. It measures the existing blended gradient near a crease, not pixel shading or a uniform normal defect.

Rust samples central-difference gradients using epsilon = minimum grid spacing / 4 and linearly interpolates tetrahedron crossings. A hard cap/side crease can cross a cell between sampled vertices; smoothing its normals cannot reconstruct missing contour geometry. Higher density improves field residual but increases triangles substantially. No density default was changed.

`src/stl.ts` writes normals from final faces, and imported STL computes normals on triangle geometry. Analytic gradient vertex normals do not survive this path. This can reveal faceting previously softened by viewport normals; it cannot explain every artifact in an unnamed external application, nor does it repair silhouette error. Sharp-feature reconstruction is a separate meshing design decision. Blanket root refinement remains rejected from the earlier experiment.

## Validation boundary

No WebGL/browser smoothness claim. The known sandbox launch failure was not repeated or bypassed. This executor did not inspect the screenshots: Library transfers failed and the parent owns pixel interpretation. Source reproductions and cylinder metrics are independent of the images. No new dependencies, architecture rewrite, source geometry changes, pushes, PR changes, preview redeployments or production changes.

Final checks on the retained code:

- `npm test`: 30 Rust and 445 Node tests passed; zero failures/cancellations/skips in Node.
- `npm run build`: passed, including Wasm build, TypeScript check, Vite production build and standalone preview packaging.
- `npm run test:volume:native`: passed. Its box fixture reported 28.6 ms, 742,464 NanoVDB bytes and 4,361,504 budgeted peak bytes (single diagnostic, not a comparative benchmark).
- `cargo fmt --manifest-path rust/Cargo.toml --check`: passed.
- `cargo clippy --manifest-path rust/Cargo.toml -- -D warnings`: passed.
- `git diff --check`: passed.
- Independent reviewer reran all 17 focused async tests: passed, no blocking findings in the final reduced diff.
- Browser/WebGL interaction and actual iGPU smoothness: unrun; existing sandbox restriction remains.

This is a reviewable local partial reliability fix, not a complete resolution of the reported tearing or sharp-edge appearance.
