import { setProperty, setValue } from './dom-sync';
import type { CageToolsState } from './cage-handles';
import type { CageTool } from './cage-tools';

// The Cage's tools in the Inspector (cage-tools.ts): a row that shows while a Cage's edges or faces are picked,
// with Crease (a number from 0 to 1) and Loop cut for edges, Extrude and Inset for faces. The handles
// (cage-handles.ts) say what each may do now; this file only shows it and passes the presses on.

/** What each button says of itself when it can be used. */
const TITLES: Record<CageTool, string> = {
  crease: 'How crisp the chosen edges are: 0 is smooth, 1 a sharp edge. Shift+E turns them crisp, or smooth again.',
  loop: 'Cuts a ring of new edges across the chosen edge, round every cell it passes, half way along. The form stays as it is until a point moves. L',
  extrude: 'Grows a new cell out of each chosen face, and chooses the new faces, ready to move. Shift+E',
  inset: 'Puts a border inside each chosen face, a quarter of its width, and chooses the faces within. The form stays as it is until a point moves. I',
};

/**
 * The tools' row. `root` holds `#cage-tools` (src/index.html.in). `use`: a tool's button was pressed. `crease`: a crease
 * was typed. Returns what the handles call with each change (cage-handles.ts, tools.show).
 */
export function createCageToolsView(root: ParentNode, use: (tool: CageTool) => void, crease: (weight: number) => void) {
  const row = root.querySelector<HTMLElement>('#cage-tools')!;
  const field = root.querySelector<HTMLElement>('#cage-crease-field')!, box = root.querySelector<HTMLInputElement>('#cage-crease')!;
  const buttons = (['loop', 'extrude', 'inset'] as const).map(tool => ({ tool, button: root.querySelector<HTMLButtonElement>(`#cage-tool-${tool}`)! }));
  for (const { tool, button } of buttons) button.onclick = () => use(tool);
  let shown: CageToolsState | null = null;
  box.onchange = () => {
    const typed = Number(box.value);
    // (Nothing typed, or no number from 0 to 1: the box says again what the edges have.)
    if (!box.value.trim() || !(typed >= 0 && typed <= 1)) { setValue(box, shown?.crease === undefined ? '' : String(shown.crease)); return; }
    crease(typed);
  };
  box.onkeydown = event => { if (event.key === 'Enter') { event.preventDefault(); box.blur(); } };
  return (state: CageToolsState | null) => {
    shown = state;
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
    for (const { tool, button } of buttons) {
      const offered = refusals.has(tool), refusal = refusals.get(tool);
      setProperty(button, 'hidden', !offered);
      setProperty(button, 'disabled', !!refusal);
      setProperty(button, 'title', refusal ?? TITLES[tool]);
    }
  };
}
