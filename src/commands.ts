import type { Command } from './command-search';
import { CERAMIC_PRESETS } from './ceramic';
import { CAGE_FORMS } from './cage-forms';

// Search calls the same buttons as the toolbar, including their availability
// checks and undo behavior. Numeric parameters remain in their existing panels.
export function buttonCommands(): Command[] {
  const button = (id: string, label: string, selector: string, keywords = '', shortcut?: string,
    available: () => boolean = () => true): Command => {
    const target = () => document.querySelector<HTMLButtonElement>(selector);
    const enabled = () => !!target() && !target()!.disabled && available();
    return { id, label, keywords, shortcut, selector, enabled, reason: () => target()?.getAttribute('aria-description') || target()?.title || 'Finish the current action or select an applicable object.',
      run: () => { if (enabled()) target()!.click(); } };
  };
  const commands: Command[] = [
    button('tool-select', 'Select Tool', '[data-tool="select"]', 'selection cycle click marquee lasso paint brush', 'Q'),
    button('tool-move', 'Move Tool', '[data-tool="translate"]', 'translate transform position', 'W'),
    button('tool-scale', 'Scale Tool', '[data-tool="scale"]', 'resize transform size', 'E'),
    button('tool-rotate', 'Rotate Tool', '[data-tool="rotate"]', 'rotation transform angle', 'R'),
    button('add-suzanne', 'Add Suzanne', '[data-add="suzanne"]', 'create mesh monkey primitive'),
    button('add-null', 'Add Null', '[data-add="null"]', 'create locator empty pivot helper'),
    button('add-lattice', 'Add Lattice', '#add-lattice', 'create deformer bend box control points'),
    // (Add Cage: last of all, below.)
    button('add-symmetry', 'Add Symmetry', '#add-symmetry', 'create modifier mirror bilateral'),
    button('add-radial', 'Add Radial', '#add-radial', 'create modifier circular duplicate array'),
    button('add-instance', 'Add Instance', '#add-instance', 'create linked copy duplicate'),
    button('add-scatter', 'Add Scatter', '#add-scatter', 'create modifier distribute copies surface greeble'),
    button('add-field', 'Add Field', '#add-field', 'create deformer soft selection falloff'),
    button('add-curve', 'Draw Bézier Curve', '#add-curve', 'add create path spline deformer'),
    button('add-circle', 'Add Circle', '#add-circle', 'create closed curve path deformer'),
    button('wireframe', 'Toggle Wireframe', '#wireframe', 'display mesh edges triangles cycle shaded flat shading overlay'),
    button('lens', 'Toggle Perspective / Isometric', '#lens', 'camera projection orthographic lens 35 mm'),
    button('ao', 'Toggle Ambient Occlusion', '#ao', 'ao shading shadows display'),
    button('grid', 'Toggle Grid', '#grid', 'show hide ground workplane display'),
    button('hud', 'Toggle Stats Display', '#hud-toggle', 'heads up hud volume surface area weight clay ceramic statistics measure'),
    button('set-workplane', 'Set Workplane', '#set-workplane', 'place origin surface normal orientation'),
    button('reset-workplane', 'Reset Workplane', '#reset-workplane', 'world origin default orientation'),
    button('draw-on-surface', 'Draw on Surface', '#draw-on-surface', 'place primitive shape decorate stamp insert align normal drag size'),
    button('drop-to-floor', 'Drop to Floor', '#drop-to-floor', 'ground workplane snap rest'),
    button('edit-pivot', 'Edit Pivot', '#edit-pivot', 'transform origin center position orientation'),
    button('center-pivot', 'Center Pivot', '#center-pivot', 'reset origin geometry middle'),
    button('snap-grid', 'Toggle Grid Snapping', '#snap-grid', 'snap transform workplane spacing'),
    button('snap-point', 'Toggle Point Snapping', '#snap-point', 'snap vertex vertices transform'),
    button('snap-surface', 'Toggle Surface Snapping', '#snap-surface', 'snap mesh face transform'),
    button('snap-align', 'Toggle Align to Surface Normal', '#snap-align', 'snap orientation rotate surface'),
    button('hide-selection', 'Hide Selection', '#hide-selection', 'visibility objects children'),
    button('show-selection', 'Show Selection', '#show-selection', 'visibility objects reveal'),
    button('isolate-selection', 'Isolate Selection', '#isolate-selection', 'visibility solo show only objects'),
    button('show-all', 'Show All', '#show-all', 'visibility reveal objects clear isolation'),
    button('screen-cut', 'Line Cut', '#screen-cut', 'slice screen negative box trim'),
    button('screen-cut-circle', 'Circle Cut', '#screen-cut-circle', 'hole bore drill round cylinder screen negative trim'),
    button('screen-cut-polygon', 'Polygon Cut', '#screen-cut-polygon', 'outline points corners shape prism screen negative trim'),
    button('screen-cut-slice', 'Slice (cuts keep both sides)', '#screen-cut-slice', 'separate split divide pieces halves section part keep both'),
    button('sdf-union', 'SDF Add / Union', '#sdf-union', 'positive boolean merge blend'),
    button('sdf-subtract', 'SDF Subtract', '#sdf-subtract', 'negative boolean difference cutter remove'),
    button('sdf-intersect', 'SDF Intersect', '#sdf-intersect', 'boolean intersection shared volume'),
    button('sdf-slice', 'Split into Two', '#sdf-slice', 'sdf slice cut split bake two meshes'),
    button('sdf-resolution-up', 'Increase SDF Resolution', '#sdf-resolution-up', 'mesher detail quality finer sharper'),
    button('sdf-resolution-down', 'Decrease SDF Resolution', '#sdf-resolution-down', 'mesher detail quality coarser faster'),
    button('import-stl', 'Import STL, OBJ or 3MF', '#import-stl', 'open load mesh file stl obj 3mf scan'),
    button('repair-mesh', 'Repair Mesh', '#repair-mesh', 'fix closed holes topology winding STL'),
    button('convert-volume', 'Convert to SDF', '#convert-volume', 'mesh nanovdb volume voxel signed distance field'),
    button('export-stl', 'Export STL', '#export-stl', 'save download mesh print'),
    button('save-project', 'Save Project', '#save-project', 'download editable scene esper file'),
    button('open-project', 'Open Project', '#open-project', 'load editable scene esper file'),
    button('restore-project-recovery', 'Restore Recovery', '#restore-project-recovery', 'recover autosave scene', undefined,
      () => !document.querySelector('#restore-project-recovery')?.hasAttribute('hidden')),
    button('reset-view', 'Reset View', '#reset', 'camera home frame scene'),
    button('analysis-toggle', 'Toggle Draft Analysis', '#analysis-toggle', 'mold print overhang shader surface orientation'),
    button('matrix-toggle', 'Toggle Matrix', '#matrix-toggle', 'mold mould piece plaster slip cast two blocks undercut release'),
    button('analysis-reverse', 'Reverse Analysis Direction', '#analysis-reverse', 'draft mold pull print build normal'),
    button('reset-settings', 'Reset Settings', '#reset-settings', 'environment grid units clipping undo defaults'),
    button('create-menu', 'Create Objects', '#create-menu', 'add primitives helpers deformers'),
    button('project-menu', 'Project Actions', '#project-menu', 'file import export save open recovery'),
    button('view-menu', 'View Settings', '#view-menu', 'display quality camera analysis'),
    button('panels-menu', 'Panels', '#panels-menu', 'workspace windows layout'),
  ];
  for (const [shape, keywords] of [
    ['sphere', 'ball round'], ['cube', 'box block'], ['cone', 'taper'],
    ['cylinder', 'tube barrel'], ['torus', 'ring donut doughnut'], ['polygon', 'contour extrude shape'],
  ]) {
    const name = shape[0].toUpperCase() + shape.slice(1);
    commands.push(button(`add-sdf-${shape}`, `${shape === 'polygon' ? 'Draw' : 'Add'} SDF ${name}`,
      `[data-add-sdf="${shape}"]`, `create primitive implicit signed distance field ${keywords}`));
  }
  for (const [material, label, keywords] of [
    ['white', 'White', 'clay diffuse'], ['chrome', 'Studio Silver', 'chrome reflective curvature'],
    ['gold', 'Satin Gold', 'metal'], ['redClay', 'Red Clay', 'redclay'],
    ['greenClay', 'Green Clay', 'chavant roma'], ['normals', 'Normals', 'normal direction'],
    ['silhouette', 'Silhouette', 'flat holdout contour matte'],
  ]) commands.push(button(`material-${material}`, `Material: ${label}`, `[data-shading="${material}"]`, `matcap shading ${keywords}`));
  // Light & environment (light-controls.ts): the studio's lights, shadows and environment.
  commands.push(button('light', 'Light & Environment', '#light-sheet-open',
    'studio lights key fill rim shadows environment hdr hdri ibl panorama probe reflection background warmth softbox'));
  // Ceramic surfaces (ceramic.ts): the sheet, and each starting point on the selection.
  commands.push(button('ceramic', 'Clay & Glaze', '#ceramic-shading',
    'ceramic material surface pbr clay body glaze celadon terracotta burnished underglaze iron oxide wax encaustic gilding copper metal'));
  for (const preset of CERAMIC_PRESETS) {
    commands.push(button(`ceramic-${preset.id}`, `Ceramic: ${preset.name}`, `[data-ceramic-preset="${preset.id}"]`, 'material surface clay glaze'));
  }
  for (const view of ['Front', 'Back', 'Left', 'Right', 'Top', 'Bottom']) {
    commands.push(button(`view-${view.toLowerCase()}`, `${view} View`, `.view-gizmo button[aria-label="${view} view"]`, 'camera orthographic axis snap'));
  }
  for (const axis of ['x', 'y', 'z']) for (const [mode, label] of [['min', 'Minimum'], ['center', 'Center'], ['max', 'Maximum']]) {
    commands.push(button(`align-${axis}-${mode}`, `Align ${label} ${axis.toUpperCase()}`,
      `[data-align-axis="${axis}"][data-align-mode="${mode}"]`, 'selection bounds position alignment', undefined,
      () => document.querySelector<HTMLButtonElement>('#align-objects')?.disabled === false));
  }
  // A Cage, one of the cage lab's four starting forms (cage-forms.ts), as its tile on the Create sheet adds it. Last of
  // all: Search lists first a command whose name holds the words typed, and otherwise keeps this order, and Enter runs
  // the first. So a Cage's broad words (shape, subdivision, control points, create) find it after every other command
  // they find ("vis" and Enter hide the selection, and must not add a Curled tentacle Cage through "subdivision"),
  // while the words of its own name (box, round, twin, tentacle) find it first.
  commands.push(...CAGE_FORMS.map(form => button(`add-cage-${form.name}`, `Add Cage: ${form.label}`, `[data-add-cage="${form.name}"]`,
    'create cage shape sculpt subdivision control points lab')));
  return commands;
}
