// Choices kept in this browser: how many helper workers mesh beside the
// geometry worker (Settings → Performance), and whether SDF shapes are drawn
// as meshes (Settings → Troubleshooting). Like the view preferences, they are
// not saved in projects.

// The GPU draws SDF shapes unless Troubleshooting says to draw their meshes.
// That switch has a key of its own: a choice made while the GPU display was a
// mode one could switch off (esper-pure-sdf-v2) starts over.
const HELPERS_KEY = 'esper-helpers-v1', MESHES_KEY = 'esper-sdf-as-meshes-v1', GENERAL_KEY = 'esper-sdf-general-shader-v1';
const AFRESH_KEY = 'esper-convert-afresh-v1', SHARPER_KEY = 'esper-sharper-moving-v1', BOXES_KEY = 'esper-volume-boxes-v1';

/** No choice starts more helpers: each holds its own copy of the module and
 * its caches, and samples are dealt to at most 256 parts. */
export const MAX_HELPERS = 31;

/** Helpers started when none is chosen: all cores but two, at most six. */
export const defaultHelpers = (cores: number) => Math.max(0, Math.min(6, cores - 2));

/** The most a choice can start: one per core beside the geometry worker. */
export const helperLimit = (cores: number) => Math.max(0, Math.min(MAX_HELPERS, cores - 1));

/** Helpers a choice starts on a machine with `cores` (null: the default). */
export function helpersFor(choice: number | null, cores: number): number {
  if (choice === null || !Number.isFinite(choice)) return defaultHelpers(cores);
  return Math.max(0, Math.min(helperLimit(cores), Math.floor(choice)));
}

function read(key: string) {
  try { return localStorage.getItem(key); } catch { return null; }
}
function write(key: string, value: string | null) {
  try { if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, value); }
  catch { /* The choice then lasts this session only. */ }
}

/** The chosen helper count, or null for Auto. */
export function storedHelpers(): number | null {
  const value = read(HELPERS_KEY);
  return value !== null && /^\d{1,3}$/.test(value) ? Math.min(MAX_HELPERS, Number(value)) : null;
}
export const storeHelpers = (choice: number | null) => write(HELPERS_KEY, choice === null ? null : String(choice));

/** Whether the GPU draws SDF shapes: it does unless Troubleshooting says to
 * draw their meshes (nothing is kept for the default). */
export const storedPureSDF = () => read(MESHES_KEY) !== 'on';
export const storePureSDF = (on: boolean) => write(MESHES_KEY, on ? null : 'on');

/** Whether each SDF group is drawn by its own compiled program: it is unless
 * Troubleshooting says to use the general shader (nothing is kept for the default). */
export const storedCompiledSDF = () => read(GENERAL_KEY) !== 'on';
export const storeCompiledSDF = (on: boolean) => write(GENERAL_KEY, on ? null : 'on');

/** Whether converted meshes' grids are kept in this browser and read back
 * (grid-store.ts): they are unless Troubleshooting says to convert afresh
 * each time (nothing is kept for the default). */
export const storedKeepGrids = () => read(AFRESH_KEY) !== 'on';
export const storeKeepGrids = (on: boolean) => write(AFRESH_KEY, on ? null : 'on');

/** Whether the resolution while moving steps up where the graphics card has
 * the time (moving-resolution.ts): it does unless Settings → Performance says
 * not to (nothing is kept for the default). */
export const storedSharperMoving = () => read(SHARPER_KEY) !== 'off';
export const storeSharperMoving = (on: boolean) => write(SHARPER_KEY, on ? null : 'off');

/** Whether a converted mesh is drawn within the few boxes that hug its form
 * (volume-parts.ts): it is unless Troubleshooting says to use its one box, as
 * before (nothing is kept for the default). */
export const storedTightVolumes = () => read(BOXES_KEY) !== 'off';
export const storeTightVolumes = (on: boolean) => write(BOXES_KEY, on ? null : 'off');
