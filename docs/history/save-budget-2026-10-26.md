# Cast Iron Core: bounded Save allocation and size checks

Base 066693b9811baf9a99015b3cc7c27b1b5749521a; local branch a working branch No push, merge or deployment. Private v5 and public production remain unchanged. Project format and the existing 134,217,728-character limit are unchanged.

## Retained changes

1. Encode binary data in 8,190-byte chunks (a multiple of three) and concatenate the Base64 chunks. This preserves exact output without interior padding while avoiding the extra whole-payload binary string used previously. It still retains Base64 chunks and final JSON; it is not streaming or a total memory cap.
2. Before geometry reads/copies, calculate a conservative lower bound on final JSON length from unique referenced geometry payloads, including repair originals. Each vertex serializes two Float32 triples, and each index serializes as Uint32 regardless of its source type. Sum `2 × 4 × ceil(vertexCount × 12 / 3) + 4 × ceil(indexCount × 4 / 3)` per unique geometry. Reject only when this payload alone exceeds the unchanged limit. Keep the final JSON-size check for metadata, groups and delimiters. Malformed layouts still reach existing validators. Shared geometry references are not double counted; interleaved padding is excluded.

A read-only audit checked 155 small payload comparisons before implementation. Four new regressions verify strict boundary arithmetic, repair originals, shared references, packed index widths and valid Float64/interleaved/Uint16-source roundtrips. Count-only boundary fixtures use tiny arrays and an explicit sentinel to avoid allocating large test buffers; they are not claimed to be full real projects. Real near-limit fixtures below provide complementary evidence. Independent review found no correctness blocker and passed 30 project/rejection/budget tests.

## Bounded real-file measurements

Reproduce sequentially:

```
ESPER_MEMORY_BASELINE=1 node scripts/measure-project-save-budget.mjs
node scripts/measure-project-save-budget.mjs
```

Each fixture runs in a fresh child process. Baseline uses the exact project module at 066693b. The two independent triangle-soup source geometries contain real Float32 arrays; no sparse/mock counts are used in the benchmark. Source arrays total approximately 100 MB. Runs remained below 1 GB sampled RSS on an executor with about 16 GB available; no memory-exhaustion test was attempted.

| Fixture | Baseline full Save | Candidate full Save | Baseline sampled stage peak RSS | Candidate sampled stage peak RSS |
| --- | --- | --- | --- | --- |
| 2 × 2,090,001 vertices, valid | 12,422 ms initial; 4,801 ms repeat | 4,091–4,308 ms | 933–936 MiB | 816 MiB |
| 2 × 2,100,000 vertices, oversized | 4,431–5,009 ms then rejection | 1.26–1.75 ms rejection | 824–827 MiB | 210–215 MiB |

The valid output is **133,761,271 ASCII characters/bytes**, 456,457 below the existing limit. Baseline repeat and both candidate runs produced identical SHA-256:

`c3ae33a0f15fac622b253ac46ffd2ad5afe8c6385521e29933147ab976a4d93f`

The oversized fixture's payload alone is 134,400,000 Base64 characters, so the preflight safely rejects before encoding. Its remaining RSS includes the already-constructed 100.8 MB source arrays and module/runtime overhead. This dramatic rejection speedup must not be presented as valid-file throughput improvement. The initial 12.4-second baseline run is an unexplained timing outlier and is retained rather than omitted; two cold runs do not establish a stable latency guarantee. The valid-file memory reduction was consistent, while elapsed timing remains environment-sensitive.

### Instrumentation limits

Parent samples child `/proc/<pid>/status` RSS every 5 ms through the operation and post-operation GC; brief peaks can be missed. `process.memoryUsage()` captures before/after/after-GC heap, external and arrayBuffer counters, and `resourceUsage().maxRSS` covers the entire process including fixture construction. GC is explicitly requested between phases. SHA hashing happens after the timed operation; its work can affect sampled RSS. Raw counters are retained in `save-budget-measurements-2026-10-26.json`. These are actual process measurements, distinct from exact typed-array byte counts, not browser/GPU measurements or a worst-case cap.

## Correctness, failure and cancellation

Existing tests cover corrupt Base64, nonfinite data, invalid indices/groups/settings, oversized text rejection before parse/decode, and preservation of valid scene/history through failed project operations. The combined 20-cycle save/open/edit/undo/recovery acceptance remains in the suite. New exact-boundary and full near-limit hash checks protect valid output and the unchanged limit.

Save and geometry decoding remain synchronous. No mid-serialization cancellation is offered or claimed; project-session tests cover busy gating and disposal/stale asynchronous file-read results. A cancellable streaming format/workflow would be a separate design decision and is not introduced here.

## Stop boundary and remaining risks

This pass stops with the two measured repairs. All accumulated state-boundary changes remain locally reviewable.

- Actual browser recovery, multi-tab/quota durability and iGPU/device responsiveness remain unverified. The established sandbox restriction was not retried or bypassed.
- Metadata-heavy projects whose geometry payload fits can still exceed the limit only at final JSON creation. The new conservative gate intentionally does not reject valid files or change the limit.
- Full Save still retains source buffers, packed copies, cached Base64 and JSON. The file-size limit is not a process-memory ceiling. Larger metadata/repair combinations and device-specific peak memory need further evidence before another change.
- No additional renderer, sampling, scale, cylinder, dependency or architecture work is included.

Final validation: 518 Node tests and 30 Rust tests passed (Node aggregate 140.31 s). Fresh production Wasm/TypeScript/Vite/standalone build, native NanoVDB checks, Rust fmt, Clippy with warnings denied, and diff whitespace checks passed. Independent review passed 30 focused tests with no blocker. Browser testing was not rerun. This is a consolidated reviewable local checkpoint, not a deployed version.
