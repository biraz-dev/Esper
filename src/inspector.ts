import { cageChosenLabel } from './cage-parts';
import type { Mesh } from 'three';
import './inspector.css';
import { CAGE_KIND } from './grid-shape';

type Options = {
  getSelected: () => Mesh[];
  getTargets: () => Mesh[];
  isBusy: () => boolean;
  getTool?: () => string;
};

// Rehouse the real controls once. Their callbacks, focused inputs and history
// behavior stay with the existing channels, options and modeling modules.
export function createInspector(options: Options) {
  const panel = document.createElement('aside');
  panel.id = 'inspector'; panel.className = 'dock-panel'; panel.setAttribute('aria-label', 'Selection inspector');
  panel.innerHTML = `<div class="panel-heading"><h2>Inspector</h2><div class="inspector-heading-actions">
      <button id="selection-actions-menu" type="button" data-sheet="selection-actions-sheet" aria-controls="selection-actions-sheet" aria-expanded="false">Actions</button>
      <button id="hide-inspector" type="button" aria-label="Hide inspector">Hide</button>
    </div></div>
    <div id="inspector-scroll">
      <div id="inspector-target"><button id="inspector-name" type="button" data-scene-command="rename-selection" title="Rename selected object · Enter"></button><small id="inspector-kind"></small></div>
      <p id="inspector-empty">Select an object to see its controls.</p>
      <section id="inspector-combine"></section>
      <section id="inspector-transform"></section>
      <section id="inspector-modeling"></section>
      <section id="inspector-mesh-actions" class="inspector-actions"></section>
      <section id="inspector-alignment"></section>
      <section id="inspector-visibility" class="inspector-actions"></section>
      <section id="inspector-floor" class="inspector-actions"></section>
      <section id="inspector-hints"></section>
    </div>`;
  document.querySelector('.workspace')!.append(panel);
  const section = (id: string) => panel.querySelector<HTMLElement>(`#${id}`)!;
  const move = (id: string, destination: HTMLElement) => {
    const element = document.getElementById(id);
    if (element) destination.append(element);
    return element;
  };
  const transforms = section('inspector-transform'), modeling = section('inspector-modeling');
  const channels = move('channels', transforms), parameters = move('options', modeling);
  const combine = move('sdf-combine', section('inspector-combine'));
  const uniform = document.getElementById('uniform-scale-controls') ?? document.createElement('div');
  uniform.id = 'uniform-scale-controls';
  if (!uniform.children.length) {
    const label = document.querySelector('label[for="scale"]');
    if (label) uniform.append(label);
    move('scale', uniform);
  }
  transforms.append(uniform);
  const pivots = document.createElement('div'); pivots.className = 'inspector-actions inspector-pivots';
  move('edit-pivot', pivots); move('center-pivot', pivots); transforms.append(pivots);
  const meshActions = section('inspector-mesh-actions');
  move('repair-mesh', meshActions); move('convert-volume', meshActions);
  const alignment = document.getElementById('align-objects')?.closest<HTMLElement>('.alignment-controls');
  if (alignment) section('inspector-alignment').append(alignment);
  const visibility = section('inspector-visibility');
  for (const id of ['hide-selection', 'show-selection', 'isolate-selection', 'show-all']) move(id, visibility);
  move('drop-to-floor', section('inspector-floor'));
  for (const id of ['lattice-hint', 'cage-tools', 'cage-symmetry', 'cage-soft', 'spot-soft', 'cage-hint', 'curve-hint']) move(id, section('inspector-hints'));
  // Quality is a view preference, not a property of an ordinary selected mesh.
  const mesher = document.getElementById('sdf-mesher');
  if (mesher) document.querySelector('#view-quality')?.append(mesher);
  const creation = document.createElement('section'); creation.id = 'creation-scale'; creation.className = 'option-fields';
  creation.innerHTML = '<h3>New objects</h3>';
  document.querySelector('#create-sheet')?.append(creation);
  const name = panel.querySelector<HTMLButtonElement>('#inspector-name')!;
  const kind = section('inspector-kind');
  const captions: Record<string, string> = {
    stl: 'Imported mesh', suzanne: 'Mesh', null: 'Locator · Scale changes display size',
    lattice: 'Lattice deformer', field: 'Field deformer', symmetry: 'Bilateral symmetry',
    radial: 'Radial array', scatter: 'Scatter · Children are the pieces', instance: 'Linked instance', curve: 'Bézier path', circle: 'Circle path',
    'sdf-volume': 'SDF object (To SDF) · made from a mesh, which it keeps',
    [CAGE_KIND]: 'Cage · a smooth form its points shape',
  };
  function sync() {
    const selected = options.getSelected(), targets = options.getTargets();
    const point = targets[0];
    const pointKind = point?.userData.latticePoint !== undefined ? 'lattice points'
      : point?.userData.cagePoint !== undefined ? 'cage points'
      : point?.userData.polygonPoint !== undefined ? 'contour points'
      : point?.userData.curvePoint !== undefined ? 'curve points' : '';
    const pivot = targets.some(target => target.userData.pivotOwner !== undefined);
    const components = !!pointKind;
    const single = selected.length === 1 ? selected[0] : null;
    const objectKind = single?.userData.kind as string | undefined;
    section('inspector-empty').hidden = !!selected.length;
    section('inspector-target').hidden = !selected.length;
    transforms.hidden = !selected.length;
    if (channels) channels.hidden = !targets.length;
    // One point reads "1 lattice point", not "points".
    name.textContent = components ? cageChosenLabel(targets) ?? `${targets.length} ${targets.length === 1 ? pointKind.slice(0, -1) : pointKind}` : pivot ? `${single?.name ?? 'Object'} · Pivot`
      : single?.name ?? `${selected.length} objects selected`;
    name.disabled = options.isBusy() || !single || components || pivot;
    name.title = options.isBusy() ? 'Finish the active operation before renaming'
      : components || pivot ? 'Return to object selection to rename'
      : !single ? 'Select one object to rename' : 'Rename selected object · Enter';
    const cutting = objectKind === 'null' ? single!.userData.sdf?.operation : undefined;
    kind.textContent = components ? 'W/E/R edits the selected point group' : selected.length > 1
      ? `Active: ${selected[selected.length - 1].name}`
      : cutting === 'subtract' || cutting === 'intersect' ? `Assembly · Its SDFs ${cutting === 'subtract' ? 'subtract' : 'intersect'} as one shape`
      : objectKind ? captions[objectKind] ?? (objectKind.startsWith('sdf-') ? 'SDF solid · Local shape dimensions' : 'Mesh') : '';
    const hasParameters = !!selected.length && !components && !pivot && (selected.every(mesh => String(mesh.userData.kind).startsWith('sdf-'))
      || !!objectKind && ['cylinder', 'lattice', 'field', 'symmetry', 'radial', 'scatter', 'instance', 'curve', 'circle'].includes(objectKind));
    modeling.hidden = !hasParameters;
    if (parameters) parameters.hidden = !hasParameters;
    // Combine sets SDFs' operation, and a null's: Subtract or Intersect makes
    // the SDFs inside it cut as one shape (sdf-scope.ts).
    if (combine) combine.hidden = !selected.length || components || pivot
      || !selected.every(mesh => String(mesh.userData.kind).startsWith('sdf-') || mesh.userData.kind === 'null');
    meshActions.hidden = !single || components || pivot || !['sphere', 'cube', 'cylinder', 'suzanne', 'stl'].includes(objectKind!);
    section('inspector-alignment').hidden = selected.length < 2 || components || pivot;
    visibility.hidden = !selected.length;
    section('inspector-floor').hidden = !selected.length || components || pivot;
    pivots.hidden = !single || components;
    creation.hidden = !!selected.length;
    const uniformHost = selected.length ? transforms : creation;
    if (uniform.parentElement !== uniformHost) {
      if (selected.length) transforms.insertBefore(uniform, pivots);
      else creation.append(uniform);
    }
    uniform.hidden = !!selected.length && (pivot || options.getTool?.() !== 'scale');
    const actions = panel.querySelector<HTMLButtonElement>('#selection-actions-menu')!;
    actions.disabled = options.isBusy(); actions.title = options.isBusy() ? 'Finish the active operation first' : 'Object and selection actions';
    const header = section('inspector-target'); header.dataset.target = components ? 'points' : pivot ? 'pivot' : 'object';
  }
  sync();
  return { element: panel, sync };
}
