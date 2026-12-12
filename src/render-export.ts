import { encodePNG, zipFiles, type PictureChannels } from './png';
import { RENDER_PASSES, type PassId, type PassRange } from './render-passes';

// Export (render-mode.ts): every pass rendered to the end, read back, and
// written into a new folder of the one chosen, each picture named for its
// pass in the order they are reviewed, with render.json saying what their
// values mean (the ranges, the camera). Where a page cannot write folders
// (the File System Access API), one ZIP of the same folder downloads.

/** A pass's picture as read back: RGBA floats from the bottom row up, as the graphics card has it. */
export type Capture = { width: number; height: number; data: Float32Array };

/** How each pass is written: grey or RGB, 8 bits for pictures and flat
 * colours, 16 for smooth values (depth, gradients, the occlusion's soft falloff). */
export const PASS_FORMATS: Record<PassId, { channels: 1 | 3; depth: 8 | 16 }> = {
  beauty: { channels: 3, depth: 8 }, greyball: { channels: 3, depth: 8 }, occlusion: { channels: 1, depth: 16 }, shadow: { channels: 1, depth: 16 },
  lines: { channels: 1, depth: 8 }, depth: { channels: 1, depth: 16 }, height: { channels: 1, depth: 16 }, position: { channels: 3, depth: 16 },
  normals: { channels: 3, depth: 16 }, fresnel: { channels: 1, depth: 16 }, thickness: { channels: 1, depth: 16 },
  objects: { channels: 3, depth: 8 }, materials: { channels: 3, depth: 8 }, alpha: { channels: 1, depth: 8 },
};

/** A pass's file name: its place in the review, then its name. */
export function passFileName(id: PassId): string {
  const index = RENDER_PASSES.findIndex(pass => pass.id === id);
  return `${String(index + 1).padStart(2, '0')} ${id === 'occlusion' ? 'ao' : id}.png`;
}
/** The folder a render's files go in, named for when it was made. */
export function renderFolderName(date = new Date()): string {
  const two = (n: number) => String(n).padStart(2, '0');
  return `Esper render ${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())} ${two(date.getHours())}.${two(date.getMinutes())}.${two(date.getSeconds())}`;
}

/** A capture's samples for a PNG: rows from the top, grey (red) or RGB,
 * each value 0 to 1 scaled to the bit depth, rounded and clamped. */
export function captureSamples(capture: Capture, channels: 1 | 3, depth: 8 | 16): Uint8Array | Uint16Array {
  const { width, height, data } = capture, max = depth === 8 ? 255 : 65535;
  const out = depth === 8 ? new Uint8Array(width * height * channels) : new Uint16Array(width * height * channels);
  for (let y = 0; y < height; y++) {
    const from = (height - 1 - y) * width * 4, to = y * width * channels;
    for (let x = 0; x < width; x++) for (let c = 0; c < channels; c++) {
      const value = data[from + x * 4 + c];
      out[to + x * channels + c] = Math.round(Math.min(1, Math.max(0, Number.isFinite(value) ? value : 0)) * max);
    }
  }
  return out;
}

/** What a pass's values mean, for render.json: ranged passes say the world
 * values their 0 and 1 stand for. */
export function describeValues(id: PassId, range: PassRange | null): Record<string, unknown> {
  const r = (value: number) => Math.round(value * 1e6) / 1e6;
  switch (id) {
    case 'depth': return range ? { meaning: 'distance from the camera along its view: 1 nearest, 0 farthest and the background', one: r(range.min[0]), zero: r(range.max[0]) } : {};
    case 'height': return range ? { meaning: 'world height (Y), 0 to 1 over the range; the background 0', zero: r(range.min[0]), one: r(range.max[0]) } : {};
    case 'position': return range ? { meaning: 'world X, Y, Z as red, green, blue, each 0 to 1 over its range; the background 0', zero: range.min.map(r), one: range.max.map(r) } : {};
    case 'thickness': return range ? { meaning: 'distance the view passes through the solid, 0 to 1 over the range; the background 0', zero: 0, one: r(range.max[0]) } : {};
    case 'normals': return { meaning: 'the surface\'s facing in camera space: right, up, toward the camera as red, green, blue (0.5 is none); the background 0' };
    case 'fresnel': return { meaning: '1 minus the cosine between the surface and the view: 0 facing the camera, 1 edge on' };
    case 'occlusion': return { meaning: 'ambient occlusion at full strength, 1 open; a Multiply layer at the AO strength\'s opacity darkens as the viewport does' };
    case 'shadow': return { meaning: 'cast shadows at full strength, 1 lit; a Multiply layer at the shadow strength\'s opacity darkens as the viewport does' };
    case 'lines': return { meaning: 'outlines, black on white' };
    case 'objects': case 'materials': return { meaning: 'a flat colour each, the edges blended by coverage; the background black' };
    case 'alpha': return { meaning: 'coverage: 1 where a form is' };
    default: return {};
  }
}

type DirectoryHandle = {
  getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<DirectoryHandle>;
  getFileHandle(name: string, options?: { create?: boolean }): Promise<{ createWritable(): Promise<{ write(data: BlobPart): Promise<void>; close(): Promise<void> }> }>;
};
type PickerWindow = Window & { showDirectoryPicker?: (options?: { id?: string; mode?: 'read' | 'readwrite' }) => Promise<DirectoryHandle> };

/**
 * Renders each pass to the end (`capture`), writes it as a PNG with
 * render.json beside them, into a new folder of the folder chosen, or as a
 * ZIP download where folders cannot be written. `progress` hears what it is
 * doing. Resolves to where the files went, or null when the choice of folder
 * was cancelled.
 */
export async function exportRender(o: {
  /** `epoch`: a count that is the same for passes of one picture (render-mode.ts), when given. */
  capture(id: PassId): Promise<{ capture: Capture; range: PassRange | null; epoch?: number }>;
  info: Record<string, unknown>;
  progress(text: string): void;
  date?: Date;
}): Promise<string | null> {
  const date = o.date ?? new Date(), folderName = renderFolderName(date), picker = (window as PickerWindow).showDirectoryPicker;
  let folder: DirectoryHandle | null = null;
  if (picker) {
    try { folder = await (await picker.call(window, { id: 'esper-render', mode: 'readwrite' })).getDirectoryHandle(folderName, { create: true }); }
    catch (error) { if ((error as Error).name === 'AbortError') return null; folder = null; }
  }
  const files: { name: string; data: Uint8Array }[] = [];
  const write = async (name: string, data: Uint8Array) => {
    if (folder) { const writable = await (await folder.getFileHandle(name, { create: true })).createWritable(); await writable.write(data as BlobPart); await writable.close(); }
    else files.push({ name: `${folderName}/${name}`, data });
  };
  const passes: Record<string, unknown>[] = [];
  let size: [number, number] = [0, 0], first: number | undefined;
  for (const [index, pass] of RENDER_PASSES.entries()) {
    o.progress(`Exporting ${index + 1}/${RENDER_PASSES.length} · ${pass.label}`);
    const { capture, range, epoch } = await o.capture(pass.id);
    // The passes of an export are of one picture: the view, the scene or the light changed since the first.
    if (index === 0) first = epoch;
    else if (epoch !== first) throw new Error('The view or the scene changed during the export');
    size = [capture.width, capture.height];
    const format = PASS_FORMATS[pass.id], name = passFileName(pass.id);
    await write(name, await encodePNG(capture.width, capture.height, format.channels as PictureChannels, format.depth, captureSamples(capture, format.channels, format.depth)));
    passes.push({ file: name, pass: pass.id, label: pass.label, description: pass.title, channels: format.channels === 1 ? 'grey' : 'rgb', bitDepth: format.depth, ...describeValues(pass.id, range) });
  }
  const json = { app: 'Esper', made: date.toISOString(), width: size[0], height: size[1], ...o.info, passes };
  await write('render.json', new TextEncoder().encode(`${JSON.stringify(json, null, 2)}\n`));
  if (folder) return folderName;
  const blob = new Blob([zipFiles(files, date) as BlobPart], { type: 'application/zip' }), url = URL.createObjectURL(blob);
  const link = document.createElement('a'); link.href = url; link.download = `${folderName}.zip`; document.body.append(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return `${folderName}.zip`;
}
