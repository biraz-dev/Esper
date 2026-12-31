import { setProperty, setValue } from './dom-sync';
import type { CageSymmetryState } from './cage-handles';
import { CAGE_AXES, type CageAxis } from './cage-symmetry';

// Symmetry in the Inspector (cage-symmetry.ts): a row that shows while a Cage's points, edges or faces can be picked,
// with a tick, the plane, and how many of them have a twin across it. The handles (cage-handles.ts) hold the
// settings; this file only shows them and passes the changes on.

/** The row. `root` holds `#cage-symmetry` (src/index.html.in). `set`: a setting was changed. Returns what the handles call
 * with each change (tools.showSymmetry): the state, or nothing while no Cage's points show. `done`: a change was made and
 * passed on (the page gives the keys back to the view, as after a change to soft selection: cage-soft-view.ts). */
export function createCageSymmetryView(root: ParentNode, set: (patch: { on?: boolean; axis?: CageAxis }) => void, done: () => void = () => {}) {
  const row = root.querySelector<HTMLElement>('#cage-symmetry'), on = root.querySelector<HTMLInputElement>('#cage-symmetry-on');
  const axis = root.querySelector<HTMLSelectElement>('#cage-symmetry-axis'), count = root.querySelector<HTMLElement>('#cage-symmetry-count');
  if (!row || !on || !axis) return () => {};
  on.onchange = () => { set({ on: on.checked }); done(); };
  // (A plane chosen is a plane wanted: Symmetry is on from there.)
  axis.onchange = () => { if ((CAGE_AXES as readonly string[]).includes(axis.value)) set({ axis: axis.value as CageAxis, on: true }); done(); };
  return (state: CageSymmetryState | null) => {
    setProperty(row, 'hidden', !state);
    if (!state) return;
    setProperty(on, 'checked', state.on); setValue(axis, state.axis);
    if (count) setProperty(count, 'textContent', !state.on ? '' : !state.twins ? `the two sides are not alike${state.better ? ` · across ${state.better.toUpperCase()} they are` : ''}`
      : state.twins < state.of ? `${state.twins} of ${state.of} ${state.part}s have a twin` : `every ${state.part} has a twin`);
  };
}
