import { addVolumeAs, convertParts, externalRuns, fieldPart, meshChunk, type ChunkJob, type ConvertRequest, type FieldRequest, type VolumeKernel } from './volume-kernel';
import { buildLayers, type LayerPart, type LayersRequest, type LayersWasm } from './sdf-layers';
import { finishTrianglesWith, setGeometryCore, type FinishOwner, type GeometryCore } from './geometry-core';
import { finishSolid } from './matrix-make';
import { castRays, holdPrepared, overlapsAt, type Doubt, type MatrixWasm } from './matrix-release';

// A helper of the SDF worker: meshes field chunks, combines field samples,
// converts parts of meshes' grids (and decides which of a source's triangles
// bound it from outside), builds primitive groups' cell layers and finishes
// slices of their triangles on its own instance of the Rust module, so a job
// uses several cores. For Matrix (matrix-release.ts) it holds a prepared
// edit's mesh, casts ranges' rays and measures overlaps.
type Request = { type: 'init'; module: WebAssembly.Module }
  | { type: 'mesh'; id: number; jobs: ChunkJob[] }
  | { type: 'field'; id: number; request: Omit<FieldRequest, 'fine'>; subset: Uint32Array; drop?: number[] }
  | { type: 'layers'; id: number; request: LayersRequest; part: LayerPart }
  | { type: 'finish'; id: number; triangles: Float32Array; owners: FinishOwner[] }
  | { type: 'convert'; id: number; request: ConvertRequest; first: number; step: number; parts: number }
  | { type: 'classify'; id: number; positions: Float32Array; first: number; step: number; parts: number }
  | { type: 'matrix-load'; id: number; pass: number; mesh: Float64Array; area: number; doubt: Doubt | null; pulls: Float32Array; params: Float64Array }
  | { type: 'matrix-rays'; id: number; pass: number; points: Float32Array }
  | { type: 'matrix-overlaps'; id: number; pass: number; points: Float32Array; index: Uint32Array; ways: number; most: number }
  | { type: 'matrix-release'; id: number; pass: number }
  | { type: 'matrix-solid'; id: number; corners: Float32Array; tolerance: number };
const scope = self as unknown as { onmessage: (event: MessageEvent<Request>) => void; postMessage(message: unknown, transfer?: Transferable[]): void };
let kernel: VolumeKernel | undefined, module: WebAssembly.Module | undefined;
// The Matrix pass whose mesh this instance holds, with its pulls and parameters.
let matrix: { pass: number; pulls: Float32Array; params: Float64Array } | undefined;
const matrixOf = (pass: number) => {
  if (!matrix || matrix.pass !== pass) throw new Error('This helper does not hold that Matrix pass.');
  return matrix;
};
scope.onmessage = event => {
  const request = event.data;
  if (request.type === 'init') { module = request.module; kernel = new WebAssembly.Instance(module).exports as unknown as VolumeKernel; setGeometryCore(kernel); return; }
  try {
    if (!kernel) throw new Error('The chunk mesher is not initialized.');
    if (request.type === 'mesh') {
      const meshed = request.jobs.map(job => meshChunk(kernel!, job));
      scope.postMessage({ id: request.id, meshed }, meshed.map(triangles => triangles.buffer));
    } else if (request.type === 'layers') {
      // With what the part works out ahead for sharpening (sdf-layers.ts).
      const { triangles, known } = buildLayers(kernel as unknown as LayersWasm, request.request, request.part);
      scope.postMessage({ id: request.id, layers: triangles, known }, known ? [triangles.buffer, known.buffer] : [triangles.buffer]);
    } else if (request.type === 'convert') {
      // Its runs of a mesh's block columns (volume-kernel.ts convertParts).
      const converted = convertParts(kernel, request.request, request.first, request.step, request.parts);
      scope.postMessage({ id: request.id, converted }, [converted.buffer]);
    } else if (request.type === 'classify') {
      // Its runs of a source's triangles (volume-kernel.ts externalRuns).
      const classified = externalRuns(kernel, request.positions, request.first, request.step, request.parts);
      scope.postMessage({ id: request.id, classified }, [classified.buffer]);
    } else if (request.type === 'matrix-load') {
      matrix = undefined;
      holdPrepared(kernel as unknown as MatrixWasm, request);
      matrix = { pass: request.pass, pulls: request.pulls, params: request.params };
      scope.postMessage({ id: request.id });
    } else if (request.type === 'matrix-rays') {
      const held = matrixOf(request.pass), rays = castRays(kernel as unknown as MatrixWasm, request.points, held.pulls, held.params);
      scope.postMessage({ id: request.id, rays }, [rays.codes.buffer, rays.pairs.buffer, rays.tasks.buffer]);
    } else if (request.type === 'matrix-overlaps') {
      const held = matrixOf(request.pass);
      const overlaps = overlapsAt(kernel as unknown as MatrixWasm, request.points, request.index, held.pulls, held.params, request.ways, request.most);
      scope.postMessage({ id: request.id, overlaps }, [overlaps.buffer]);
    } else if (request.type === 'matrix-release') {
      // (A pass already replaced by a newer one has let go.)
      if (matrix?.pass === request.pass) { matrix = undefined; (kernel as unknown as MatrixWasm).nv_matrix_release(); }
      scope.postMessage({ id: request.id });
    } else if (request.type === 'matrix-solid') {
      // One of Make blocks' pieces, cleaned, decimated and checked as Mesh Master does (matrix-make.ts).
      const solid = finishSolid(request.corners, request.tolerance);
      scope.postMessage({ id: request.id, solid }, [solid.positions.buffer, solid.index.buffer]);
    } else if (request.type === 'finish') {
      // A slice of a group's triangles, welded on its own (sdf.ts, finishSpread).
      const finished = finishTrianglesWith(kernel as unknown as GeometryCore, request.triangles, 0, true, request.owners);
      scope.postMessage({ id: request.id, finished }, finished.outputs.flatMap(output => [output.vertices.buffer, ...(output.index ? [output.index.buffer] : [])]));
    } else {
      // Volumes arrive once per helper and are kept under the main instance's
      // ids, until the SDF worker says to drop them (chunk-helpers.ts).
      for (const id of request.drop ?? []) kernel.nv_volume_drop?.(id);
      for (const volume of request.request.volumes) addVolumeAs(kernel, volume.id, volume.grid, volume.triangles, volume.external);
      const part = fieldPart(kernel, request.request.plan, request.request.keys, request.request.available, request.subset);
      scope.postMessage({ id: request.id, part }, [part.values.buffer, part.owners.buffer, part.flags.buffer]);
    }
  } catch (error) {
    // After a trap, continue on a fresh instance; the SDF worker resends volumes.
    if (error instanceof WebAssembly.RuntimeError && module) { kernel = new WebAssembly.Instance(module).exports as unknown as VolumeKernel; setGeometryCore(kernel); matrix = undefined; }
    scope.postMessage({ id: request.id, error: error instanceof Error ? error.message : String(error) });
  }
};
