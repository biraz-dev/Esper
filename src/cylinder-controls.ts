import type { CylinderParameters } from './cylinder';
import { typedText } from './number-input';

// Parameter edits change the primitive, independently of the object's transform.
export function createCylinderControls(callbacks: {
  onStart: () => void;
  onChange: (patch: Partial<CylinderParameters>) => void;
  onEnd: () => void;
  isBusy: () => boolean;
}) {
  const panel = document.querySelector<HTMLElement>('#cylinder-controls')!;
  const fields: [keyof CylinderParameters, string][] = [
    ['topRadius', 'top-radius'], ['bottomRadius', 'bottom-radius'], ['height', 'height'],
    ['facets', 'facets'], ['topBevel', 'top-bevel'], ['bottomBevel', 'bottom-bevel'], ['sweep', 'sweep'],
  ];
  const inputs = fields.map(([key, id]) => ({ key, input: document.querySelector<HTMLInputElement>(`#cylinder-${id}`)! }));
  let latest: CylinderParameters | null = null;
  let editing: HTMLInputElement | null = null;

  function write(input: HTMLInputElement, key: keyof CylinderParameters) {
    if (latest) input.value = String(Number(latest[key].toFixed(4)));
    input.setAttribute('aria-invalid', 'false');
  }
  function finish() {
    if (!editing) return;
    const field = inputs.find(field => field.input === editing)!;
    editing = null;
    write(field.input, field.key);
    callbacks.onEnd();
  }
  function begin(input: HTMLInputElement) {
    if (editing === input) return;
    finish();
    if (!latest || callbacks.isBusy()) return;
    editing = input;
    callbacks.onStart();
  }
  for (const { key, input } of inputs) {
    input.onfocus = () => begin(input);
    input.onblur = finish;
    input.onkeydown = event => {
      if (event.key === 'Enter') { event.preventDefault(); input.blur(); }
    };
    const apply = () => {
      if (!latest || callbacks.isBusy()) return;
      begin(input);
      const value = input.valueAsNumber;
      const valid = Number.isFinite(value) && value >= Number(input.min) && value <= Number(input.max);
      input.setAttribute('aria-invalid', String(!valid));
      if (valid) callbacks.onChange({ [key]: key === 'facets' ? Math.round(value) : value });
      // Programmatic or accessibility edits without focus still form one edit.
      if (document.activeElement !== input) finish();
    };
    input.oninput = apply;
    // (An arrow key's step, and a sum or a unit typed, reach the field as a
    // change, the number in place by then; an entry it refused is none:
    // number-input.ts.)
    input.onchange = () => { if (typedText(input) !== null) apply(); };
  }
  window.addEventListener('blur', finish);
  return {
    sync(params: CylinderParameters | null) {
      if (!params) finish();
      latest = params ? { ...params } : null;
      panel.hidden = !latest;
      if (!latest) return;
      for (const { key, input } of inputs) {
        input.disabled = callbacks.isBusy();
        if (input !== editing) write(input, key);
      }
    },
  };
}
