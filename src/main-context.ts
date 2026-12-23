// What main.ts hands to the pieces cut out of it (docs/main-ts-split.md): types only, nothing that runs.
// main.ts keeps owning the page's shared state. Each piece exports one factory, `createX(deps)` (main-look.ts two, as
// its code stood in two places), called inside main() exactly where its code stood, and its `deps` type is built from
// the few small interfaces here, using only the parts it needs (`Pick<Stage, 'objects' | 'sdf'> & Edits & …`):
// TypeScript then refuses any name it was not given.
// State main.ts reassigns is reached through getters with new names (`selected` is `getSelected()`, `history?.begin()`
// is `beginEdit()`, `sceneBusy` is `isSceneBusy()`), so a name left behind in moved code fails to compile. A part made
// later than the piece is reached through a function too (`() => matrixPreview`), never handed over by value.
import type * as THREE from 'three';
import type { createDisplaySnapshots } from './display-snapshots';
import type { createHistory } from './history';
import type { createMaterials } from './materials';
import type { createOutliner } from './outliner';
import type { createProgramKeeper } from './program-keeper';
import type { createProgressiveSDF } from './progressive-sdf';
import type { ModelMesh } from './scene-state';
import type { createSelection } from './selection';
import type { createTools } from './tools';
import type { createView } from './view';
import type { createWorkplane } from './workplane';
import type { CylinderWasm } from './cylinder';
import type { SDFShape, SDFWasm } from './sdf';
import type { CageFormName } from './cage-forms';

// Rust exports a small C-style interface, avoiding a Wasm binding dependency.
export interface SphereWasm extends CylinderWasm, SDFWasm {
  primitive_float_count(kind: number): number;
  primitive_create(kind: number): number;
  primitive_free(pointer: number, kind: number): void;
}

// A bake under way (the Bake SDF command's, or the Hollower's: `panel`), or
// Export STL or the Slice waiting for the Cages' forms. Cancelled, it commits nothing,
// whatever it was waiting for (`stop` ends a wait no worker's cancelling ends).
export type BakeJob = { cancelled: boolean; panel: boolean; stop?: () => void };

/** The work under way, which Escape stops: one record, owned by main.ts, handed to the pieces that start it. */
export interface Work {
  volumeConversionKey: string | null;
  conversionRepairing: boolean;
  meshOperation: 'import' | 'repair' | null;
  ioVersion: number;
  exporting: boolean;
  slicing: boolean;
  baking: BakeJob | null;
  cancelFileRead: (() => void) | undefined;
}

/** What the Create buttons for meshes and nulls add (main.ts's `geometries`). */
export type Primitive = 'sphere' | 'cube' | 'cylinder' | 'suzanne' | 'null';

/** A look's matcap (main.ts's `Matcap`: the names of its `materials`). */
export type Matcap = keyof ReturnType<typeof createMaterials>;

/** What the last project opened took, step by step (main.ts's `opening`, shown in Stats → Last project opened). */
export type Opening = { start: number; read?: number; decoded?: number; opened?: number; grid?: number; textures?: number; drawn?: number;
  before: { stored: number; converted: number; texturesStored: number; texturesBuilt: number }; fence?: WebGLSync | null;
  /** The session's grids and textures as its first whole frame was drawn, and when its last grid came: what came
   * after is not the opening's. */
  after?: { grids: { stored: number; converted: number }; textures: { stored: number; built: number }; gridAt: number } };

/** Undo's record of the scene (history.ts), as main.ts makes it. */
export type History = ReturnType<typeof createHistory<unknown>>;

/** Made once at start and never replaced. */
export interface Stage {
  scene: THREE.Scene;
  renderer: THREE.WebGLRenderer;
  view: ReturnType<typeof createView>;
  objects: ModelMesh[];
  sdf: ReturnType<typeof createProgressiveSDF>;
  display: ReturnType<typeof createDisplaySnapshots>;
  modifiers: { update(): void };
  workplane: ReturnType<typeof createWorkplane>;
  tools: ReturnType<typeof createTools>;
  selection: ReturnType<typeof createSelection>;
  outliner: ReturnType<typeof createOutliner>;
  letGo: ReturnType<typeof createProgramKeeper>;
  wasm: SphereWasm;
}

/** One edit: its undo step, its words, its frame. */
export interface Edits {
  beginEdit(): void;
  getHistory(): History | null;
  commitEdit(): void;
  report(message: string): void;
  invalidate(): void;
  syncPalette(): void;
  syncPaletteSoon(): void;
}

/** What is chosen. */
export interface Chosen {
  getSelected(): ModelMesh[];
  visibleSelected(): ModelMesh[];
  componentTargets(): THREE.Mesh[];
}

/** What is under way. */
export interface Busy {
  isInteracting(): boolean;
  placementActive(): boolean;
  isSceneBusy(): boolean;
  setSceneBusy(busy: boolean): void;
  finishDrawing(): void;
}

/** The scene's own helpers, kept in main.ts because nearly every command calls them. */
export interface Registry {
  registerObject(mesh: ModelMesh, frame: boolean, name?: string, notify?: boolean): void;
  updateObjectCount(): void;
  removeObjects(removed: ModelMesh[]): void;
  worldBounds(mesh: THREE.Mesh): THREE.Box3;
  groupUnder(members: ModelMesh[], name?: string): ModelMesh;
  placeCopies(entries: ModelMesh[], inPlace?: boolean): ModelMesh[];
  clipboardEntries(sources: ModelMesh[]): ModelMesh[];
  cuttingSDFs(): Set<ModelMesh>;
  rootCutters(): ModelMesh[];
  cuttersNear(cutters: readonly ModelMesh[], box: THREE.Box3, slack?: number): ModelMesh[];
  outOfView(mesh: THREE.Mesh): boolean;
  newSDF(shape: SDFShape): ModelMesh;
  newCage(form: CageFormName): ModelMesh;
}
/** What Draw on surface puts down: an SDF shape, or a Cage of one of the cage lab's starting forms. */
export type DrawShape = SDFShape | `cage:${CageFormName}`;
