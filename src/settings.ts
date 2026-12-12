import { DEFAULT_SETTINGS, normalizeSettings, SCENE_UNITS, settingsError, type EnvironmentSettings } from './settings-math';
import { defaultHelpers, helperLimit } from './performance-choices';
import './panels.css';

export type { EnvironmentSettings } from './settings-math';

/** Settings → Performance: kept in this browser (performance-choices.ts). */
export type PerformanceSettings = {
  /** Threads this machine reports. */
  cores: number;
  /** Helper workers chosen, or null for Auto. */
  helpers(): number | null; setHelpers(choice: number | null): void;
  /** Whether the GPU draws SDF shapes (Troubleshooting can say to draw their meshes). */
  pureSDF(): boolean; setPureSDF(on: boolean): void;
  /** Whether each group is drawn by its own compiled program (Troubleshooting can say to use the general shader). */
  compiledSDF(): boolean; setCompiledSDF(on: boolean): void;
  /** Whether converted meshes' grids are kept in this browser (Troubleshooting can say to convert afresh each time). */
  keepGrids(): boolean; setKeepGrids(on: boolean): void;
  /** Whether the resolution while moving steps up where the graphics card has the time (moving-resolution.ts). */
  sharperMoving(): boolean; setSharperMoving(on: boolean): void;
  /** Whether a converted mesh is drawn within the few boxes that hug its form (Troubleshooting can say to use its one box). */
  tightVolumes(): boolean; setTightVolumes(on: boolean): void;
};

export function createSettings(options: { onChange: (state: EnvironmentSettings) => void; isBusy?: () => boolean; performance?: PerformanceSettings;
  /** How the view turns: free tumble (tumble.ts) or the turntable. */
  orbit?: { tumble(): boolean; setTumble(on: boolean): void } }) {
  const storageKey = 'esper-environment-v1';
  let saved: Partial<EnvironmentSettings> = {};
  try { saved = JSON.parse(localStorage.getItem(storageKey) ?? '{}') ?? {}; } catch { /* Settings remain usable without storage. */ }
  const state = normalizeSettings(saved);
  const panel = document.createElement('dialog');
  panel.id = 'settings'; panel.className = 'dock-panel'; panel.hidden = true;
  panel.setAttribute('aria-label', 'Modeling environment settings');
  panel.innerHTML = `<div class="panel-heading"><h2>Settings</h2><button id="hide-settings" type="button" aria-label="Close settings">Close</button></div>
    <div id="settings-content" class="option-fields">
      <label>Grid size <input id="settings-grid-extent" type="number" min="0.001" max="1000000" step="any" aria-label="Grid size"></label>
      <label>Grid spacing <input id="settings-grid-spacing" type="number" min="0.000001" max="1000000" step="any" aria-label="Grid spacing"></label>
      <label>Scene units <select id="settings-units" aria-label="Scene units"></select></label>
      <small>Changing units does not resize objects. STL has no unit metadata.</small>
      <label>Camera near <input id="settings-camera-near" type="number" min="0.000001" max="1000000000" step="any" aria-label="Camera near clipping"></label>
      <label>Camera far <input id="settings-camera-far" type="number" min="0.00001" max="1000000000000" step="any" aria-label="Camera far clipping"></label>
      <small>Clipping applies to both cameras. Increase Near to improve depth precision.</small>
      <label class="settings-check" id="settings-tumble-row" hidden><input id="settings-free-tumble" type="checkbox"> Free tumble</label>
      <small id="settings-tumble-hint" hidden>Dragging turns the view about the screen itself, with no poles to stop at: over the top and on round, as a sculpt is turned in the hand. The horizon tilts with it; a view button (Front, Top, …) sets it level again. Off, the view turns like a turntable and stops looking straight up or straight down.</small>
      <label>Undo steps <input id="settings-undo-limit" type="number" min="0" max="1000" step="1" aria-label="Undo steps"></label>
      <small>Lowering the limit discards older history. Zero disables undo.</small>
      <p id="settings-message" role="status"></p><button id="reset-settings" type="button">Reset settings</button>
      <div id="settings-performance" class="option-fields" hidden>
        <h3>Performance</h3>
        <label>Helper threads <select id="settings-helpers" aria-label="Helper threads"></select></label>
        <small id="settings-helpers-hint"></small>
        <label class="settings-check"><input id="settings-sharper-moving" type="checkbox"> Sharper while moving (adapts to this machine)</label>
        <small>Where While moving is on Auto and has settled below full resolution, the picture is drawn sharper while you turn the view or drag, in steps up to full, for as long as the graphics card finishes each frame with time to spare on this screen; it steps back at once when a frame comes close to running late, and never goes below the resolution used without this. Stats shows the step in use. It needs a browser that reports the graphics card's time (Stats → GPU work per frame); without that, or with this off, nothing changes. Matrix and Analysis are drawn at full resolution while moving until frames come late, then a step lower; with this on, they step back up when the graphics card has time again (without it, a step up is tried now and then as you start to move).</small>
      </div>
      <details id="settings-troubleshooting" hidden>
        <summary>Troubleshooting</summary>
        <div class="option-fields">
          <label class="settings-check"><input id="settings-draw-meshes" type="checkbox"> Draw SDF shapes as meshes</label>
          <small>Only if this graphics card draws the shapes wrong. The graphics card draws SDF shapes straight from their formulas, still and moving, and they are meshed only to export them or for a command that reads their surfaces; this meshes them all and draws those meshes instead. To see the mesh an export writes, open Mesh Master. If the card cannot compile the shader, or resets while drawing it, the meshes show by themselves until the page is reloaded. Groups the card cannot draw always show their meshes, and Stats → Display says why. Among them: more than 48 shapes (16 on some graphics cards), more than 3 converted meshes, more than two sets of deformers or three deformers in all, or a shape under a radial array, a path array or Scatter.</small>
          <label class="settings-check"><input id="settings-general-shader" type="checkbox"> Draw SDF shapes with the general shader (slower)</label>
          <small>Only if shapes look wrong on the graphics card, and right with this on. Each group of shapes is otherwise drawn by its own program, compiled for it, several times faster; the general shader draws any group, as the display did before.</small>
          <label class="settings-check"><input id="settings-convert-afresh" type="checkbox"> Convert meshes again each time</label>
          <small>Only if a converted mesh looks wrong after its project is reopened. Converted meshes and the textures they are drawn from are otherwise kept in this browser, so a reopened project draws them without making them again. Ticking this forgets the ones kept.</small>
          <label class="settings-check"><input id="settings-tight-volumes" type="checkbox"> Tighter boxes for converted meshes</label>
          <small>Leave this on unless a converted mesh is drawn with a piece missing, or Stats shows more graphics work with it on than off. A converted mesh is drawn inside a box, and much of that box is empty air (beside a head's ears, say), which the graphics card searched all the same. With this on it searches only a few smaller boxes that hug the form; the picture is the same. Stats → To SDF boxes says how many are in use. Untick it to compare GPU work per frame against the one box, as it was before.</small>
        </div>
      </details>
    </div>`;
  document.querySelector('.workspace')!.append(panel);
  const show = document.querySelector<HTMLButtonElement>('#show-settings') ?? document.createElement('button');
  if (!show.isConnected) {
    show.id = 'show-settings'; show.type = 'button'; show.textContent = 'Settings';
    document.querySelector('header')!.append(show);
  }
  show.hidden = false; show.setAttribute('aria-controls', 'settings'); show.setAttribute('aria-expanded', 'false');
  panel.querySelector<HTMLButtonElement>('#hide-settings')!.onclick = () => {
    panel.hidden = true; show.setAttribute('aria-expanded', 'false'); show.focus();
  };
  show.onclick = () => { panel.hidden = !panel.hidden; show.setAttribute('aria-expanded', String(!panel.hidden)); sync(); };
  const unitSelect = panel.querySelector<HTMLSelectElement>('#settings-units')!;
  for (const unit of SCENE_UNITS) {
    const option = document.createElement('option'); option.value = unit;
    option.textContent = unit === 'units' ? 'Unitless' : unit; unitSelect.append(option);
  }
  const definitions = [
    ['gridExtent', 'settings-grid-extent'], ['gridSpacing', 'settings-grid-spacing'],
    ['cameraNear', 'settings-camera-near'], ['cameraFar', 'settings-camera-far'], ['undoLimit', 'settings-undo-limit'],
  ] as const;
  const message = panel.querySelector<HTMLElement>('#settings-message')!;
  function apply(next: EnvironmentSettings) {
    if (options.isBusy?.()) { sync(); return; }
    const error = settingsError(next);
    message.textContent = error ?? '';
    message.dataset.invalid = String(!!error);
    if (error) return;
    Object.assign(state, next);
    try { localStorage.setItem(storageKey, JSON.stringify(state)); } catch { /* Storage is optional. */ }
    options.onChange(state); sync();
  }
  for (const [key, id] of definitions) {
    const input = panel.querySelector<HTMLInputElement>(`#${id}`)!;
    input.onchange = () => {
      if (!input.value.trim() || !input.validity.valid) { message.textContent = 'Enter a valid value in the field.'; message.dataset.invalid = 'true'; return; }
      apply({ ...state, [key]: input.valueAsNumber });
    };
    input.onkeydown = event => { if (event.key === 'Enter') { event.preventDefault(); input.blur(); } };
  }
  unitSelect.onchange = () => apply({ ...state, units: unitSelect.value as EnvironmentSettings['units'] });
  panel.querySelector<HTMLButtonElement>('#reset-settings')!.onclick = () => apply({ ...DEFAULT_SETTINGS });
  function sync() {
    for (const [key, id] of definitions) {
      const input = panel.querySelector<HTMLInputElement>(`#${id}`)!;
      input.disabled = !!options.isBusy?.();
      if (input !== document.activeElement) input.value = String(state[key]);
    }
    unitSelect.value = state.units; unitSelect.disabled = !!options.isBusy?.();
    panel.querySelector<HTMLButtonElement>('#reset-settings')!.disabled = !!options.isBusy?.();
  }
  // Performance: Auto or a helper count.
  // How the view turns: free tumble, where the page offers it.
  const orbit = options.orbit;
  if (orbit) {
    const box = panel.querySelector<HTMLInputElement>('#settings-free-tumble')!;
    panel.querySelector<HTMLElement>('#settings-tumble-row')!.hidden = false; panel.querySelector<HTMLElement>('#settings-tumble-hint')!.hidden = false;
    box.onchange = () => orbit.setTumble(box.checked);
    const syncOrbit = () => { box.checked = orbit.tumble(); };
    syncOrbit();
    new MutationObserver(() => { if (!panel.hidden) syncOrbit(); }).observe(panel, { attributes: true, attributeFilter: ['hidden'] });
  }
  const performance = options.performance;
  if (performance) {
    panel.querySelector<HTMLElement>('#settings-performance')!.hidden = false;
    const helpers = panel.querySelector<HTMLSelectElement>('#settings-helpers')!, cores = performance.cores;
    const auto = document.createElement('option');
    auto.value = ''; auto.textContent = `Auto (${defaultHelpers(cores)})`; helpers.append(auto);
    for (let count = 0; count <= helperLimit(cores); count++) {
      const option = document.createElement('option');
      option.value = String(count); option.textContent = count ? String(count) : '0 (main worker only)'; helpers.append(option);
    }
    panel.querySelector('#settings-helpers-hint')!.textContent = `This computer reports ${cores} threads. Meshing runs on the main worker plus these helpers; more use more memory. The scene meshes again when you change it, and its first few updates are timed with and without helpers, so give it a few edits before comparing (Stats shows the times).`;
    // Troubleshooting: SDF shapes drawn as meshes, or by the general shader,
    // choices for a card that draws them wrong. It opens with Settings while
    // either is on (or the tighter boxes, which start on, are off).
    const troubleshooting = panel.querySelector<HTMLDetailsElement>('#settings-troubleshooting')!;
    const meshes = panel.querySelector<HTMLInputElement>('#settings-draw-meshes')!;
    const general = panel.querySelector<HTMLInputElement>('#settings-general-shader')!;
    const afresh = panel.querySelector<HTMLInputElement>('#settings-convert-afresh')!;
    const tight = panel.querySelector<HTMLInputElement>('#settings-tight-volumes')!;
    troubleshooting.hidden = false;
    helpers.onchange = () => performance.setHelpers(helpers.value === '' ? null : Number(helpers.value));
    meshes.onchange = () => performance.setPureSDF(!meshes.checked);
    general.onchange = () => performance.setCompiledSDF(!general.checked);
    afresh.onchange = () => performance.setKeepGrids(!afresh.checked);
    tight.onchange = () => performance.setTightVolumes(tight.checked);
    const sharper = panel.querySelector<HTMLInputElement>('#settings-sharper-moving')!;
    sharper.onchange = () => performance.setSharperMoving(sharper.checked);
    const syncPerformance = () => {
      const choice = performance.helpers();
      helpers.value = choice === null ? '' : String(Math.min(choice, helperLimit(cores)));
      meshes.checked = !performance.pureSDF(); general.checked = !performance.compiledSDF(); afresh.checked = !performance.keepGrids();
      sharper.checked = performance.sharperMoving(); tight.checked = performance.tightVolumes();
      if (meshes.checked || general.checked || afresh.checked || !tight.checked) troubleshooting.open = true;
    };
    syncPerformance();
    new MutationObserver(() => { if (!panel.hidden) syncPerformance(); }).observe(panel, { attributes: true, attributeFilter: ['hidden'] });
  }
  new MutationObserver(() => { if (!panel.hidden) sync(); }).observe(panel, { attributes: true, attributeFilter: ['hidden'] });
  sync();
  return { state, element: panel, sync,
    setState(patch: Partial<EnvironmentSettings>) {
      Object.assign(state, normalizeSettings({ ...state, ...patch }));
      try { localStorage.setItem(storageKey, JSON.stringify(state)); } catch { /* Optional preference. */ }
      options.onChange(state); sync();
    } };
}
