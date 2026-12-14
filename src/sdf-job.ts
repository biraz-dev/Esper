import type { SDFBuffer } from './sdf-buffers';
import type { SDFMeshing, SDFParameters } from './sdf';
import type { VolumeDescriptor } from './volume-types';
import type { FieldData } from './field';
import type { SDFAssembly, SDFShell } from './sdf-scope';
import type { LatticeDivisions } from './modifier-math';

// A lattice's `divisions`: its points along x, y and z (absent: 3x3x3).
export type SDFDeformation = { id: string; kind: 'field'; matrix: number[]; data: FieldData }
  | { id: string; kind: 'lattice'; matrix: number[]; offsets: number[]; divisions?: LatticeDivisions };
// `groups`: the group path of a grouped cutter or of a shape inside such a group;
// `assemblies` and `shells`: the assemblies and shells holding it, outermost
// first (src/sdf-scope.ts).
export type SDFDescriptor = { id: string; kind: string; matrix: number[]; parameters: SDFParameters; volume?: VolumeDescriptor; deformation?: SDFDeformation[]; groups?: string[];
  assemblies?: SDFAssembly[]; shells?: SDFShell[] };
export type SDFJob = {
  objects: SDFDescriptor[]; settings: SDFMeshing; indexed: boolean;
  quality?: 'preview' | 'export';
  // A preview while an object is being dragged: volumes sample this many
  // times more coarsely (src/sdf.ts adapts it to how fast updates run).
  interactive?: number;
  // A background warm-up whose result is discarded: it only fills caches,
  // including every helper worker's (see warmDrag in src/sdf.ts).
  warm?: boolean;
  cut?: { cutter: SDFDescriptor; inside: boolean };
  // Not a mesh but the field at world points (xyz each), as an export
  // meshes it: the job returns one buffer (id 'field') whose vertices are
  // the values. Converted meshes give exact distances to their triangles
  // within `reach` of their surfaces (src/volume.ts volumeFieldAt).
  field?: { points: Float32Array; reach: number };
  // To SDF: only the volumes' sources converted (their Fields left for the
  // update that follows), each buffer an empty mesh with its volume's grid
  // and whether that grid encloses anything (src/volume.ts).
  convertOnly?: boolean;
  // Matrix's live preview (src/matrix-job.ts): not a mesh but a rough or a
  // fine pass of the release classifier over the form, returned as one
  // buffer (id 'matrix') carrying its result.
  matrix?: import('./matrix-job').MatrixRequest;
  // Export STL alone: the ids of the converted objects ticked Finer where
  // detailed, whose exports are meshed more finely where they stray
  // (rust/src/adaptive.rs). Every other job leaves it out, so the tick
  // changes no view, Slice, Panels or Matrix.
  finer?: string[];
  // Export STL alone (and so Mesh Master, the Hollower and Bake SDF, which
  // start from what it writes: src/main-files.ts selectionSTL): triangles
  // that leave Esper. Only they take the care along the cut of a Slice
  // whose pieces are in place (rust/src/sdf.rs sdf_set_export). Every other
  // job leaves it out, so no view, Slice, Panels or Matrix mesh takes it.
  outgoing?: true;
};
/** The id of the one buffer a field job (SDFJob.field) returns. */
export const FIELD_RESULT = 'field';
export function needsVolumeCPU(job: SDFJob): boolean {
  return [...job.objects, ...(job.cut ? [job.cut.cutter] : [])]
    .some(object => !!object.volume || !!object.deformation?.length);
}
export interface SDFRunner {
  /** `progress`: told how far a long job has gone (Make blocks: pieces made of all), where the worker says. */
  run(job: SDFJob, key: string, progress?: (done: number, total: number) => void): Promise<SDFBuffer[]>;
  cancel?(key: string): void;
  /** Starts its worker ahead of a job, where it has one and it is not started. */
  warm?(): void;
  // Forget a queued job without stopping active work (which keeps caches warm).
  drop?(key: string): void;
  /** Gives up a group's job, queued or active: an active one is asked to
   * stop at its next pause, the worker and its caches kept (`cancel` stops
   * the worker). Its promise rejects as superseded. */
  abandon?(key: string): void;
  dispose?(): void;
}
