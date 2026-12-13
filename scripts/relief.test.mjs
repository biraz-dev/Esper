import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { load } from './load-typescript.mjs';

const { reliefGeometry, reliefSolid, DEFAULT_RELIEF } = await load('relief');
const { contourPolygons } = await load('contour');
const { normalizeSDF, DEFAULT_SDF, sdfSeed, sdfPreviewShapes } = await load('sdf');
const { primitiveBounds, validateContour } = await load('sdf-primitives');
const { withDescendants } = await load('hierarchy');
// The sizes these designs were drawn for: Emboss's defaults before Esper was millimetres
// (depth and plate 0.2, margin 0.1). Its defaults now are 25 times those, in millimetres.
const RELIEF = { ...DEFAULT_RELIEF, depth: .2, base: .2, margin: .1 };
const options = patch => ({ ...RELIEF, detail: 60, ...patch });
// A step pyramid seen from above: a 4 × 4 slab with a 2 × 2 block on top.
function design() {
  const slab = new THREE.Mesh(new THREE.BoxGeometry(4, 1, 4)); slab.position.set(0, .5, 0);
  const block = new THREE.Mesh(new THREE.BoxGeometry(2, 1, 2)); block.position.set(1, 1.5, 0);
  return [slab, block];
}
function closed(geometry) {
  const position = geometry.getAttribute('position');
  const key = i => [position.getX(i), position.getY(i), position.getZ(i)].map(v => v.toFixed(5)).join(',');
  const edges = new Map();
  let volume = 0;
  for (let t = 0; t < position.count; t += 3) {
    const [a, b, c] = [0, 1, 2].map(k => new THREE.Vector3().fromBufferAttribute(position, t + k));
    volume += a.dot(new THREE.Vector3().crossVectors(b, c)) / 6;
    for (let k = 0; k < 3; k++) {
      const p = key(t + k), q = key(t + (k + 1) % 3);
      const edge = p < q ? `${p}|${q}` : `${q}|${p}`, direction = p < q ? 1 : -1;
      const entry = edges.get(edge) ?? [0, 0]; entry[0]++; entry[1] += direction; edges.set(edge, entry);
    }
  }
  return { closed: [...edges.values()].every(([count, balance]) => count === 2 && balance === 0), volume };
}
const heightAt = (geometry, x, z) => {
  const position = geometry.getAttribute('position');
  let best = -Infinity;
  for (let i = 0; i < position.count; i++) {
    if (Math.abs(position.getX(i) - x) < .15 && Math.abs(position.getZ(i) - z) < .15) best = Math.max(best, position.getY(i));
  }
  return best;
};

test('Emboss starts in millimetres: a 5 mm relief on a 5 mm plate, 2.5 mm of margin', () => {
  assert.deepEqual([DEFAULT_RELIEF.depth, DEFAULT_RELIEF.base, DEFAULT_RELIEF.margin], [5, 5, 2.5]);
});

test('a relief is a closed, outward solid: plate plus the design squeezed to its depth', () => {
  const geometry = reliefGeometry(design(), new THREE.Matrix4(), options({ depth: .3, base: .2, margin: .5 }));
  const { closed: watertight, volume } = closed(geometry);
  assert.ok(watertight, 'every edge joins exactly two faces, in opposite directions');
  assert.ok(volume > 0, 'faces point outward');
  geometry.computeBoundingBox();
  const b = geometry.boundingBox;
  assert.ok(Math.abs(b.min.y) < 1e-9, 'the plate sits on the plane');
  assert.ok(Math.abs(b.max.y - .5) < 1e-6, 'top of the relief at base + depth');
  assert.ok(b.max.x > 2.4 && b.min.x < -2.4, 'the plate reaches the margin');
  // The slab's top (lowest design height) stands at the plate; the block at the full depth.
  assert.ok(Math.abs(heightAt(geometry, -1.2, 0) - .2) < .02, `slab at the plate: ${heightAt(geometry, -1.2, 0)}`);
  assert.ok(Math.abs(heightAt(geometry, 1, 0) - .5) < .02, 'block at base + depth');
});

test('an outline plate follows the design; mirror and invert', () => {
  const outline = reliefGeometry(design(), new THREE.Matrix4(), options({ plate: 'outline', margin: 0 }));
  assert.ok(closed(outline).closed);
  outline.computeBoundingBox();
  assert.ok(outline.boundingBox.max.x < 2.2 && outline.boundingBox.min.x > -2.2, 'no margin beyond the outline');
  const mirrored = reliefGeometry(design(), new THREE.Matrix4(), options({ mirror: true, margin: 0 }));
  const { closed: watertight, volume } = closed(mirrored);
  assert.ok(watertight && volume > 0, 'mirrored stays closed and outward');
  assert.ok(Math.abs(heightAt(mirrored, -1, 0) - .4) < .02, 'the block appears on the other side');
  const inverted = reliefGeometry(design(), new THREE.Matrix4(), options({ invert: true, depth: .3, base: .2, margin: .5 }));
  const check = closed(inverted);
  assert.ok(check.closed && check.volume > 0);
  // Pressed in: the block (highest) is deepest, down to the base; the margin stays at base + depth.
  assert.ok(Math.abs(heightAt(inverted, 1, 0) - .2) < .02, 'block pressed down to the base');
  assert.ok(Math.abs(heightAt(inverted, 2.4, 0) - .5) < .02, 'plate surface around the design');
});

// The cells of a relief's plate, read back from the solid's bottom faces (two triangles at height 0 under each cell).
function plateCells(field, patch) {
  const { nx, ny, cell, ox, oy } = field, cells = new Uint8Array(nx * ny);
  const position = reliefSolid(field, options(patch)).getAttribute('position');
  for (let t = 0; t < position.count; t += 3) {
    if (position.getY(t) !== 0 || position.getY(t + 1) !== 0 || position.getY(t + 2) !== 0) continue;
    const x = (position.getX(t) + position.getX(t + 1) + position.getX(t + 2)) / 3, z = (position.getZ(t) + position.getZ(t + 1) + position.getZ(t + 2)) / 3;
    cells[Math.round((-z - oy) / cell) * nx + Math.round((x - ox) / cell)] = 1;
  }
  return cells;
}
// The outline grown by the margin as it was first made: a disc of cells stamped around every covered cell.
function stampedCells({ nx, ny, covered, cell }, margin) {
  const reach = Math.max(0, margin) / cell, r = Math.ceil(reach), cells = new Uint8Array(nx * ny);
  for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) {
    if (!covered[y * nx + x]) continue;
    for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
      const X = x + dx, Y = y + dy;
      if (dx * dx + dy * dy <= reach * reach + 1e-9 && X >= 0 && Y >= 0 && X < nx && Y < ny) cells[Y * nx + X] = 1;
    }
  }
  return cells;
}

test('an outline plate is the cells within the margin of the design: those a disc stamped around each covered cell reaches', () => {
  // Designs as covered cells: scattered cells (thin to dense), a ring, a lone cell, cells in the corners.
  let state = 7;
  const random = () => (state = (state * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  const field = (nx, ny, cell, cover) => {
    const covered = Uint8Array.from({ length: nx * ny }, (_, i) => cover(i % nx, Math.floor(i / nx)) ? 1 : 0);
    return { heights: Float64Array.from(covered), covered, nx, ny, cell, ox: -1.25, oy: .5 };
  };
  const fields = [
    field(40, 31, 1, () => random() < .02), field(33, 40, .1, () => random() < .3), field(25, 25, .37, () => random() < .9),
    field(41, 41, 1, (x, y) => Math.abs(Math.hypot(x - 20, y - 20) - 9) < 1.2), field(30, 22, .25, (x, y) => x === 11 && y === 7),
    field(24, 18, 1, (x, y) => (x === 0 || x === 23) && (y === 0 || y === 17)),
  ];
  // Margins in cells: none, under a cell, whole cells (3, 4, 5: a disc's rim passes through cell centres), between, and wider than the grid.
  for (const plan of fields) for (const cells of [0, .5, 1, Math.SQRT2, 2.5, 3, 4, 5, 7.3, 10, 13, 60]) {
    const margin = cells * plan.cell;
    assert.deepEqual(plateCells(plan, { plate: 'outline', margin }), stampedCells(plan, margin), `${plan.nx} × ${plan.ny}, cell ${plan.cell}, margin ${cells} cells`);
  }
});

test('an outline plate with a wide margin takes about as long as a rectangle plate', () => {
  // Emboss runs on the page's own thread: this is a matter of time. A margin as wide as the design, at a detail
  // of 100: stamping a disc around every covered cell took 12 times the rectangle plate's time here (30 and more
  // at the dialog's detail of 300). Measured as the process's own time, the best of three, with room to spare.
  const design = [new THREE.Mesh(new THREE.BoxGeometry(2, 1, 2))];
  const seconds = plate => Math.min(...[0, 1, 2].map(() => {
    const before = process.cpuUsage();
    reliefGeometry(design, new THREE.Matrix4(), options({ detail: 100, plate, margin: 2 })).dispose();
    const spent = process.cpuUsage(before);
    return (spent.user + spent.system) / 1e6;
  }));
  const rectangle = seconds('rectangle'), outline = seconds('outline');
  assert.ok(outline < rectangle * 4, `outline plate ${outline.toFixed(2)} s, rectangle plate ${rectangle.toFixed(2)} s`);
});

test('nothing on the plane gives no relief', () => {
  const edgeOn = new THREE.Mesh(new THREE.PlaneGeometry(1, 1)); // In XY: seen edge-on from above.
  assert.equal(reliefGeometry([edgeOn], new THREE.Matrix4(), options()), null);
});

// Emboss by squashing is a private function of main-create.ts: run the actual one
// (as command-readiness.test.mjs runs main's command adapter), without WebGL.
// The design's meshes stand for SDF shapes; no copies are made of them here.
const createSource = readFileSync(new URL('../src/main-create.ts', import.meta.url), 'utf8');
const squashJS = ts.transpileModule(createSource.slice(createSource.indexOf('  function squashEmboss('), createSource.indexOf('  const reliefDialog =')),
  { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
function squashEmboss(sources, settings = {}) {
  const blocks = [], reports = [];
  const dependencies = { THREE, getSelected: () => sources, objects: sources, withDescendants, isSDF: () => true, isInstance: () => false,
    workplane: { position: new THREE.Vector3(), orientation: new THREE.Quaternion() }, report: text => reports.push(text),
    withCurrentGeometry: (label, action) => action(), contourPolygons, normalizeSDF, beginEdit() {},
    addPolygon(contour, frame) {
      const block = new THREE.Mesh(sdfSeed());
      block.userData = { kind: 'sdf-polygon', sdf: { ...DEFAULT_SDF, contour } };
      block.position.copy(frame.position); block.quaternion.copy(frame.orientation);
      blocks.push(block); return block;
    },
    clipboardEntries: () => [], placeCopies: () => [], applyTransform() {}, captureTransform() {}, reparent() {},
    modifiers: { update() {} }, selection: { select() {} }, commitEdit() {} };
  new Function(...Object.keys(dependencies), `${squashJS}; return squashEmboss;`)(...Object.values(dependencies))({ ...RELIEF, ...settings }, sources);
  return { blocks, reports };
}

test('a squashed emboss of a design far from the workplane origin makes a block of the design\'s outline, beside it', () => {
  // 100 wide, 900 from the origin: beside it, the block lies past the 1000 units a polygon's points may reach from its own origin.
  const design = new THREE.Mesh(new THREE.CylinderGeometry(50, 50, 20, 64).translate(900, 0, 0));
  const { blocks, reports } = squashEmboss([design]);
  assert.equal(blocks.length, 1, reports.join(' · '));
  const bounds = primitiveBounds('sdf-polygon', blocks[0].userData.sdf), size = bounds.getSize(new THREE.Vector3());
  // The outline is the disc grown by the margin of 0.1 (to within a grid cell of 0.5).
  assert.ok(Math.abs(size.x - 100.2) < 1.5 && Math.abs(size.z - 100.2) < 1.5, `the block is as large as the outline, not the default square: ${size.x} × ${size.z}`);
  // Beside the design: moved along the plane's x by the design's width, the margins and a quarter more.
  const placed = bounds.clone().translate(blocks[0].position), shift = 100 + .2 + 25;
  assert.ok(Math.abs(placed.min.x - (850 - .1 + shift)) < 1 && Math.abs(placed.max.x - (950 + .1 + shift)) < 1, `it stands beside the design: ${placed.min.x} to ${placed.max.x}`);
  assert.ok(Math.abs(placed.min.z + 50.1) < 1 && Math.abs(placed.max.z - 50.1) < 1, `level with the design: ${placed.min.z} to ${placed.max.z}`);
  assert.ok(Math.abs(placed.min.y) < 1e-9 && Math.abs(placed.max.y - RELIEF.base) < 1e-9, 'standing on the plane, as thick as the base');
});

test('a squashed emboss of an outline wider than a polygon holds makes nothing and says why', () => {
  // A polygon's points reach 1000 units from its origin at most: 2400 across cannot fit, wherever the origin goes.
  const design = new THREE.Mesh(new THREE.CylinderGeometry(1200, 1200, 20, 64));
  const { blocks, reports } = squashEmboss([design]);
  assert.equal(blocks.length, 0, 'no default square in the outline\'s place');
  assert.match(reports.at(-1), /Height map/);
  // 600 across at the origin fits, though beside the design it lies past 1000 units from the workplane's origin.
  const fits = squashEmboss([new THREE.Mesh(new THREE.CylinderGeometry(300, 300, 20, 64))]);
  assert.equal(fits.blocks.length, 1, fits.reports.join(' · '));
  const size = primitiveBounds('sdf-polygon', fits.blocks[0].userData.sdf).getSize(new THREE.Vector3());
  assert.ok(Math.abs(size.x - 600.2) < 7 && Math.abs(size.z - 600.2) < 7, `the block is as large as the outline: ${size.x} × ${size.z}`);
});

test('a squashed emboss makes only blocks that can be drawn and saved; an outline too intricate for one makes nothing and says why', () => {
  // A flat design with the given outline (x, z pairs), lying on the plane.
  const slab = outline => new THREE.Mesh(new THREE.ExtrudeGeometry(new THREE.Shape(outline.map(([x, z]) => new THREE.Vector2(x, -z))),
    { depth: .5, bevelEnabled: false, curveSegments: 1, steps: 1 }).rotateX(-Math.PI / 2));
  const usable = blocks => {
    for (const block of blocks) assert.doesNotThrow(() => validateContour(block.userData.sdf.contour), 'a block\'s contour is one a polygon accepts');
    assert.doesNotThrow(() => sdfPreviewShapes(blocks, new Set(blocks)), 'the display draws the blocks each frame');
  };
  // A band of 5 turns winding outward: at a polygon's 64 points its outline crosses itself.
  const outer = [], inner = [];
  for (let i = 0; i <= 5 * 48; i++) {
    const a = i / 48 * 2 * Math.PI, r = .2 + .25 * a / (2 * Math.PI);
    outer.push([(r + .08) * Math.cos(a), (r + .08) * Math.sin(a)]); inner.push([r * Math.cos(a), r * Math.sin(a)]);
  }
  const spiral = squashEmboss([slab([...outer, ...inner.reverse()])], { margin: 0 });
  usable(spiral.blocks);
  assert.equal(spiral.blocks.length, 0, 'no part of an emboss');
  assert.match(spiral.reports.at(-1), /too intricate.*Height map/);
  // A star of 70 points is followed more coarsely.
  const star = squashEmboss([slab(Array.from({ length: 140 }, (_, i) => [(i % 2 ? .2 : 1.5) * Math.cos(i / 140 * 2 * Math.PI), (i % 2 ? .2 : 1.5) * Math.sin(i / 140 * 2 * Math.PI)]))], { margin: 0 });
  assert.ok(star.blocks.length >= 1, star.reports.join(' · '));
  usable(star.blocks);
});

// A squashed emboss of `selected` (its shapes `sources`), with copies made
// and parented as the page makes them; the scene's objects after it.
async function squashScene(selected, sources, objects, settings) {
  const { isSDF } = await load('sdf');
  const { reparent } = await load('hierarchy');
  const blocks = [];
  const copyOf = mesh => { const copy = mesh.clone(false); copy.userData = structuredClone(mesh.userData); copy.material = { dispose() {} }; return copy; };
  const dependencies = { THREE, getSelected: () => selected, objects, withDescendants, isSDF, isInstance: () => false,
    workplane: { position: new THREE.Vector3(), orientation: new THREE.Quaternion() }, report() {},
    withCurrentGeometry: (label, action) => action(), contourPolygons, normalizeSDF, beginEdit() {},
    addPolygon(contour, frame) {
      const block = new THREE.Mesh(sdfSeed());
      block.userData = { kind: 'sdf-polygon', sdf: { ...DEFAULT_SDF, contour } };
      block.position.copy(frame.position); block.quaternion.copy(frame.orientation);
      blocks.push(block); objects.push(block); return block;
    },
    // As the clipboard copies a branch: each copy knows its original, and its parent among the copies.
    clipboardEntries: roots => withDescendants(roots, objects).map(mesh => { const entry = copyOf(mesh); entry.userData.sourceId = mesh.uuid; return entry; }),
    placeCopies: entries => {
      const copies = entries.map(entry => { const copy = copyOf(entry); objects.push(copy); return copy; });
      for (const copy of copies) copy.userData.parentId = copies.find(other => other.userData.sourceId === copy.userData.parentId)?.uuid ?? null;
      return copies;
    },
    applyTransform() {}, captureTransform() {}, reparent,
    modifiers: { update() {} }, selection: { select() {} }, commitEdit() {} };
  const before = [...objects];
  new Function(...Object.keys(dependencies), `${squashJS}; return squashEmboss;`)(...Object.values(dependencies))({ ...RELIEF, ...settings }, sources);
  return { blocks, copies: objects.filter(object => !before.includes(object) && !blocks.includes(object)) };
}
const sdfDisc = x => {
  const mesh = new THREE.Mesh(new THREE.CylinderGeometry(.5, .5, .2, 32).translate(x, .1, 0));
  mesh.userData = { kind: 'sdf-cylinder', sdf: { ...DEFAULT_SDF } };
  return mesh;
};
// Whether every pressed-in part reaches every block, as the form is cut (src/sdf-scope.ts).
async function cutsEveryBlock(blocks, copies, objects) {
  const { sdfScopeGroups, sdfScopeReaches, sdfAssemblies, sdfAssemblyReaches, isSDFOperator } = await load('sdf-scope');
  const made = [...blocks, ...copies.filter(copy => copy.userData.kind !== 'null')];
  const groups = sdfScopeGroups(made, objects), assemblies = sdfAssemblies(made, objects);
  let cutters = 0;
  for (const copy of made) {
    if (blocks.includes(copy)) continue;
    const outer = assemblies.get(copy)?.[0];
    if (outer) { cutters++; for (const block of blocks) if (!sdfAssemblyReaches(outer.scope, groups.get(block))) return false; }
    else if (isSDFOperator(copy)) { cutters++; for (const block of blocks) if (!sdfScopeReaches(groups.get(copy), groups.get(block))) return false; }
  }
  return cutters > 0;
}

test('a squashed press-in of a design with two outlines cuts into both blocks, not only the first', async () => {
  // Two discs well apart: two outlines, so two blocks.
  const sources = [sdfDisc(-2), sdfDisc(2)], objects = [...sources];
  const { blocks, copies } = await squashScene(sources, sources, objects, { invert: true });
  assert.equal(blocks.length, 2, 'one block for each disc');
  assert.equal(copies.length, 2);
  for (const copy of copies) assert.equal(copy.userData.sdf.operation, 'subtract', 'the copies press in');
  assert.ok(await cutsEveryBlock(blocks, copies, objects), 'each pressed-in copy reaches every block of the emboss');
  // Raised, the copies add as before.
  const raised = [sdfDisc(-2), sdfDisc(2)], scene = [...raised];
  const up = await squashScene(raised, raised, scene, {});
  for (const copy of up.copies) assert.equal(copy.userData.sdf.operation, 'union');
  // and the blocks stay where they were in the Scene list: neither under the other.
  for (const block of up.blocks) assert.ok(!up.blocks.some(other => other.uuid === block.userData.parentId), 'a raised emboss keeps its blocks apart');
});

test('a squashed press-in of a grouped design cuts the block (a group of shapes set to Subtract cut only inside it)', async () => {
  for (const xs of [[0], [-2, 2]]) {
    const group = new THREE.Mesh(new THREE.BufferGeometry());
    group.userData = { kind: 'null', parentId: null };
    const discs = xs.map(sdfDisc);
    for (const disc of discs) disc.userData.parentId = group.uuid;
    const objects = [group, ...discs];
    const { blocks, copies } = await squashScene([group], discs, objects, { invert: true });
    assert.equal(blocks.length, xs.length);
    const copiedGroup = copies.find(copy => copy.userData.kind === 'null');
    assert.equal(copiedGroup.userData.sdf.operation, 'subtract', 'the copied group cuts as one');
    for (const copy of copies) if (copy !== copiedGroup) assert.equal(copy.userData.sdf.operation, 'union', 'the shapes inside keep their setting');
    assert.ok(await cutsEveryBlock(blocks, copies, objects), `the grouped design presses into every block (${xs.length} outline${xs.length === 1 ? '' : 's'})`);
  }
});
