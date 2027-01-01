import { cleanSTL } from './geometry-core';

// Generated fields can cross object-local Float32 frames before becoming one
// STL. Weld only output-precision seams; the live meshes remain untouched.
// Disconnected object ranges are cleaned separately so a distant large
// coordinate cannot set the weld tolerance for a microscopic solid near the
// origin; touching ownership fragments share one cleanup and one seam. The
// work runs in Rust (rust/src/stl.rs).
export type STLFaceRange = { start: number; count: number; reach?: number };
export function cleanSDFSTL(input: DataView<ArrayBuffer>, ranges?: readonly STLFaceRange[], memoryLimitMB = 128): DataView<ArrayBuffer> {
  const cleaned = cleanSTL(new Uint8Array(input.buffer, input.byteOffset, input.byteLength), ranges ? [...ranges] : undefined, memoryLimitMB);
  return cleaned ? new DataView(cleaned.buffer as ArrayBuffer) : input;
}
