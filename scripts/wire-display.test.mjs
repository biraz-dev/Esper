import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

// The Wireframe button's displays (src/wire-display.ts): what each asks of a
// model's material, how documents keep it, the edges drawn for it, and the
// lines kept over each drawn surface.
const wire = await load('wire-display');
const { captureSceneObjects } = await load('scene-state');
const matcap = () => new THREE.MeshMatcapMaterial({ matcap: new THREE.Texture() });

test('each press steps off, on shaded, on flat, edges alone, and back', () => {
  const seen = ['off'];
  for (let i = 0; i < 4; i++) seen.push(wire.nextWireDisplay(seen.at(-1)));
  assert.deepEqual(seen, ['off', 'shaded', 'flat', 'wire', 'off']);
  assert.deepEqual(seen.slice(0, 4).map(mode => wire.WIRE_LABELS[mode]), ['off', 'on shaded', 'on flat', 'only']);
});

test('a material carries its display: the surface shows except for edges alone, flat shading only on flat, and steps back under edges', () => {
  const material = matcap();
  assert.equal(wire.wireDisplay(material), 'off');
  const expected = {
    off: { visible: true, flatShading: false, polygonOffset: false },
    shaded: { visible: true, flatShading: false, polygonOffset: true },
    flat: { visible: true, flatShading: true, polygonOffset: true },
    wire: { visible: false, flatShading: false, polygonOffset: false },
  };
  for (const mode of ['shaded', 'flat', 'wire', 'off', 'flat']) {
    const version = material.version;
    const flatBefore = material.flatShading;
    wire.setWireDisplay(material, mode);
    assert.equal(wire.wireDisplay(material), mode);
    const { visible, flatShading, polygonOffset } = material;
    assert.deepEqual({ visible, flatShading, polygonOffset }, expected[mode], mode);
    // Never three.js's own wireframe (see wireIndex).
    assert.equal(material.wireframe, false);
    // Only flat shading needs another shader program.
    assert.equal(material.version > version, flatBefore !== flatShading, `${mode}: recompiled only when flat shading changes`);
  }
  // Copies (instances, the clipboard, a material change) keep it.
  assert.equal(wire.wireDisplay(material.clone()), 'flat');
  // A material with three.js's own wireframe on reads as edges alone.
  assert.equal(wire.wireDisplay(new THREE.MeshMatcapMaterial({ wireframe: true })), 'wire');
});

test('documents keep the display: edges alone as `wireframe` as before, an overlay in `wireframeOn`', () => {
  assert.deepEqual(wire.saveWire('off'), { wireframe: false });
  assert.deepEqual(wire.saveWire('wire'), { wireframe: true });
  assert.deepEqual(wire.saveWire('shaded'), { wireframe: false, wireframeOn: 'shaded' });
  assert.deepEqual(wire.saveWire('flat'), { wireframe: false, wireframeOn: 'flat' });
  for (const mode of wire.WIRE_DISPLAYS) {
    const { wireframe, wireframeOn } = wire.saveWire(mode);
    assert.equal(wire.loadWire(wireframe, wireframeOn), mode);
  }
  // Older documents: a boolean alone.
  assert.equal(wire.loadWire(false), 'off'); assert.equal(wire.loadWire(true), 'wire');
  // The scene's rows (history, clipboard, saving) carry it.
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(), matcap());
  mesh.userData = { kind: 'cube', shading: 'white' };
  wire.setWireDisplay(mesh.material, 'flat');
  const [row] = captureSceneObjects([mesh]);
  assert.equal(row.wireframe, false); assert.equal(row.wireframeOn, 'flat');
  wire.setWireDisplay(mesh.material, 'off');
  assert.equal('wireframeOn' in captureSceneObjects([mesh])[0], false, 'no overlay, no field');
});

// Three corners per triangle, position and normal interleaved, no index: as
// the Suzanne primitive and Rust-finished meshes are laid out.
function soup(triangles) {
  const data = new Float32Array(triangles * 3 * 6);
  for (let i = 0; i < triangles * 3; i++) data.set([i % 7, Math.floor(i / 3), i % 3, 0, 0, 1], i * 6);
  const buffer = new THREE.InterleavedBuffer(data, 6);
  return new THREE.BufferGeometry().setAttribute('position', new THREE.InterleavedBufferAttribute(buffer, 3, 0))
    .setAttribute('normal', new THREE.InterleavedBufferAttribute(buffer, 3, 3));
}

test('edges are counted by vertex: an interleaved mesh without an index gets its own triangles, no more', () => {
  const geometry = soup(4), edges = wire.wireIndex(geometry);
  // three.js's wireframe reads array.length / 3 = 24 vertices of 12 here.
  assert.equal(edges.length, 4 * 6);
  assert.deepEqual([...edges.slice(0, 6)], [0, 1, 1, 2, 2, 0]);
  assert(Math.max(...edges) < geometry.getAttribute('position').count, 'every edge ends at a vertex that exists');
  // Indexed: each triangle's edges from its corners.
  const box = new THREE.BoxGeometry(), indexed = wire.wireIndex(box), index = box.index.array;
  assert.equal(indexed.length, index.length * 2);
  assert.deepEqual([...indexed.slice(0, 6)], [index[0], index[1], index[1], index[2], index[2], index[0]]);
  assert(indexed instanceof Uint16Array);
  // Past 65,536 vertices the index needs 32 bits.
  assert(wire.wireIndex(soup(21_846)) instanceof Uint32Array);
  assert.equal(wire.wireIndex(new THREE.BufferGeometry()).length, 0);
});

test('the overlay keeps lines over each surface that asks for them, follows new geometry, and frees only its own index', () => {
  const overlay = wire.createWireOverlay();
  const surface = (mode, geometry = soup(3)) => {
    const mesh = new THREE.Mesh(geometry, matcap());
    wire.setWireDisplay(mesh.material, mode);
    return mesh;
  };
  const [plain, shaded, flat, alone] = ['off', 'shaded', 'flat', 'wire'].map(mode => surface(mode));
  const lines = mesh => mesh.children.filter(child => child.isLineSegments);
  overlay.update([plain, shaded, flat, alone]);
  assert.equal(lines(plain).length, 0);
  for (const mesh of [shaded, flat, alone]) assert.equal(lines(mesh).length, 1);
  const [over] = lines(shaded), [edgesAlone] = lines(alone);
  assert.equal(over.material, overlay.material, 'dark lines over a surface');
  assert.equal(edgesAlone.material.matcap, alone.material.matcap, 'edges alone take the model\'s matcap');
  assert.equal(edgesAlone.material.visible, true);
  // The model's look changed in place (another ceramic, a colour): its lines follow at the next update.
  const drawnWith = edgesAlone.material, glaze = new THREE.Texture();
  alone.material.matcap = glaze; alone.material.color.set('#c04020'); alone.material.needsUpdate = true;
  overlay.update([plain, shaded, flat, alone]);
  assert.equal(lines(alone)[0].material, drawnWith, 'the same material, kept in step');
  assert.equal(drawnWith.matcap, glaze); assert.equal(drawnWith.color.getHexString(), 'c04020');
  assert.equal(drawnWith.visible, true); assert.equal(drawnWith.wireframe, false); assert.equal(alone.material.visible, false, 'the surface itself stays hidden');
  // (And with no word of it: a picture set without the material being marked.)
  const other = new THREE.Texture();
  alone.material.matcap = other;
  overlay.update([plain, shaded, flat, alone]);
  assert.equal(drawnWith.matcap, other);
  // Lines borrow the surface's buffers and add only an edge index.
  assert.equal(over.geometry.getAttribute('position'), shaded.geometry.getAttribute('position'));
  assert.equal(over.geometry.index.count, 3 * 6);
  // Never picked.
  const hits = new THREE.Raycaster(new THREE.Vector3(0, 0, 5), new THREE.Vector3(0, 0, -1)).intersectObject(shaded, true);
  assert(hits.every(hit => hit.object === shaded));
  // A repeat frame changes nothing.
  overlay.update([plain, shaded, flat, alone]);
  assert.equal(lines(shaded)[0], over); assert.equal(over.geometry.index.count, 18);

  // New geometry: new lines; the old edge index is freed, the old vertices are not.
  const freed = [];
  const old = over.geometry, borrowed = shaded.geometry.getAttribute('position');
  old.addEventListener('dispose', () => freed.push('lines'));
  shaded.geometry.addEventListener('dispose', () => freed.push('surface'));
  shaded.geometry = soup(5);
  overlay.update([plain, shaded, flat, alone]);
  assert.equal(lines(shaded)[0].geometry.index.count, 5 * 6);
  assert.deepEqual(freed, ['lines']);
  assert.equal(old.getAttribute('position'), undefined, 'the borrowed vertices were detached before freeing');
  assert(borrowed.data.array.length > 0);

  // Display off, a surface gone, or analysis: lines removed.
  wire.setWireDisplay(flat.material, 'off');
  overlay.update([plain, shaded, flat]);
  assert.equal(lines(flat).length, 0); assert.equal(lines(alone).length, 0);
  overlay.update([plain, shaded, flat], false);
  assert.equal(lines(shaded).length, 0);
  // Two surfaces drawing one geometry share its lines.
  const twin = new THREE.Mesh(shaded.geometry, shaded.material);
  overlay.update([shaded, twin]);
  assert.equal(lines(shaded)[0].geometry, lines(twin)[0].geometry);
  overlay.dispose();
  assert.equal(lines(shaded).length + lines(twin).length, 0);
});

test('a mesh\'s typical edge is its median edge, from a spread of its triangles', () => {
  // Equilateral triangles of side 2, unindexed and interleaved.
  const side = 2, h = Math.sqrt(3);
  const data = new Float32Array(30 * 3 * 6);
  for (let t = 0; t < 30; t++) [[0, 0], [side, 0], [1, h]].forEach(([x, y], c) => data.set([x + 3 * t, y, 0, 0, 0, 1], (3 * t + c) * 6));
  const buffer = new THREE.InterleavedBuffer(data, 6);
  const triangles = new THREE.BufferGeometry().setAttribute('position', new THREE.InterleavedBufferAttribute(buffer, 3, 0));
  assert(Math.abs(wire.typicalEdge(triangles) - side) < 1e-6);
  // A box's faces: two sides and a diagonal per triangle, so a side.
  assert(Math.abs(wire.typicalEdge(new THREE.BoxGeometry(1, 1, 1)) - 1) < 1e-6);
  assert.equal(wire.typicalEdge(new THREE.BufferGeometry()), 0);
});

test('just before its lines draw, an object gives the shader its typical edge in world units and the target\'s height', () => {
  const overlay = wire.createWireOverlay();
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), matcap());
  wire.setWireDisplay(mesh.material, 'shaded');
  mesh.scale.setScalar(3); mesh.updateMatrixWorld();
  overlay.update([mesh]);
  // Placed with its surface from the start (no further update).
  const [lines] = mesh.children;
  const renderer = { getCurrentViewport: target => target.set(0, 0, 640, 480) };
  const uniforms = overlay.material.uniforms;
  overlay.material.uniformsNeedUpdate = false;
  lines.onBeforeRender(renderer, null, null, lines.geometry, overlay.material, null);
  assert(Math.abs(uniforms.edge.value - 3) < 1e-6, 'a side of the box, scaled by 3');
  assert.equal(uniforms.rows.value, 480);
  assert.equal(overlay.material.uniformsNeedUpdate, true, 'sent for this draw, not the previous object\'s');
  // Edges alone draw with the model's look: nothing to set.
  wire.setWireDisplay(mesh.material, 'wire'); overlay.update([mesh]);
  uniforms.edge.value = -1;
  lines.onBeforeRender(renderer, null, null, lines.geometry, lines.material, null);
  assert.equal(uniforms.edge.value, -1);
  overlay.dispose();
});
