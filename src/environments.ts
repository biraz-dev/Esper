import type { EnvironmentMap, Panorama } from './environment-map';
import { readEnvironment, type EnvironmentJob, type EnvironmentReader } from './environment-read';

// The environments ceramic surfaces can be lit by and reflect (Light &
// environment): the simple studio (drawn, no file), three panoramas bundled
// with the app (CC0, Poly Haven: licenses/environments.txt) and one of your
// own, kept on this computer. Each is read and prefiltered the first time it
// is chosen (a tenth of a second or a few, on a worker where the page gives
// one: environment-read.ts), then kept.

export type EnvironmentChoice = { id: string; name: string; title: string; file?: string };
export const ENVIRONMENTS: readonly EnvironmentChoice[] = [
  { id: 'simple', name: 'Simple studio', title: 'A soft sky above, a warm floor below: the studio\'s lights do the rest' },
  { id: 'studio', name: 'Photo studio', file: 'environments/studio.hdr', title: 'A white cyclorama and two octagonal softboxes (Studio Small 09, by Sergej Majboroda, Poly Haven)' },
  { id: 'gallery', name: 'Gallery hall', file: 'environments/gallery.hdr', title: 'A cream and gold hall with paintings and tall windows (Ballroom, by Sergej Majboroda, Poly Haven)' },
  { id: 'overcast', name: 'Overcast coast', file: 'environments/overcast.hdr', title: 'Soft daylight over grey stone and the sea (Cannon, by Greg Zaal, Poly Haven)' },
];
/** Where an image of your own is kept (its panorama, 512 wide, as .hdr). */
const CUSTOM_KEY = 'esper-your-image-v1';
/** Where one was kept before it had a key of its own: the Settings' (settings.ts, under their key from before
 * Esper was millimetres), so each wiped the other. */
const SETTINGS_KEY = 'esper-environment-v1';
/** A file's image is read down to at most this wide. */
const READ_WIDTH = 2048;
/** The largest file read (a 4k panorama as .hdr is about 30 MB). */
const FILE_LIMIT = 200 * 1024 * 1024;

const toLinear = (c: number) => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
const SRGB_TO_LINEAR = Float32Array.from({ length: 256 }, (_, i) => toLinear(i / 255));

/** An ordinary picture (JPEG, PNG) as a panorama of linear light. */
async function decodePicture(file: Blob): Promise<Panorama> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, READ_WIDTH / bitmap.width), width = Math.max(1, Math.round(bitmap.width * scale)), height = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width; canvas.height = height;
  const context = canvas.getContext('2d')!;
  context.drawImage(bitmap, 0, 0, width, height); bitmap.close();
  const pixels = context.getImageData(0, 0, width, height).data, data = new Float32Array(width * height * 3);
  for (let i = 0, o = 0; i < pixels.length; i += 4, o += 3) {
    data[o] = SRGB_TO_LINEAR[pixels[i]]; data[o + 1] = SRGB_TO_LINEAR[pixels[i + 1]]; data[o + 2] = SRGB_TO_LINEAR[pixels[i + 2]];
  }
  return { width, height, data };
}

function toBase64(bytes: Uint8Array): string {
  let text = '';
  // (A stretch at a time, handed over as it is: spreading tens of thousands of arguments is slow.)
  for (let i = 0; i < bytes.length; i += 0x2000) text += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x2000) as unknown as number[]);
  return btoa(text);
}
function fromBase64(text: string): Uint8Array {
  const binary = atob(text), bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** `reader`: reads environments off the page (environment-reader.ts); without one they are read here. */
export function createEnvironments(onReady: (id: string) => void, reader?: EnvironmentReader) {
  const maps = new Map<string, EnvironmentMap>(), loading = new Set<string>(), failed = new Map<string, string>();
  // (Images of your own asked for so far: the one chosen last is the one used, whichever is read first; and
  // whether the one in use could not be kept on this computer.)
  let customName: string | null = null, loads = 0, unkept = false;
  try {
    // (One kept under the Settings' key is moved to its own, the Settings' key left to them. Its own key is
    // no longer than theirs, so it fits in the room it leaves.)
    const before = localStorage.getItem(SETTINGS_KEY) ?? 'null', image = JSON.parse(before) as { hdr?: unknown } | null;
    if (image && typeof image.hdr === 'string') {
      localStorage.removeItem(SETTINGS_KEY);
      if (localStorage.getItem(CUSTOM_KEY) === null) localStorage.setItem(CUSTOM_KEY, before);
    }
  } catch { /* Left where it is. */ }
  try {
    const kept = JSON.parse(localStorage.getItem(CUSTOM_KEY) ?? 'null') as { name?: unknown } | null;
    if (kept && typeof kept.name === 'string') customName = kept.name.slice(0, 200);
  } catch { /* None kept. */ }

  function bundled(choice: EnvironmentChoice) {
    loading.add(choice.id);
    fetch(new URL(choice.file!, document.baseURI))
      .then(response => { if (!response.ok) throw new Error(`${choice.name} could not be loaded (${response.status})`); return response.arrayBuffer(); })
      .then(buffer => reader ? reader({ bytes: buffer }) : readEnvironment({ bytes: buffer }))
      .then(read => { maps.set(choice.id, read.map); failed.delete(choice.id); })
      .catch((error: unknown) => failed.set(choice.id, error instanceof Error ? error.message : String(error)))
      .finally(() => { loading.delete(choice.id); onReady(choice.id); });
  }
  return {
    /** An environment's map, or null: the simple studio, or one still being read (onReady says when it is). */
    get(id: string): EnvironmentMap | null {
      if (id === 'simple') return null;
      const map = maps.get(id);
      if (map || loading.has(id) || failed.has(id)) return map ?? null;
      if (id === 'custom') {
        // An image of your own, as kept on this computer.
        const unread = 'The image kept on this computer could not be read';
        try {
          const kept = JSON.parse(localStorage.getItem(CUSTOM_KEY) ?? 'null') as { hdr?: unknown } | null;
          if (kept && typeof kept.hdr === 'string') {
            const bytes = fromBase64(kept.hdr).buffer as ArrayBuffer;
            if (!reader) { const custom = readEnvironment({ bytes }).map; maps.set(id, custom); return custom; }
            // (Off the page: said when it is ready, as a bundled one is; unless an image was loaded meanwhile.)
            const mine = loads;
            loading.add(id);
            reader({ bytes }).then(read => { if (mine === loads) { maps.set(id, read.map); failed.delete(id); } }, () => { if (mine === loads) failed.set(id, unread); })
              .finally(() => { loading.delete(id); onReady(id); });
          }
        } catch { failed.set(id, unread); }
        return null;
      }
      const choice = ENVIRONMENTS.find(entry => entry.id === id);
      if (choice?.file) bundled(choice);
      return null;
    },
    /** Whether an environment is being read, or why it could not be. */
    status(id: string): { loading: boolean; error: string | null; note: string | null } {
      return { loading: loading.has(id), error: failed.get(id) ?? null, note: id === 'custom' && unkept ? 'Used for this session: there was no room to keep it on this computer' : null };
    },
    /** Forgets that an environment could not be read, so that choosing it again tries again. */
    retry(id: string) { if (!loading.has(id)) failed.delete(id); },
    /** The name of the image of your own, if there is one. */
    get customName() { return customName; },
    /**
     * Reads an image of your own (a panorama twice as wide as high, or a
     * square light probe: Radiance .hdr, JPEG or PNG), keeps it on this
     * computer and makes it the 'custom' environment. False when another
     * was chosen while this one was read: that one is used.
     */
    async load(file: File): Promise<boolean> {
      if (file.size > FILE_LIMIT) throw new Error('Choose an environment smaller than 200 MB (a 4k panorama is about 30 MB)');
      const hdr = /\.(hdr|rgbe|pic)$/i.test(file.name), mine = ++loads;
      // (A probe is unwrapped, any other shape but a panorama's refused; its panorama is kept on this computer.)
      const job: EnvironmentJob = hdr ? { bytes: await file.arrayBuffer(), width: READ_WIDTH, anyShape: true, keep: true } : { picture: await decodePicture(file), anyShape: true, keep: true };
      // (Another was chosen while this one was read: that one is used.)
      if (mine !== loads) return false;
      const read = reader ? await reader(job) : readEnvironment(job);
      if (mine !== loads) return false;
      maps.set('custom', read.map); failed.delete('custom');
      customName = file.name.slice(0, 200);
      try {
        localStorage.setItem(CUSTOM_KEY, JSON.stringify({ name: customName, hdr: toBase64(read.kept!) }));
        unkept = false;
      } catch {
        // This session only: and not an earlier image under this one's place next time.
        unkept = true;
        try { localStorage.removeItem(CUSTOM_KEY); } catch { /* Nothing to remove. */ }
      }
      onReady('custom');
      return true;
    },
  };
}
export type Environments = ReturnType<typeof createEnvironments>;
