import type { Mesh } from 'three';
import './panels.css';
import { DEFAULT_FIELD, type FieldData } from './field';
import { SOFT_CURVES, SOFT_CURVE_NAMES } from './cage-soft';
import { DEFAULT_SCATTER, scatterStatus } from './scatter';
import type { VolumeMetrics } from './volume-types';
import { sourceGeometry } from './modifiers';
import { CAGE_DETAIL_LEVELS, VOLUME_DETAIL_PRESETS, volumeDetailExportNote, volumeDetailId, volumeDetailRefusal, volumeDetailSettings, volumeQualityRatio } from './volume-quality';
import { PRIMITIVE_FIELDS, primitiveParameters, type PrimitiveField, type SDFShape } from './sdf-primitives';
import { DEFAULT_SDF_MESHING, NEW_SDF } from './sdf';
import type { ArrayCost } from './array-geometry';
import { formatCount, setAttribute, setProperty, setText, setValue } from './dom-sync';
import { CAGE_MM_PER_UNIT, isCage } from './grid-shape';
import { CAGE_BLEND_LIMIT, junctionBlendMM, type CageRecord } from './cage-record';
import { CAGE_PARTS, type CagePart } from './cage-parts';

type Options = {
  getSelected: () => Mesh[];
  onStart: () => void;
  onChange: (object: Mesh, patch: Record<string, number>) => void;
  onEnd: () => void;
  isBusy: () => boolean;
  getArrayCost?: (object: Mesh) => ArrayCost | undefined;
  /** For a converted mesh the GPU draws from its own textures: which nodes
   * of its grid they hold, every one (1), every second (2), and so on. */
  getVolumeStride?: (object: Mesh) => number | undefined;
  /** The band a converted mesh's grid is stored with, in voxels: its own, or the wider one a Shell wall asks for. */
  getStoredBand?: (object: Mesh) => number;
  /** The pieces Smooth splits each side of a converted mesh's triangles into (smooth-source.ts): 1 where it leaves the mesh as it is. */
  getSmoothPieces?: (object: Mesh) => number;
  /** Whether a Field bends `object` as it is drawn: the display then lights its curves as before, whatever its Smooth shading. */
  isBent?: (object: Mesh) => boolean;
  onSlice?: () => void;
  /** Cuts the form into pieces along the Panel cuts (panel-cuts.ts). */
  onMakePanels?: () => void;
  /** Whether Make Panels can run now (it cuts only along shown Panel cuts): its button is greyed while not, as its command is. */
  canMakePanels?: () => boolean;
  /** `drawn`: how many SDF shapes the GPU draws without a mesh. */
  getMeshing?: () => { resolution: number; decimation: number; fastDrag?: boolean; triangles: number; limited: boolean; limitReason?: string; volumeScene?: boolean; drawn?: number };
  onMeshingChange?: (patch: { resolution?: number; decimation?: number; fastDrag?: boolean }) => void;
  /** Pick (then click an object) or clear an instance's source. */
  onPickInstanceSource?: (instance: Mesh) => void;
  onClearInstanceSource?: (instance: Mesh) => void;
  isPickingInstanceSource?: () => boolean;
  objectName?: (id: string) => string | undefined;
  /** A cutter's group (see sdf-scope.ts): its name, or null when it cuts everything. */
  cutterGroup?: (object: Mesh) => string | null;
  /** For a null: the group its SDFs would cut (a name, or null for everything) and how many SDFs it holds. */
  assemblyReach?: (object: Mesh) => { group: string | null; shapes: number };
  /** For an SDF: the name of the subtracting group (assembly) it is part of, or null. */
  assemblyOf?: (object: Mesh) => string | null;
  /** Points on surface (cage-handles.ts): a Cage's points shown on its surface (the default), or as its control cage.
   * A way of viewing, the same for every Cage: neither undone nor saved. */
  cagePointsOnSurface?: { get: () => boolean; set: (on: boolean) => void };
  /** A soft Field (cage-fields.ts): its falloff set, and Collapse (its move written into the Cage's own points). */
  softField?: { curve: (field: Mesh, curve: string) => void; collapse: (field: Mesh) => void; whole: (field: Mesh, on: boolean) => void; along: (field: Mesh, on: boolean) => void };
  /** What is picked on a Cage: its points, or the edges or faces of its outside (cage-handles.ts; 1, 2 and 3). */
  cagePart?: { get: () => CagePart; set: (part: CagePart) => void };
  /** Whether points of the selection are chosen (a Cage's points, edges or faces, a Lattice's points, a curve's
   * knots): the Inspector then shows the chosen points' controls, and no Combine. */
  pointsChosen?: () => boolean;
  /** A Cage's Detail as the Inspector shows it (cage-detail.ts), for the Cages selected: their level ('mixed' where they
   * differ), whether the list waits for their forms, its hint and its note; why a level would be refused; and the key of
   * the grid each is made at, which words said under Detail are kept with. */
  cageDetail?: { shown: (cages: Mesh[]) => { value: string; waits: boolean; hint: string; note?: string; round?: string }; refusal: (cages: Mesh[], id: string) => string | undefined;
    keys: (cages: Mesh[]) => string[] };
};

// Selection-specific modeling parameters, separate from object transforms.
// Existing cylinder controls are moved intact so their edit/history logic stays
// in cylinder-controls.ts; this panel only supplies their new home.
export function createOptions(options: Options) {
  const panel = document.createElement('section');
  panel.id = 'options';
  panel.setAttribute('aria-label', 'Object and tool options');
  panel.innerHTML = `<div id="options-content"><p id="options-context" class="options-hint">Select an object to see its options.</p>
      <div id="instance-options" class="option-fields" hidden>
        <h3>Source</h3>
        <div class="instance-source">
          <output id="instance-source-name">Outliner link</output>
          <button id="instance-source-pick" type="button" aria-pressed="false" title="Then click any object or group, in the view or the outliner. A group makes an instance of its whole hierarchy.">Pick</button>
          <button id="instance-source-clear" type="button" aria-label="Clear picked source" title="Unlink the picked source and return to the outliner link">×</button>
        </div>
        <small>A picked source overrides the outliner link (model parent or first model sibling).</small>
      </div>
      <div id="scatter-options" class="option-fields" hidden>
        <h3>Pieces</h3>
        <label>Copies <input id="scatter-count" type="number" min="1" max="5000" step="1" aria-label="Scatter copies"></label>
        <label>Seed <input id="scatter-seed" type="number" min="0" max="1000000000" step="1" aria-label="Scatter seed" title="Another seed, another random layout"></label>
        <label>Area radius <input id="scatter-radius" type="number" min="0" max="1000000" step="0.1" aria-label="Scatter area radius" title="Only the surface this close to the Scatter object · 0 covers it all"></label>
        <h3>Variation</h3>
        <label>Scale min <input id="scatter-scaleMin" type="number" min="0.001" max="1000" step="0.05" aria-label="Scatter smallest scale"></label>
        <label>Scale max <input id="scatter-scaleMax" type="number" min="0.001" max="1000" step="0.05" aria-label="Scatter largest scale"></label>
        <label>Stretch (0–1) <input id="scatter-stretch" type="number" min="0" max="1" step="0.05" aria-label="Scatter stretch" title="Random difference between the three axes"></label>
        <label>Follow surface (0–1) <input id="scatter-align" type="number" min="0" max="1" step="0.05" aria-label="Scatter follow surface" title="1 stands each copy on the surface normal · 0 keeps the Scatter object's up"></label>
        <label>Spin ° <input id="scatter-spin" type="number" min="0" max="360" step="5" aria-label="Scatter spin" title="Random turn around the up axis"></label>
        <label>Tilt ° <input id="scatter-tilt" type="number" min="0" max="90" step="1" aria-label="Scatter tilt" title="Random lean away from the up axis"></label>
        <label>Lift <input id="scatter-lift" type="number" min="-1000000" max="1000000" step="0.05" aria-label="Scatter lift" title="Along each copy's up · negative sinks it in"></label>
        <label>Overlap <input id="scatter-overlap" type="number" min="0" max="1" step="0.05" aria-label="Scatter overlap"></label>
        <label>Overlap amount <input id="scatter-overlap-slider" type="range" min="0" max="1" step="0.01" aria-label="Scatter overlap amount"></label>
        <small>Overlap 0 keeps copies clear of each other (by their bounding spheres) · 1 lets them overlap freely. Each child's pose relative to the Scatter object is its pose on the surface.</small>
      </div>
      <div id="radial-options" class="option-fields" hidden>
        <label>Copies <input id="radial-count" type="number" min="2" max="64" step="1" aria-label="Radial copies"></label>
        <label>Radius <input id="radial-radius" type="number" min="0" max="1000" step="0.1" aria-label="Radial radius"></label>
        <small>Copies around local Y · Full circle</small>
        <small id="radial-capacity" class="array-capacity" aria-live="polite"></small>
      </div>
      <div id="curve-options" class="option-fields" hidden>
        <label>Copies <input id="curve-copies" type="number" min="1" max="64" step="1" aria-label="Curve copies"></label>
        <small>Child paths duplicate their parent along the curve.</small>
        <small id="curve-capacity" class="array-capacity" aria-live="polite"></small>
      </div>
      <div id="lattice-options" class="option-fields" hidden>
        <h3>Points</h3>
        <label>X <input id="lattice-x" type="number" min="0" max="6" step="1" aria-label="Lattice points along X"></label>
        <label>Y <input id="lattice-y" type="number" min="0" max="6" step="1" aria-label="Lattice points along Y"></label>
        <label>Z <input id="lattice-z" type="number" min="0" max="6" step="1" aria-label="Lattice points along Z"></label>
        <small>1 to 6 a side · 1 (or 0) keeps that axis straight, so 6 × 1 × 1 bends like a curve. A new size keeps the bend you made: exactly where its points can hold it, else as closely as they can.</small>
      </div>
      <div id="field-options" class="option-fields" hidden>
        <h3>Influence</h3>
        <small>W/E/R moves the region. Effect controls reshape the model.</small>
        <label id="field-whole-row" class="field-whole" title="Each shape beside the Field and within its Radius goes by its share of the move, by where its own pivot stands, and none is bent. For scattering and arranging."><input id="field-whole" type="checkbox"> Move shapes whole</label>
        <div id="field-soft" class="field-soft" hidden>
          <label title="How the move falls off from what was chosen to nothing at the reach (the Radius above).">Falloff <select id="field-soft-curve" aria-label="Soft Field falloff">${SOFT_CURVES.map(curve => `<option value="${curve}">${SOFT_CURVE_NAMES[curve]}</option>`).join('')}</select></label>
          <label id="field-soft-way-row" title="How the reach goes from what was chosen. Volume: straight through space. Surface: along the form.">Mode <select id="field-soft-way" aria-label="Soft Field mode"><option value="volume">Volume</option><option value="surface">Surface</option></select></label>
          <button id="field-soft-collapse" type="button" title="Keeps the move and removes the Field: a Cage's own points take it (with any soft Field above it on the same Cage), or the shapes stay where they are. The form stays as it shows.">Collapse</button>
          <small id="field-soft-hint">A soft Field: it holds a soft move of the Cage above it and moves that Cage's points. Radius is its reach, measured from what was chosen. Hide it to see the form without it; delete it to take the move back.</small>
        </div>
      </div>
      <div id="volume-options" class="option-fields" hidden>
        <h3>Stored volume detail</h3>
        <label>Detail <select id="volume-detail" aria-label="Volume detail">${VOLUME_DETAIL_PRESETS.map(preset => `<option value="${preset.id}">${preset.label}</option>`).join('')}<option value="custom" disabled>Custom</option></select></label>
        <small id="volume-detail-hint" aria-live="polite" hidden></small>
        <small id="volume-display-hint" aria-live="polite" hidden></small>
        <label class="check" title="Subdivides the mesh into curved patches before converting it, for a model that relied on smooth normals to look smooth: the surface itself becomes smooth, in the display, bakes and exports. Edges over 60 degrees stay hard. Off converts the mesh exactly as modelled: a mesh decimated for flat faces keeps them."><input id="volume-smooth" type="checkbox" aria-label="Smooth the mesh before converting"> Smooth the mesh first</label>
        <small id="volume-smooth-hint" aria-live="polite"></small>
        <label class="check" title="Draws the mesh's sharp edges (over 60 degrees) sharp. Without it they look stepped at the size of a grid cell, however fine the Detail. On screen only for now: exports are as before, and so is the view while Settings draws SDF shapes as meshes. Its display texture takes twice the memory. Off unless ticked."><input id="volume-crisp" type="checkbox" aria-label="Draw the converted mesh's sharp edges crisp"> Crisp edges</label>
        <small id="volume-crisp-hint" aria-live="polite"></small>
        <label class="check" title="Lights the converted mesh's curves smoothly. Without it every curved part is lit as flat facets the size of a grid cell, however fine the Detail. Only the lighting changes: the surface stays exactly where it is, and cut edges stay sharp. On screen only: exports are as before, and so is the view while Settings draws SDF shapes as meshes. No extra memory. Off unless ticked."><input id="volume-smooth-shading" type="checkbox" aria-label="Shade the converted mesh smoothly"> Smooth shading</label>
        <small id="volume-smooth-shading-hint" aria-live="polite"></small>
        <label class="check" title="Export STL meshes it twice as finely where the mesh would cut off the true surface: along creases, fine ridges and tight curves, so they print sharper. The rest is meshed as before, and the two are joined without gaps. Export STL only: the view, Slice, Panels, Matrix, its memory and its Detail are the same with it or without. Shapes blended with it are meshed finer too where they stray. An export takes longer and has more triangles. Off unless ticked."><input id="volume-finer" type="checkbox" aria-label="Export finer where detailed"> Finer where detailed</label>
        <small id="volume-finer-hint" aria-live="polite"></small>
        <label>Viewport quality <select id="volume-preview-quality" aria-label="Volume viewport quality"><option value="3">Fast</option><option value="2">Balanced</option><option value="1">Full detail</option><option value="custom" disabled>Custom</option></select></label>
        <label>Export quality <select id="volume-export-quality" aria-label="Volume export quality"><option value="1">Full detail</option><option value="2">Balanced</option><option value="3">Fast</option><option value="custom" disabled>Custom</option></select></label>
        <label>RAM allowance (MB) <input id="volume-memory-limit-mb" type="number" min="256" max="4096" step="1" aria-label="Volume RAM allowance"></label>
        <small title="Presets rebuild from your original mesh and choose suitable RAM headroom. Fine allows 2048 MB; Extra fine and Finest allow 4096 MB. Finest is for thin parts such as fingers: its display texture is about twice Extra fine's, and a bulky form cannot have it. The browser also uses memory outside this estimate.">Higher detail keeps smaller features. Extra RAM alone does not add detail.</small>
        <details id="volume-advanced"><summary>Advanced</summary>
          <div class="option-fields">
            <label>Detail cell size <input id="volume-voxel-size" type="number" data-step="0.1" min="0.00001" max="100000" step="any" aria-label="Volume source voxel size"></label>
            <label>Surface band (cells) <input id="volume-band-voxels" type="number" min="2" max="16" step="1" aria-label="Volume narrow band voxels"></label>
            <label>Viewport cell size <input id="volume-preview-voxel-size" type="number" data-step="0.1" min="0.00001" max="100000" step="any" aria-label="Volume preview voxel size"></label>
            <label>Export cell size <input id="volume-export-voxel-size" type="number" data-step="0.1" min="0.00001" max="100000" step="any" aria-label="Volume export voxel size"></label>
            <small>Smaller cells keep finer features. Sizes use the original mesh's local units. Viewport/export cells cannot be smaller than stored detail cells. Surface band controls distance stored around the surface; it does not set smoothness.</small>
          </div>
        </details>
        <small id="volume-metrics" aria-live="polite">Waiting for the first completed result.</small>
      </div>
      <div id="sdf-options" class="option-fields" hidden>
        <div id="sdf-combine" class="option-fields">
        <h3>Combine</h3>
        <div class="tools" role="group" aria-label="SDF operation">
          <button id="sdf-union" type="button" data-sdf-operation="0" aria-pressed="true" title="Add this shape to the SDF solid">Add</button>
          <button id="sdf-subtract" type="button" data-sdf-operation="1" aria-pressed="false" title="Remove this shape from additive SDF objects">Subtract</button>
          <button id="sdf-intersect" type="button" data-sdf-operation="2" aria-pressed="false" title="Keep only the region shared with this shape">Intersect</button>
          <button id="sdf-shell" type="button" data-sdf-operation="3" aria-pressed="false" title="Hollow the SDFs inside it: a wall of the thickness below stays" hidden>Shell</button>
          <button id="sdf-panel" type="button" data-sdf-operation="4" aria-pressed="false" title="A Panel cut: a plane Make Panels cuts the form along" hidden>Panel</button>
        </div>
        <label id="sdf-shell-wall-label" hidden>Wall <input id="sdf-shell-wall" type="number" min="0.00001" max="1000" step="any" data-quantity="length" aria-label="Shell wall"></label>
        <div id="sdf-panel-options" class="option-fields" hidden>
          <div class="tools" role="group" aria-label="Panel joint">
            <button id="panel-joint-keys" type="button" data-panel-joint="0" aria-pressed="true" title="Registration keys: half balls standing out of the piece below the plane, into sockets in the piece above">Keys</button>
            <button id="panel-joint-butt" type="button" data-panel-joint="1" aria-pressed="false" title="A plain butt joint: the pieces meet flat">Butt</button>
          </div>
          <label id="panel-key-label">Key size <input id="panel-key" type="number" min="0.00001" max="1000" step="any" data-quantity="length" aria-label="Panel key size"></label>
          <label id="panel-spacing-label">Key spacing <input id="panel-spacing" type="number" min="0.00001" max="1000" step="any" data-quantity="length" aria-label="Panel key spacing"></label>
          <label id="panel-clearance-label">Fit clearance <input id="panel-clearance" type="number" data-step="0.1" min="0" max="1000" step="any" data-quantity="length" aria-label="Panel fit clearance"></label>
          <button id="make-panels" type="button" title="Cut the form into pieces along every Panel cut, each its own mesh to print; one Undo brings the form back">Make Panels</button>
          <small id="panel-hint">The cut is the plane through the plus, across its green arm: move and rotate it to place it. Keys stand out of the piece below the plane (its arm points up).</small>
        </div>
        <small id="sdf-scope-hint" aria-live="polite" hidden></small>
        <label>Blend <input id="sdf-blend" type="number" min="0" max="1000" step="any" value="6" aria-label="SDF blend"></label>
        <label>Blend amount <input id="sdf-blend-slider" type="range" min="0" max="50" step="0.25" value="6" aria-label="SDF blend amount"></label>
        <small title="SDF objects merge with each other; ordinary meshes stay separate. Set both objects' Blend to 0 for a hard union.">Blend distance in millimetres · 0 keeps a hard edge</small>
        <label id="sdf-hard-edge-label" class="check" title="Keeps what is inside with no blend at the cut, even where the form blends: a Circle or Poly slice's plug comes out square and fits the hole in the other piece. A Blend set on it unticks it. Off unless ticked." hidden><input id="sdf-hard-edge" type="checkbox" aria-label="Hard edge: keep inside with no blend at the cut"> Hard edge</label>
        </div>
        <div id="cage-options" class="option-fields" hidden>
          <h3>Cage</h3>
          <label title="How fine the Cage's grid is: finer holds smaller detail and thinner Shell walls, and takes longer to make and more memory. Balanced is the fineness every Cage had before.">Detail <select id="cage-detail" aria-label="Cage detail">${CAGE_DETAIL_LEVELS.map(level => `<option value="${level.id}">${level.label}</option>`).join('')}<option value="mixed" disabled>Mixed</option></select></label>
          <small id="cage-detail-hint" aria-live="polite"></small>
          <small id="cage-detail-note" aria-live="polite" hidden></small>
          <label title="Softens where the cage's own branches meet, as Blend softens where shapes meet. Never by less than about three steps of the grid: a sharper crease shows the grid as a row of stitches.">Junction blend <input id="cage-junction-blend" type="number" min="0" max="${CAGE_BLEND_LIMIT * CAGE_MM_PER_UNIT}" step="any" data-quantity="length" aria-label="Cage junction blend"></label>
          <small id="cage-junction-note" aria-live="polite" hidden></small>
          <div id="cage-parts" class="cage-parts" role="group" aria-label="What is picked on the cage" title="What a click, a box or a lasso picks on the cage. An edge moves its two points, a face its four. Keys 1, 2 and 3.">
            <button type="button" id="cage-part-point" aria-pressed="true">Points</button><button type="button" id="cage-part-edge" aria-pressed="false">Edges</button><button type="button" id="cage-part-face" aria-pressed="false">Faces</button>
          </div>
          <label class="check" title="Shows the cage's points on its surface, where they are easiest to reach. Off, the control cage around the form, which reaches points buried inside it. A way of viewing: neither undone nor saved."><input id="cage-points-on-surface" type="checkbox" checked aria-label="Cage points on surface"> Points on surface</label>
        </div>
        <div id="sdf-primitive-options" class="option-fields" hidden>
          <h3>Shape</h3>
          <div id="sdf-primitive-fields" class="option-fields"></div>
          <small id="sdf-polygon-hint" hidden>Click contour points to select them. Right-click a point for Bézier handles.</small>
        </div>
        <button id="sdf-slice" type="button" title="Bake two independent meshes; Undo restores editable SDF sources">Split into Two</button>
        <small id="sdf-slice-hint">Select targets, then the cutter last. With only a cutter selected, split the additive scene.</small>
      </div>
      <div id="sdf-mesher" class="option-fields" role="group" aria-label="SDF Mesher">
        <h3>Primitive mesh detail</h3>
        <div id="sdf-resolution-controls" class="tools" role="group" aria-label="SDF mesh resolution">
          <button id="sdf-resolution-down" type="button" aria-label="Decrease SDF resolution">−</button>
          <output id="sdf-resolution" aria-live="polite">Medium</output>
          <button id="sdf-resolution-up" type="button" aria-label="Increase SDF resolution">+</button>
        </div>
        <small id="sdf-volume-resolution-hint" hidden>The selected volume uses its Inspector quality settings. These controls apply to separate SDF primitives.</small>
        <label>Decimation <output id="sdf-decimation-value" for="sdf-decimation">0%</output>
          <input id="sdf-decimation" type="range" min="0" max="90" step="5" value="0" aria-label="SDF mesh decimation" />
        </label>
        <label class="check" title="For shapes dragged with a preview: hard edges of primitives turn crisp when you let go, instead of on every drag update, and dragging boxes and cylinders is about twice as fast. Shapes whose finished mesh is quick to make always drag at full quality."><input id="sdf-fast-drag" type="checkbox" aria-label="Fast drag" /> Fast drag (edges sharpen when you let go)</label>
        <small id="sdf-mesh-count" aria-live="polite">0 triangles</small>
        <small id="sdf-mesh-limit" hidden>Requested detail or simplification was limited. Try lower preview detail or a smaller connected scene.</small>
        <small title="Blend and Bevel control intentional rounding. Decimation protects topology and can stop before the requested reduction.">Higher detail keeps curves smooth. Also used for primitive exports and splits.</small>
      </div>
    </div>`;
  const content = panel.querySelector('#options-content')!;
  const cylinder = document.querySelector<HTMLElement>('#cylinder-controls');
  if (cylinder) content.append(cylinder);
  document.querySelector('.workspace')!.append(panel);
  const context = panel.querySelector<HTMLElement>('#options-context')!;
  const radial = panel.querySelector<HTMLElement>('#radial-options')!;
  const curve = panel.querySelector<HTMLElement>('#curve-options')!;
  const field = panel.querySelector<HTMLElement>('#field-options')!;
  const lattice = panel.querySelector<HTMLElement>('#lattice-options')!;
  const fieldSoft = panel.querySelector<HTMLElement>('#field-soft')!, fieldCurve = panel.querySelector<HTMLSelectElement>('#field-soft-curve')!;
  const fieldCollapse = panel.querySelector<HTMLButtonElement>('#field-soft-collapse')!;
  fieldCurve.onchange = () => { const object = single(); if (object?.userData.kind === 'field' && !options.isBusy()) options.softField?.curve(object, fieldCurve.value); sync(); };
  const fieldWhole = panel.querySelector<HTMLInputElement>('#field-whole')!, fieldWholeRow = panel.querySelector<HTMLElement>('#field-whole-row')!, fieldSoftHint = panel.querySelector<HTMLElement>('#field-soft-hint')!, cageHint = fieldSoftHint.textContent!;
  const fieldWay = panel.querySelector<HTMLSelectElement>('#field-soft-way')!, fieldWayRow = panel.querySelector<HTMLElement>('#field-soft-way-row')!;
  fieldWay.onchange = () => { const object = single(); if (object?.userData.kind === 'field' && !options.isBusy()) options.softField?.along(object, fieldWay.value === 'surface'); sync(); };
  fieldWhole.onchange = () => { const object = single(); if (object?.userData.kind === 'field' && !options.isBusy()) options.softField?.whole(object, fieldWhole.checked); sync(); };
  fieldCollapse.onclick = () => { const object = single(); if (object?.userData.kind === 'field' && !options.isBusy()) options.softField?.collapse(object); };
  const latticeInputs = (['x', 'y', 'z'] as const).map(axis => panel.querySelector<HTMLInputElement>(`#lattice-${axis}`)!);
  const latticeSize = (object: Mesh) => (object.userData.lattice?.divisions ?? [3, 3, 3]) as number[];
  // A size as typed, kept to 1 to 6 points (0 counts as 1) rather than refused.
  latticeInputs.forEach((input, axis) => {
    input.onchange = () => {
      const object = single(), value = input.valueAsNumber;
      if (object?.userData.kind !== 'lattice' || options.isBusy() || !input.value.trim() || !Number.isFinite(value)) { sync(); return; }
      const size = [...latticeSize(object)];
      size[axis] = Math.min(6, Math.max(1, Math.round(value)));
      options.onStart(); options.onChange(object, { latticeX: size[0], latticeY: size[1], latticeZ: size[2] }); options.onEnd(); sync();
    };
    input.onkeydown = event => { if (event.key === 'Enter') { event.preventDefault(); input.blur(); } };
  });
  const volume = panel.querySelector<HTMLElement>('#volume-options')!;
  const volumeMetrics = panel.querySelector<HTMLElement>('#volume-metrics')!;
  const volumeDisplayHint = panel.querySelector<HTMLElement>('#volume-display-hint')!;
  const sdf = panel.querySelector<HTMLElement>('#sdf-options')!;
  const combine = panel.querySelector<HTMLElement>('#sdf-combine')!;
  const primitive = panel.querySelector<HTMLElement>('#sdf-primitive-options')!;
  const primitiveFields = panel.querySelector<HTMLElement>('#sdf-primitive-fields')!;
  const polygonHint = panel.querySelector<HTMLElement>('#sdf-polygon-hint')!;
  const sdfBlend = panel.querySelector<HTMLInputElement>('#sdf-blend')!;
  const cageOptions = panel.querySelector<HTMLElement>('#cage-options')!;
  const junctionBlend = panel.querySelector<HTMLInputElement>('#cage-junction-blend')!;
  const pointsOnSurface = panel.querySelector<HTMLInputElement>('#cage-points-on-surface')!;
  const partButtons = CAGE_PARTS.map(part => ({ part, button: panel.querySelector<HTMLButtonElement>(`#cage-part-${part}`)! }));
  const sdfSlider = panel.querySelector<HTMLInputElement>('#sdf-blend-slider')!;
  const sdfOperationButtons = Array.from(panel.querySelectorAll<HTMLButtonElement>('[data-sdf-operation]'));
  const scopeHint = panel.querySelector<HTMLElement>('#sdf-scope-hint')!;
  const shellButton = panel.querySelector<HTMLButtonElement>('#sdf-shell')!;
  const shellWallLabel = panel.querySelector<HTMLElement>('#sdf-shell-wall-label')!;
  const shellWall = panel.querySelector<HTMLInputElement>('#sdf-shell-wall')!;
  const panelButton = panel.querySelector<HTMLButtonElement>('#sdf-panel')!;
  const panelOptions = panel.querySelector<HTMLElement>('#sdf-panel-options')!;
  const panelJoints = Array.from(panel.querySelectorAll<HTMLButtonElement>('[data-panel-joint]'));
  const panelFields = (['key', 'spacing', 'clearance'] as const).map(key => ({ key, input: panel.querySelector<HTMLInputElement>(`#panel-${key}`)! }));
  const makePanelsButton = panel.querySelector<HTMLButtonElement>('#make-panels')!;
  const sliceButton = panel.querySelector<HTMLButtonElement>('#sdf-slice')!;
  const sliceHint = panel.querySelector<HTMLElement>('#sdf-slice-hint')!;
  const resolutionControls = panel.querySelector<HTMLElement>('#sdf-resolution-controls')!;
  const volumeResolutionHint = panel.querySelector<HTMLElement>('#sdf-volume-resolution-hint')!;
  const resolutionDown = panel.querySelector<HTMLButtonElement>('#sdf-resolution-down')!;
  const resolutionUp = panel.querySelector<HTMLButtonElement>('#sdf-resolution-up')!;
  const resolutionOutput = panel.querySelector<HTMLOutputElement>('#sdf-resolution')!;
  const decimation = panel.querySelector<HTMLInputElement>('#sdf-decimation')!;
  const decimationValue = panel.querySelector<HTMLOutputElement>('#sdf-decimation-value')!;
  const fastDrag = panel.querySelector<HTMLInputElement>('#sdf-fast-drag')!;
  const meshCount = panel.querySelector<HTMLElement>('#sdf-mesh-count')!;
  const meshLimit = panel.querySelector<HTMLElement>('#sdf-mesh-limit')!;
  const definitions = [
    ...(['count', 'seed', 'radius', 'scaleMin', 'scaleMax', 'stretch', 'align', 'spin', 'tilt', 'lift', 'overlap'] as const).map(key =>
      ({ id: `scatter-${key}`, kind: 'scatter', key, initial: DEFAULT_SCATTER[key] })),
    { id: 'radial-count', kind: 'radial', key: 'count', initial: 8 },
    { id: 'radial-radius', kind: 'radial', key: 'radius', initial: 2 },
    { id: 'curve-copies', kind: 'curve', key: 'copies', initial: 8 },
    { id: 'volume-voxel-size', kind: 'volume', key: 'voxelSize', initial: .5 },
    { id: 'volume-band-voxels', kind: 'volume', key: 'bandVoxels', initial: 4 },
    { id: 'volume-preview-voxel-size', kind: 'volume', key: 'previewVoxelSize', initial: 1 },
    { id: 'volume-export-voxel-size', kind: 'volume', key: 'exportVoxelSize', initial: .5 },
    { id: 'volume-memory-limit-mb', kind: 'volume', key: 'memoryLimitMB', initial: 1024 },
  ];
  const fieldDefinitions = [
    { key: 'radius', label: 'Radius', initial: DEFAULT_FIELD.radius, min: .001, max: 1_000_000 },
    { key: 'strength', label: 'Strength (0–1)', initial: DEFAULT_FIELD.strength, min: 0, max: 1 },
    ...(['t', 'r', 's'] as const).flatMap(prefix => ['x', 'y', 'z'].map(axis => ({
      key: `${prefix}${axis}`, label: `${({ t: 'Translate', r: 'Rotate °', s: 'Scale' })[prefix]} ${axis.toUpperCase()}`,
      initial: prefix === 's' ? 1 : 0, min: prefix === 's' ? -1000 : prefix === 'r' ? -36_000 : -100_000,
      max: prefix === 's' ? 1000 : prefix === 'r' ? 36_000 : 100_000,
    }))),
  ];
  for (const { key, label, initial, min, max } of fieldDefinitions) {
    if (key === 'tx') {
      const heading = document.createElement('h3'); heading.textContent = 'Effect'; field.append(heading);
    }
    const wrapper = document.createElement('label'); wrapper.textContent = label;
    const input = document.createElement('input'); input.type = 'number'; input.id = `field-${key}`;
    input.min = String(min); input.max = String(max); input.step = 'any'; input.value = String(initial);
    input.setAttribute('aria-label', `Field ${label}`);
    wrapper.append(input); field.append(wrapper);
    definitions.push({ id: input.id, kind: 'field', key, initial });
  }
  const single = () => options.getSelected().length === 1 ? options.getSelected()[0] : null;
  const shapeKind = (object: Mesh | null): SDFShape | undefined => {
    const kind = object?.userData.kind;
    return typeof kind === 'string' && kind.startsWith('sdf-') ? kind.slice(4) as SDFShape : undefined;
  };
  const primitiveInputs = new Map<PrimitiveField['key'], { label: HTMLLabelElement; input: HTMLInputElement }>();
  for (const field of Object.values(PRIMITIVE_FIELDS).flat()) {
    if (primitiveInputs.has(field.key)) continue;
    const label = document.createElement('label'); label.textContent = field.label;
    const input = document.createElement('input');
    input.id = `sdf-${field.key}`; input.type = 'number';
    input.min = String(field.min); input.max = String(field.max); input.step = 'any';
    input.setAttribute('aria-label', `SDF ${field.label}`);
    label.append(input); primitiveFields.append(label); primitiveInputs.set(field.key, { label, input });
    input.onchange = () => {
      const object = single(), kind = shapeKind(object);
      const definition = kind ? PRIMITIVE_FIELDS[kind]?.find(candidate => candidate.key === field.key) : undefined;
      const value = input.valueAsNumber;
      if (!object || !definition || options.isBusy() || !input.value.trim() || !Number.isFinite(value) || value < definition.min || value > definition.max) {
        if (object && definition) input.value = String(primitiveParameters(object.userData.kind, object.userData.sdf)[field.key]);
        return;
      }
      options.onStart(); options.onChange(object, { [field.key]: value }); options.onEnd();
      input.value = String(primitiveParameters(object.userData.kind, object.userData.sdf)[field.key]);
      sync();
    };
    input.onkeydown = event => { if (event.key === 'Enter') { event.preventDefault(); input.blur(); } };
  }
  const detail = panel.querySelector<HTMLSelectElement>('#volume-detail')!;
  const previewQuality = panel.querySelector<HTMLSelectElement>('#volume-preview-quality')!;
  const exportQuality = panel.querySelector<HTMLSelectElement>('#volume-export-quality')!;
  function volumeExtent(object: Mesh): number {
    const source = sourceGeometry(object);
    if (!source.boundingBox) source.computeBoundingBox();
    const box = source.boundingBox!;
    return Math.max(box.max.x - box.min.x, box.max.y - box.min.y, box.max.z - box.min.z);
  }
  function changeVolume(patch: (object: Mesh) => Record<string, number>) {
    const object = single();
    if (!object || object.userData.kind !== 'sdf-volume' || options.isBusy()) { sync(); return; }
    options.onStart(); options.onChange(object, patch(object)); options.onEnd(); sync();
  }
  // A Detail the form cannot have (volumeDetailRefusal): said under Detail while the object stays selected, and nothing is changed.
  const detailHint = panel.querySelector<HTMLElement>('#volume-detail-hint')!;
  let detailRefused: { object: Mesh; why: string } | null = null;
  detail.onchange = () => {
    const object = single();
    if (detail.value !== 'custom' && object?.userData.kind === 'sdf-volume' && !options.isBusy()) {
      const source = sourceGeometry(object);
      if (!source.boundingBox) source.computeBoundingBox();
      const box = source.boundingBox!, why = volumeDetailRefusal([box.max.x - box.min.x, box.max.y - box.min.y, box.max.z - box.min.z], detail.value, object.userData.volume, options.getStoredBand?.(object));
      detailRefused = why ? { object, why } : null;
      if (why) { sync(); return; }
    }
    // The numbers change; flags such as `nested`, `smooth`, `crisp`, `smoothShading` and `finer` stay as they are.
    if (detail.value !== 'custom') changeVolume(object => {
      const { nested: _, smooth: __, crisp: ___, smoothShading: ____, finer: _____, ...numbers } = volumeDetailSettings(volumeExtent(object), detail.value, object.userData.volume);
      return numbers;
    });
  };
  // Smooth: its source rounded before it is converted (smooth-source.ts), or converted as modelled.
  const smooth = panel.querySelector<HTMLInputElement>('#volume-smooth')!, smoothHint = panel.querySelector<HTMLElement>('#volume-smooth-hint')!;
  smooth.onchange = () => changeVolume(() => ({ smooth: smooth.checked ? 1 : 0 }));
  // Crisp edges: its display keeps the source's creases crisp (rust/src/volume/crisp.rs). Its textures are built again; its grid is not.
  const crisp = panel.querySelector<HTMLInputElement>('#volume-crisp')!, crispHint = panel.querySelector<HTMLElement>('#volume-crisp-hint')!;
  crisp.onchange = () => changeVolume(() => ({ crisp: crisp.checked ? 1 : 0 }));
  // Smooth shading: its curves lit smoothly (volume-shading.ts). Nothing is converted or built again: the display's shader alone.
  const shading = panel.querySelector<HTMLInputElement>('#volume-smooth-shading')!, shadingHint = panel.querySelector<HTMLElement>('#volume-smooth-shading-hint')!;
  shading.onchange = () => changeVolume(() => ({ smoothShading: shading.checked ? 1 : 0 }));
  // Finer where detailed: its exports meshed finer where they stray (rust/src/adaptive.rs). Nothing on screen changes.
  const finer = panel.querySelector<HTMLInputElement>('#volume-finer')!, finerHint = panel.querySelector<HTMLElement>('#volume-finer-hint')!;
  finer.onchange = () => changeVolume(() => ({ finer: finer.checked ? 1 : 0 }));
  for (const [select, key] of [[previewQuality, 'previewVoxelSize'], [exportQuality, 'exportVoxelSize']] as const) {
    select.onchange = () => {
      if (select.value !== 'custom') changeVolume(object => ({ [key]: object.userData.volume.voxelSize * Number(select.value),
        ...(select.value === '1' ? { memoryLimitMB: Math.max(2048, object.userData.volume.memoryLimitMB) } : {}) }));
    };
  }
  const sdfTargets = () => {
    const selected = options.getSelected();
    return selected.length && selected.every(object => String(object.userData.kind).startsWith('sdf-')) ? selected : [];
  };
  // Combine also sets a null's: Subtract or Intersect makes the SDFs inside
  // it cut as one shape (an assembly, see sdf-scope.ts).
  const isNull = (object: Mesh) => object.userData.kind === 'null';
  const combineTargets = () => {
    const selected = options.getSelected();
    return selected.length && selected.every(object => isNull(object) || String(object.userData.kind).startsWith('sdf-')) ? selected : [];
  };
  const blendOf = (object: Mesh) => object.userData.sdf?.blend ?? (isNull(object) ? 0 : .25);
  // A Blend slider held down is a drag (`sliding`): one undo step, and the
  // mesher waits for it as for a gesture. It ends as the slider commits, or
  // as its pointer is let go anywhere (the slider may not see that).
  let blending = false, blendPointer: number | null = null;
  const finishBlend = () => { if (blending) { blending = false; options.onEnd(); sync(); } };
  for (const type of ['pointerup', 'pointercancel'] as const) window.addEventListener(type, event => { if (event.pointerId === blendPointer) finishBlend(); }, true);
  function changeBlend(input: HTMLInputElement) {
    const targets = combineTargets();
    if (!targets.length || options.isBusy() || !input.value.trim() || !input.validity.valid || !Number.isFinite(input.valueAsNumber)) {
      sync(); return;
    }
    const value = input.valueAsNumber, atomic = !blending;
    if (atomic) options.onStart();
    for (const object of targets) options.onChange(object, { blend: value });
    if (atomic) options.onEnd();
    sync();
  }
  sdfBlend.onchange = () => changeBlend(sdfBlend);
  sdfBlend.onkeydown = event => { if (event.key === 'Enter') { event.preventDefault(); sdfBlend.blur(); } };
  sdfSlider.onpointerdown = event => {
    if (options.isBusy() || !combineTargets().length) return;
    blending = true; blendPointer = event.pointerId; options.onStart();
  };
  sdfSlider.oninput = () => changeBlend(sdfSlider);
  sdfSlider.onchange = finishBlend;
  // A Cage's Junction blend (cage-record.ts): where its own branches meet, in
  // millimetres, on every Cage selected.
  const cageTargets = () => {
    const selected = options.getSelected();
    return selected.length && selected.every(isCage) ? selected : [];
  };
  const junctionOf = (object: Mesh) => object.userData.cage ? junctionBlendMM(object.userData.cage as CageRecord) : NaN;
  junctionBlend.onchange = () => {
    // (Past its most the box says its most, as the Cage takes it; and a blend under nothing is not taken, so the box
    // says again what the Cages have. An arrow key in a box that keeps the focus counted on, up and down.)
    const targets = cageTargets(), most = CAGE_BLEND_LIMIT * CAGE_MM_PER_UNIT, asked = Number(junctionBlend.value), value = Math.min(asked, most);
    if (!options.isBusy() && targets.length && asked < 0) {
      const had = junctionOf(targets[0]), same = targets.every(object => junctionOf(object) === had);
      setValue(junctionBlend, same && Number.isFinite(had) ? String(had) : '');
    }
    if (options.isBusy() || !targets.length || !junctionBlend.value.trim() || !(value >= 0)) { sync(); return; }
    if (asked > most) setValue(junctionBlend, String(most));
    options.onStart();
    for (const object of targets) options.onChange(object, { junctionBlend: value });
    options.onEnd(); sync();
  };
  junctionBlend.onkeydown = event => { if (event.key === 'Enter') { event.preventDefault(); junctionBlend.blur(); } };
  // A Cage's Detail (volume-quality.ts CAGE_DETAIL_LEVELS), on every Cage selected, one Undo step for all. A level too
  // fine for one of them is refused beforehand, naming it where several are selected, and none changes; the list waits
  // while a Cage's form at its level is still to come. Words said under it (a refusal, or a level that could not be made
  // and was put back: sayCageDetail) stay while one of the Cages they speak of stays selected, and none of those has
  // changed since (its record or its level: the key of its grid, kept with the words). A newer note then shows in their
  // place: an Undo to a pose that takes the level refused, say, or a form that could not be made.
  const cageDetail = panel.querySelector<HTMLSelectElement>('#cage-detail')!;
  const cageDetailHint = panel.querySelector<HTMLElement>('#cage-detail-hint')!, cageDetailNote = panel.querySelector<HTMLElement>('#cage-detail-note')!, cageJunctionNote = panel.querySelector<HTMLElement>('#cage-junction-note')!;
  let cageDetailSaid: { keys: Map<string, string>; words: string } | null = null;
  const gridKeys = (cages: Mesh[]) => options.cageDetail?.keys(cages) ?? cages.map(() => '');
  // (The words, with the key of each Cage selected that they speak of, as it is now: for a put back, once its level is
  // set back.)
  const saying = (ids: readonly string[], words: string) => {
    const of = cageTargets().filter(object => ids.includes(object.uuid)), keys = gridKeys(of);
    return { keys: new Map(of.map((object, i) => [object.uuid, keys[i]] as const)), words };
  };
  cageDetail.onchange = () => {
    const targets = cageTargets(), index = CAGE_DETAIL_LEVELS.findIndex(level => level.id === cageDetail.value);
    if (options.isBusy() || !targets.length || index < 0 || !options.cageDetail || options.cageDetail.shown(targets).waits) { sync(); return; }
    const why = options.cageDetail.refusal(targets, cageDetail.value);
    cageDetailSaid = why ? saying(targets.map(object => object.uuid), why) : null;
    if (!why) {
      options.onStart();
      for (const object of targets) options.onChange(object, { cageDetail: index });
      options.onEnd();
    }
    sync();
  };
  pointsOnSurface.onchange = () => { options.cagePointsOnSurface?.set(pointsOnSurface.checked); sync(); };
  for (const { part, button } of partButtons) button.onclick = () => { options.cagePart?.set(part); sync(); };
  sdfSlider.onblur = finishBlend;
  // Hard edge: a cutter set to Intersect keeps what is inside it with no
  // blend at the cut (src/sdf.ts, docs/hard-edge-cutter.md). One edit for
  // every such cutter selected.
  const hardEdgeLabel = panel.querySelector<HTMLElement>('#sdf-hard-edge-label')!, hardEdge = panel.querySelector<HTMLInputElement>('#sdf-hard-edge')!;
  const keepsInside = (targets: Mesh[]) => targets.length > 0 && targets.every(object => !isNull(object) && object.userData.sdf?.operation === 'intersect');
  hardEdge.onchange = () => {
    const targets = combineTargets();
    if (!keepsInside(targets) || options.isBusy()) { sync(); return; }
    finishBlend(); options.onStart();
    for (const object of targets) options.onChange(object, { hardEdge: hardEdge.checked ? 1 : 0 });
    options.onEnd(); sync();
  };
  for (const button of sdfOperationButtons) button.onclick = () => {
    const targets = combineTargets();
    if (!targets.length || options.isBusy()) return;
    finishBlend(); options.onStart();
    for (const object of targets) options.onChange(object, { operation: Number(button.dataset.sdfOperation) });
    options.onEnd(); sync();
  };
  // A shell's wall: one edit for every shell selected.
  shellWall.onchange = () => {
    const targets = combineTargets();
    const shells = targets.filter(object => isNull(object) && object.userData.sdf?.operation === 'shell');
    // Additive SDFs take a wall of their own: none typed (or 0) makes them solid again.
    const solids = shells.length ? [] : targets.filter(object => !isNull(object) && (object.userData.sdf?.operation ?? 'union') === 'union');
    const wall = Number(shellWall.value);
    if (options.isBusy() || (shells.length ? !(wall > 0) : !solids.length || !(wall >= 0))) { sync(); return; }
    options.onStart();
    for (const object of shells.length ? shells : solids) options.onChange(object, { wall });
    options.onEnd(); sync();
  };
  shellWall.onkeydown = event => { if (event.key === 'Enter') { event.preventDefault(); shellWall.blur(); } };
  // A Panel cut's joint and sizes: one edit for every Panel cut selected.
  const panelCuts = () => combineTargets().filter(object => isNull(object) && object.userData.sdf?.operation === 'panel');
  const editPanels = (patch: Record<string, number>) => {
    const cuts = panelCuts();
    if (!cuts.length || options.isBusy()) { sync(); return; }
    options.onStart();
    for (const object of cuts) options.onChange(object, patch);
    options.onEnd(); sync();
  };
  for (const button of panelJoints) button.onclick = () => editPanels({ joint: Number(button.dataset.panelJoint) });
  for (const { key, input } of panelFields) {
    input.onchange = () => {
      const value = Number(input.value);
      if (!input.value.trim() || !Number.isFinite(value) || value < 0 || (key !== 'clearance' && value <= 0)) { sync(); return; }
      editPanels({ [key]: value });
    };
    input.onkeydown = event => { if (event.key === 'Enter') { event.preventDefault(); input.blur(); } };
  }
  makePanelsButton.onclick = () => { if (!options.isBusy()) options.onMakePanels?.(); };
  sliceButton.onclick = () => {
    if (!sdfTargets().length || options.isBusy()) return;
    finishBlend(); options.onSlice?.(); sync();
  };
  function changeResolution(delta: number) {
    if (options.isBusy() || !options.onMeshingChange || !options.getMeshing) return;
    const resolution = Math.max(1, Math.min(4, options.getMeshing().resolution + delta));
    options.onMeshingChange({ resolution }); sync();
  }
  resolutionDown.onclick = () => changeResolution(-1);
  resolutionUp.onclick = () => changeResolution(1);
  fastDrag.onchange = () => {
    if (options.isBusy() || !options.onMeshingChange) { sync(); return; }
    options.onMeshingChange({ fastDrag: fastDrag.checked }); sync();
  };
  decimation.oninput = () => { decimationValue.value = `${decimation.value}%`; };
  decimation.onchange = () => {
    if (options.isBusy() || !options.onMeshingChange) { sync(); return; }
    options.onMeshingChange({ decimation: decimation.valueAsNumber / 100 }); sync();
  };
  for (const { id, kind, key } of definitions) {
    const input = panel.querySelector<HTMLInputElement>(`#${id}`)!;
    input.onchange = () => {
      const object = single();
      const applicable = object && (kind === 'volume' ? object.userData.kind === 'sdf-volume'
        : kind === 'scatter' ? object.userData.kind === 'scatter'
        : kind === 'field' ? object.userData.kind === 'field' : kind === 'radial' ? object.userData.kind === 'radial'
        : object.userData.kind === 'curve' || object.userData.kind === 'circle');
      if (!applicable || options.isBusy() || !input.value.trim() || !input.validity.valid || !Number.isFinite(input.valueAsNumber)) {
        sync(); return;
      }
      const value = key === 'count' || key === 'copies' || key === 'seed' ? Math.round(input.valueAsNumber) : input.valueAsNumber;
      options.onStart(); options.onChange(object!, { [key]: value }); options.onEnd(); sync();
    };
    input.onkeydown = event => { if (event.key === 'Enter') { event.preventDefault(); input.blur(); } };
  }
  const instanceOptions = panel.querySelector<HTMLElement>('#instance-options')!;
  const instanceName = panel.querySelector<HTMLOutputElement>('#instance-source-name')!;
  const instancePick = panel.querySelector<HTMLButtonElement>('#instance-source-pick')!;
  const instanceClear = panel.querySelector<HTMLButtonElement>('#instance-source-clear')!;
  const picks = (object: Mesh | null): object is Mesh => object?.userData.kind === 'instance' || object?.userData.kind === 'scatter';
  instancePick.onclick = () => {
    const object = single();
    if (picks(object) && !options.isBusy()) options.onPickInstanceSource?.(object);
    sync();
  };
  instanceClear.onclick = () => {
    const object = single();
    if (picks(object) && !options.isBusy()) options.onClearInstanceSource?.(object);
    sync();
  };
  const scatterOptions = panel.querySelector<HTMLElement>('#scatter-options')!;
  const overlapSlider = panel.querySelector<HTMLInputElement>('#scatter-overlap-slider')!;
  overlapSlider.oninput = () => { panel.querySelector<HTMLInputElement>('#scatter-overlap')!.value = overlapSlider.value; };
  overlapSlider.onchange = () => {
    const object = single();
    if (object?.userData.kind !== 'scatter' || options.isBusy()) { sync(); return; }
    options.onStart(); options.onChange(object, { overlap: Number(overlapSlider.value) }); options.onEnd(); sync();
  };
  const definitionInputs = new Map<string, HTMLInputElement>();
  function sync() {
    const selected = options.getSelected(), object = single(), kind = object?.userData.kind;
    instanceOptions.hidden = kind !== 'instance' && kind !== 'scatter';
    scatterOptions.hidden = kind !== 'scatter';
    if (kind === 'scatter') {
      if (overlapSlider !== document.activeElement) overlapSlider.value = String(object!.userData.scatter?.overlap ?? 0);
      overlapSlider.disabled = options.isBusy();
    }
    if (kind === 'instance' || kind === 'scatter') {
      const scatter = kind === 'scatter';
      instanceOptions.querySelector('h3')!.textContent = scatter ? 'Surface' : 'Source';
      instanceOptions.querySelector('small')!.textContent = scatter
        ? 'The surface the pieces cover. Without a picked one, the Scatter object\'s model parent is used.'
        : 'A picked source overrides the outliner link (model parent or first model sibling).';
      const picked = scatter ? object!.userData.scatter?.targetId : object!.userData.instanceSourceId;
      const named = typeof picked === 'string' ? options.objectName?.(picked) : undefined;
      instanceName.textContent = typeof picked === 'string' ? named ? `Picked: ${named}` : 'Picked object missing' : scatter ? 'Model parent' : 'Outliner link';
      instanceClear.disabled = options.isBusy() || typeof picked !== 'string';
      const picking = !!options.isPickingInstanceSource?.();
      instancePick.setAttribute('aria-pressed', String(picking));
      instancePick.textContent = picking ? 'Click an object…' : 'Pick';
      instancePick.disabled = options.isBusy() && !picking;
    }
    radial.hidden = kind !== 'radial';
    curve.hidden = kind !== 'curve' && kind !== 'circle';
    field.hidden = kind !== 'field';
    const softField = kind === 'field' ? (object!.userData.field as FieldData | undefined)?.soft : undefined;
    setProperty(fieldSoft, 'hidden', !softField);
    // (A soft Field of a Cage moves its points, never shapes.)
    const wholeField = kind === 'field' ? (object!.userData.field as FieldData | undefined)?.whole : undefined;
    setProperty(fieldWholeRow, 'hidden', !!softField && !wholeField); setProperty(fieldWhole, 'checked', !!wholeField); setProperty(fieldWhole, 'disabled', options.isBusy());
    setProperty(fieldWayRow, 'hidden', !softField || !!wholeField); if (softField) { setValue(fieldWay, softField.along ? 'surface' : 'volume'); setProperty(fieldWay, 'disabled', options.isBusy()); }
    if (softField) setText(fieldSoftHint, wholeField ? `It moves ${wholeField.length} shape${wholeField.length === 1 ? '' : 's'} whole. Radius is its reach. Hide it to see them where they were; delete it to take the move back; Collapse to keep it.` : cageHint);
    if (softField) { setValue(fieldCurve, softField.curve); setProperty(fieldCurve, 'disabled', options.isBusy()); setProperty(fieldCollapse, 'disabled', options.isBusy()); }
    lattice.hidden = kind !== 'lattice';
    if (kind === 'lattice') latticeInputs.forEach((input, axis) => {
      setProperty(input, 'disabled', options.isBusy());
      if (input !== document.activeElement) setValue(input, String(latticeSize(object!)[axis]));
    });
    volume.hidden = kind !== 'sdf-volume';
    for (const [id, applies] of [['radial-capacity', kind === 'radial'], ['curve-capacity', kind === 'curve' || kind === 'circle']] as const) {
      const hint = panel.querySelector<HTMLElement>(`#${id}`)!;
      const cost = object && applies ? options.getArrayCost?.(object) : undefined;
      hint.hidden = !cost || !cost.sourceVertices;
      if (cost) {
        hint.dataset.limited = String(cost.exceeded);
        const capacity = cost.maxCopies >= (kind === 'radial' ? 2 : 1)
          ? `Up to ${cost.maxCopies} copies per model at this detail` : 'A lighter source is needed for this array';
        hint.textContent = `${cost.exceeded ? 'Array skipped · ' : ''}${cost.outputVertices.toLocaleString()} vertices · ${(cost.outputBytes / 1048576).toFixed(1)} MB · ${capacity}`;
        hint.title = 'Copies share indexed vertices. Reduce Copies, use a lighter source mesh, or lower SDF primitive detail in View if the array reaches its memory limit.';
      }
    }
    for (const select of [detail, previewQuality, exportQuality]) select.disabled = options.isBusy() || kind !== 'sdf-volume';
    if (detailRefused && detailRefused.object !== object) detailRefused = null;
    // (Or, standing: a Detail this form would be shown finer at than it is exported, volumeDetailExportNote.)
    let detailNote = detailRefused?.why;
    if (!detailNote && kind === 'sdf-volume') {
      const source = sourceGeometry(object!);
      if (!source.boundingBox) source.computeBoundingBox();
      detailNote = volumeDetailExportNote(source.boundingBox!.min.toArray(), source.boundingBox!.max.toArray(), volumeDetailId(volumeExtent(object!), object!.userData.volume), object!.userData.volume);
    }
    setProperty(detailHint, 'hidden', !detailNote);
    if (detailNote) setText(detailHint, detailNote);
    smooth.disabled = crisp.disabled = shading.disabled = finer.disabled = options.isBusy() || kind !== 'sdf-volume';
    if (kind === 'sdf-volume') {
      const settings = object!.userData.volume;
      smooth.checked = settings.smooth === true;
      crisp.checked = settings.crisp === true;
      shading.checked = settings.smoothShading === true;
      finer.checked = settings.finer === true;
      finerHint.textContent = settings.finer ? 'Export STL meshes creases and fine detail twice as finely · The view is as before · Off exports as before'
        : 'Export STL meshes it evenly, a grid cell at a time · On meshes creases and fine detail twice as finely';
      shadingHint.textContent = settings.smoothShading ? options.isBent?.(object!) ? 'A Field bends it, and what a Field bends is lit as flat facets · Its curves are lit smoothly once no Field does'
        : 'Curves are lit smoothly · The surface is where it was · Off lights them as before'
        : 'Curves are lit as flat facets, a grid cell at a time · On lights them smoothly, on screen only';
      crispHint.textContent = settings.crisp ? 'Sharp edges are drawn sharp · On screen only: exports are as before · Off draws them as before'
        : 'Sharp edges are drawn stepped, a grid cell at a time · On draws them sharp, on screen only';
      // What it does to this mesh: nothing where its triangles are already as small as a grid cell, or none of its edges bends.
      const pieces = settings.smooth ? options.getSmoothPieces?.(object!) ?? 0 : 0;
      smoothHint.textContent = settings.smooth ? pieces > 1 ? `Each triangle is rounded into ${pieces * pieces} · Off converts it as modelled` : 'Nothing to round: its triangles are already as fine as the grid, or all its edges are hard'
        : 'Converted as modelled · On rounds a faceted mesh that relied on smooth normals';
      detail.value = volumeDetailId(volumeExtent(object!), settings);
      previewQuality.value = volumeQualityRatio(settings.previewVoxelSize, settings.voxelSize);
      exportQuality.value = volumeQualityRatio(settings.exportVoxelSize, settings.voxelSize);
    }
    // Only where the GPU draws it more coarsely than it is stored (a grid too large for one texture here: Stats gives the reason).
    const stride = kind === 'sdf-volume' ? options.getVolumeStride?.(object!) ?? 1 : 1;
    setProperty(volumeDisplayHint, 'hidden', stride < 2);
    if (stride > 1) setText(volumeDisplayHint, `Shown at ${stride === 2 ? 'half' : stride === 3 ? 'a third of' : `1/${stride} of`} this detail (Stats says why); exports are not affected.`);
    const metrics = object?.userData.volumeMetrics as VolumeMetrics | undefined;
    if (metrics) volumeMetrics.dataset.metrics = JSON.stringify(metrics);
    else delete volumeMetrics.dataset.metrics;
    volumeMetrics.textContent = metrics
      ? `Volume data ${(metrics.sourceBytes / 1048576).toFixed(1)} MB · ${metrics.quality === 'export' ? 'Export' : 'Preview'} ${metrics.totalMs.toFixed(0)} ms · Estimated peak RAM ${(metrics.estimatedPeakBytes / 1048576).toFixed(1)} MB${metrics.sourceCached ? ' · Source cached' : ''}${metrics.coarsened ? ` · Sampled ${metrics.coarsened.toFixed(1)}× coarser to fit ${metrics.coarsenedFor === 'cells' ? 'the mesher\'s 8 million cells' : 'the RAM allowance'}` : ''}`
      : 'Waiting for the first completed result.';
    const sdfObjects = sdfTargets(), combined = combineTargets(), nulls = combined.length > 0 && combined.every(isNull);
    sdf.hidden = !combined.length;
    // (Not under chosen points, edges or faces, where the Inspector hides it (inspector.ts): this panel is also
    // synced alone, as a Cage's new grid comes, and would show it again.)
    combine.hidden = !combined.length || !!options.pointsChosen?.();
    const cages = cageTargets(), junction = cages.length ? junctionOf(cages[0]) : NaN;
    setProperty(cageOptions, 'hidden', !cages.length);
    setProperty(junctionBlend, 'disabled', options.isBusy() || !cages.length);
    // (Asked of the Cage's points only while a Cage is selected: hidden, the tick shows nothing.)
    if (cages.length) setProperty(pointsOnSurface, 'checked', options.cagePointsOnSurface?.get() ?? true);
    setProperty(pointsOnSurface, 'disabled', !cages.length || !options.cagePointsOnSurface);
    // (One Cage's parts are picked at a time: with several selected, or none, the choice waits.)
    const picked = cages.length ? options.cagePart?.get() ?? 'point' : 'point';
    for (const { part, button } of partButtons) {
      setAttribute(button, 'aria-pressed', String(part === picked));
      setProperty(button, 'disabled', options.isBusy() || cages.length !== 1 || !options.cagePart);
    }
    const detailShown = cages.length ? options.cageDetail?.shown(cages) : undefined;
    setProperty(cageDetail, 'disabled', options.isBusy() || !detailShown || detailShown.waits);
    if (detailShown) setValue(cageDetail, detailShown.value);
    setText(cageDetailHint, detailShown?.hint ?? '');
    if (cageDetailSaid) {
      const said = cageDetailSaid, of = cages.filter(object => said.keys.has(object.uuid)), keys = gridKeys(of);
      if (!of.length || of.some((object, i) => keys[i] !== said.keys.get(object.uuid))) cageDetailSaid = null;
    }
    const cageNote = cageDetailSaid?.words ?? detailShown?.note;
    setProperty(cageDetailNote, 'hidden', !cageNote);
    if (cageNote) setText(cageDetailNote, cageNote);
    setProperty(cageJunctionNote, 'hidden', !detailShown?.round);
    if (detailShown?.round) setText(cageJunctionNote, detailShown.round);
    if (cages.length && document.activeElement !== junctionBlend) {
      const mixed = cages.some(object => junctionOf(object) !== junction);
      setValue(junctionBlend, mixed || !Number.isFinite(junction) ? '' : String(junction));
      setProperty(junctionBlend, 'placeholder', mixed ? 'Mixed' : '');
    }
    const shape = shapeKind(object);
    const shapeFields = shape ? PRIMITIVE_FIELDS[shape] ?? [] : [];
    primitive.hidden = !shapeFields.length;
    polygonHint.hidden = shape !== 'polygon';
    const shapeValues = object && shapeFields.length ? primitiveParameters(kind, object.userData.sdf) : null;
    for (const [key, { label, input }] of primitiveInputs) {
      const definition = shapeFields.find(field => field.key === key);
      setProperty(label, 'hidden', !definition);
      setProperty(input, 'disabled', options.isBusy() || label.hidden);
      if (definition) {
        setProperty(label.style, 'order', String(shapeFields.indexOf(definition)));
        setText(label.firstChild!, definition.label);
        setAttribute(input, 'aria-label', `SDF ${definition.label}`);
        setProperty(input, 'min', String(definition.min)); setProperty(input, 'max', String(definition.max));
      }
      if (shapeValues && document.activeElement !== input) setValue(input, String(shapeValues[key]));
    }
    // A null's blend only matters while it cuts.
    const blending = combined.filter(object => !isNull(object) || ['subtract', 'intersect'].includes(object.userData.sdf?.operation));
    const blendLocked = options.isBusy() || !blending.length;
    setProperty(sdfBlend, 'disabled', blendLocked); setProperty(sdfSlider, 'disabled', blendLocked);
    const blend = combined.length ? blendOf(blending[0] ?? combined[0]) : NEW_SDF.blend;
    const mixed = blending.some(object => blendOf(object) !== blend);
    if (document.activeElement !== sdfBlend) {
      setValue(sdfBlend, mixed ? '' : String(blend));
      setProperty(sdfBlend, 'placeholder', mixed ? 'Mixed' : '');
    }
    if (document.activeElement !== sdfSlider) {
      setProperty(sdfSlider, 'max', String(Math.max(50, blend)));
      setValue(sdfSlider, String(blend));
    }
    setAttribute(sdfSlider, 'aria-valuetext', mixed ? 'Mixed values' : `${blend} mm`);
    const keeping = keepsInside(combined), hard = combined.filter(object => object.userData.sdf?.hardEdge === true).length;
    setProperty(hardEdgeLabel, 'hidden', !keeping);
    setProperty(hardEdge, 'disabled', options.isBusy() || !keeping);
    setProperty(hardEdge, 'checked', keeping && hard === combined.length);
    setProperty(hardEdge, 'indeterminate', keeping && hard > 0 && hard < combined.length);
    const titles = nulls
      ? ['An ordinary group: the SDFs inside it are solids', 'The SDFs inside it together cut the shapes around it', 'Keep only what lies inside the SDFs it holds',
        'Hollow the SDFs inside it: a wall of the thickness below stays, and its own cutters open it',
        'A Panel cut: a plane Make Panels cuts the form along, into pieces to print']
      : ['Add this shape to the SDF solid', 'Remove this shape from additive SDF objects', 'Keep only the region shared with this shape', '', ''];
    for (const button of sdfOperationButtons) {
      const index = Number(button.dataset.sdfOperation), operation = ['union', 'subtract', 'intersect', 'shell', 'panel'][index];
      setProperty(button, 'disabled', options.isBusy() || !combined.length);
      setProperty(button, 'title', titles[index]);
      setAttribute(button, 'aria-pressed', String(!!combined.length && combined.every(object => (object.userData.sdf?.operation ?? 'union') === operation)));
    }
    // Shell is a group's: its wall shows while every selected null is one.
    setProperty(shellButton, 'hidden', !nulls);
    // Panel too: its joint and sizes show while every selected null is one.
    setProperty(panelButton, 'hidden', !nulls);
    const cuts = nulls && combined.every(object => object.userData.sdf?.operation === 'panel') ? combined : [];
    setProperty(panelOptions, 'hidden', !cuts.length);
    if (cuts.length) {
      const joints = cuts.map(object => object.userData.sdf?.joint === 'butt' ? 1 : 0);
      for (const button of panelJoints) {
        setProperty(button, 'disabled', options.isBusy());
        setAttribute(button, 'aria-pressed', String(joints.every(joint => joint === Number(button.dataset.panelJoint))));
      }
      const keyed = joints.some(joint => joint === 0);
      for (const { key, input } of panelFields) {
        setProperty(input, 'disabled', options.isBusy() || !keyed);
        if (document.activeElement === input) continue;
        const values = cuts.map(object => Number(object.userData.sdf?.[key]));
        const same = values.every(value => value === values[0]);
        setValue(input, same && Number.isFinite(values[0]) ? String(values[0]) : '');
        setProperty(input, 'placeholder', same ? '' : 'Mixed');
      }
      setProperty(makePanelsButton, 'disabled', options.isBusy() || !options.onMakePanels || options.canMakePanels?.() === false);
    }
    // A wall: a Shell group's, or an additive SDF's own (none: it is solid).
    const solids = !nulls && combined.length > 0 && combined.every(object => !isNull(object) && (object.userData.sdf?.operation ?? 'union') === 'union');
    const shells = nulls && combined.every(object => object.userData.sdf?.operation === 'shell') || solids ? combined : [];
    setProperty(shellWallLabel, 'hidden', !shells.length);
    setProperty(shellWallLabel, 'title', solids ? 'Hollow this shape by itself: a wall this thick stays inside its surface, and a cutter opens it. Empty: solid'
      : 'The wall that stays of the SDFs inside the group');
    setProperty(shellWall, 'disabled', options.isBusy() || !shells.length);
    setAttribute(shellWall, 'min', solids ? '0' : '0.00001');
    if (shells.length && document.activeElement !== shellWall) {
      const walls = shells.map(object => Number(object.userData.sdf?.wall ?? 0));
      const same = walls.every(wall => wall === walls[0]);
      setValue(shellWall, same && walls[0] > 0 ? String(walls[0]) : '');
      setProperty(shellWall, 'placeholder', !same ? 'Mixed' : solids ? 'Solid' : '');
    }
    // Where a cutter reaches: its group, or every SDF it meets. A cutting
    // null's SDFs reach its own group the same way.
    const cutters = combined.filter(object => ['subtract', 'intersect'].includes(object.userData.sdf?.operation));
    const groups = [...new Set(cutters.flatMap(object => isNull(object)
      ? options.assemblyReach ? [options.assemblyReach(object).group] : []
      : options.cutterGroup ? [options.cutterGroup(object)] : []))];
    const empty = cutters.some(object => isNull(object) && options.assemblyReach?.(object).shapes === 0);
    // A shape inside a subtracting group only cuts, with the rest of it.
    const holders = options.assemblyOf ? [...new Set(combined.filter(object => !isNull(object) && !cutters.includes(object)).map(options.assemblyOf))] : [];
    setText(scopeHint, !groups.length ? holders.length === 1 && holders[0] !== null ? `Part of ${holders[0]}'s cutting shape: it has no surface of its own.` : ''
      : empty && cutters.length === 1 ? 'No SDFs inside yet: it cuts nothing until you parent some to it.'
      : groups.length > 1 ? 'These cutters reach different groups.'
      : nulls ? groups[0] !== null ? `Its SDFs cut as one shape, only inside ${groups[0]}, its group.`
        : 'Its SDFs cut as one shape, every SDF they meet. Parent it to a group to keep the cut there.'
      : groups[0] !== null ? `Cuts only inside ${groups[0]}, its group.`
      : 'Cuts every SDF it meets. Parent it to a shape or group to keep its cut there.');
    setProperty(scopeHint, 'hidden', !scopeHint.textContent);
    setProperty(sliceButton, 'hidden', !sdfObjects.length); setProperty(sliceHint, 'hidden', !sdfObjects.length);
    setProperty(sliceButton, 'disabled', options.isBusy() || !sdfObjects.length || !options.onSlice);
    const meshing = options.getMeshing?.() ?? { ...DEFAULT_SDF_MESHING, triangles: 0, limited: false, volumeScene: false };
    const selectedVolume = selected.some(object => object.userData.kind === 'sdf-volume');
    setProperty(resolutionControls, 'hidden', false);
    setProperty(volumeResolutionHint, 'hidden', !selectedVolume);
    setValue(resolutionOutput, ['Low', 'Medium', 'High', 'Very high'][meshing.resolution - 1] ?? 'Low');
    setProperty(resolutionDown, 'disabled', options.isBusy() || !options.onMeshingChange || meshing.resolution <= 1);
    setProperty(resolutionUp, 'disabled', options.isBusy() || !options.onMeshingChange || meshing.resolution >= 4);
    setProperty(decimation, 'disabled', options.isBusy() || !options.onMeshingChange);
    setProperty(fastDrag, 'disabled', options.isBusy() || !options.onMeshingChange);
    setProperty(fastDrag, 'checked', meshing.fastDrag === true);
    if (document.activeElement !== decimation) {
      setValue(decimation, String(Math.round(meshing.decimation * 100)));
      setValue(decimationValue, `${Math.round(meshing.decimation * 100)}%`);
    }
    // The GPU draws shapes without a mesh: the settings above are for exports.
    setText(meshCount, !meshing.drawn ? `${formatCount(Math.round(meshing.triangles))} triangles`
      : meshing.triangles ? `${formatCount(Math.round(meshing.triangles))} triangles, the rest drawn on the GPU without a mesh` : 'Drawn on the GPU without a mesh: meshed to export');
    setProperty(meshLimit, 'hidden', !meshing.limited);
    setText(meshLimit, meshing.limitReason ?? 'Preview or simplification was limited. Try lower detail; your original shapes are preserved.');
    if (cylinder) setProperty(cylinder, 'hidden', kind !== 'cylinder');
    setText(context, !selected.length ? ''
      : combined.length > 1 ? 'Shared Blend and operation controls'
      : selected.length !== 1 ? 'Select one object for its shape parameters.'
      : kind === 'symmetry' ? 'Mirrors local +X across the YZ plane.'
      : kind === 'instance' ? object!.userData.instanceStatus ?? 'Edit the source object to change this linked shape.'
      : kind === 'scatter' ? scatterStatus(object!.uuid) ?? 'Parent models to the Scatter object: they are its pieces.'
      : '');
    setProperty(context, 'hidden', !context.textContent);
    for (const { id, kind: group, key, initial } of definitions) {
      let input = definitionInputs.get(id);
      if (!input) definitionInputs.set(id, input = panel.querySelector<HTMLInputElement>(`#${id}`)!);
      const applies = group === 'volume' ? kind === 'sdf-volume' : group === 'scatter' ? kind === 'scatter'
        : group === 'field' ? kind === 'field' : group === 'radial' ? kind === 'radial' : kind === 'curve' || kind === 'circle';
      setProperty(input, 'disabled', options.isBusy() || !applies);
      if (group === 'volume' && (key === 'previewVoxelSize' || key === 'exportVoxelSize')) {
        setProperty(input, 'min', String(object?.userData.volume?.voxelSize ?? .00001));
      }
      const fieldGroup = ({ t: 'translation', r: 'rotation', s: 'scale' } as const)[key[0] as 't' | 'r' | 's'];
      const fieldAxis = ['x', 'y', 'z'].indexOf(key[1]);
      const value = group === 'field' && key.length === 2 && fieldGroup && fieldAxis >= 0
        ? object?.userData.field?.[fieldGroup]?.[fieldAxis] : object?.userData[group]?.[key];
      if (input !== document.activeElement) setValue(input, String(group === 'volume' && key === 'memoryLimitMB' ? Math.max(256, value ?? initial) : value ?? initial));
    }
  }
  sync();
  document.querySelector('#view-quality')?.append(panel.querySelector('#sdf-mesher')!);
  return { element: panel, sync,
    /** Says `words` under a Cage's Detail while one of the Cages `ids` stays selected, unchanged from now (a Cage
     * among them not selected now is not spoken of). False where none of them is selected: nothing is said here. */
    sayCageDetail(ids: string[], words: string): boolean { const said = cageDetailSaid = saying(ids, words); sync(); return said.keys.size > 0; },
    /** Whether a slider that changes shapes (Blend) is being dragged. */
    get sliding() { return blending; } };
}
