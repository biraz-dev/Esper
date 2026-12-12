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

export function volumeDetailId(extent: number, settings: VolumeSettings): string {
  const match = VOLUME_DETAIL_PRESETS.find(preset => Math.abs(settings.voxelSize - Math.max(.00001, extent / preset.samples)) < settings.voxelSize * 1e-6);
  return match?.id ?? 'custom';
}

export function volumeQualityRatio(step: number, sourceStep: number): string {
  return [1, 2, 3].find(value => Math.abs(step / sourceStep - value) < 1e-6)?.toString() ?? 'custom';
}
