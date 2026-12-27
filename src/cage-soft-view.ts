import { setProperty, setValue } from './dom-sync';
import { SOFT_CURVES, SOFT_CURVE_NAMES, type SoftCurve, type SoftSettings } from './cage-soft';

// Soft selection in the Inspector (cage-soft.ts): a row that shows while a Cage's points, edges or faces can be
// picked, with a tick, the reach in millimetres and the falloff curve. The handles (cage-handles.ts) hold the
// settings; this file only shows them and passes the changes on.

/** What the row shows: the settings, and how many points are carried along now. */
export type CageSoftState = SoftSettings & { carried: number };

const TITLE = 'Soft selection: the points near what you choose move with it, less the farther they lie. B switches it; B held and dragged in the view sets the reach.';

/** The row. `root` holds `#cage-soft` (src/index.html.in). `set`: a setting was changed. Returns what the handles
 * call with each change (cage-handles.ts, tools.showSoft): the state, or nothing while no Cage's points show. */
export function createCageSoftView(root: ParentNode, set: (patch: Partial<SoftSettings>) => void) {
  const row = root.querySelector<HTMLElement>('#cage-soft');
  const on = root.querySelector<HTMLInputElement>('#cage-soft-on'), reach = root.querySelector<HTMLInputElement>('#cage-soft-reach');
  const curve = root.querySelector<HTMLSelectElement>('#cage-soft-curve'), count = root.querySelector<HTMLElement>('#cage-soft-count');
  if (!row || !on || !reach || !curve) return () => {};
  if (!curve.options?.length) for (const name of SOFT_CURVES) {
    const option = document.createElement('option');
    option.value = name; option.textContent = SOFT_CURVE_NAMES[name];
    curve.append(option);
  }
  row.title = TITLE;
  on.onchange = () => set({ on: on.checked });
  reach.onchange = () => { const value = Number(reach.value); if (Number.isFinite(value) && value > 0) set({ reach: value, on: true }); };
  curve.onchange = () => { if ((SOFT_CURVES as readonly string[]).includes(curve.value)) set({ curve: curve.value as SoftCurve }); };
  return (state: CageSoftState | null) => {
    setProperty(row, 'hidden', !state);
    if (!state) return;
    setProperty(on, 'checked', state.on);
    // (A reach being typed is left alone.)
    if ((root as Document).activeElement !== reach) setValue(reach, state.reach > 0 ? String(Number(state.reach.toPrecision(4))) : '');
    setValue(curve, state.curve);
    if (count) setProperty(count, 'textContent', state.on ? state.carried ? `${state.carried} more point${state.carried === 1 ? '' : 's'}` : 'none in reach' : '');
  };
}
