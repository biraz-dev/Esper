// The page's commands, cut out of main.ts (docs/main-ts-split.md): the scene commands and their greyed reasons, the
// workspace menu that stood among them, Search, the marking menu, the layout editor, Customise, and the keys bound to
// commands. main() makes it where their code stood, and hands it what it may reach (main-context.ts).
import type * as THREE from 'three';
import { CERAMIC_PRESETS, ceramicKey, type CeramicSettings } from './ceramic';
import { drawCeramicSwatch } from './ceramic-controls';
import { withDescendants, parentOf } from './hierarchy';
import { isLocator } from './locator';
import { isSDF } from './sdf';
import { guidesShown } from './guides-view';
import { type Command, commandKeys, createCommandSearch } from './command-search';
import { createMarkingMenu } from './marking-menu';
import { keysFor, heldKey, commandFor, HANDLED_COMMANDS } from './hotkeys';
import { getInterfaceConfig } from './interface-config';
import { createLayoutEditor } from './layout-editor';
import { createCustomize } from './customize';
import { buildMarkingMenu } from './marking-menu-items';
import { buttonCommands } from './commands';
import { createWorkspace } from './workspace';
import { viewOfDirection, type createImageBoards } from './image-boards';
import { boxHoldsPage } from './box-presses';
import type { Stage, Edits, Chosen, Busy, Matcap } from './main-context';
import type { ModelMesh } from './scene-state';
import type { createImagePanel } from './image-panel';
import type { createLightControls } from './light-controls';
import type { createRenderMode } from './render-mode';
import type { createPanels } from './panels';
import type { createLightPins } from './light-pins';
import type { createMaterials } from './materials';

export type CommandsDeps =
  Pick<Stage, 'objects' | 'selection' | 'outliner' | 'view' | 'renderer'> &
  Pick<Edits, 'beginEdit' | 'getHistory' | 'report' | 'syncPalette'> &
  Pick<Chosen, 'getSelected' | 'componentTargets'> &
  Pick<Busy, 'isInteracting' | 'placementActive'> & {
  selectAll: (fromOutliner?: boolean) => void;
  getMarkingMenu(): ReturnType<typeof createMarkingMenu> | null;
  setMarkingMenu(value: ReturnType<typeof createMarkingMenu> | null): void;
  framedAll: () => ModelMesh[];
  frameDisplayed: (meshes: THREE.Mesh[]) => void;
  copySelection: () => void;
  getClipboard: () => ModelMesh[];
  pasteSelection: () => void;
  deleteSelection: () => void;
  reliefDialog: { open(): void; };
  toggleFormOnly: () => boolean;
  setGuides: (visible: boolean) => void;
  getBoards(): ReturnType<typeof createImageBoards> | null;
  getImagePanel(): ReturnType<typeof createImagePanel> | null;
  getSnappedDirection(): THREE.Vector3 | null;
  getLight(): ReturnType<typeof createLightControls> | null;
  renderToggle: HTMLButtonElement | null;
  renderMode: ReturnType<typeof createRenderMode>;
  meshMaster: { open: () => Promise<void>; close: () => void; readonly active: boolean; readonly showing: boolean; scene: THREE.Scene<THREE.Object3DEventMap>; };
  hollower: { open: () => Promise<void>; close: () => void; readonly active: boolean; readonly showing: boolean; frame(camera: THREE.Camera): void; scene: THREE.Scene<THREE.Object3DEventMap>; };
  contourDialog: { open(): void; };
  changeParent: (children: THREE.Mesh[], parent: THREE.Mesh | null) => void;
  groupSelection: () => void;
  ungroupSelection: () => void;
  shellCommand: () => void;
  bakeSDFCommand: () => Promise<void>;
  addPanelCut: () => void;
  makePanelsReady: () => boolean;
  makePanels: () => Promise<void>;
  getPanelLayout(): ReturnType<typeof createPanels> | null;
  getWorkspaceUI(): ReturnType<typeof createWorkspace> | null;
  setWorkspaceUI(value: ReturnType<typeof createWorkspace> | null): void;
  getSyncActions(): () => void;
  setSyncActions(value: () => void): void;
  lightPins: ReturnType<typeof createLightPins>;
  getActiveCeramic(): CeramicSettings;
  ceramicPins: Set<HTMLCanvasElement>;
  getPinsShow(): string;
  setPinsShow(value: string): void;
  materials: ReturnType<typeof createMaterials>;
  swatch: (shading: Matcap) => HTMLCanvasElement;
};

export function createCommands(deps: CommandsDeps) {
  const {
    getSelected, componentTargets, beginEdit, getHistory, objects, selectAll, selection, getMarkingMenu, setMarkingMenu, outliner, framedAll,
    frameDisplayed, copySelection, getClipboard, pasteSelection, deleteSelection, reliefDialog, toggleFormOnly, view, report, setGuides, getBoards,
    getImagePanel, getSnappedDirection, getLight, renderToggle, renderMode, meshMaster, hollower, contourDialog, changeParent, groupSelection,
    ungroupSelection, isInteracting, shellCommand, bakeSDFCommand, addPanelCut, makePanelsReady, makePanels, getPanelLayout, getWorkspaceUI,
    setWorkspaceUI, renderer, placementActive, getSyncActions, setSyncActions, syncPalette, lightPins, getActiveCeramic, ceramicPins, getPinsShow,
    setPinsShow, materials, swatch,
  } = deps;
  const objectSelection = () => !!getSelected().length && !componentTargets().length;
  const sceneCommands: Command[] = [
    { id: 'undo', label: 'Undo', shortcut: 'Ctrl+Z', enabled: () => !!getHistory()?.canUndo, run: () => { getHistory()?.undo(); } },
    { id: 'redo', label: 'Redo', shortcut: 'Ctrl+Shift+Z', enabled: () => !!getHistory()?.canRedo, run: () => { getHistory()?.redo(); } },
    { id: 'select-all', label: 'Select All', shortcut: 'Ctrl+A', enabled: () => !!objects.length, run: () => selectAll() },
    { id: 'deselect-all', label: 'Deselect All', keywords: 'clear selection', enabled: () => !!getSelected().length, run: () => selection.select(null) },
    // (Its pin, reached by Tab over the open marking menu and pressed, opens no rename box on top of the menu.)
    { id: 'rename-selection', label: 'Rename Selection', shortcut: 'Enter', enabled: () => objectSelection() && getSelected().length === 1, run: () => { if (!getMarkingMenu()?.isOpen) outliner.renameSelection(); } },
    // (Framing all leaves the mood board out: with only the board, nothing is framed unless it is selected.)
    { id: 'frame-selection', label: 'Frame Selection', keywords: 'focus selected zoom fit', shortcut: 'F', enabled: () => !!getSelected().length || !!framedAll().length,
      run: () => frameDisplayed(getSelected().length ? withDescendants(getSelected(), objects) : framedAll()) },
    { id: 'frame-all', label: 'Frame All', keywords: 'focus scene zoom fit', enabled: () => !!framedAll().length, run: () => frameDisplayed(framedAll()) },
    { id: 'copy-selection', label: 'Copy Selection', shortcut: 'Ctrl+C', enabled: objectSelection, run: copySelection },
    { id: 'paste', label: 'Paste', keywords: 'duplicate clipboard', shortcut: 'Ctrl+V', enabled: () => !!getClipboard().length && !componentTargets().length, run: pasteSelection },
    { id: 'delete-selection', label: 'Delete Selection', keywords: 'remove objects', shortcut: 'Delete', enabled: objectSelection, run: deleteSelection },
    { id: 'emboss', label: 'Emboss / Relief', keywords: 'relief bas heightmap stamp deboss engrave plaque plate', enabled: objectSelection,
      run: () => reliefDialog.open() },
    { id: 'form-only', label: 'Form Only (hide the grid and guides)', keywords: 'form only clean view hide show grid guides helpers wireframes nulls cutters negative overlays clutter', shortcut: 'H',
      run: () => { toggleFormOnly(); } },
    { id: 'toggle-free-tumble', label: 'Free Tumble On/Off (turn the view past the poles)', keywords: 'orbit tumble trackball turntable gimbal lock poles rotate view camera roll free zbrush',
      run: () => { view.setTumble(!view.tumble); report(view.tumble ? 'Free tumble: the view turns about the screen, with no poles · a view button sets it level again' : 'Turntable: the view turns about the upright'); } },
    { id: 'toggle-guides', label: 'Show/Hide Guides', keywords: 'guides helpers wireframes nulls cutters negative lattice frames overlays', run: () => setGuides(!guidesShown()) },
    { id: 'toggle-board', label: 'Show/Hide Mood Board', keywords: 'mood board reference images pictures inspiration hide show', shortcut: 'B',
      enabled: () => !!getBoards()?.present, run: () => getBoards()?.toggle() },
    { id: 'add-board-images', label: 'Add Images to Mood Board', keywords: 'mood board reference images pictures inspiration photos drop', run: () => getImagePanel()?.pick('board') },
    { id: 'reference-image', label: 'Reference Image for This View', keywords: 'reference image blueprint front side top orthographic background plane',
      enabled: () => !!viewOfDirection(getSnappedDirection()), reason: () => 'snap the view to Front, Back, Left, Right, Top or Bottom first', run: () => getImagePanel()?.pick('reference') },
    { id: 'toggle-light', label: 'Light On/Off', keywords: 'light shadows sun lamp matcap turn disable off on', enabled: () => !!getLight(),
      run: () => { if (!getLight()) return; getLight()!.setOn(!getLight()!.settings.on); report(`Light ${getLight()!.settings.on ? 'on' : 'off'}`); } },
    { id: 'render-mode', label: 'Render', keywords: 'render passes antialias aa bpr depth normals occlusion shadow lines matte comp export',
      enabled: () => !renderToggle?.disabled, run: () => renderMode.setActive(!renderMode.active) },
    { id: 'mesh-master', label: 'Mesh Master', keywords: 'decimate reduce simplify fewer triangles polygons low poly print check 3d print watertight manifold clean slivers',
      enabled: () => !!objects.length && !componentTargets().length,
      reason: () => componentTargets().length ? 'Finish point editing for object actions.' : 'Add an object first.', run: () => { void meshMaster.open(); } },
    { id: 'hollower', label: 'Hollower', keywords: 'hollow shell wall thickness vessel pot cavity inside ceramic clay print offset inner surface',
      enabled: () => !!objects.length && !componentTargets().length,
      reason: () => componentTargets().length ? 'Finish point editing for object actions.' : 'Add an object first.', run: () => { void hollower.open(); } },
    { id: 'contour', label: 'Contour / Cookie Cutter', keywords: 'outline silhouette flatten extrude footprint projection cookie cutter', enabled: objectSelection,
      run: () => contourDialog.open() },
    { id: 'parent-selection', label: 'Parent Selection', keywords: 'hierarchy child', shortcut: 'P', enabled: () => objectSelection() && getSelected().length > 1,
      run: () => changeParent(getSelected().slice(0, -1), getSelected()[getSelected().length - 1]) },
    { id: 'unparent-selection', label: 'Unparent Selection', keywords: 'hierarchy root', shortcut: 'Shift+P',
      enabled: () => objectSelection() && getSelected().some(mesh => !!parentOf(mesh, objects)), run: () => changeParent(getSelected(), null) },
    { id: 'group-selection', label: 'Group Selection', keywords: 'hierarchy null locator collect assembly', shortcut: 'G',
      enabled: objectSelection, run: groupSelection },
    { id: 'ungroup-selection', label: 'Ungroup', keywords: 'hierarchy null locator dissolve explode', shortcut: 'Alt+G',
      enabled: () => objectSelection() && getSelected().some(isLocator),
      reason: () => componentTargets().length ? 'Finish point editing for object actions.' : 'Select a group (a null) first.', run: ungroupSelection },
    { id: 'shell-selection', label: 'Shell Selection', keywords: 'hollow wall thickness vessel ceramic sdf onion',
      enabled: () => !isInteracting() && objects.some(isSDF), run: shellCommand },
    { id: 'bake-sdf', label: 'Bake SDF (shapes into one SDF object)', keywords: 'freeze merge join flatten combine one object voxel grid volume hollower',
      enabled: () => !isInteracting() && !componentTargets().length && objects.some(isSDF),
      reason: () => componentTargets().length ? 'Finish point editing for object actions.' : 'Add an SDF shape first (To SDF makes one of a mesh).', run: () => { void bakeSDFCommand(); } },
    { id: 'add-panel-cut', label: 'Add Panel Cut', keywords: 'plane section split piece panel print assemble ceramic key joint',
      enabled: () => !isInteracting(), run: addPanelCut },
    // (Only a shown Panel cut cuts: Make Panels hides its cuts with the form.)
    { id: 'make-panels', label: 'Make Panels', keywords: 'cut split sections pieces print assemble keys joints ceramic',
      enabled: makePanelsReady, run: () => { void makePanels(); } },
    ...(['outliner', 'inspector', 'settings'] as const).flatMap(id => (['show', 'hide'] as const).map(action => ({
      id: `${action}-${id}`, label: `${action === 'show' ? 'Show' : 'Hide'} ${id === 'outliner' ? 'Outliner' : id === 'inspector' ? 'Inspector' : 'Settings'}`,
      keywords: id === 'inspector' ? 'channels options properties window panel' : 'window panel',
      enabled: () => !!document.querySelector<HTMLElement>(`#${id}`) && document.querySelector<HTMLElement>(`#${id}`)!.hidden === (action === 'show'),
      reason: () => action === 'show' ? 'This panel is already open.' : 'This panel is already hidden.',
      run: () => { if (action === 'show') getPanelLayout()?.show(id); else getPanelLayout()?.hide(id); },
    }))),
    { id: 'reset-workspace', label: 'Reset Workspace', keywords: 'panels layout restore default windows', run: () => { getPanelLayout()?.reset(); } },
  ];
  setWorkspaceUI(createWorkspace({ canvas: renderer.domElement, canOpen: () => !isInteracting() && !placementActive(),
    onOpen: () => getPanelLayout()?.closeFloating() }));
  const actions = new Map(sceneCommands.map(command => [command.id, command]));
  for (const id of ['undo', 'redo']) document.querySelector<HTMLElement>(`#${id}`)!.dataset.sceneCommand = id;
  const actionButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-scene-command]'));
  const unavailableReasons: Record<string, string> = {
    undo: 'No earlier edit to undo.', redo: 'No later edit to redo.', paste: 'Copy an object first, then paste it in place.',
    'parent-selection': 'Select two or more objects. The last selected object becomes the parent.',
    'unparent-selection': 'Select an object that has a parent.',
    'rename-selection': 'Select one object to rename.',
    'select-all': 'Add an object first.', 'frame-all': 'Add an object first.', 'frame-selection': 'Add an object first.',
    // (As each says when run.)
    'shell-selection': 'No SDF shapes to hollow: an SDF shell hollows SDF shapes (To SDF makes one of a mesh).',
    'make-panels': 'Add a Panel cut first (Create, Panel cut) and place it across the form.',
  };
  const unavailableReason = (id: string) => unavailableReasons[id] ?? (componentTargets().length ? 'Finish point editing for object actions.' : 'Select an object first.');
  for (const command of sceneCommands) command.reason ??= () => unavailableReason(command.id);
  setSyncActions(() => {
    for (const button of actionButtons) {
      const command = actions.get(button.dataset.sceneCommand!);
      const allowed = !!command && !isInteracting() && !placementActive() && (command.enabled?.() ?? true), key = command && commandKeys(command)[0];
      button.disabled = !allowed;
      button.title = allowed ? `${command!.label}${key ? ` · ${key}` : ''}`
        : isInteracting() || placementActive() ? 'Finish or cancel the current action first.' : command?.reason?.() ?? unavailableReason(command?.id ?? '');
      button.setAttribute('aria-description', button.title);
    }
    const searchButton = document.querySelector<HTMLButtonElement>('#open-command-search');
    if (searchButton) {
      searchButton.disabled = isInteracting() || placementActive();
      const key = keysFor('command-search')[0];
      searchButton.title = searchButton.disabled ? 'Finish or cancel the current action first.' : `Search commands${key ? ` · ${key}` : ''}`;
      searchButton.setAttribute('aria-description', searchButton.title);
    }
    getPanelLayout()?.sync();
  });
  for (const button of actionButtons) button.onclick = () => {
    const command = actions.get(button.dataset.sceneCommand!);
    if (!command || isInteracting() || placementActive() || command.enabled && !command.enabled()) return;
    getWorkspaceUI()?.close(); renderer.domElement.focus({ preventScroll: true }); command.run(); syncPalette();
  };
  const commandSearch = createCommandSearch({
    getCommands: () => [...sceneCommands, ...buttonCommands()],
    // (Nor over the open marking menu, as it does not open over Search: a box would open from Search on top of it.)
    canOpen: () => !isInteracting() && !placementActive() && !getMarkingMenu()?.isOpen && !document.querySelector('dialog[open]:not(#command-search):not(#settings)'),
    restoreFocus: () => renderer.domElement.focus({ preventScroll: true }),
    onOpen: () => { getWorkspaceUI()?.close(); getPanelLayout()?.closeFloating(); },
  });
  // Right-click the viewport, or hold its key (X) and flick: the marking menu,
  // as configured in Settings → Interface.
  const allCommands = () => [...sceneCommands, ...buttonCommands()];
  setMarkingMenu(createMarkingMenu({
    canvas: renderer.domElement,
    getTree: () => {
      const commands = allCommands();
      return buildMarkingMenu(getInterfaceConfig().markingMenu, id => commands.find(command => command.id === id)?.label);
    },
    getKey: () => heldKey('marking-menu'),
    rightClick: () => getInterfaceConfig().markingMenu.rightClick,
    getCommands: allCommands,
    canOpen: () => !isInteracting() && !placementActive() && !commandSearch.isOpen && !document.querySelector('dialog[open]:not(#settings)'),
    restoreFocus: () => renderer.domElement.focus({ preventScroll: true }),
    onOpen: () => { getWorkspaceUI()?.close(); getPanelLayout()?.closeFloating(); },
    onUnavailable: text => { document.querySelector('#status')!.textContent = text; },
  }));
  // Layout edit mode and the Customize dialogs (Settings → Interface).
  const shortcutCommands = () => [
    { id: 'command-search', label: 'Search commands', run: () => { renderer.domElement.focus({ preventScroll: true }); commandSearch.open(); } },
    { id: 'cheatsheet', label: 'Hotkey cheatsheet', run: () => customize.openCheatsheet() },
    ...allCommands(),
  ];
  const layoutEditor = createLayoutEditor({ getCommands: shortcutCommands, viewport: document.querySelector<HTMLElement>('#viewport')!,
    report, canRun: () => !isInteracting() && !placementActive(),
    decorate: (command, face) => {
      // Light & environment: a glazed ball in the studio's light, its sheet opening and closing from the pin.
      if (command === 'light') {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 72; canvas.setAttribute('aria-hidden', 'true');
        // (Drawn now: the pin joins the page after.)
        lightPins.add(canvas); face.append(canvas);
        face.closest<HTMLElement>('.floating-shortcut')?.setAttribute('data-opens-sheet', 'light-sheet');
        return true;
      }
      // Clay & glaze: the ceramic new models take, its sheet opening and closing from the pin.
      const preset = CERAMIC_PRESETS.find(entry => command === `ceramic-${entry.id}`);
      if (command === 'ceramic' || preset) {
        const canvas = document.createElement('canvas');
        canvas.setAttribute('aria-hidden', 'true');
        drawCeramicSwatch(canvas, preset ?? getActiveCeramic(), 72);
        if (!preset) { ceramicPins.add(canvas); setPinsShow(ceramicKey(getActiveCeramic())); face.closest<HTMLElement>('.floating-shortcut')?.setAttribute('data-opens-sheet', 'ceramic-sheet'); }
        face.append(canvas); return true;
      }
      const shading = command.startsWith('material-') ? command.slice('material-'.length) as Matcap : null;
      // (Esper's own materials only: every object has a toString, but "material-toString" names no material.)
      if (!shading || !Object.hasOwn(materials, shading)) return false;
      face.append(swatch(shading)); return true;
    } });
  // (The cheatsheet's key opens nothing over the open marking menu.)
  const customize = createCustomize({ getCommands: allCommands, settingsContent: document.querySelector<HTMLElement>('#settings-content')!,
    canOpen: () => !isInteracting() && !placementActive() && !getMarkingMenu()?.isOpen, restoreFocus: () => renderer.domElement.focus({ preventScroll: true }), report,
    setLayoutEditing: on => layoutEditor.setEditing(on), isLayoutEditing: () => layoutEditor.editing });
  layoutEditor.onEditingChange(() => customize.syncToggle());
  // Keys bound to other commands (Settings → Interface → Hotkeys) run them here. (Not typed in a field or a box, nor
  // while a box that holds the page is open, though the focus has fallen from it to the page, as it does when Hotkeys
  // redraws its rows: a key just bound and tried there is the box's.)
  window.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.repeat || event.isComposing) return;
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest('input, select, textarea, dialog, [contenteditable]:not([contenteditable="false"])')) return;
    const id = commandFor(event);
    // (The page is asked for a box only by a key bound to one of these commands: every other key passes without.)
    if (!id || HANDLED_COMMANDS.has(id) || boxHoldsPage()) return;
    const command = allCommands().find(entry => entry.id === id);
    if (!command) return;
    event.preventDefault();
    if (isInteracting() || placementActive()) { report('Finish or cancel the current action first.'); return; }
    if (command.enabled && !command.enabled()) { report(`${command.label}: ${command.reason?.() ?? 'not available now'}`); return; }
    command.run(); syncPalette();
  });
  document.querySelector<HTMLButtonElement>('#open-command-search')!.onclick = () => {
    getWorkspaceUI()?.close(); getPanelLayout()?.closeFloating(); renderer.domElement.focus({ preventScroll: true }); commandSearch.open();
  };
}
