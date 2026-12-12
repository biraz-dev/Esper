/**
 * How long the graphics card spends on a stretch of drawing, from WebGL 2's
 * EXT_disjoint_timer_query_webgl2 where the browser offers it (Stats → GPU
 * work per frame). One stretch is timed at a time; its result arrives a few
 * frames later, and one the card was interrupted during (a "disjoint"
 * period: a power change, another program) is dropped. Without the
 * extension nothing is measured, and `supported` says so. `onTiming` hears
 * each result as it arrives, with the `tag` its stretch was begun with (the
 * resolution a frame was drawn at, for moving-resolution.ts).
 */
type TimerQuery = { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number };
export type GPUTiming = { label: string; ms: number };

/** Timings kept per label, the latest last. */
const KEPT = 60;

export function createGPUTimer(gl: WebGL2RenderingContext | WebGLRenderingContext, onTiming?: (label: string, ms: number, tag: number | undefined) => void) {
  const webgl2 = typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext ? gl : null;
  let ext = webgl2 ? webgl2.getExtension('EXT_disjoint_timer_query_webgl2') as TimerQuery | null : null;
  // (`before`: begun before the last reset, its time not to be kept, though still heard.)
  let pending: { query: WebGLQuery; label: string; tag?: number; before?: boolean }[] = [];
  let free: WebGLQuery[] = [];
  let active: WebGLQuery | null = null;
  const kept = new Map<string, number[]>();
  // A lost context takes its queries with it; a restored one is asked again.
  const canvas = gl.canvas as HTMLCanvasElement | OffscreenCanvas;
  canvas.addEventListener?.('webglcontextlost', () => { pending = []; free = []; active = null; });
  canvas.addEventListener?.('webglcontextrestored', () => {
    ext = webgl2 ? webgl2.getExtension('EXT_disjoint_timer_query_webgl2') as TimerQuery | null : null;
  });
  function collect() {
    if (!webgl2 || !ext) return;
    // Read the flag every time: it also clears it.
    const disjoint = webgl2.getParameter(ext.GPU_DISJOINT_EXT) as boolean;
    while (pending.length && pending[0].query !== active) {
      const { query, label, tag, before } = pending[0];
      if (!webgl2.getQueryParameter(query, webgl2.QUERY_RESULT_AVAILABLE)) break;
      pending.shift();
      const nanoseconds = webgl2.getQueryParameter(query, webgl2.QUERY_RESULT) as number;
      free.push(query);
      if (disjoint || !Number.isFinite(nanoseconds)) continue;
      // (Begun before the last reset: kept out of the times Stats starts over with, but still heard, as it
      // always was: the resolution while moving learns from each frame it drew, whatever the setting.)
      if (!before) {
        const list = kept.get(label) ?? [];
        list.push(nanoseconds / 1e6);
        if (list.length > KEPT) list.shift();
        kept.set(label, list);
      }
      onTiming?.(label, nanoseconds / 1e6, tag);
    }
  }
  return {
    get supported() { return !!ext; },
    /** Starts timing under `label`, unless a stretch is already being timed. */
    begin(label: string, tag?: number) {
      if (!webgl2 || !ext || active) return;
      collect();
      // Results the card never returns would pile up: drop the oldest.
      if (pending.length > 8) { const stale = pending.shift()!; webgl2.deleteQuery(stale.query); }
      const query = free.pop() ?? webgl2.createQuery();
      if (!query) return;
      webgl2.beginQuery(ext.TIME_ELAPSED_EXT, query);
      active = query; pending.push({ query, label, tag });
    },
    end() {
      if (!webgl2 || !ext || !active) return;
      webgl2.endQuery(ext.TIME_ELAPSED_EXT);
      active = null;
    },
    /** The median of the latest timings under `label`, in ms, or null before any. */
    median(label: string): number | null {
      collect();
      const list = kept.get(label);
      if (!list?.length) return null;
      const sorted = [...list].sort((a, b) => a - b), middle = sorted.length >> 1;
      return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
    },
    /** Forgets what was measured (the display changed), and what was drawn before whose time is still to come
     * (`onTiming` still hears that as it comes). */
    reset() { kept.clear(); for (const stretch of pending) stretch.before = true; },
  };
}
