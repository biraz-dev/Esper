import { DEFAULT_RELIEF, reliefRefusal, type ReliefOptions } from './relief';
import { showBox } from './box-presses';

// Emboss: a relief of the selection on the workplane. Values persist for the session.
export function createReliefDialog(options: { onCreate: (settings: ReliefOptions) => void; isBusy: () => boolean }) {
  const dialog = document.createElement('dialog');
  dialog.id = 'relief-dialog';
  dialog.setAttribute('aria-label', 'Emboss');
  dialog.innerHTML = `<form method="dialog" class="option-fields">
    <div class="panel-heading"><h2>Emboss</h2></div>
    <p class="options-hint">Looks down the workplane at the selected design and turns its heights into a relief on a plate. Pair it with Contour's cookie cutter for the same outline.</p>
    <label>Method <select id="relief-method" aria-label="Emboss method">
      <option value="squash">Squashed SDF (live, editable)</option><option value="heightmap">Height map (mesh)</option></select></label>
    <small id="relief-method-hint"></small>
    <label>Relief depth <input id="relief-depth" type="number" min="0" max="1000000" step="0.05" aria-label="Relief depth" title="The design's full height, squeezed to this"></label>
    <label>Plate thickness <input id="relief-base" type="number" min="0.000001" max="1000000" step="0.05" aria-label="Plate thickness"></label>
    <label>Margin <input id="relief-margin" type="number" min="0" max="1000000" step="0.05" aria-label="Plate margin"></label>
    <label>Plate <select id="relief-plate" aria-label="Plate shape">
      <option value="rectangle">Rectangle</option><option value="outline">Follows the outline</option></select></label>
    <label class="check"><input id="relief-mirror" type="checkbox"> Mirror (for a stamp)</label>
    <label class="check"><input id="relief-invert" type="checkbox"> Press in (deboss)</label>
    <label>Detail <select id="relief-detail" aria-label="Relief detail">
      <option value="150">Draft</option><option value="300">Fine</option><option value="600">Finest</option></select></label>
    <p id="relief-message" role="status" hidden></p>
    <div class="tools"><button id="relief-create" type="submit" value="create">Create</button><button type="submit" value="cancel">Cancel</button></div>
  </form>`;
  document.body.append(dialog);
  const field = <T extends HTMLElement>(id: string) => dialog.querySelector<T>(`#${id}`)!;
  const depth = field<HTMLInputElement>('relief-depth'), base = field<HTMLInputElement>('relief-base'), margin = field<HTMLInputElement>('relief-margin');
  const plate = field<HTMLSelectElement>('relief-plate'), mirror = field<HTMLInputElement>('relief-mirror'), invert = field<HTMLInputElement>('relief-invert');
  const detail = field<HTMLSelectElement>('relief-detail');
  const method = field<HTMLSelectElement>('relief-method'), hint = field<HTMLElement>('relief-method-hint');
  const message = field<HTMLElement>('relief-message');
  const explain = () => {
    hint.textContent = method.value === 'squash'
      ? 'A block of the outline, beside the original, with a copy of the design squashed into it. Everything stays editable SDF. Needs SDF objects (Convert to SDF for meshes).'
      : 'A mesh relief from the design\'s highest surface. Works with any objects.';
    field<HTMLElement>('relief-plate').closest('label')!.hidden = method.value === 'squash';
    field<HTMLElement>('relief-detail').closest('label')!.hidden = method.value === 'squash';
  };
  method.onchange = explain;
  let state: ReliefOptions = { ...DEFAULT_RELIEF };
  const read = (): ReliefOptions => ({
    method: method.value === 'heightmap' ? 'heightmap' : 'squash',
    depth: depth.valueAsNumber, base: base.valueAsNumber, margin: margin.valueAsNumber,
    plate: plate.value === 'outline' ? 'outline' : 'rectangle', mirror: mirror.checked, invert: invert.checked, detail: Number(detail.value),
  });
  dialog.addEventListener('close', () => {
    if (dialog.returnValue !== 'create') return;
    const next = read();
    if (reliefRefusal(next)) return;
    state = next;
    options.onCreate(state);
  });
  // Commit typed expressions before the form closes. (Its boxes are text
  // fields, upgradeNumberInput, so nothing holds them to their min: a size
  // Emboss cannot take keeps the dialog open, saying why.)
  field<HTMLButtonElement>('relief-create').addEventListener('click', event => {
    for (const input of [depth, base, margin]) input.dispatchEvent(new Event('change'));
    const refused = reliefRefusal(read());
    message.textContent = refused ?? ''; message.hidden = !refused;
    if (refused) event.preventDefault();
  });
  return {
    open() {
      if (options.isBusy()) return;
      depth.value = String(state.depth); base.value = String(state.base); margin.value = String(state.margin);
      method.value = state.method; explain();
      plate.value = state.plate; mirror.checked = state.mirror; invert.checked = state.invert; detail.value = String(state.detail);
      message.textContent = ''; message.hidden = true;
      // (A close with no value, Escape or the back gesture, keeps the last answer: an earlier Create must not make another.)
      dialog.returnValue = '';
      showBox(dialog);
    },
  };
}
