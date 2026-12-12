import * as THREE from 'three';
import { bakeCeramic, ceramicBase, ceramicKey, enlarge, parseCeramic, DEFAULT_CERAMIC, DEFAULT_STUDIO, type CeramicBase, type CeramicSettings, type Studio } from './ceramic';

// Ceramic surfaces as materials: each look's matcap (ceramic.ts bakes it) is
// made once and shared by every material showing it, baked with the studio
// (the light ball's key, the fill, the rim and the environment; light.ts).
// When the studio changes the pictures shown are baked again: quickly while
// a light moves, in full once it settles; the others when next shown. A
// model's material keeps its settings in `userData.ceramic`, so its copies
// (duplicates, cut pieces, clones) keep them too.

/** A ceramic matcap's side, as the other matcaps' (materials.ts). */
export const CERAMIC_SIZE = 256;
/** While a slider or a light moves, pictures are baked at this side (a
 * quarter of the pixels: about 6 ms rather than 24) and drawn up. */
const LIVE_SIZE = 128;
/** Pictures no model shows, kept for undo and second thoughts: at most this many. */
const SPARE = 16;
/** While a light moves, at most this many pictures are baked again a frame
 * (the most recently used): the others follow once it settles. */
const QUICK_LIMIT = 3;
/** An entry's `baked` while the graphics card's picture is what its texture shows, its canvas still to be drawn. */
const PAINTED = -3;

/** A material's ceramic settings, or null when it shows no ceramic. */
export function ceramicOf(material: THREE.Material | THREE.Material[]): CeramicSettings | null {
  const first = Array.isArray(material) ? material[0] : material;
  return first ? parseCeramic(first.userData.ceramic) : null;
}

export function createCeramicLibrary(options: {
  /** A picture no model shows was baked in its turn after the studio settled (the matcaps an environment lights). */
  onLater?: () => void;
  /** Lights a picture into its texture on the graphics card (ceramic-gpu.ts), or says it cannot (false). Its
   * canvas is not drawn: the processor's bake draws that once the studio settles. */
  paint?: (texture: THREE.Texture, settings: CeramicSettings, studio: Studio) => boolean;
} = {}) {
  /** `baked`: the studio it was baked with (its count), -1 a quick picture to
   * settle; `turn`: when it last had a quick picture since the studio
   * settled (0: not yet), by which those shown take turns while a light moves;
   * `base`: what the lights do not change of its quick picture (ceramic.ts
   * bakeCeramic), kept while a light moves so that each frame costs only the
   * lights' own terms, and let go when the studio settles. */
  type Entry = { texture: THREE.CanvasTexture; settings: CeramicSettings; used: number; baked: number; turn: number; base?: CeramicBase };
  const entries = new Map<string, Entry>();
  // Matcaps of others' making, baked here while an environment lights them
  // (adopt): kept by their texture, never let go by prune.
  const adopted = new Map<THREE.CanvasTexture, Entry>();
  let clock = 0, turns = 0, live: THREE.CanvasTexture | null = null, studio: Studio = DEFAULT_STUDIO, version = 0, later = 0;
  const blank = () => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = CERAMIC_SIZE;
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    return texture;
  };
  const draw = (texture: THREE.CanvasTexture, data: Uint8ClampedArray) => {
    const canvas = texture.image as HTMLCanvasElement, context = canvas.getContext('2d')!, image = context.createImageData(canvas.width, canvas.height);
    image.data.set(data); context.putImageData(image, 0, 0);
    texture.needsUpdate = true;
  };
  const picture = (settings: CeramicSettings, quick: boolean, base?: CeramicBase) => quick
    ? enlarge(bakeCeramic(settings, LIVE_SIZE, studio, base), LIVE_SIZE, CERAMIC_SIZE) : bakeCeramic(settings, CERAMIC_SIZE, studio);
  /** A ceramic's matcap: made the first time, shared after (baked again if the studio has changed since). */
  function texture(settings: CeramicSettings): THREE.CanvasTexture {
    const key = ceramicKey(settings);
    let entry = entries.get(key);
    if (!entry) { entry = { texture: blank(), settings: { ...settings }, used: 0, baked: -2, turn: 0 }; entries.set(key, entry); }
    if (entry.baked !== version) { draw(entry.texture, picture(entry.settings, false)); entry.baked = version; }
    entry.used = ++clock;
    return entry.texture;
  }
  /** Bakes the stalest picture still to settle in full, and comes back for the next: the adopted pictures no
   * model shows, and those the graphics card painted, whose canvases are still the last studio's. */
  function settleLater() {
    const waits = (entry: Entry) => entry.baked !== version && (adopted.get(entry.texture as THREE.CanvasTexture) === entry || entry.baked === PAINTED && entries.get(ceramicKey(entry.settings)) === entry);
    const stale = [...entries.values(), ...adopted.values()].filter(waits);
    if (!stale.length) return;
    later = setTimeout(() => {
      later = 0;
      const entry = stale.find(waits);
      if (entry) { draw(entry.texture, picture(entry.settings, false)); entry.baked = version; options.onLater?.(); }
      settleLater();
    }, 0) as unknown as number;
  }
  return {
    texture,
    /** A new material showing a ceramic, its settings kept with it. */
    material(settings: CeramicSettings = DEFAULT_CERAMIC): THREE.MeshMatcapMaterial {
      const material = new THREE.MeshMatcapMaterial({ matcap: texture(settings) });
      material.userData.ceramic = { ...settings };
      return material;
    },
    /**
     * The picture to show while a slider moves: one texture, drawn again
     * from a quick, smaller bake each time. The edit's end shows the
     * ceramic's own matcap (`texture`).
     */
    live(settings: CeramicSettings): THREE.CanvasTexture {
      live ??= blank();
      draw(live, picture(settings, true));
      return live;
    },
    /**
     * Lights the ceramics with another studio. The pictures `shown` are
     * baked again at once; the others when next shown. `quick`, while a light
     * moves: small pictures, of the few most recently used (QUICK_LIMIT),
     * all settled by the next call that is not quick. `cardOnly` (the view
     * turning in an environment that stays put: a studio a frame): only what
     * the graphics card paints is lit anew, the rest by the next call
     * without it. Returns whether any picture changed.
     */
    setStudio(next: Studio, shown: Set<THREE.Texture | null>, quick: boolean, cardOnly = false): boolean {
      studio = next; version++;
      let changed = false, budget = quick ? QUICK_LIMIT : Infinity;
      // (While a light moves, those shown take turns: the ones longest
      // without a quick picture first, and of those the most recently used.)
      for (const entry of [...entries.values(), ...adopted.values()].sort((a, b) => a.turn - b.turn || b.used - a.used)) {
        // (Settled: the quick pictures' bases are let go, a megabyte or so each.)
        if (!quick) { entry.turn = 0; entry.base = undefined; }
        if (!shown.has(entry.texture)) continue;
        // On the graphics card where it can be: every picture shown, at full size, in this frame, a light
        // moving or settled. Its canvas follows once the studio settles, in its turn (settleLater).
        if (options.paint?.(entry.texture, entry.settings, studio)) { entry.baked = PAINTED; entry.base = undefined; changed = true; continue; }
        if (cardOnly || budget-- <= 0) continue;
        draw(entry.texture, picture(entry.settings, quick, quick ? entry.base ??= ceramicBase() : undefined)); entry.baked = quick ? -1 : version; changed = true;
        if (quick) entry.turn = ++turns;
      }
      // Settled: the adopted pictures no model shows follow, one at a time
      // (a pin shows each; a model may take one at any moment).
      if (later) { clearTimeout(later); later = 0; }
      if (!quick) settleLater();
      return changed;
    },
    /**
     * Takes a matcap of another's making to bake in the studio's light, as
     * `settings` (an environment lights the hand-drawn matcaps: ceramic.ts
     * MATCAP_STAND_INS). Baked by the next setStudio: at once if a model
     * shows it, else in its turn after.
     */
    adopt(texture: THREE.CanvasTexture, settings: CeramicSettings) {
      if (!adopted.has(texture)) adopted.set(texture, { texture, settings: { ...settings }, used: ++clock, baked: -2, turn: 0 });
    },
    /** Lets an adopted matcap go: its canvas is its owner's to draw again. */
    release(texture: THREE.CanvasTexture) { adopted.delete(texture); },
    /** Whether a matcap is baked here for another (adopt). */
    adopts(texture: THREE.Texture | null) { return !!texture && adopted.has(texture as THREE.CanvasTexture); },
    /** The studio the pictures are baked with. */
    get studio() { return studio; },
    /** A ceramic's picture `size` pixels across with the studio (the light sheet's ball). */
    preview(settings: CeramicSettings, size: number): Uint8ClampedArray { return bakeCeramic(settings, size, studio); },
    /** Lets go of pictures no model shows, beyond the few most recently used. */
    prune(shown: Set<THREE.Texture | null>) {
      const spare = [...entries].filter(([, entry]) => !shown.has(entry.texture)).sort((a, b) => a[1].used - b[1].used);
      for (const [key, entry] of spare.slice(0, Math.max(0, spare.length - SPARE))) {
        entry.texture.dispose(); entries.delete(key);
      }
    },
    /** How many ceramic matcaps are kept. */
    get size() { return entries.size; },
  };
}
export type CeramicLibrary = ReturnType<typeof createCeramicLibrary>;
