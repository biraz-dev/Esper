import { setProperty, setValue } from './dom-sync';
import type { CageToolsState } from './cage-handles';
import type { CageTool } from './cage-tools';

// The Cage's tools in the Inspector (cage-tools.ts): a row that shows while a Cage's edges or faces are picked,
// with Crease (a number from 0 to 1), Loop cut and Slide (a slider) for edges, Extrude and Inset for faces. The handles
// (cage-handles.ts) say what each may do now; this file only shows it and passes the presses on.

/** What each button says of itself when it can be used. */
const TITLES: Record<CageTool, string> = {
  crease: 'How crisp the chosen edges are: 0 is smooth, 1 a sharp edge. Shift+E turns them crisp, or smooth again.',
  loop: 'Cuts a ring of new edges across the chosen edge, round every cell it passes, half way along. The form stays as it is until a point moves. L',
  extrude: 'Grows a new cell out of each chosen face, and chooses the new faces, ready to move. Shift+E. By hand: Shift+drag a chosen face, or the gizmo, with Move or Rotate.',
  inset: 'Puts a border inside each chosen face, an eighth of its width on each side, and chooses the faces within. The form stays as it is until a point moves. I. By hand, as wide as you like: Shift+drag a chosen face, or the gizmo, with Scale.',
};

/** What the Slide slider says of itself when it can be used. */
const SLIDE = 'Slides the loop through the chosen edges along the cage, towards the next loop on either side. Let go at either end and the loop is merged into the one it reached: the loop is gone, and the form stays as it was. Ctrl+Z undoes.';

/**
 * The tools' row. `root` holds `#cage-tools` (src/index.html.in). `use`: a tool's button was pressed. `crease`: a crease
 * was typed. `slide`: the Slide slider stands at so many percent (`done`: it was let go). Returns what the handles call
 * with each change (cage-handles.ts, tools.show).
 */
export function createCageToolsView(root: ParentNode, use: (tool: CageTool) => void, crease: (weight: number) => void,
  slide?: (percent: number, done: boolean) => void) {
  const row = root.querySelector<HTMLElement>('#cage-tools')!;
  const field = root.querySelector<HTMLElement>('#cage-crease-field')!, box = root.querySelector<HTMLInputElement>('#cage-crease')!;
  const buttons = (['loop', 'extrude', 'inset'] as const).map(tool => ({ tool, button: root.querySelector<HTMLButtonElement>(`#cage-tool-${tool}`)! }));
  for (const { tool, button } of buttons) button.onclick = () => use(tool);
  const slideField = root.querySelector<HTMLElement>('#cage-slide-field'), slider = root.querySelector<HTMLInputElement>('#cage-slide');
  let shown: CageToolsState | null = null;
  // `held`: the slider is being moved, from its first move until it is let go. `spent`: the slide ended under the hand
  // (it was refused, or Escape put the loop back), so the rest of this hold moves nothing.
  let held = false, spent = false;
  if (slider) {
    // Let go: the handles are told where, the slider goes back to its middle, ready for the next slide, and gives
    // up the focus, so that the Cage's keys work again.
    const letGo = () => {
      if (!held) return;
      const percent = Number(slider.value), tell = !spent;
      held = false; spent = false;
      setValue(slider, '0');
      if (tell) slide?.(percent, true);
      slider.blur?.();
    };
    slider.oninput = () => { if (spent) return; held = true; slide?.(Number(slider.value), false); };
    slider.onchange = letGo;
    slider.onblur = letGo;
    // (A key that would send the slider to an end at one press, and so merge a loop, is not taken.)
    slider.onkeydown = event => { if (['Home', 'End', 'PageUp', 'PageDown'].includes(event.key)) event.preventDefault(); };
    // A thumb dragged out and back to where it began tells of no change when let go: the pointer let go anywhere
    // ends the slide, as it ends the Scale slider's (main.ts).
    if (typeof window !== 'undefined') for (const type of ['pointerup', 'pointercancel'] as const) window.addEventListener(type, letGo, true);
  }
  box.onchange = () => {
    const typed = Number(box.value);
    // (Nothing typed, or no number from 0 to 1: the box says again what the edges have.)
    if (!box.value.trim() || !(typed >= 0 && typed <= 1)) { setValue(box, shown?.crease === undefined ? '' : String(shown.crease)); return; }
    crease(typed);
  };
  box.onkeydown = event => { if (event.key === 'Enter') { event.preventDefault(); box.blur(); } };
  return (state: CageToolsState | null) => {
    shown = state;
    if (held && !state?.slide?.sliding) spent = true;
    setProperty(row, 'hidden', !state);
    if (!state) return;
    const refusals = new Map(state.tools.map(({ tool, refusal }) => [tool, refusal]));
    setProperty(field, 'hidden', state.part !== 'edge');
    const creaseRefused = refusals.get('crease');
    setProperty(box, 'disabled', !!creaseRefused);
    setProperty(field, 'title', creaseRefused ?? TITLES.crease);
    // (A box being typed in is left alone, as every number box is.)
    if (document.activeElement !== box) {
      setValue(box, state.crease === undefined ? '' : String(Number(state.crease.toFixed(3))));
      setProperty(box, 'placeholder', state.chosen && state.crease === undefined ? 'Mixed' : '');
    }
    if (slideField && slider) {
      setProperty(slideField, 'hidden', !state.slide || !slide);
      setProperty(slider, 'disabled', !!state.slide?.refusal);
      setProperty(slideField, 'title', state.slide?.refusal ?? SLIDE);
      // (No slide under way: the slider rests at its middle.)
      if (!state.slide?.sliding && slider.value !== '0') setValue(slider, '0');
    }
    for (const { tool, button } of buttons) {
      const offered = refusals.has(tool), refusal = refusals.get(tool);
      setProperty(button, 'hidden', !offered);
      setProperty(button, 'disabled', !!refusal);
      setProperty(button, 'title', refusal ?? TITLES[tool]);
    }
  };
}
