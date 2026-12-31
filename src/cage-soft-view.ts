import { setProperty, setValue } from './dom-sync';
import { createStrengthBox } from './soft-strength';
import { SOFT_CURVES, SOFT_CURVE_NAMES, type SoftCurve, type SoftSettings } from './cage-soft';

// Soft selection in the Inspector (cage-soft.ts): a row that shows while a Cage's points, edges or faces can be
// picked, with a tick, the reach in millimetres and the falloff curve. The handles (cage-handles.ts) hold the
// settings; this file only shows them and passes the changes on.

/** What the row shows: the settings, how many points are carried along now, and whether Symmetry is on, when a soft move
 * moves the points themselves (a Field holds one side's). */
export type CageSoftState = SoftSettings & { carried: number; mirrored?: boolean };

const TITLE = 'Soft selection: the points near what you choose move with it, less the farther they lie. B switches it; B held and dragged in the view sets the reach (sideways) or the strength (up and down).';

/** The row. `root` holds `#cage-soft` (src/index.html.in). `set`: a setting was changed. Returns what the handles
 * call with each change (cage-handles.ts, tools.showSoft): the state, or nothing while no Cage's points show.
 * `done`: a change was made and passed on (the page gives the focus back to the view, so that B and the Cage's other
 * keys work at once: a key pressed with the focus on the tick or the list would be typed at it). */
export function createCageSoftView(root: ParentNode, set: (patch: Partial<SoftSettings> & { strength?: number }) => void, done: () => void = () => {}) {
  const row = root.querySelector<HTMLElement>('#cage-soft');
  const on = root.querySelector<HTMLInputElement>('#cage-soft-on'), reach = root.querySelector<HTMLInputElement>('#cage-soft-reach');
  const curve = root.querySelector<HTMLSelectElement>('#cage-soft-curve'), count = root.querySelector<HTMLElement>('#cage-soft-count');
  const leaves = root.querySelector<HTMLSelectElement>('#cage-soft-leaves'), way = root.querySelector<HTMLSelectElement>('#cage-soft-way');
  if (!row || !on || !reach || !curve) return () => {};
  if (!curve.options?.length) for (const name of SOFT_CURVES) {
    const option = document.createElement('option');
    option.value = name; option.textContent = SOFT_CURVE_NAMES[name];
    curve.append(option);
  }
  row.title = TITLE;
  const showStrength = createStrengthBox(root, '#cage-soft-strength', strength => set({ strength, on: true }), done);
  on.onchange = () => { set({ on: on.checked }); done(); };
  // (Enter in the box sets the reach, as it lets go of the page's other boxes: the change is told as the focus leaves.)
  reach.onkeydown = event => { if (event.key === 'Enter') { event.preventDefault(); done(); } };
  reach.onchange = () => { const value = Number(reach.value); if (Number.isFinite(value) && value > 0) set({ reach: value, on: true }); };
  curve.onchange = () => { if ((SOFT_CURVES as readonly string[]).includes(curve.value)) set({ curve: curve.value as SoftCurve }); done(); };
  if (way) way.onchange = () => { set({ along: way.value === 'surface' }); done(); };
  if (leaves) leaves.onchange = () => { set({ field: leaves.value !== 'points' }); done(); };
  return (state: CageSoftState | null) => {
    setProperty(row, 'hidden', !state);
    if (!state) return;
    setProperty(on, 'checked', state.on); showStrength();
    // (A reach being typed is left alone.)
    if ((root as Document).activeElement !== reach) setValue(reach, state.reach > 0 ? String(Number(state.reach.toPrecision(4))) : '');
    setValue(curve, state.curve);
    if (way) setValue(way, state.along ? 'surface' : 'volume');
    if (leaves) {
      setValue(leaves, state.field === false || state.mirrored ? 'points' : 'field'); setProperty(leaves, 'disabled', !!state.mirrored);
      if (state.mirrored) setProperty(leaves, 'title', 'With Symmetry on, a soft move moves the points themselves, on both sides, and leaves no Field.'); else leaves.removeAttribute('title');
    }
    if (count) setProperty(count, 'textContent', state.on ? state.carried ? `${state.carried} more point${state.carried === 1 ? '' : 's'}` : 'none in reach' : '');
  };
}
