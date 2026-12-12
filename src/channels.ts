import type { Mesh } from 'three';
import { applyChannels, applyEach, channelValues, scrubRate, scrubValue, type Channel, type ChannelPatch } from './channel-math';
import { isPlainNumber, parseExpression, quantityOf, typedText, upgradeNumberInput } from './number-input';
import { withDescendants } from './hierarchy';
import type { SceneUnits } from './settings-math';
import { setAttribute, setProperty, setText, setValue } from './dom-sync';
import './panels.css';

type Options = {
  getTargets: () => Mesh[];
  getObjects: () => Mesh[];
  onStart: () => void;
  onChange: () => void;
  onEnd: () => void;
  isBusy: () => boolean;
  units: () => SceneUnits;
  /** Shift as a scrub starts: copy the selection, as Shift+drag on a handle
   * does, selecting the copies; whatever it returns comes back to
   * `abandonDuplicate` when the scrub changes nothing. */
  duplicate?: () => object | null;
  abandonDuplicate?: (duplicate: object) => void;
};

export function createChannels(options: Options) {
  const panel = document.createElement('section');
  panel.id = 'channels';
  panel.setAttribute('aria-label', 'Transform channels');
  panel.innerHTML = `<h3>Transform</h3>
    <p class="channel-hint">World position · Rotation in degrees</p>
    <div class="channel-fields"></div>
    <form class="channel-replace"><label for="channel-value">Set selected channels</label>
      <div><input id="channel-value" type="number" step="any" value="0" aria-label="Selected channel value"><button type="submit">Apply</button></div>
    </form><output id="channel-summary">No selection</output>`;
  document.querySelector('.workspace')!.append(panel);
  const fields = new Map<Channel, HTMLInputElement>();
  const buttons = new Map<Channel, HTMLButtonElement>();
  const groups = new Map<string, HTMLButtonElement>();
  let selected: Channel[] = [], scrubbing = false;
  const componentMode = () => options.getTargets().some(target => target.userData.latticePoint !== undefined || target.userData.curvePoint !== undefined || target.userData.polygonPoint !== undefined);
  const pivotMode = () => options.getTargets().some(target => target.userData.pivotOwner !== undefined);
  // Pivot frames have no scale or size; points have position alone.
  const scaling = (key: string) => key.startsWith('s') || key.startsWith('d');
  const selectedChannels = () => selected.filter(key => (!componentMode() || key.startsWith('p')) && (!pivotMode() || !scaling(key)));
  const pointHint = 'Points have position only; use the group gizmo for rotation/scale';
  function paintSelection() { sync(); }
  function allowed(patch: ChannelPatch) {
    if (componentMode()) patch = Object.fromEntries(Object.entries(patch).filter(([key]) => key.startsWith('p')));
    if (pivotMode()) patch = Object.fromEntries(Object.entries(patch).filter(([key]) => !scaling(key)));
    return patch;
  }
  // Proportional (the box in the Size row's heading): one scale or size
  // channel scales all three axes by the same factor. Remembered here.
  const PROPORTIONAL_KEY = 'esper-channel-proportional-v1';
  let proportional = false;
  try { proportional = localStorage.getItem(PROPORTIONAL_KEY) === 'on'; } catch { /* Optional browser preference. */ }
  function edit(patch: ChannelPatch) {
    if (options.isBusy() || !options.getTargets().length) return;
    patch = allowed(patch);
    if (!Object.keys(patch).length) return;
    options.onStart();
    applyChannels(options.getTargets(), options.getObjects(), patch, proportional);
    options.onChange(); options.onEnd(); sync();
  }
  // A relative edit ("+10 cm", "*= 2") applies to each object's own value,
  // so a mixed selection moves together, as one undo step. Every new value
  // is worked out before any is applied: a parent's move carries its
  // children, and a child read after that would get the change twice.
  function editRelative(keys: Channel[], apply: (current: number) => number) {
    const targets = options.getTargets();
    if (options.isBusy() || !targets.length) return;
    keys = keys.filter(key => key in allowed({ [key]: 0 }));
    if (!keys.length) return;
    options.onStart();
    const patches = targets.map(target => {
      const values = channelValues(target);
      return Object.fromEntries(keys.map(key => [key, apply(values[key])]));
    });
    applyEach(targets, options.getObjects(), patches, proportional);
    options.onChange(); options.onEnd(); sync();
  }
  // Evaluate a typed expression: arithmetic, units, or a relative change.
  // (An entry the field refused leaves nothing to apply: typedText.)
  function commit(input: HTMLInputElement, keys: Channel[]) {
    const text = typedText(input);
    if (text === null) { sync(); return; }
    if (isPlainNumber(text)) { edit(Object.fromEntries(keys.map(key => [key, Number(text)]))); return; }
    const parsed = parseExpression(text, quantityOf(input), options.units());
    if (!parsed.ok) {
      input.setCustomValidity(parsed.error); input.reportValidity();
      setTimeout(() => input.setCustomValidity(''), 2500);
      sync(); return;
    }
    if (parsed.relative) editRelative(keys, parsed.apply);
    else edit(Object.fromEntries(keys.map(key => [key, parsed.apply(0)])));
  }
  // Middle-drag on a channel (its field or its axis button) scrubs it: left
  // and right move its value (scrubRate), Alt twenty times slower, Ctrl in
  // whole steps (scrubStep). Shift as it starts scrubs a copy of the
  // selection. One undo step; Escape puts the values back. While it runs it
  // is a gesture, as a handle drag is (`scrubbing`): the mesher waits for it.
  function scrub(element: HTMLElement, key: Channel) {
    // A middle click must not paste the primary selection or start autoscroll.
    for (const type of ['mousedown', 'mouseup', 'auxclick'] as const) {
      element.addEventListener(type, event => { if (event.button === 1) event.preventDefault(); });
    }
    element.addEventListener('pointerdown', event => {
      if (event.button !== 1) return;
      event.preventDefault();
      if (fields.get(key)!.disabled || options.isBusy() || !options.getTargets().length || !(key in allowed({ [key]: 0 }))) return;
      const duplicate = event.shiftKey ? options.duplicate?.() ?? null : null;
      options.onStart();
      const targets = options.getTargets(), starts = targets.map(target => channelValues(target)[key]);
      // The exact transforms of all it moves (descendants follow): each move
      // starts from them, so nothing builds up over many moves, and putting
      // them back leaves no trace (not even a rounding change for undo).
      // One kept as its exact matrix (a turned shape squashed along another
      // axis, group-transform.ts) is drawn from that matrix, not its fields.
      const saved = withDescendants(targets, options.getObjects()).map(object =>
        ({ object, position: object.position.clone(), quaternion: object.quaternion.clone(), scale: object.scale.clone(),
          matrix: object.matrix.clone(), automatic: object.matrixAutoUpdate }));
      const restore = () => {
        for (const { object, position, quaternion, scale, matrix, automatic } of saved) {
          object.position.copy(position); object.quaternion.copy(quaternion); object.scale.copy(scale);
          object.matrixAutoUpdate = automatic;
          if (!automatic) object.matrix.copy(matrix);
          object.updateMatrixWorld(true);
        }
      };
      const pointer = event.pointerId;
      let last = event.clientX, travel = 0, moved = false, ended = false;
      const apply = (whole: boolean) => {
        restore();
        if (travel || whole) applyEach(targets, options.getObjects(), starts.map(start => ({ [key]: scrubValue(key, start, travel, whole) })), proportional);
        options.onChange(); sync();
      };
      const move = (moveEvent: PointerEvent) => {
        if (moveEvent.pointerId !== pointer) return;
        travel += (moveEvent.clientX - last) * scrubRate(key, moveEvent.altKey); last = moveEvent.clientX;
        moved ||= travel !== 0;
        apply(moveEvent.ctrlKey || moveEvent.metaKey);
      };
      const finish = (cancel: boolean) => {
        if (ended) return;
        ended = true; scrubbing = false;
        element.removeEventListener('pointermove', move); element.removeEventListener('pointerup', up); element.removeEventListener('pointercancel', lost);
        window.removeEventListener('keydown', escape, true);
        document.documentElement.classList.remove('channel-scrubbing');
        if (element.hasPointerCapture(pointer)) element.releasePointerCapture(pointer);
        if (cancel || !moved) { travel = 0; apply(false); }
        if (duplicate && (cancel || !moved)) options.abandonDuplicate?.(duplicate);
        options.onEnd(); sync();
      };
      const up = (upEvent: PointerEvent) => { if (upEvent.pointerId === pointer) finish(false); };
      const lost = (lostEvent: PointerEvent) => { if (lostEvent.pointerId === pointer) finish(true); };
      const escape = (keyEvent: KeyboardEvent) => { if (keyEvent.key === 'Escape') { keyEvent.preventDefault(); keyEvent.stopPropagation(); finish(true); } };
      element.setPointerCapture(pointer);
      scrubbing = true;
      document.documentElement.classList.add('channel-scrubbing');
      element.addEventListener('pointermove', move); element.addEventListener('pointerup', up); element.addEventListener('pointercancel', lost);
      window.addEventListener('keydown', escape, true);
    });
  }
  const container = panel.querySelector('.channel-fields')!;
  let proportionalBox: HTMLInputElement | null = null;
  for (const [prefix, label] of [['p', 'Position'], ['r', 'Rotation'], ['s', 'Scale'], ['d', 'Size']] as const) {
    const row = document.createElement('div'); row.className = 'channel-row';
    const title = document.createElement('button'); title.type = 'button'; title.className = 'channel-group'; title.textContent = label;
    title.title = `Select all ${label.toLowerCase()} channels`;
    groups.set(prefix, title);
    title.onclick = event => {
      const keys = ['x', 'y', 'z'].map(axis => `${prefix}${axis}` as Channel);
      selected = event.shiftKey || event.ctrlKey || event.metaKey ? [...new Set([...selected, ...keys])] : keys;
      paintSelection();
    };
    if (prefix === 'd') {
      // Size: the object's own extent times its scale, in scene units; the
      // heading holds the Proportional box, for Scale and Size alike.
      const heading = document.createElement('div'); heading.className = 'channel-heading';
      const box = document.createElement('label'); box.className = 'channel-proportional';
      box.title = 'Changing one Scale or Size axis changes all three in proportion';
      proportionalBox = document.createElement('input'); proportionalBox.type = 'checkbox'; proportionalBox.id = 'channel-proportional';
      proportionalBox.checked = proportional;
      proportionalBox.onchange = () => {
        proportional = proportionalBox!.checked;
        try { localStorage.setItem(PROPORTIONAL_KEY, proportional ? 'on' : 'off'); } catch { /* Optional browser preference. */ }
      };
      box.append(proportionalBox, ' Proportional');
      heading.append(title, box); row.append(heading);
    } else row.append(title);
    for (const axis of ['x', 'y', 'z']) {
      const key = `${prefix}${axis}` as Channel;
      const cell = document.createElement('div'); cell.className = 'channel-cell';
      const button = document.createElement('button'); button.type = 'button'; button.textContent = axis.toUpperCase(); button.dataset.channel = key;
      button.setAttribute('aria-label', `Select ${label} ${axis.toUpperCase()} channel`);
      button.onclick = event => {
        selected = event.shiftKey || event.ctrlKey || event.metaKey
          ? selected.includes(key) ? selected.filter(value => value !== key) : [...selected, key] : [key];
        paintSelection();
      };
      const input = document.createElement('input'); input.type = 'number'; input.step = 'any'; input.id = `channel-${key}`;
      input.setAttribute('aria-label', `${label} ${axis.toUpperCase()}`);
      upgradeNumberInput(input, options.units, { handlesRelative: true });
      input.onchange = () => {
        commit(input, [key]);
        if (input !== document.activeElement) sync();
      };
      input.onkeydown = event => { if (event.key === 'Enter') { event.preventDefault(); input.blur(); } };
      cell.append(button, input); row.append(cell); fields.set(key, input); buttons.set(key, button);
      scrub(input, key); scrub(button, key);
    }
    container.append(row);
  }
  panel.querySelector<HTMLFormElement>('form')!.onsubmit = event => {
    event.preventDefault();
    const input = panel.querySelector<HTMLInputElement>('#channel-value')!;
    if (!selected.length) return;
    commit(input, selectedChannels());
  };
  upgradeNumberInput(panel.querySelector<HTMLInputElement>('#channel-value')!, options.units, { handlesRelative: true });
  // Synced on every frame of a gesture: elements found once, and written
  // only where they change (dom-sync.ts).
  const hint = panel.querySelector('.channel-hint')!, replace = panel.querySelector<HTMLFormElement>('.channel-replace')!;
  const summary = panel.querySelector<HTMLOutputElement>('#channel-summary')!, submit = panel.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  const rows = new Map([...groups].map(([prefix, button]) => [prefix, button.closest<HTMLElement>('.channel-row')!]));
  const noSize = 'Nulls, paths and mirror or array helpers have no size of their own (a null\'s Scale is its display size)';
  function sync() {
    const targets = options.getTargets();
    const values = targets.map(channelValues);
    const busy = options.isBusy();
    const components = componentMode(), pivot = pivotMode();
    const active = selectedChannels();
    setText(hint, components
      ? 'Point position · W/E/R transforms the selected group'
      : pivot ? 'Pivot position and orientation · Geometry stays in place'
      : 'World position · Rotation in degrees');
    setProperty(replace, 'hidden', !active.length || !targets.length);
    setProperty(summary, 'hidden', !active.length || !targets.length);
    setText(summary, active.length
      ? `${active.map(key => key.toUpperCase()).join(', ')} selected` : 'Select channel labels to replace values');
    // Size only where some target has an extent of its own.
    const sized = values.filter(value => Number.isFinite(value.dx));
    for (const [prefix, button] of groups) {
      setProperty(rows.get(prefix)!, 'hidden', components && prefix !== 'p' || pivot && scaling(prefix));
      if (prefix === 's') setText(button, targets.length && targets.every(target => target.userData.kind === 'null') ? 'Display size' : 'Scale');
      const sizeless = prefix === 'd' && !sized.length;
      setProperty(button, 'disabled', busy || !values.length || (components && prefix !== 'p') || (pivot && scaling(prefix)) || sizeless);
      setProperty(button, 'title', busy ? 'Finish the active operation before editing channels' : pivot && scaling(prefix) ? 'Pivot frames have position and orientation only'
        : components && prefix !== 'p' ? pointHint : sizeless && values.length ? noSize : `Select all ${button.textContent!.toLowerCase()} channels`);
    }
    if (proportionalBox) {
      setProperty(proportionalBox, 'disabled', busy);
      if (proportionalBox.checked !== proportional) proportionalBox.checked = proportional;
    }
    for (const [key, input] of fields) {
      const sizeless = key.startsWith('d') && !sized.length;
      const unsupported = (components && !key.startsWith('p')) || (pivot && scaling(key)) || sizeless;
      setProperty(input, 'disabled', busy || !values.length || unsupported);
      setProperty(input, 'title', unsupported ? pivot ? 'Pivot frames have position and orientation only' : sizeless ? noSize : pointHint
        : busy ? 'Finish the active operation before editing channels' : '');
      const button = buttons.get(key)!;
      setProperty(button, 'disabled', input.disabled);
      setProperty(button, 'title', input.title);
      setAttribute(button, 'aria-pressed', String(active.includes(key)));
      if (unsupported) { setValue(input, ''); setProperty(input, 'placeholder', '—'); continue; }
      if (input === document.activeElement) continue;
      // Sizes of the targets that have one (a null among them shows none).
      const shown = key.startsWith('d') ? sized : values;
      const first = shown[0]?.[key];
      const mixed = shown.some(value => Math.abs(value[key] - first) > 1e-7);
      setValue(input, !shown.length || mixed ? '' : String(Math.round(first * 10000) / 10000));
      setProperty(input, 'placeholder', mixed ? 'Mixed' : '—');
    }
    setProperty(submit, 'disabled', busy || !values.length || !active.length);
  }
  paintSelection(); sync();
  return { element: panel, sync,
    /** Whether a channel is being scrubbed (middle-drag). */
    get scrubbing() { return scrubbing; } };
}
