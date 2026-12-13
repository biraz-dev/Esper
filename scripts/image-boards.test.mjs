import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';
import { installPage } from './page-stand-in.mjs';
import { standInCard } from './card-stand-in.mjs';

// Images in the viewport (src/image-boards.ts): pictures fitted for keeping,
// the mood board's rows, the view a snapped camera looks from, and a
// project keeping them (rust/src/project.rs checks and passes them on).
const { fitWithin, boardLayout, viewOfDirection, boardHistoryKey, boardHistoryMemory, createImageBoards, BOARD_COLUMNS, BOARD_GAP } = await load('image-boards');
const { encodeProject, decodeProject } = await load('project');
const { createHistory } = await load('history');
const { setupLocator } = await load('locator');

test('pictures are kept at most 2048 pixels a side, never enlarged', () => {
  assert.deepEqual(fitWithin(4096, 2048), [2048, 1024]);
  assert.deepEqual(fitWithin(1000, 3000), [683, 2048]);
  assert.deepEqual(fitWithin(800, 600), [800, 600]);
  assert.deepEqual(fitWithin(5000, 1), [2048, 1]);
});

test('the board: each picture as tall as the first, five to a row, rows below', () => {
  const sizes = [{ width: 400, height: 200 }, { width: 100, height: 100 }, { width: 300, height: 600 }, { width: 10, height: 10 }, { width: 50, height: 25 }, { width: 640, height: 480 }, { width: 1, height: 1 }];
  const rects = boardLayout(sizes);
  assert.equal(BOARD_COLUMNS, 5);
  for (const rect of rects) assert.equal(rect.height, 1, 'one unit tall');
  assert.deepEqual(rects.map(rect => +rect.width.toFixed(6)), [2, 1, 0.5, 1, 2, 1.333333, 1], 'as wide as its proportions');
  assert.deepEqual([rects[0].x, rects[0].y], [0, 0], 'from the board\'s origin');
  assert.equal(rects[1].x, 2 + BOARD_GAP, 'beside the last');
  assert.equal(rects[4].x, 2 + 1 + 0.5 + 1 + 4 * BOARD_GAP);
  assert.deepEqual([rects[5].x, rects[5].y], [0, -(1 + BOARD_GAP)], 'the sixth starts the next row');
  assert.deepEqual([rects[6].x, rects[6].y], [4 / 3 + BOARD_GAP, -(1 + BOARD_GAP)]);
});

test('the view a snapped camera looks from', () => {
  assert.equal(viewOfDirection(new THREE.Vector3(0, 0, 1)), 'front');
  assert.equal(viewOfDirection(new THREE.Vector3(0, 0, -1)), 'back');
  assert.equal(viewOfDirection(new THREE.Vector3(1, 0, 0)), 'right');
  assert.equal(viewOfDirection(new THREE.Vector3(-1, 0, 0)), 'left');
  assert.equal(viewOfDirection(new THREE.Vector3(0, 1, 0)), 'top');
  assert.equal(viewOfDirection(new THREE.Vector3(0, -1, 0)), 'bottom');
  assert.equal(viewOfDirection(new THREE.Vector3(1, 1, 1).normalize()), null, 'isometric: none');
  assert.equal(viewOfDirection(null), null);
});

// A one-pixel PNG.
const PIXEL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const identity = new THREE.Matrix4().elements;
const scene = () => ({ objects: [{ id: 'board', parentId: null, name: 'Mood Board', kind: 'null', shading: 'white', wireframe: false, hidden: false,
  isolatedOut: false, matrix: identity, matrixAutoUpdate: true, geometry: new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute([], 3)).setAttribute('normal', new THREE.Float32BufferAttribute([], 3)), position: [0, 0, 0], rotation: [0, 0, 0, 1],
  scale: [1, 1, 1], displayScale: [2, 2, 2], cylinder: null, lattice: null, curve: null, radial: null, pivot: null, field: null, fieldTargets: null, sdf: null, volume: null }],
  selected: [], points: null, curvePoints: null, polygonPoints: null, editingPivot: null, defaults: { activeShading: 'white', defaultWireframe: false, spawnScale: 1 } });

test('a project keeps the board\'s pictures and the views\' reference images', () => {
  const images = {
    board: { id: 'board', images: [{ src: PIXEL, width: 1, height: 1 }, { src: PIXEL.replace('png', 'webp'), width: 640, height: 480 }] },
    references: { front: { src: PIXEL, width: 1, height: 1, size: 4.5, offset: [0.25, -1], opacity: 0.6 }, top: { src: PIXEL.replace('png', 'jpeg'), width: 2, height: 3, size: 1, offset: [0, 0], opacity: 1 } },
  };
  const restored = decodeProject(encodeProject(scene(), { units: 'mm', images }));
  assert.deepEqual(restored.extras.images, images);
  assert.deepEqual(decodeProject(encodeProject(scene(), {})).extras, {}, 'none: none kept');
});

test('a project refuses pictures that are not PNG, JPEG or WebP data, or out of range', () => {
  const bad = [
    { board: { id: 'board', images: [{ src: 'https://example.com/a.png', width: 1, height: 1 }] } },
    { board: { id: 'board', images: [{ src: 'data:image/svg+xml;base64,PHN2Zz4=', width: 1, height: 1 }] } },
    { board: { id: 'board', images: [{ src: 'data:image/png;base64,<script>', width: 1, height: 1 }] } },
    { board: { id: 'board', images: [{ src: PIXEL, width: 0, height: 1 }] } },
    { board: { id: 'bad id!', images: [] } },
    { references: { front: { src: PIXEL, width: 1, height: 1, size: 0, offset: [0, 0], opacity: 0.5 } } },
    { references: { front: { src: PIXEL, width: 1, height: 1, size: 1, offset: [0, 0], opacity: 2 } } },
  ];
  for (const images of bad) assert.throws(() => encodeProject(scene(), { images }), /Invalid Esper project|must be/, JSON.stringify(images).slice(0, 80));
});

test('undo keeps each picture once, however many of its states hold it', () => {
  const big = { src: `data:image/png;base64,${'A'.repeat(400_000)}`, width: 2048, height: 1024 };
  let state = { objects: [], board: null };
  const history = createHistory(() => state, kept => { state = kept; }, kept => boardHistoryKey(kept.board), boardHistoryMemory);
  // Ten drops, each one edit, each state holding the big picture and its own small one.
  for (let i = 0; i < 10; i++) {
    history.begin();
    state = { objects: [], board: { id: 'board', images: [big, ...(state.board?.images.slice(1) ?? []), { src: PIXEL, width: 1, height: i + 1 }] } };
    history.commit();
  }
  assert.ok(history.memoryBytes < big.src.length, `the big picture is not counted per state (${history.memoryBytes} bytes)`);
  assert.equal(boardHistoryKey(null), '');
  assert.notEqual(boardHistoryKey(state.board), boardHistoryKey({ id: 'board', images: state.board.images.slice(0, -1) }), 'a picture fewer: another state');
  assert.equal(boardHistoryKey(state.board), boardHistoryKey({ id: 'board', images: [...state.board.images] }), 'the same pictures: the same state');
  history.undo();
  assert.equal(state.board.images.length, 10, 'the last drop undone');
  history.redo();
  assert.equal(state.board.images.length, 11);
});

test('a mood board emptied of its pictures is still the board when its project is opened again', () => {
  const objects = [], board = new THREE.Mesh();
  board.uuid = 'board'; board.userData = { kind: 'null', displayScale: [2, 2, 2] };
  const host = { scene: new THREE.Scene(), objects: () => objects, camera: () => new THREE.PerspectiveCamera(), snapped: () => null, target: () => new THREE.Vector3(),
    bounds: () => new THREE.Box3(), createBoard: () => { throw new Error('a second board'); }, edit: change => change(), invalidate() {} };
  const boards = createImageBoards(host);
  boards.restore({ board: { id: 'board', images: [{ src: PIXEL, width: 1, height: 1 }] } });
  objects.push(board);
  // Remove last, until none is left: the null is still the board, for the next pictures and for B.
  boards.removeLast();
  assert.ok(boards.present && boards.isBoard(board), 'emptied, still the board');
  const opened = createImageBoards(host);
  opened.restore(decodeProject(encodeProject(scene(), { images: boards.extras() })).extras.images);
  assert.ok(opened.present && opened.isBoard(board), 'saved and opened again, still the board');
  assert.deepEqual(opened.board, { id: 'board', images: [] });
});

// Opening a project is one edit, and it replaces the reference images with
// the file's. The undo history is wired here as the page wires it (main.ts):
// each state holds the board and the document's own set of references.
function studio() {
  const objects = [], doc = { name: 'my pot', x: 0 };
  const boards = createImageBoards({ scene: new THREE.Scene(), objects: () => objects, camera: () => new THREE.PerspectiveCamera(), snapped: () => null,
    target: () => new THREE.Vector3(), bounds: () => new THREE.Box3(), createBoard: () => { throw new Error('no board here'); }, edit: change => change(), invalidate() {} });
  const history = createHistory(() => ({ ...doc, board: boards.historyState(), references: boards.references }),
    state => { doc.name = state.name; doc.x = state.x; boards.restoreHistory(state.board, state.references); },
    state => `${state.name} ${state.x}${boardHistoryKey(state.board, state.references)}`, boardHistoryMemory);
  const move = () => { history.begin(); doc.x++; history.commit(); };
  const open = (name, images) => { history.begin(); doc.name = name; boards.restore(images); history.commit(); };
  return { doc, boards, history, move, open, references: () => boards.extras()?.references ?? {} };
}
const picture = (tail, bytes = 8) => ({ src: `data:image/png;base64,${'A'.repeat(bytes)}${tail}`, width: 10, height: 20 });

test('undoing the opening of a project brings back the reference images it replaced, as they were last set', () => {
  const { doc, boards, history, move, open, references } = studio();
  move();
  boards.setReference('front', picture('MINE'), 12);
  move();
  boards.updateReference('front', { opacity: 0.35, offset: [1, 2] });
  const mine = { front: { ...picture('MINE'), size: 12, offset: [1, 2], opacity: 0.35 } };
  assert.deepEqual(references(), mine);
  const file = { right: { ...picture('FILE'), size: 3, offset: [0, 0], opacity: 0.6 } };
  open('the opened file', { references: file });
  assert.deepEqual(references(), file, 'opened: the file\'s references');
  boards.updateReference('right', { size: 5 });
  history.undo();
  assert.equal(doc.name, 'my pot');
  assert.deepEqual(references(), mine, 'the opening undone: mine, with their size, place and opacity');
  // Setting a reference is no undo step of its own: an undo within the
  // document leaves them as they were last set.
  history.undo();
  assert.deepEqual(references(), mine);
  history.redo(); history.redo();
  assert.equal(doc.name, 'the opened file');
  assert.deepEqual(references(), { right: { ...file.right, size: 5 } }, 'redone: the file\'s, as last set');
});

test('opening a project with the same scene and other reference images is still a step that undo takes back', () => {
  const { boards, history, open, references } = studio();
  boards.setReference('top', picture('MINE'), 8);
  open('my pot', undefined);
  assert.deepEqual(references(), {}, 'the file has none');
  assert.equal(history.canUndo, true);
  history.undo();
  assert.deepEqual(Object.keys(references()), ['top']);
});

test('undo keeps a reference image once, however many of its states hold it', () => {
  const { boards, history, move } = studio(), big = picture('BIG', 400_000);
  move();
  boards.setReference('front', big, 12);
  for (let i = 0; i < 20; i++) move();
  assert.ok(history.memoryBytes < big.src.length, `the picture is not counted per state (${history.memoryBytes} bytes)`);
});

// The Images panel (src/image-panel.ts) on a stand-in page: a picture chosen
// with Load… for the view under Reference. Its height starts at most of the
// view's height (README, "Images"): in a free view, of the height the view
// shows at the point it turns about, which a snap to the view keeps (view.ts).
async function loadReference(camera, target) {
  const page = installPage(), { createImagePanel } = await load('image-panel');
  // (What readImage asks of the browser: the picture decoded, and a canvas that writes it out.)
  const createElement = page.document.createElement;
  page.document.createElement = tag => Object.assign(createElement(tag), tag === 'canvas' ? { toDataURL: type => `data:${type};base64,AAAA` } : {});
  globalThis.createImageBitmap = async file => ({ width: file.width, height: file.height, close() {} });
  try {
    const boards = createImageBoards({ scene: new THREE.Scene(), objects: () => [], camera: () => camera, snapped: () => null, target: () => target,
      bounds: () => new THREE.Box3(), createBoard: () => { throw new Error('no board here'); }, edit: change => change(), invalidate() {} });
    const said = [], panel = createImagePanel({ boards, viewport: page.document.createElement('div'), camera: () => camera, target: () => target, snapped: () => null, report: line => said.push(line) });
    page.$('#reference-view').value = 'front';
    panel.pick('reference');
    page.$('#image-file').files = [{ type: 'image/png', width: 640, height: 480 }];
    page.$('#image-file').onchange();
    for (let wait = 0; wait < 100 && !said.length; wait++) await new Promise(resolve => setTimeout(resolve, 1));
    assert.match(said[0] ?? '', /^Front reference image/, said.join(' · '));
    return boards.references.front;
  } finally { page.remove(); delete globalThis.createImageBitmap; }
}

test('a reference image loaded in a free view starts at most of the view\'s height, as a snap to the view would show it', async () => {
  // A form some 250 mm tall, seen from 400 mm with a lens of 50 degrees: the view is 373 mm high where it turns about.
  const target = new THREE.Vector3(10, 120, 0), camera = new THREE.PerspectiveCamera(50, 1.5, 0.1, 5000);
  camera.position.set(10, 120, 400); camera.lookAt(target); camera.updateMatrixWorld();
  const reference = await loadReference(camera, target), shown = 2 * 400 * Math.tan(THREE.MathUtils.degToRad(25));
  assert.ok(Math.abs(reference.size - 0.8 * shown) < 1e-9, `${reference.size} against ${0.8 * shown}`);
  assert.deepEqual([reference.width, reference.height], [640, 480]);
});

test('a reference image loaded in an orthographic view (a snapped one) starts at most of the height it shows, as before', async () => {
  const camera = new THREE.OrthographicCamera(-150, 150, 100, -100, 0.1, 5000);
  camera.zoom = 2; camera.position.set(0, 0, 400); camera.updateProjectionMatrix(); camera.updateMatrixWorld();
  const reference = await loadReference(camera, new THREE.Vector3());
  assert.equal(reference.size, 200 / 2 * 0.8);
});

// The page's picture decoder as image-boards.ts uses it (`new Image()`, its
// `src` and `onload`): each picture's own pixels are the size its data holds
// (`sizes`, by data URL), whatever a project says of it, known once decoded
// (a picture not on the page gives its own size as its width and height too).
function installDecoder(sizes = new Map()) {
  const made = [], before = Object.getOwnPropertyDescriptor(globalThis, 'Image');
  globalThis.Image = class { constructor() { this.onload = null; this.naturalWidth = this.width = 0; this.naturalHeight = this.height = 0; made.push(this); } };
  return {
    made,
    /** Decodes each picture asked for so far and says so (onload), as the browser does a moment later. */
    decode() {
      for (const image of made) if (!image.decoded && sizes.has(image.src)) {
        image.decoded = true; [image.naturalWidth, image.naturalHeight] = sizes.get(image.src); image.width = image.naturalWidth; image.height = image.naturalHeight;
        image.onload?.();
      }
    },
    remove() { if (before) Object.defineProperty(globalThis, 'Image', before); else delete globalThis.Image; },
  };
}
const boardNullMesh = () => {
  const board = new THREE.Mesh();
  board.uuid = 'board'; board.userData = { kind: 'null', displayScale: [2, 2, 2] };
  return board;
};

test('a picture larger than Esper keeps, in a project made elsewhere, is drawn at most 2048 pixels a side; the project keeps it as it came', () => {
  // As a project file may hold them (rust/src/project.rs takes sides up to 16384): one far larger than Esper
  // keeps, one that says 2048 but holds more, one at 2048 exactly and one smaller, the first also a reference.
  const big = { src: 'data:image/png;base64,BIGAAAA', width: 8192, height: 4096 }, fibbed = { src: 'data:image/png;base64,FIBAAAA', width: 2048, height: 2048 };
  const edge = { src: 'data:image/webp;base64,EDGEAAAA', width: 2048, height: 1536 }, small = { src: 'data:image/jpeg;base64,SMALLAAA', width: 800, height: 600 };
  const decoder = installDecoder(new Map([[big.src, [8192, 4096]], [fibbed.src, [6000, 6000]], [edge.src, [2048, 1536]], [small.src, [800, 600]]]));
  const page = installPage(), canvases = [], createElement = page.document.createElement;
  page.document.createElement = tag => {
    const element = createElement(tag);
    if (tag === 'canvas') { const drawn = element.drawn = [], context = element.getContext('2d'); context.drawImage = (...args) => drawn.push(args); canvases.push(element); }
    return element;
  };
  try {
    const scene = new THREE.Scene(), board = boardNullMesh(), objects = [board];
    const boards = createImageBoards({ scene, objects: () => objects, camera: () => new THREE.PerspectiveCamera(), snapped: () => new THREE.Vector3(0, 0, 1), target: () => new THREE.Vector3(),
      bounds: () => new THREE.Box3(), createBoard: () => { throw new Error('no board here'); }, edit: change => change(), invalidate() {} });
    const extras = { board: { id: 'board', images: [big, fibbed, edge, small] }, references: { front: { ...big, size: 4, offset: [0.5, -1], opacity: 0.6 } } };
    boards.restore(structuredClone(extras));
    boards.sync();
    decoder.decode();
    const quads = [1, 2, 3, 4].map(i => board.getObjectByName(`Board picture ${i}`)), [bigShown, fibbedShown, edgeShown, smallShown] = quads.map(quad => quad.material.map);
    const decoded = picture => decoder.made.find(image => image.src === picture.src);
    // Drawn fitted within 2048 by its own pixels, once, from the decoded picture.
    assert.deepEqual([bigShown.image.width, bigShown.image.height], [2048, 1024], 'the 8192 picture drawn at 2048');
    assert.deepEqual([fibbedShown.image.width, fibbedShown.image.height], [2048, 2048], 'by the pixels it holds, not the size it says');
    assert.deepEqual(bigShown.image.drawn, [[decoded(big), 0, 0, 2048, 1024]]);
    // At 2048 or less: the decoded picture itself, as before, with no copy.
    assert.equal(edgeShown.image, decoded(edge));
    assert.equal(smallShown.image, decoded(small));
    assert.equal(canvases.length, 2, 'a copy only of the two larger pictures');
    for (const shown of [bigShown, fibbedShown, edgeShown, smallShown]) assert.equal(shown.version, 1, 'each made ready to draw once decoded');
    // The board's layout and the reference's size come from the project's numbers, as before; the reference
    // of the same picture shares its texture.
    assert.deepEqual([quads[0].scale.x, quads[0].scale.y], [2, 1]);
    const reference = scene.getObjectByName('Front reference');
    assert.equal(reference.material.map, bigShown);
    assert.deepEqual([reference.scale.x, reference.scale.y], [8, 4]);
    // The project and the undo history keep each picture as it came, byte for byte.
    assert.deepEqual(boards.extras(), extras);
    assert.deepEqual(boards.historyState(), extras.board);
  } finally { page.remove(); decoder.remove(); }
});

// Counts each dispose() of a texture, a geometry or a material: what leaves the graphics card.
function countDisposals() {
  const counts = new Map(), kinds = [THREE.Texture, THREE.BufferGeometry, THREE.Material], originals = kinds.map(Kind => Kind.prototype.dispose);
  kinds.forEach((Kind, i) => { Kind.prototype.dispose = function () { counts.set(this, (counts.get(this) ?? 0) + 1); return originals[i].call(this); }; });
  return { of: thing => counts.get(thing) ?? 0, remove: () => kinds.forEach((Kind, i) => { Kind.prototype.dispose = originals[i]; }) };
}
// The mood board as the page drives it (main.ts): the undo history with the
// scene's capture and restore (an undo or a redo makes every object again, a
// new null of the same id, as restoreScene does), each null with its cross
// unless `crosses` is false (locator.ts), pictures added through readImage,
// Delete as removeObjects does it (the null leaves the objects, and the
// boards are not told), and frames (sync) drawn when asked. Its objects have
// no surface of their own (one empty geometry among them, as the page's nulls
// share theirs), and its pictures are decoded when asked (`decode`).
function boardStudio({ crosses = true } = {}) {
  const sizes = new Map(), page = installPage(), decoder = installDecoder(sizes), scene = new THREE.Scene(), objects = [], empty = new THREE.BufferGeometry();
  let written = 0, history = null;
  const createElement = page.document.createElement;
  page.document.createElement = tag => Object.assign(createElement(tag), tag === 'canvas' ? { toDataURL: type => `data:${type};base64,PIC${++written}AAAA` } : {});
  globalThis.createImageBitmap = async file => ({ width: file.width, height: file.height, close() {} });
  const makeNull = (displayScale, id) => {
    const mesh = new THREE.Mesh(empty);
    if (id) mesh.uuid = id;
    mesh.userData = { kind: 'null', displayScale };
    if (crosses) setupLocator(mesh);
    return mesh;
  };
  const boards = createImageBoards({
    scene, objects: () => objects, camera: () => new THREE.PerspectiveCamera(), snapped: () => new THREE.Vector3(0, 0, 1), target: () => new THREE.Vector3(), bounds: () => new THREE.Box3(),
    createBoard: (position, quaternion, size) => {
      const board = makeNull([size, size, size]);
      board.position.copy(position); board.quaternion.copy(quaternion); objects.push(board); scene.add(board);
      return board;
    },
    edit: change => { history.begin(); try { change(); } finally { history.commit(); } }, invalidate() {},
  });
  const capture = () => ({ objects: objects.map(mesh => ({ id: mesh.uuid, kind: mesh.userData.kind, displayScale: mesh.userData.displayScale })), board: boards.historyState(), references: boards.references });
  const restoreScene = state => {
    for (const mesh of objects) mesh.removeFromParent();
    objects.length = 0;
    for (const row of state.objects) {
      const mesh = row.kind === 'null' ? makeNull(row.displayScale, row.id) : Object.assign(new THREE.Mesh(empty), { uuid: row.id, userData: { kind: row.kind } });
      objects.push(mesh); scene.add(mesh);
    }
  };
  history = createHistory(capture, state => { restoreScene(state); boards.restoreHistory(state.board, state.references); },
    state => JSON.stringify(state.objects) + boardHistoryKey(state.board, state.references), boardHistoryMemory);
  const edit = change => { history.begin(); change(); history.commit(); };
  return {
    scene, boards, history, decoder,
    addShape: kind => edit(() => { const mesh = new THREE.Mesh(empty); mesh.userData = { kind }; objects.push(mesh); scene.add(mesh); }),
    deleteBoard: () => edit(() => { const board = objects.find(mesh => boards.isBoard(mesh)); objects.splice(objects.indexOf(board), 1); board.removeFromParent(); }),
    /** A project opened as the page opens one (main.ts): one edit, its objects made, then its images taken up. */
    open: (rows, images) => edit(() => { restoreScene({ objects: rows }); boards.restore(images); }),
    frame: (frames = 1) => { for (let i = 0; i < frames; i++) boards.sync(); },
    /** Decodes the pictures asked for so far, each at the size it is kept at: ready to draw. */
    decode: () => { for (const image of [...boards.board?.images ?? [], ...Object.values(boards.references)]) sizes.set(image.src, [image.width, image.height]); decoder.decode(); },
    /** What the scene draws whose name starts with `name`. */
    drawn: name => { const found = []; scene.traverse(child => { if (child.name.startsWith(name)) found.push(child); }); return found; },
    remove: () => { page.remove(); decoder.remove(); delete globalThis.createImageBitmap; },
  };
}

test('a deleted mood board lets go of its pictures on the graphics card, once, and keeps them, so undoing the delete shows them at once', async () => {
  const s = boardStudio({ crosses: false }), disposals = countDisposals();
  try {
    s.addShape('sphere');
    assert.equal(await s.boards.addImages([{ width: 4032, height: 3024 }, { width: 4032, height: 3024 }, { width: 3024, height: 4032 }]), 3);
    // The second picture is the front view's reference image too: one texture, by its data.
    s.boards.setReference('front', s.boards.board.images[1], 4);
    s.frame();
    const textures = s.drawn('Board picture').map(quad => quad.material.map), decoded = s.decoder.made.length;
    assert.equal(new Set(textures).size, 3);
    assert.equal(s.drawn('Front reference')[0].material.map, textures[1]);
    const plane = s.drawn('Board picture')[0].geometry, frameColour = s.drawn('Board frame')[0].material;
    s.deleteBoard();
    s.frame(5);
    assert.equal(s.boards.present, false, 'the board is gone from the scene');
    assert.equal(s.boards.extras().board, undefined, 'and from the project, as before');
    assert.deepEqual(textures.map(disposals.of), [1, 0, 1], 'its own pictures let go once, not once a frame; the reference\'s kept');
    // Work goes on: shapes added, an undo and a redo, frames drawn.
    s.addShape('cube'); s.frame(); s.history.undo(); s.frame(); s.history.redo(); s.frame(); s.addShape('cone'); s.frame(3);
    assert.equal(disposals.of(textures[1]), 0, 'never the picture a reference image still shows');
    // Undone to before the delete: the board is back with every picture, its very textures, none decoded again.
    s.history.undo(); s.history.undo(); s.history.undo(); s.frame();
    assert.equal(s.boards.present, true);
    assert.deepEqual(s.drawn('Board picture').map(quad => quad.material.map), textures);
    assert.equal(s.decoder.made.length, decoded, 'no picture decoded again');
    assert.equal(s.boards.extras().board.images.length, 3);
    // The pictures' shared plane and the frame's plain colour are never let go.
    assert.deepEqual([disposals.of(plane), disposals.of(frameColour)], [0, 0]);
  } finally { disposals.remove(); s.remove(); }
});

test('each undo or redo that makes the board\'s null again lets go of the outline of the display it replaces and hands its pictures\' materials on; a delete lets go of the one shown', async () => {
  const s = boardStudio(), disposals = countDisposals();
  try {
    await s.boards.addImages([{ width: 800, height: 600 }, { width: 600, height: 800 }]);
    s.frame();
    const plane = s.drawn('Board picture')[0].geometry, frameColour = s.drawn('Board frame')[0].material;
    // Each display drawn: its frame's outline and its pictures' materials.
    const displays = [], note = () => {
      const outline = s.drawn('Board frame')[0].geometry;
      if (!displays.some(display => display[0] === outline)) displays.push([outline, ...s.drawn('Board picture').map(quad => quad.material)]);
    };
    note();
    s.addShape('sphere'); s.frame(); note();
    for (let step = 0; step < 4; step++) { s.history.undo(); s.frame(); note(); s.history.redo(); s.frame(); note(); }
    const shown = displays.pop();
    assert.equal(displays.length, 8, 'each undo and redo drew the board on a new null');
    // A display replaced lets go of its outline, once. Its pictures' materials go on to the display that replaces
    // it (let go before that one is drawn, they would take their shader programs with them): the same two throughout.
    for (const display of displays) {
      assert.equal(disposals.of(display[0]), 1, 'a display replaced: its outline let go once');
      assert.ok(display.length === 3 && display[1] === shown[1] && display[2] === shown[2], 'its pictures\' materials handed on');
    }
    assert.deepEqual(shown.map(disposals.of), [0, 0, 0], 'the one shown kept');
    s.deleteBoard(); s.frame(3);
    assert.deepEqual(shown.map(disposals.of), [1, 1, 1], 'deleted, its null gone: let go');
    // Never the pictures' shared plane, nor the frame's colour, which is the nulls' cross's (locator.ts).
    assert.deepEqual([disposals.of(plane), disposals.of(frameColour)], [0, 0]);
  } finally { disposals.remove(); s.remove(); }
});

test('a picture that leaves the board, by the undo of its drop or by Remove last, lets go of its material; the pictures that stay keep theirs', async () => {
  const s = boardStudio(), disposals = countDisposals();
  try {
    await s.boards.addImages([{ width: 800, height: 600 }, { width: 600, height: 800 }]);
    s.frame();
    const materials = () => s.drawn('Board picture').map(quad => quad.material), [first, second] = materials();
    // A third picture dropped (the same null): the two before it keep their materials.
    await s.boards.addImages([{ width: 640, height: 480 }]);
    s.frame();
    const third = materials()[2];
    assert.ok(materials().length === 3 && materials()[0] === first && materials()[1] === second && third !== first && third !== second);
    // The drop undone (the null made again): the third's material is let go, once.
    s.history.undo(); s.frame(2);
    assert.ok(materials().length === 2 && materials()[0] === first && materials()[1] === second, 'the two that stay, with their materials');
    assert.deepEqual([first, second, third].map(disposals.of), [0, 0, 1]);
    // Redone, then taken off with Remove last (the same null): likewise.
    s.history.redo(); s.frame();
    const again = materials()[2];
    assert.ok(materials().length === 3 && materials()[0] === first && materials()[1] === second && again !== third);
    s.boards.removeLast(); s.frame(2);
    assert.ok(materials().length === 2 && materials()[0] === first && materials()[1] === second);
    assert.deepEqual([first, second, third, again].map(disposals.of), [0, 0, 1, 1]);
    // A material goes on with its own picture only, wherever that picture now lies: a state that holds the two
    // the other way round shows each from its own texture.
    const [left, right] = s.boards.board.images;
    s.boards.restoreHistory({ id: s.boards.board.id, images: [right, left] }); s.frame();
    assert.deepEqual(materials().map(material => material.map.image.src), [right.src, left.src], 'each picture drawn from its own');
    assert.ok(materials()[0] === second && materials()[1] === first, 'and with the material it had');
    assert.deepEqual([first, second].map(disposals.of), [0, 0]);
  } finally { disposals.remove(); s.remove(); }
});

test('pictures dropped straight after the board is deleted, before a frame is drawn, make a new board and still let the old one go', async () => {
  const s = boardStudio(), disposals = countDisposals();
  try {
    await s.boards.addImages([{ width: 800, height: 600 }]);
    s.frame();
    const [old] = s.drawn('Board picture'), outline = s.drawn('Board frame')[0].geometry;
    s.deleteBoard();
    assert.equal(await s.boards.addImages([{ width: 640, height: 480 }]), 1);
    assert.deepEqual([disposals.of(old.material.map), disposals.of(old.material), disposals.of(outline)], [1, 1, 1]);
    s.frame(3);
    assert.equal(disposals.of(old.material.map), 1, 'once');
    const [picture] = s.drawn('Board picture');
    assert.ok(s.boards.present && picture.material.map !== old.material.map, 'the new board, with its own picture');
    assert.equal(s.drawn('Board picture').length, 1);
  } finally { disposals.remove(); s.remove(); }
});

// A deleted board's pictures are let go once a change, not once a frame. What can change which of them nothing
// shows any more, while the board stays deleted, is a reference image set or cleared, an undo or a redo, and
// the opening of a project: after each, the next frame lets go again of those nothing shows (the three tests below).
test('a board picture that is also a reference image is kept when the board is deleted; once the reference is cleared, the next frame lets it go', async () => {
  const s = boardStudio(), disposals = countDisposals();
  try {
    await s.boards.addImages([{ width: 800, height: 600 }, { width: 600, height: 800 }]);
    s.boards.setReference('front', s.boards.board.images[0], 4);
    s.frame();
    const [shared, own] = s.drawn('Board picture').map(quad => quad.material.map);
    assert.equal(s.drawn('Front reference')[0].material.map, shared, 'one texture, by its data');
    s.deleteBoard(); s.frame(3);
    assert.deepEqual([shared, own].map(disposals.of), [0, 1], 'deleted: the picture the reference shows stays on the card');
    // Clear, in the Images panel: nothing shows that picture now.
    s.boards.setReference('front', null); s.frame(3);
    assert.equal(disposals.of(shared), 1, 'the reference cleared: let go, once');
    // The delete undone: the board is back with both pictures, their very textures.
    s.history.undo(); s.frame();
    assert.deepEqual(s.drawn('Board picture').map(quad => quad.material.map), [shared, own]);
  } finally { disposals.remove(); s.remove(); }
});

test('a deleted board\'s picture that the project opened next shows as a reference image is let go when the opening is undone', async () => {
  const s = boardStudio(), disposals = countDisposals();
  try {
    await s.boards.addImages([{ width: 800, height: 600 }, { width: 600, height: 800 }]);
    s.frame();
    const [first] = s.drawn('Board picture').map(quad => quad.material.map), [picture] = s.boards.board.images;
    s.deleteBoard(); s.frame();
    assert.equal(disposals.of(first), 1, 'deleted: let go');
    // A project opened (one edit) with no board, whose Front reference is that same picture, by its data: the
    // reference shows it, from the texture kept.
    s.open([{ id: 'pot', kind: 'sphere' }], { references: { front: { ...picture, size: 4, offset: [0, 0], opacity: 0.6 } } });
    s.frame(3);
    assert.equal(s.drawn('Front reference')[0].material.map, first, 'the reference shows it');
    assert.equal(disposals.of(first), 1, 'kept while it does');
    // The opening undone: the document before it again, its board still deleted, with no reference image.
    s.history.undo(); s.frame(3);
    assert.deepEqual([s.boards.present, s.boards.references], [false, {}]);
    assert.equal(disposals.of(first), 2, 'nothing shows it now: let go again, once');
  } finally { disposals.remove(); s.remove(); }
});

test('a project made elsewhere, whose mood board has no null in its scene, opened after a board was deleted: the pictures nothing shows are let go', async () => {
  const s = boardStudio(), disposals = countDisposals();
  try {
    await s.boards.addImages([{ width: 800, height: 600 }, { width: 600, height: 800 }]);
    s.boards.setReference('front', s.boards.board.images[0], 4);
    s.frame();
    const [shared] = s.drawn('Board picture').map(quad => quad.material.map), [picture] = s.boards.board.images;
    s.deleteBoard(); s.frame();
    assert.equal(disposals.of(shared), 0, 'deleted: the picture the reference shows stays on the card');
    // Such a project names a board with that picture (a project's check takes any board, with its null or
    // without: rust/src/project.rs) and has no reference image: no board is drawn, and nothing shows the picture.
    s.open([{ id: 'pot', kind: 'sphere' }], { board: { id: 'no-such-null', images: [picture] } });
    s.frame(3);
    assert.deepEqual([s.boards.present, s.drawn('Board picture').length, s.boards.references], [false, 0, {}]);
    assert.equal(disposals.of(shared), 1, 'let go, once');
  } finally { disposals.remove(); s.remove(); }
});

// The studio drawn by three.js's own renderer, on a stand-in for the graphics card (card-stand-in.mjs): a frame
// is the board's sync and then the draw, as the page's frames are. What three.js compiles, puts on the card and
// takes off it is counted there, and in its own tally (renderer.info).
function drawing(s) {
  const card = standInCard(), renderer = new THREE.WebGLRenderer({ canvas: card.canvas, context: card.gl });
  // (In millimetres: a new board in an empty scene stands about 32 mm off, as a 50 mm ball's scene puts it.)
  const camera = new THREE.PerspectiveCamera(90, 2, 2.5, 2500);
  camera.position.set(0, 0, 75);
  return { card, renderer, frame: () => { s.frame(); renderer.render(s.scene, camera); } };
}

test('an undo or a redo with a mood board in the scene compiles no shader program, and nothing of the board\'s climbs on the graphics card', async () => {
  const s = boardStudio(), disposals = countDisposals(), { card, renderer, frame } = drawing(s);
  try {
    await s.boards.addImages([{ width: 800, height: 600 }, { width: 600, height: 800 }]);
    s.decode(); s.addShape('cube'); frame();
    assert.deepEqual(card.linked.filter(kind => kind === 'picture'), ['picture', 'picture'], 'first drawn: the pictures\' two programs (their backs, then their fronts), compiled once');
    // What is on the card: three.js's own tally, the card's, and the pictures' materials not let go.
    const materials = new Set(), onCard = () => {
      for (const quad of s.drawn('Board picture')) materials.add(quad.material);
      return { programs: renderer.info.programs.length, textures: renderer.info.memory.textures, geometries: renderer.info.memory.geometries,
        buffers: card.live.buffers, vertexArrays: card.live.vertexArrays, materials: [...materials].filter(material => !disposals.of(material)).length };
    };
    const before = onCard(), decoded = s.decoder.made.length;
    assert.deepEqual([before.textures, before.materials], [2, 2], 'two pictures, a material each');
    card.linked.length = 0;
    // Twenty rounds of Ctrl+Z and Ctrl+Shift+Z, a frame after each: the null is made again each time, and
    // the board's display on it. A program compiled is a hitch in that frame on integrated graphics.
    for (let round = 1; round <= 20; round++) {
      s.history.undo(); frame();
      assert.deepEqual(card.linked.splice(0), [], `undo ${round}: no shader program compiled`);
      s.history.redo(); frame();
      assert.deepEqual(card.linked.splice(0), [], `redo ${round}: no shader program compiled`);
      assert.deepEqual(onCard(), before, `round ${round}: as much on the card as before it`);
    }
    // The same with the board hidden (B), where nothing of it is drawn after the undo: shown again, none compiled.
    s.boards.toggle(false); frame(); s.history.undo(); frame(); s.history.redo(); frame(); s.boards.toggle(true); frame();
    assert.deepEqual([card.linked.splice(0), onCard()], [[], before], 'hidden over an undo and a redo, then shown');
    // Deleted: its pictures leave the card, with their materials and the frame's outline (the shared plane stays).
    s.deleteBoard(); frame();
    const deleted = onCard();
    assert.deepEqual([deleted.textures, deleted.materials, deleted.geometries], [0, 0, before.geometries - 1], 'deleted: let go');
    // The delete undone: the board is back in the first frame drawn, all of it, from the pictures kept.
    s.history.undo(); frame();
    assert.equal(s.drawn('Board picture').length, 2);
    assert.deepEqual(onCard(), before, 'undone: on the card again in that frame');
    assert.equal(s.decoder.made.length, decoded, 'no picture decoded again');
    // A picture more on the board (the same null): the two before it keep their programs, so none is compiled.
    card.linked.length = 0;
    await s.boards.addImages([{ width: 640, height: 480 }]);
    s.decode(); frame();
    assert.deepEqual([card.linked, renderer.info.memory.textures, onCard().materials], [[], 3, 3], 'a third picture: its texture and material, no program');
  } finally { renderer.dispose(); disposals.remove(); s.remove(); }
});
