import { CERAMIC_FAMILIES, CERAMIC_PRESETS, bakeCeramic, ceramicKey, parseCeramic, DEFAULT_CERAMIC, type CeramicSettings } from './ceramic';

/** A ceramic's ball, baked `side` pixels across into a canvas (for swatches:
 * the presets, the Clay pin). Unlit by the light ball: a ceramic as made. */
export function drawCeramicSwatch(canvas: HTMLCanvasElement, settings: CeramicSettings, side = canvas.width) {
  if (canvas.width !== side) { canvas.width = side; canvas.height = side; }
  const context = canvas.getContext('2d');
  if (!context) return;
  const image = context.createImageData(side, side);
  image.data.set(bakeCeramic(settings, side));
  context.putImageData(image, 0, 0);
}

/** The words for a finish: what a potter would call it. */
export function finishName(finish: number): string {
  return finish < 0.15 ? 'raw' : finish < 0.4 ? 'matte' : finish < 0.65 ? 'satin' : finish < 0.85 ? 'polished' : 'glossy';
}

/**
 * The Clay & glaze sheet: a ball showing the ceramic as the models do
 * (turned with the light), its starting points by family, the body's colour
 * and its finish, glaze, metal and lustre. Each change shows on the selected models at once
 * and is one step of undo; a slider or the colour picker moving shows quick
 * pictures until it is let go.
 */
export function createCeramicControls(options: {
  /** The ceramic to show: the selection's, else the one new models take. */
  current: () => CeramicSettings;
  /** Shows a ceramic on the selected models and makes it the one new models
   * take; `live` while a control moves (a quick picture, the edit open).
   * Returns the picture shown. */
  apply: (settings: CeramicSettings, live: boolean) => HTMLCanvasElement | null;
  /** The picture a ceramic shows, as made for the models (opening the sheet). */
  picture: (settings: CeramicSettings) => HTMLCanvasElement | null;
  /** Opens an edit (one step of undo), and closes it. */
  begin: () => void;
  end: () => void;
  /** Whether a ceramic can be changed now (not during another action). */
  canEdit: () => boolean;
  /** What a change applies to, in words. */
  target: () => string;
}) {
  const sheet = document.querySelector<HTMLDialogElement>('#ceramic-sheet')!;
  const ball = document.querySelector<HTMLCanvasElement>('#ceramic-ball')!;
  const color = document.querySelector<HTMLInputElement>('#ceramic-color')!;
  const AMOUNTS = ['finish', 'glaze', 'metal', 'lustre'] as const;
  const sliders = Object.fromEntries(AMOUNTS.map(key => [key, document.querySelector<HTMLInputElement>(`#ceramic-${key}`)!])) as Record<typeof AMOUNTS[number], HTMLInputElement>;
  const outputs = Object.fromEntries(AMOUNTS.map(key => [key, document.querySelector<HTMLOutputElement>(`#ceramic-${key}-value`)!])) as Record<typeof AMOUNTS[number], HTMLOutputElement>;
  const presets = document.querySelector<HTMLElement>('#ceramic-presets')!;
  const target = document.querySelector<HTMLElement>('#ceramic-target')!;
  let editing = false, frame = 0, picture: HTMLCanvasElement | null = null;

  const read = (): CeramicSettings => parseCeramic({
    color: color.value, ...Object.fromEntries(AMOUNTS.map(key => [key, Number(sliders[key].value) / 100])),
  }) ?? { ...DEFAULT_CERAMIC };
  function show(settings: CeramicSettings) {
    color.value = settings.color;
    for (const key of AMOUNTS) sliders[key].value = String(Math.round(settings[key] * 100));
    label(settings);
  }
  function label(settings: CeramicSettings) {
    for (const key of AMOUNTS) outputs[key].value = key === 'finish' ? finishName(settings.finish) : `${Math.round(settings[key] * 100)}%`;
    const key = ceramicKey(settings);
    for (const chip of Array.from(presets.querySelectorAll<HTMLButtonElement>('[data-ceramic-preset]'))) {
      const preset = CERAMIC_PRESETS.find(entry => entry.id === chip.dataset.ceramicPreset);
      chip.setAttribute('aria-pressed', String(!!preset && ceramicKey(preset) === key));
    }
  }
  // The ball: the picture the models show (turned with the light), round.
  function draw(source: HTMLCanvasElement | null = picture) {
    picture = source;
    const ratio = Math.max(1, Math.min(3, window.devicePixelRatio || 1)), side = Math.round((ball.clientWidth || 120) * ratio);
    if (ball.width !== side) { ball.width = side; ball.height = side; }
    const context = ball.getContext('2d');
    if (!context) return;
    context.clearRect(0, 0, side, side);
    if (!source) return;
    context.save();
    context.beginPath(); context.arc(side / 2, side / 2, side / 2 - ratio, 0, Math.PI * 2); context.clip();
    context.drawImage(source, 0, 0, side, side);
    context.restore();
  }

  // A control moving: quick pictures, at most one a frame, in one edit.
  function move() {
    const settings = read();
    label(settings);
    if (!options.canEdit()) return;
    if (!editing) { options.begin(); editing = true; }
    if (!frame) frame = requestAnimationFrame(() => { frame = 0; if (editing) draw(options.apply(read(), true)); });
  }
  // Let go: the ceramic's own picture, and the edit closed.
  function settle() {
    if (frame) { cancelAnimationFrame(frame); frame = 0; }
    if (!editing) {
      if (!options.canEdit()) { show(options.current()); return; }
      options.begin(); editing = true;
    }
    try { draw(options.apply(read(), false)); } finally { editing = false; options.end(); }
  }
  for (const slider of Object.values(sliders)) { slider.addEventListener('input', move); slider.addEventListener('change', settle); }
  color.addEventListener('input', move);
  color.addEventListener('change', settle);
  // (A colour picker closed without a change still ends what it showed.)
  color.addEventListener('blur', () => { if (editing) settle(); });
  sheet.addEventListener('close', () => { if (editing) settle(); });

  // The starting points, under their families' names.
  const groups = new Map(CERAMIC_FAMILIES.map(family => {
    const heading = document.createElement('h4'), group = document.createElement('div');
    heading.textContent = family.name; heading.id = `ceramic-family-${family.id}`;
    group.className = 'ceramic-family'; group.setAttribute('role', 'group'); group.setAttribute('aria-labelledby', heading.id);
    presets.append(heading, group);
    return [family.id, group];
  }));
  for (const preset of CERAMIC_PRESETS) {
    const chip = document.createElement('button');
    chip.type = 'button'; chip.dataset.ceramicPreset = preset.id; chip.title = `${preset.name}: ${preset.note}`;
    chip.setAttribute('aria-pressed', 'false');
    const swatch = document.createElement('canvas');
    swatch.width = swatch.height = 48; swatch.setAttribute('aria-hidden', 'true');
    const name = document.createElement('span');
    name.textContent = preset.name;
    chip.append(swatch, name);
    chip.addEventListener('click', () => {
      if (editing || !options.canEdit()) return;
      show(preset);
      options.begin();
      try { draw(options.apply(parseCeramic(preset)!, false)); } finally { options.end(); }
    });
    groups.get(preset.family)!.append(chip);
  }
  // The swatches are baked the first time the sheet opens (about 2 ms each).
  let swatches = false;
  function bakeSwatches() {
    if (swatches) return;
    swatches = true;
    for (const chip of Array.from(presets.querySelectorAll<HTMLButtonElement>('[data-ceramic-preset]'))) {
      const preset = CERAMIC_PRESETS.find(entry => entry.id === chip.dataset.ceramicPreset);
      if (preset) drawCeramicSwatch(chip.querySelector('canvas')!, preset, 48);
    }
  }

  function sync() {
    if (editing) return;
    const settings = options.current();
    show(settings);
    target.textContent = options.target();
    const enabled = options.canEdit();
    color.disabled = !enabled;
    for (const slider of Object.values(sliders)) slider.disabled = !enabled;
    for (const chip of Array.from(presets.querySelectorAll<HTMLButtonElement>('button'))) chip.disabled = !enabled;
    if (sheet.open) { bakeSwatches(); draw(options.picture(settings)); }
  }
  new ResizeObserver(() => { if (sheet.open) draw(); }).observe(ball);
  new MutationObserver(() => { if (sheet.open) sync(); }).observe(sheet, { attributes: true, attributeFilter: ['open'] });
  sync();
  return {
    /** Shows the selection's ceramic (or the one new models take), unless a control is moving. */
    sync,
    /** Whether a control is moving (its edit open). */
    get editing() { return editing; },
    /** The ball drawn again (the light turned its picture). */
    redraw() { if (sheet.open && !editing) draw(); },
  };
}
