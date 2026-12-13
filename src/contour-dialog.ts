import { contourRefusal, DEFAULT_CONTOUR, type ContourOptions } from './contour';
import { showBox } from './box-presses';

// Contour: flatten the selection onto the workplane and extrude its outline,
// solid or as a cookie cutter's wall. Values persist for the session.
export function createContourDialog(options: { onCreate: (settings: ContourOptions) => void; isBusy: () => boolean }) {
  const dialog = document.createElement('dialog');
  dialog.id = 'contour-dialog';
  dialog.setAttribute('aria-label', 'Contour');
  dialog.innerHTML = `<form method="dialog" class="option-fields">
    <div class="panel-heading"><h2>Contour</h2></div>
    <p class="options-hint">Flattens the selected objects onto the workplane, looking down its normal, and extrudes their outline.</p>
    <label>Make <select id="contour-mode" aria-label="Contour result">
      <option value="extrusion">Solid extrusion</option><option value="cutter">Cookie cutter (wall)</option></select></label>
    <label>Height <input id="contour-height" type="number" min="0.000001" max="1000000" step="0.1" aria-label="Contour height"></label>
    <label id="contour-wall-label">Wall <input id="contour-wall" type="number" min="0.000001" max="1000000" step="0.01" aria-label="Cookie cutter wall" title="Grows outward from the outline, so the inside fits snugly around the form"></label>
    <label>Offset <input id="contour-offset" type="number" min="-1000000" max="1000000" step="0.01" data-step="0.1" aria-label="Contour offset" title="Grow (positive) or shrink (negative) the outline, e.g. for clearance"></label>
    <label>Detail <select id="contour-detail" aria-label="Contour detail">
      <option value="200">Draft</option><option value="400">Fine</option><option value="800">Finest</option></select></label>
    <p id="contour-message" role="status"></p>
    <div class="tools"><button id="contour-create" type="submit" value="create">Create</button><button id="contour-cancel" type="submit" value="cancel">Cancel</button></div>
  </form>`;
  document.body.append(dialog);
  const field = <T extends HTMLElement>(id: string) => dialog.querySelector<T>(`#${id}`)!;
  const mode = field<HTMLSelectElement>('contour-mode'), height = field<HTMLInputElement>('contour-height');
  const wall = field<HTMLInputElement>('contour-wall'), offset = field<HTMLInputElement>('contour-offset');
  const detail = field<HTMLSelectElement>('contour-detail'), message = field<HTMLElement>('contour-message');
  let state: ContourOptions = { ...DEFAULT_CONTOUR };
  function show() {
    mode.value = state.mode; height.value = String(state.height); wall.value = String(state.wall);
    offset.value = String(state.offset); detail.value = String(state.detail);
    field<HTMLElement>('contour-wall-label').hidden = state.mode !== 'cutter';
    message.textContent = '';
  }
  mode.onchange = () => { field<HTMLElement>('contour-wall-label').hidden = mode.value !== 'cutter'; };
  // (A solid extrusion hides the Wall box: a wall there that a cutter could
  // not take leaves the last one taken, for the next cutter.)
  const read = (): ContourOptions => {
    const cutter = mode.value === 'cutter', typed = wall.valueAsNumber;
    return {
      mode: cutter ? 'cutter' : 'extrusion',
      height: height.valueAsNumber, wall: cutter || (Number.isFinite(typed) && typed > 0) ? typed : state.wall, offset: offset.valueAsNumber, detail: Number(detail.value),
    };
  };
  dialog.addEventListener('close', () => {
    if (dialog.returnValue !== 'create') return;
    const next = read();
    if (contourRefusal(next)) return;
    state = next;
    options.onCreate(state);
  });
  // Commit a typed expression before the form closes. (Its boxes are text
  // fields, upgradeNumberInput, so nothing holds them to their min: a size
  // Contour cannot take keeps the dialog open, saying why.)
  field<HTMLButtonElement>('contour-create').addEventListener('click', event => {
    for (const input of [height, wall, offset]) input.dispatchEvent(new Event('change'));
    const refused = contourRefusal(read());
    message.textContent = refused ?? '';
    if (refused) event.preventDefault();
  });
  return {
    open() {
      if (options.isBusy()) return;
      show();
      // (A close with no value, Escape or the back gesture, keeps the last answer: an earlier Create must not make another.)
      dialog.returnValue = '';
      showBox(dialog);
    },
  };
}
