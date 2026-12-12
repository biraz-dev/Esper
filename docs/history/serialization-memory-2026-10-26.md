# Cast Iron Core: serialization memory

Base 8c4f751ea38e8c49532e06708c5168b7b1472546; local branch a working branch Published private v5 remains unchanged. This pass preserves the project format and valid geometry/metadata values. No dependencies, renderer/sampling changes, or permanent runtime instrumentation.

## Browser availability checked once

The installed `/usr/lib/chromium/chrome-sandbox` is mode 4755 but owned by UID 65534. The previous supported sandbox launch aborts because it requires root ownership. The configured Playwright Chromium executable is absent; the repository browser config includes `--no-sandbox` and unsafe SwiftShader flags, which are not used under this task's restrictions. No repeated unchanged launch, installation, permission change or security bypass was attempted. Browser storage, WebGL and iGPU validation remain unavailable here.

## Demonstrated repairs

- `Uint8Array.from(binaryString, mapper)` created excessive temporary allocation while decoding project geometry. Replace it with one exact-sized byte buffer and direct char-code copy. The same `atob` validation and binary-length checks remain. Tests compare exact float bits (including signed zero, subnormals and finite extremes), indices and base64 whitespace behavior.
- Invalid scene metadata/settings on Save were rejected only after serializing potentially large geometry. Existing validation now runs first. Invalid original indices reject before position/normal copies. In a 100k-triangle reproducer these invalid inputs went from 1.8 million component reads and, for metadata/settings, 7.2 MB of base64 input to zero reads/encoding.
- Invalid settings on Open previously decoded 9.6 million base64 characters before rejection in that fixture; now zero. JSON parsing still occurs. Oversized text is tested to reject before JSON parsing or base64 decoding. Other corrupt geometry/metadata is validated before scene replacement; existing combined acceptance tests preserve current valid scene/history.

Independent read-only audit identified the rejection-order cases; its implementation was confined to those sections. Independent final review found no correctness blocker. Valid serialization/cache behavior is preserved; only error precedence can change when multiple fields are invalid.

## Measurements

Reproduce from this checkout:

```
ESPER_MEMORY_BASELINE=1 node scripts/measure-project-memory.mjs
node scripts/measure-project-memory.mjs
```

Baseline loads the exact project module from 8c4f751 and unchanged dependencies. Each fixture/operation uses a fresh child process. Fixtures are nonindexed triangle soups of 3k, 300k and 1.5m vertices, with 72k, 7.2m and 36m raw position/normal bytes respectively. Generated JSON is approximately 96k, 9.6m and 48m characters. Both implementations were run twice, sequentially, without simultaneous test/build load.

| Full decode fixture | Baseline elapsed ms | Candidate elapsed ms | Baseline sampled stage peak RSS MiB | Candidate sampled stage peak RSS MiB |
| --- | --- | --- | --- | --- |
| 3,000 vertices | 9.9–13.0 | 4.0–4.4 | 116.4–119.1 | 117.7–120.0 |
| 300,000 vertices | 724.5–765.3 | 76.2–76.7 | 390.8–397.1 | 208.6–217.8 |
| 1,500,000 vertices | 3,491.7–3,726.1 | 544.4–728.4 | 1,260.9–1,261.9 | 415.4–420.8 |

For the large case, immediate post-decode JS heapUsed was about 847–849 MiB before and 147 MiB after. Raw decoded geometry remains exactly 36,000,000 bytes. The large Save path still took 1.47–1.66 s before versus 1.75–1.77 s after, with sampled stage peak RSS about 484–490 MiB in both. This variation does not support a Save speedup; the valid Save algorithm is unchanged aside from validation order. Do not infer a statistically established regression from two cold runs either. Its base64/JSON intermediates remain a separate possible optimization target.

### What the memory numbers mean

RSS is sampled from the child process every 5 ms during the operation and post-operation GC; brief peaks can be missed. `process.memoryUsage()` records actual before/after/after-GC counters. `resourceUsage().maxRSS` records whole-process high water, including module loading and fixture construction. Those fields are preserved in `serialization-memory-measurements-2026-10-26.json`.

Decode setup first generates the encoded fixture in that same child, then drops input geometry and requests GC. Starting RSS therefore differs: large baseline about 385–403 MiB, candidate about 335–340 MiB. Allocator retention and forced-GC timing mean sampled peak reduction is not an exact allocation-saving calculation. Whole-process candidate high water still includes the expensive fixture encode. No total heap/RSS ceiling is guaranteed by the 128 MiB file limit. These are CPU Node results, not browser/device promises or GPU memory figures.

## Remaining priorities and readiness

The accumulated state-boundary repairs are suitable for review pending final checks below. No publication is performed.

1. Validate actual browser save/open/recovery, quota and multi-tab lifecycle when supported infrastructure is available; mocks do not establish durability.
2. Save still needs packed arrays, base64 strings and final JSON, and checks final file size after serialization. A conservative preflight or streaming design needs explicit valid-format/limit analysis; neither is silently introduced here. Near-limit projects were not benchmarked.
3. The current Open parser validates scene metadata after constructing geometry; no broader schema preflight was added, so some invalid metadata can still cause work before rejection. The current fixture fixes settings rejection only.
4. Interactive SDF latency and real iGPU behavior remain outside this serialization result. Prior scale/cylinder work remains queued.

Final checks: 514 Node tests and 30 Rust tests passed (Node aggregate 143.34 s). Fresh production Wasm/TypeScript/Vite/standalone build, native NanoVDB tests, Rust fmt, Clippy with warnings denied, and diff whitespace checks passed. The project/rejection focused suite passed 26 tests; independent review passed 25 tests before the additional oversized-text guard regression. No browser test was run. The accumulated local state-boundary changes are reviewable, with the browser/device gaps above remaining explicit.
