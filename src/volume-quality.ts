import { gridSamples, MAX_GRID_SAMPLES, MAX_SAMPLED_CELLS, meshedCells, MESHER_RUNGS, normalizeVolumeSettings, type VolumeSettings } from './volume-types';

export const VOLUME_DETAIL_PRESETS = [
  { id: 'fast', label: 'Fast', samples: 64, preview: 3, exportRatio: 3, memoryMB: 256 },
  { id: 'balanced', label: 'Balanced', samples: 96, preview: 1, exportRatio: 1, memoryMB: 1024 },
  { id: 'fine', label: 'Fine', samples: 128, preview: 1, exportRatio: 1, memoryMB: 2048 },
  { id: 'extra-fine', label: 'Extra fine', samples: 192, preview: 1, exportRatio: 1, memoryMB: 4096 },
  // For thin parts: a part is drawn whole when it is about one and a half
  // cells across. Measured on a figure 200 mm tall (scripts/figure-fixture.mjs,
  // in four placements): a finger 1.2 mm across is drawn for 88 to 97% of its
  // length here, where Extra fine draws 51 to 58% of it (1.6 mm whole), Fine
  // 2.4 mm whole and Balanced 3 mm. Its textures are about twice Extra
  // fine's (8.1 MB against 4.1 for that figure), and converting takes about
  // as long (the time goes on the triangles). A bulky form's grid would pass
  // the converter's 16.8 million samples: volumeDetailRefusal says so.
  { id: 'finest', label: 'Finest', samples: 256, preview: 1, exportRatio: 1, memoryMB: 4096 },
] as const;

// Presets set stored detail and useful output quality together. RAM is a ceiling,
// not an instruction to allocate it all; keep an already larger user allowance.
export function volumeDetailSettings(extent: number, id: string, current: Partial<VolumeSettings>): VolumeSettings {
  const settings = normalizeVolumeSettings(current), preset = VOLUME_DETAIL_PRESETS.find(preset => preset.id === id);
  if (!preset) return settings;
  const longest = Number.isFinite(extent) && extent > 0 ? extent : 20;
  const voxelSize = Math.max(.00001, longest / preset.samples);
  return normalizeVolumeSettings({ ...settings, voxelSize, previewVoxelSize: voxelSize * preset.preview,
    exportVoxelSize: voxelSize * preset.exportRatio, memoryLimitMB: Math.max(settings.memoryLimitMB, preset.memoryMB) });
}

/** Why a form `extent` in size cannot have Detail `id`, in words for the
 * Inspector that name what to lower; nothing where it can. The converter
 * takes a grid of 16.8 million samples at most (volume-types.ts gridSamples),
 * which only a level above Extra fine can pass. `storedBand`: the band its
 * grid is stored with where a Shell wall asks for a wider one than its own
 * (volume-source.ts storedVolumeSettings). */
export function volumeDetailRefusal(extent: readonly number[], id: string, current: Partial<VolumeSettings>, storedBand = 0): string | undefined {
  const preset = VOLUME_DETAIL_PRESETS.find(preset => preset.id === id);
  if (!preset) return undefined;
  const longest = Math.max(...extent), own = normalizeVolumeSettings(current).bandVoxels, band = Math.max(own, storedBand);
  const samples = (level: { id: string }, voxels: number) => gridSamples(extent, volumeDetailSettings(longest, level.id, current).voxelSize, voxels);
  if (samples(preset, band) <= MAX_GRID_SAMPLES) return undefined;
  const lower = [...VOLUME_DETAIL_PRESETS].reverse().find(level => level.samples < preset.samples && samples(level, band) <= MAX_GRID_SAMPLES);
  const millions = (count: number) => (count / 1e6).toFixed(1);
  const size = `its grid would hold ${Number.isFinite(samples(preset, band)) ? millions(samples(preset, band)) : 'far too many'} million samples, and To SDF takes ${millions(MAX_GRID_SAMPLES)} million`;
  // (It would fit but for the band its Shell wall asks for.)
  if (band > own && samples(preset, own) <= MAX_GRID_SAMPLES) return `${preset.label} is too fine for this form with its Shell wall: ${size}. Choose ${lower?.label ?? 'a lower Detail'}, or a thinner wall.`;
  return `${preset.label} is too fine for a form this bulky: ${size}. ${lower ? `${lower.label} is the finest it can have` : 'Choose a lower Detail'}. A slimmer form can go finer.`;
}

/** Where a level above the form's own would be shown finer than it is
 * exported, the words for it under Detail; nothing otherwise. The mesher
 * (exports, and the view while Settings draws SDF shapes as meshes) takes 8
 * million cells and steps coarser past them: a bulky form at Finest then
 * exports coarser than at Extra fine, while the graphics card draws all of
 * it. `lower`, `upper`: its source's box in its own space, where a converted
 * mesh on its own is meshed; `id`: the Detail it has. Reckoned on the
 * mesher's own lattice (meshedCells) and rungs, for the form on its own:
 * shapes blended with it or cutting it make the lattice larger still. */
export function volumeDetailExportNote(lower: readonly number[], upper: readonly number[], id: string, current: Partial<VolumeSettings>): string | undefined {
  const longest = Math.max(...upper.map((value, axis) => value - lower[axis]));
  const cells = (samples: number, factor = 1) => meshedCells(lower, upper, Math.max(.00001, longest / samples) * factor);
  const level = VOLUME_DETAIL_PRESETS.find(preset => cells(preset.samples / preset.exportRatio) > MAX_SAMPLED_CELLS && !volumeDetailRefusal(upper.map((value, axis) => value - lower[axis]), preset.id, current));
  if (!level) return undefined;
  const factor = MESHER_RUNGS.find(rung => cells(level.samples, rung) <= MAX_SAMPLED_CELLS) ?? MESHER_RUNGS[MESHER_RUNGS.length - 1];
  const across = Math.round(level.samples / factor);
  // The finest level whose own export the mesher takes whole.
  const whole = [...VOLUME_DETAIL_PRESETS].reverse().find(preset => preset.samples < level.samples && cells(preset.samples) <= MAX_SAMPLED_CELLS);
  const against = whole ? across < whole.samples ? `, coarser than ${whole.label}'s ${whole.samples}` : `, no finer than ${whole.label}'s ${whole.samples}` : '';
  const why = 'this form is too bulky for the mesher (8 million cells)';
  return id === level.id
    ? `${level.label} shows more on screen than it exports: ${why}, so its export comes out at about ${across} samples across${against}.${whole && across <= whole.samples ? ` For the finest export choose ${whole.label}.` : ''}`
    : `${level.label} would show more on screen than it exports: ${why}, so its export would come out at about ${across} samples across${against}.`;
}

/**
 * A Cage's Detail (docs/cage-in-esper.md, stage 1c): how many times finer than the cage lab's own rule its grid is
 * made. The engine divides the lab's step by the level's factor before it works out the finer spacing thin parts ask
 * for (cage/volume.rs, set_detail), so each level keeps the lab's sense of a form's size. Balanced is the lab's own
 * rule, the fineness of every Cage made before Cages had a Detail; Fine and Extra fine take To SDF's own ratios to its
 * Balanced (96, 128 and 192 samples).
 *
 * The owner's choices are each made here, in one place: these levels; the level a new Cage starts at
 * (CAGE_DETAIL_NEW); and the level a Cage is drawn at while its points are dragged (CAGE_DRAG_DETAIL). The levels' ids
 * are also listed where a project is read and checked as it is opened (rust/src/project.rs CAGE_DETAILS): a level
 * added, renamed or taken away here is changed there too, as a project saved with a level the reader does not know
 * would not open again (scripts/cage-detail-kept.test.mjs fails until both lists agree).
 */
export const CAGE_DETAIL_LEVELS = [
  { id: 'balanced', label: 'Balanced', factor: 1 },
  { id: 'fine', label: 'Fine', factor: 4 / 3 },
  { id: 'extra-fine', label: 'Extra fine', factor: 2 },
] as const;
export type CageDetailLevel = typeof CAGE_DETAIL_LEVELS[number];
export type CageDetailId = CageDetailLevel['id'];
/** The level of a Cage that names none: every Cage saved before Cages had a Detail opens at it, its form as it was. */
export const CAGE_DETAIL_UNNAMED: CageDetailId = 'balanced';
/** The level a new Cage starts at. */
export const CAGE_DETAIL_NEW: CageDetailId = 'balanced';
/** The level a Cage is drawn at while its points are dragged, whatever its own, sharpening to its own when they are
 * let go; null would drag each Cage at its own level. */
export const CAGE_DRAG_DETAIL: CageDetailId | null = 'balanced';

/** The level of id `id`; the unnamed level (Balanced) for none, or for an id no level has. */
export function cageDetailLevel(id: unknown): CageDetailLevel {
  return CAGE_DETAIL_LEVELS.find(level => level.id === id) ?? CAGE_DETAIL_LEVELS.find(level => level.id === CAGE_DETAIL_UNNAMED)!;
}
/** The level of factor `factor` (cage-build.ts says which level it built at by its factor). */
export const cageDetailOfFactor = (factor: number): CageDetailLevel | undefined => CAGE_DETAIL_LEVELS.find(level => level.factor === factor);

/** The most nodes a Cage's grid may have along a side: the display draws no more. */
export const CAGE_GRID_SIDE = 512;
/** A Cage's settled grid at one level, as the engine works it out without building it (cage-module.ts layout): its
 * nodes along each axis, and its step in millimetres, in the Cage's own frame. */
export type CageGridSize = { dims: readonly [number, number, number]; step: number };
/** What keeps a grid of `size` from being made, in words to follow "its grid would": its samples past To SDF's 16.8
 * million, or its nodes along a side past the 512 the display draws; nothing where it fits. */
export function cageGridPast(size: CageGridSize): string | undefined {
  const samples = size.dims[0] * size.dims[1] * size.dims[2], longest = Math.max(...size.dims);
  const millions = (count: number) => (count / 1e6).toFixed(1);
  if (!(samples <= MAX_GRID_SAMPLES)) return `hold ${Number.isFinite(samples) ? millions(samples) : 'far too many'} million samples, and a Cage takes ${millions(MAX_GRID_SAMPLES)} million`;
  if (!(longest <= CAGE_GRID_SIDE)) return `be ${longest} samples long, and a Cage takes ${CAGE_GRID_SIDE}`;
  return undefined;
}

/** Why a Cage whose settled grid would have `sizes` at the levels (CAGE_DETAIL_LEVELS' order) cannot have the level
 * `id`, in To SDF's words (volumeDetailRefusal), naming it `name`; nothing where it can. */
export function cageDetailRefusal(sizes: readonly CageGridSize[], id: string, name = 'this Cage'): string | undefined {
  const index = CAGE_DETAIL_LEVELS.findIndex(level => level.id === id), size = sizes[index];
  const past = size ? cageGridPast(size) : undefined;
  if (!past) return undefined;
  const lower = CAGE_DETAIL_LEVELS.slice(0, index).reverse().find(level => !cageGridPast(sizes[CAGE_DETAIL_LEVELS.indexOf(level)]));
  return `${CAGE_DETAIL_LEVELS[index].label} is too fine for ${name}: its grid would ${past}. ${lower ? `${lower.label} is the finest it can have.` : 'Choose a lower Detail.'}`;
}

/** Where a Cage at a level is shown finer than it is exported, the words for it under Detail, as To SDF says them
 * (volumeDetailExportNote); nothing otherwise. The mesher (exports, and the view while Settings draws SDF shapes as
 * meshes) takes 8 million cells and steps coarser past them. Reckoned on the mesher's own lattice (meshedCells) over
 * the box of the Cage's surface (`lower`, `upper`, in millimetres, in its own frame, where a Cage on its own is
 * meshed) at each level's step (`sizes`), and its rungs, for the Cage on its own: shapes blended with it or cutting it
 * make the lattice larger still. Of its own level `id` where that is past the mesher; otherwise of the first level
 * above it that is, beforehand. */
export function cageDetailExportNote(lower: readonly number[], upper: readonly number[], sizes: readonly CageGridSize[], id: string): string | undefined {
  const longest = Math.max(...upper.map((value, axis) => value - lower[axis]));
  const cells = (index: number) => meshedCells(lower, upper, sizes[index].step);
  const own = Math.max(0, CAGE_DETAIL_LEVELS.findIndex(level => level.id === id));
  const past = (index: number) => !!sizes[index] && !cageGridPast(sizes[index]) && cells(index) > MAX_SAMPLED_CELLS;
  const index = past(own) ? own : CAGE_DETAIL_LEVELS.findIndex((_, other) => other > own && past(other));
  if (index < 0) return undefined;
  const level = CAGE_DETAIL_LEVELS[index];
  const factor = cageExportFactor(lower, upper, sizes[index].step);
  const across = (at: number, by = 1) => Math.round(longest / (sizes[at].step * by)), exported = across(index, factor);
  // The finest level below it whose own export the mesher takes whole.
  const whole = [...CAGE_DETAIL_LEVELS.keys()].reverse().find(other => other < index && sizes[other] && cells(other) <= MAX_SAMPLED_CELLS);
  const named = whole === undefined ? undefined : { label: CAGE_DETAIL_LEVELS[whole].label, across: across(whole) };
  const against = named ? exported < named.across ? `, coarser than ${named.label}'s ${named.across}` : `, no finer than ${named.label}'s ${named.across}` : '';
  const why = 'this Cage is too bulky for the mesher (8 million cells)';
  return index === own
    ? `${level.label} shows more on screen than it exports: ${why}, so its export comes out at about ${exported} samples across${against}.${named && exported <= named.across ? ` For the finest export choose ${named.label}.` : ''}`
    : `${level.label} would show more on screen than it exports: ${why}, so its export would come out at about ${exported} samples across${against}.`;
}

/** How many times coarser than its grid's step `step` the mesher exports a Cage alone whose surface spans `lower` to
 * `upper` (millimetres, in its own frame, reckoned as cageDetailExportNote reckons it): 1 where the mesher takes the
 * step whole, otherwise the first of its rungs that fits (the coarsest, where none does). */
export function cageExportFactor(lower: readonly number[], upper: readonly number[], step: number): number {
  if (meshedCells(lower, upper, step) <= MAX_SAMPLED_CELLS) return 1;
  return MESHER_RUNGS.find(rung => meshedCells(lower, upper, step * rung) <= MAX_SAMPLED_CELLS) ?? MESHER_RUNGS[MESHER_RUNGS.length - 1];
}

/** What is said under Detail where the level `to`, chosen in the Inspector, could not be made (`why`) and was put back:
 * `from`, the level the Cage stays at; or, where the choice was taken back for several Cages together, the level each
 * of them stays at ('The Cages stay at Balanced', or 'at the levels they had' where those differ). */
export function cageDetailPutBackSaid(to: string, from: string | readonly string[], why: string): string {
  const levels = typeof from === 'string' ? [from] : from, labels = [...new Set(levels.map(level => cageDetailLevel(level).label))];
  const stays = levels.length < 2 ? `The Cage stays at ${labels[0]}` : labels.length === 1 ? `The Cages stay at ${labels[0]}` : 'The Cages stay at the levels they had';
  return `${cageDetailLevel(to).label} could not be made: ${why.replace(/\.$/, '')}. ${stays}.`;
}

/**
 * How many export steps the thinnest Shell wall that holds on a Cage spans (the hint's, rounded up to a tenth of a
 * millimetre): measured through the page's export on the Rounded box at each level (scripts/cage-detail.test.mjs). It
 * holds as well where a Cage's own branches meet: on the census's wild poses (scripts/cage-census.mjs) it comes out
 * under nine tenths of itself on 5 of the 90 whose branches meet at Balanced and 11 at Fine (at the thinnest 0.845 and
 * 0.711, the next 0.864), and on 7 of the 200 others at either (0.850 and 0.864). Until 25 December the engine's
 * values beside such a place read too deep, and the hint named a second wall there, 4.5 steps thick or more.
 */
export const CAGE_WALL_STEPS = 2.3;
/** `value` rounded up to a tenth of a millimetre, as the hint names its walls. */
const upToTenth = (value: number) => Math.ceil(value * 10 - 1e-9) / 10;

/**
 * The narrowest fillet the engine lays where a Cage's own parts meet, in steps of its grid, whatever Junction blend
 * is asked for, 0 too (cage/volume.rs, set_least_round; the overlap of two parts still holds it narrower where they
 * only just meet). A crease left bare crosses the grid's cells at every slant, and the page showed each cell it
 * crossed as a stitch; so did a fillet under about two steps wide. Seen through the page on the owner's form at
 * Balanced (a step of 0.72 mm): plain stitches at 0 and 0.75 mm, faint ones at 1 and 1.5 mm, none at 2 mm, which is
 * 2.8 steps. In steps, so that a finer Detail has a finer least round: 2 mm at Balanced, 1.5 at Fine, 1 at Extra
 * fine, for a form of that size. A grid's step goes by its Cage's size, so on a large Cage the least round is several
 * millimetres: the Inspector says under the Junction blend what a smaller blend is drawn as (cageLeastRoundNote
 * below). The owner's choice (26 December), made here in one place; the Cage's
 * module sets it before every build (cage-module.ts).
 */
export const CAGE_LEAST_ROUND = 2.8;

/**
 * The note under a Cage's Junction blend, where the engine lays a wider fillet than was asked for: its least round
 * (CAGE_LEAST_ROUND, so many steps of the Cage's grid). `rounds`: of each Cage selected whose form
 * is made, the blend its box shows and its grid's least round, both in the box's millimetres. Nothing where no blend
 * lies under its least round by a twentieth of a millimetre: the box then gives what it says. On a large Cage the
 * least round is several millimetres, and without these words the box would seem to do nothing below it.
 */
export function cageLeastRoundNote(rounds: readonly { blend: number; least: number }[]): string | undefined {
  const under = rounds.filter(({ blend, least }) => least - blend >= .05).map(({ least }) => least);
  if (!under.length) return undefined;
  const mm = (round: number) => round.toFixed(1), low = mm(Math.min(...under)), high = mm(Math.max(...under));
  return low === high ? `Drawn as ${high} mm, the smallest round this grid shows cleanly`
    : `Drawn as ${low} to ${high} mm, the smallest rounds these grids show cleanly`;
}

/**
 * The hint under a Cage's Detail, for grid steps from `least` to `most` millimetres in the scene (each Cage's grid's,
 * times its scale; one Cage's alone where they are the same): the step, and the thinnest Shell wall that holds, on every
 * Cage where several are selected, rounded up to a tenth of a millimetre. The wall is reckoned at the step the Cage
 * exports at, `wallStep`, the largest among them: its grid's own unless the mesher takes it coarser (cageExportFactor,
 * where the export note says so; at the grid's step there the wall came out thinner than the hint said). `kept`: the
 * deepest value a grid keeps inside beside its surface (cage-build.ts kept; in the scene's millimetres, the largest
 * among them): a wall well under it would open there, so no thinner one is named. (No more than a cell's diagonal, 1.73
 * steps, where the engine's values beside the surface are right, which is less than the wall.)
 */
export function cageDetailHint(least: number, most = least, { wallStep = most, kept = 0 }: { wallStep?: number; kept?: number } = {}): string {
  const mm = (step: number) => step.toFixed(step < 10 ? 2 : 1);
  const wall = Math.max(.1, upToTenth(wallStep * CAGE_WALL_STEPS), upToTenth(kept));
  return mm(least) === mm(most) ? `Grid step ${mm(most)} mm · Shell walls from about ${wall.toFixed(1)} mm hold`
    : `Grid steps ${mm(least)} to ${mm(most)} mm · Shell walls from about ${wall.toFixed(1)} mm hold on all of them`;
}

export function volumeDetailId(extent: number, settings: VolumeSettings): string {
  const match = VOLUME_DETAIL_PRESETS.find(preset => Math.abs(settings.voxelSize - Math.max(.00001, extent / preset.samples)) < settings.voxelSize * 1e-6);
  return match?.id ?? 'custom';
}

export function volumeQualityRatio(step: number, sourceStep: number): string {
  return [1, 2, 3].find(value => Math.abs(step / sourceStep - value) < 1e-6)?.toString() ?? 'custom';
}
