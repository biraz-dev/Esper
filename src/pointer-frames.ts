// Which pointer moves ask the view for a frame. Every input once asked for
// one, and marked the scene changed with it. But a pointer's bare move
// changes nothing drawn unless something in the view follows it: a shape
// being placed on a surface, a curve, a polygon or a line cut being drawn.
// The gizmo asks for its own frame when the handle under the pointer changes
// (tools.ts); nothing else in the view lights up under a pointer. Each move
// answered needlessly drew the whole scene again, and kept a resting view
// from reusing its picture while its occlusion and shadows refine.

/** A pointer move, as far as the view is concerned: whether it is over the
 * view itself, the buttons held, and whether something drawn in the view
 * follows a bare pointer just now (a placement, a drawing). */
export type PointerMove = { overView: boolean; buttons: number; follows?: boolean };

export function createPointerFrames() {
  // (The first move is always answered: what the page last drew for the pointer is not known.)
  let answered = true;
  return {
    /** Whether a move wants a frame: with a button held (a drag, in the view
     * or carried over a panel, a slider), over the view while something
     * there follows the pointer, or the first move after either (what the
     * pointer showed in the view is put away). */
    wants({ overView, buttons, follows = false }: PointerMove): boolean {
      const now = buttons !== 0 || (overView && follows), wanted = now || answered;
      answered = now;
      return wanted;
    },
  };
}

// A key held down repeats its keydown (some thirty times a second). A
// modifier's repeats change nothing after its first press: no binding is a
// bare modifier (hotkeys.ts), and what follows one held (the gizmo's planes,
// a cut's snapping, Ctrl+Shift for the cut tools) takes the first press
// alone. Each repeat once drew the whole scene again for the same picture.
const MODIFIERS = new Set(['Shift', 'Control', 'Alt', 'Meta', 'AltGraph', 'OS', 'Fn', 'Hyper', 'Super']);

/** Whether a keydown asks the view for a frame: every key's, but a held modifier's repeats. */
export function keyWantsFrame(event: Pick<KeyboardEvent, 'key' | 'repeat'>): boolean {
  return !(event.repeat && MODIFIERS.has(event.key));
}
