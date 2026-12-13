import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from './load-typescript.mjs';
import { binarySTL, boxTriangles, meshStatistics } from './volume-experiment-fixtures.mjs';
import { boxObject, modelXML, relationships, threeMF, twoBoxOBJ, zip } from './mesh-import-fixtures.mjs';
const { importMeshFile, meshFileName, meshFileRefusal, meshFormat } = await load('mesh-import');
const { importOBJ, OBJ_FILE_LIMIT } = await load('obj');
const { import3MF, THREE_MF_FILE_LIMIT } = await load('three-mf');
const { executeMeshTask } = await load('mesh-job');
const asBuffer = bytes => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
const text = value => asBuffer(new TextEncoder().encode(value));
const positionsOf = geometry => geometry.getAttribute('position').array;
/** `positions` moved by `offset`. */
const moved = (positions, offset) => positions.map((value, i) => value + offset[i % 3]);
function near(actual, expected, tolerance = 1e-4) {
  assert.equal(actual.length, expected.length);
  for (let i = 0; i < actual.length; i++) assert(Math.abs(actual[i] - expected[i]) <= tolerance, `value ${i}: ${actual[i]} against ${expected[i]}`);
}
function closed(positions) {
  const stats = meshStatistics(positions);
  assert.equal(stats.nonManifoldEdges, 0); assert.equal(stats.degenerateTriangles, 0);
  return stats;
}

test('a file is taken by its ending: OBJ and 3MF as themselves, anything else as an STL, as before', () => {
  assert.equal(meshFormat('Scan.OBJ'), 'obj'); assert.equal(meshFormat('bust.3mf'), '3mf');
  assert.equal(meshFormat('Sculpt.stl'), 'stl'); assert.equal(meshFormat('mesh'), 'stl'); assert.equal(meshFormat('a.obj.zip'), 'stl');
  assert.equal(meshFileName('Head scan.3MF'), 'Head scan'); assert.equal(meshFileName('cup.obj'), 'cup'); assert.equal(meshFileName('Block.stl'), 'Block');
});

test('an OBJ comes in as an STL does: quads cut in two, points counted back or on, objects merged, the rest left out', () => {
  const geometry = importOBJ(text(twoBoxOBJ()));
  try {
    // Each quad is cut from its first corner, as boxTriangles cuts it: the same triangles, number for number.
    const box = boxTriangles(2, 2, 2), expected = new Float32Array(box.length * 2);
    expected.set(box); expected.set(moved(box, [5, 0, 0]), box.length);
    assert.deepEqual(positionsOf(geometry), expected);
    const stats = closed(positionsOf(geometry));
    assert.equal(stats.triangles, 24); assert(Math.abs(stats.signedVolume - 16) < 1e-6, 'wound outwards, as written');
    // Flat normals, as an imported STL has.
    assert.deepEqual(Array.from(geometry.getAttribute('normal').array.subarray(0, 3)), [0, 0, -1]);
  } finally { geometry.dispose(); }
});

test('an OBJ joins the STL\'s path after reading: the mesh job gives the same surface, normals and bounds as for the same STL', () => {
  const box = boxTriangles(2, 2, 2), lines = ['v -1 -1 -1', 'v 1 -1 -1', 'v 1 1 -1', 'v -1 1 -1', 'v -1 -1 1', 'v 1 -1 1', 'v 1 1 1', 'v -1 1 1',
    'f 1 4 3 2', 'f 5 6 7 8', 'f 1 2 6 5', 'f 4 8 7 3', 'f 1 5 8 4', 'f 2 3 7 6'];
  const fromOBJ = executeMeshTask({ kind: 'import', bytes: text(lines.join('\n')), format: 'obj' });
  const fromSTL = executeMeshTask({ kind: 'import', bytes: asBuffer(binarySTL(box)) });
  assert.deepEqual(fromOBJ.data, fromSTL.data); assert.equal(fromOBJ.note, undefined);
});

test('a damaged OBJ is refused, saying where', () => {
  const refused = (source, pattern) => assert.throws(() => importOBJ(text(source)), pattern);
  const triangle = 'v 0 0 0\nv 1 0 0\nv 0 1 0\n';
  refused(`${triangle}f 1 2 4\n`, /^Error: This OBJ's face on line 4 uses point 4, but only 3 points come before it\. The file may be damaged: export it again/);
  refused(`${triangle}f -1 -2 -4\n`, /^Error: This OBJ's face on line 4 uses point -4, but only 3 points come before it/);
  // A face before its points: counted from what comes before it, as the format says.
  refused(`f 1 2 3\n${triangle}`, /^Error: This OBJ's face on line 1 uses point 1, but only 0 points come before it/);
  refused(`${triangle}f 0 1 2\n`, /^Error: This OBJ's face on line 4 has a corner that is not a point's number \("0"\)/);
  refused(`${triangle}f 1/1 2.5 3\n`, /^Error: This OBJ's face on line 4 has a corner that is not a point's number \("2\.5"\)/);
  refused(`${triangle}f 1 2\n`, /^Error: This OBJ's face on line 4 has 2 corners; a face needs at least three/);
  refused('v 0 0 0\nv 1 0\nv 0 1 0\nf 1 2 3\n', /^Error: This OBJ's line 2 gives a point that is not three numbers/);
  refused('v 0 0 0\nv 1,5 0 0\n', /^Error: This OBJ's line 2 gives a point that is not three numbers/);
  refused('v 1e39 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n', /^Error: This OBJ has points too far out for Esper to hold/);
  refused('# a point cloud\nv 0 0 0\nv 1 0 0\n', /^Error: This OBJ has no faces, only 2 points: Esper takes a surface made of faces\.$/);
  refused('not a mesh at all', /^Error: This OBJ has no faces: Esper takes/);
  // A line carried on is told by where it starts.
  refused(`${triangle}f 1 \\\n 2 9\n`, /^Error: This OBJ's face on line 4 uses point 9/);
  refused(`${triangle}f 1 \\\n 2 3\nf 1 2 9\n`, /^Error: This OBJ's face on line 6 uses point 9/);
});

test('an OBJ too large or of too many triangles is refused with its numbers, before its triangles are made', () => {
  assert.equal(OBJ_FILE_LIMIT, 256 * 1024 ** 2);
  assert.equal(meshFileRefusal('obj', OBJ_FILE_LIMIT, new ArrayBuffer(0)), null);
  assert.equal(meshFileRefusal('obj', 300 * 1024 ** 2, new ArrayBuffer(0)), 'This OBJ is 300 MB; Esper takes OBJ files up to 256 MB. ' +
    'Decimate it to about two million triangles (in ZBrush: Decimation Master), or export it again without textures.');
  assert.throws(() => importOBJ(new ArrayBuffer(OBJ_FILE_LIMIT + 1)), /^Error: This OBJ is 257 MB/);
  // One polygon of 2,000,003 corners is 2,000,001 triangles.
  const fan = `v 0 0 0\nv 1 0 0\nv 0 1 0\nf ${'1 2 3 '.repeat(666_667)}1 2\n`;
  assert.throws(() => importOBJ(text(fan)), /^Error: This OBJ has more than 2,000,000 triangles; Esper takes up to 2,000,000\. Decimate it/);
});

// Two boxes 2 cm wide: one stretched to 4 cm along x by its own part, turned a
// quarter about z and moved 5 cm along x by the part holding it; the other
// mirrored and moved 5 cm the other way; all raised 1 cm by the build list.
// Colours on its triangles, a material list and a thumbnail are left out.
const stretched = '2 0 0 0 1 0 0 0 1 0 0 0', turned = '0 1 0 -1 0 0 0 0 1 5 0 0', mirrored = '-1 0 0 0 1 0 0 0 1 -5 0 0', raised = '1 0 0 0 1 0 0 0 1 0 0 1';
const centimetres = (unit = 'centimeter') => modelXML(unit, [
  '<basematerials id="9"><base name="Clay" displaycolor="#C08040"/></basematerials>',
  '<m:colorgroup id="8"><m:color color="#FF0000"/></m:colorgroup>',
  boxObject(1, 2, ' pid="9" p1="0"'),
  `<object id="2" type="model"><components><component objectid="1" transform="${stretched}"/></components></object>`,
  `<object id="3" type="model"><components>\n<component objectid="2" transform="${turned}"/>\n<component objectid="1" transform="${mirrored}" /></components></object>`,
].join('\n'), `<item objectid="3" transform="${raised}" printable="1"/>`);
/** boxTriangles' box through `steps` (3MF transforms, first to last), times `scale`; turned back when mirrored. */
function placedBox(steps, scale) {
  const box = boxTriangles(2, 2, 2), out = new Float32Array(box.length);
  const matrices = steps.map(step => step.split(' ').map(Number));
  const flip = matrices.reduce((sign, m) => sign * Math.sign(m[0] * (m[4] * m[8] - m[5] * m[7]) - m[1] * (m[3] * m[8] - m[5] * m[6]) + m[2] * (m[3] * m[7] - m[4] * m[6])), 1) < 0;
  for (let corner = 0; corner < box.length / 3; corner++) {
    let [x, y, z] = box.subarray(corner * 3, corner * 3 + 3);
    for (const m of matrices) [x, y, z] = [x * m[0] + y * m[3] + z * m[6] + m[9], x * m[1] + y * m[4] + z * m[7] + m[10], x * m[2] + y * m[5] + z * m[8] + m[11]];
    const k = corner % 3, at = flip && k ? corner - k + 3 - k : corner;
    out.set([x * scale, y * scale, z * scale], at * 3);
  }
  return out;
}

test('a 3MF comes in as an STL does: its parts placed, in millimetres, colours and pictures left out', () => {
  const file = threeMF(centimetres(), [['Metadata/thumbnail.png', Buffer.alloc(64, 7), { claimed: 4_000_000_000 }]]);
  const { geometry, note } = import3MF(asBuffer(file));
  try {
    assert.equal(note, 'converted from centimetres to millimetres');
    const first = placedBox([stretched, turned, raised], 10), second = placedBox([mirrored, raised], 10);
    const expected = new Float32Array(first.length + second.length); expected.set(first); expected.set(second, first.length);
    near(positionsOf(geometry), expected);
    const stats = closed(positionsOf(geometry));
    assert.equal(stats.triangles, 24);
    near(stats.min, [-60, -20, 0]); near(stats.max, [60, 20, 20]);
    // 2 x 4 x 2 cm and 2 x 2 x 2 cm, both wound outwards, the mirrored one too.
    assert(Math.abs(stats.signedVolume - 24_000) < 0.1, String(stats.signedVolume));
  } finally { geometry.dispose(); }
  // In millimetres already: nothing said, nothing scaled.
  const plain = import3MF(asBuffer(threeMF(centimetres('millimeter'))));
  assert.equal(plain.note, undefined); near(closed(positionsOf(plain.geometry)).max, [6, 2, 2]); plain.geometry.dispose();
});

test('a 3MF that keeps its parts in other model files, as Bambu Studio writes it, is read whole, in the main model\'s unit', () => {
  const root = modelXML('inch', '<object id="5" type="model"><components>' +
    '<component p:path="/3D/Objects/object_1.model" objectid="1" transform="1 0 0 0 1 0 0 0 1 2 0 0"/></components></object>',
  '<item objectid="5" p:UUID="00000001-61cb-4c03-9d28-80fed5dfa1dc" printable="1"/>');
  const part = modelXML('millimeter', boxObject(1), '');
  const file = zip([['_rels/.rels', relationships('/3D/3dmodel.model')], ['3D/3dmodel.model', root], ['3D/Objects/object_1.model', part],
    ['3D/_rels/3dmodel.model.rels', relationships('/3D/Objects/object_1.model')], ['Metadata/model_settings.config', '<config/>']]);
  const result = executeMeshTask({ kind: 'import', bytes: asBuffer(file), format: '3mf' });
  assert.equal(result.note, 'converted from inches to millimetres');
  near(result.data.bounds, [1 * 25.4, -25.4, -25.4, 3 * 25.4, 25.4, 25.4]);
  near(result.data.positions, placedBox(['1 0 0 0 1 0 0 0 1 2 0 0'], 25.4));
  // A package that names another part as its model is read from there.
  const named = zip([['_rels/.rels', relationships('/3D/Sculpt%20one.model')], ['3D/Sculpt one.model', modelXML('millimeter', boxObject(4), '<item objectid="4"/>')]]);
  const { geometry } = import3MF(asBuffer(named)); assert.equal(closed(positionsOf(geometry)).triangles, 12); geometry.dispose();
});

test('a damaged 3MF is refused, saying what', () => {
  const refused = (bytes, pattern) => assert.throws(() => import3MF(asBuffer(bytes)), pattern);
  const box = boxObject(1), item = '<item objectid="1"/>';
  refused(Buffer.from('solid not a package'), /^Error: Choose a valid 3MF file: this one is not a 3MF package\. The file may be damaged/);
  refused(Buffer.from('PK\x03\x04 cut short'), /^Error: Choose a valid 3MF file: this one is not a 3MF package/);
  refused(zip([['[Content_Types].xml', '<Types/>'], ['Metadata/notes.txt', 'hello']]), /^Error: This 3MF holds no 3D model \(3D\/3dmodel\.model\)/);
  refused(zip([['3D/3dmodel.model', Buffer.alloc(20, 0xff), { packed: true, claimed: 1000 }]]), /^Error: This 3MF cannot be unpacked \(.+\)\. The file may be damaged/);
  refused(threeMF(modelXML('millimeter', box.replace('v3="7"/>', 'v3="8"/>'), item)), /^Error: This 3MF's object 1, triangle 4 uses corner 8, but the object has 8 corners\. The file may be damaged/);
  refused(threeMF(modelXML('millimeter', box.replace('<vertex x="1"', '<vertex x="one"'), item)), /^Error: This 3MF's object 1 has a corner that is not three numbers/);
  // An empty number is no number (Number('') is 0): a corner or a triangle's corner left blank is refused, not read as 0.
  refused(threeMF(modelXML('millimeter', box.replace('<vertex x="1"', '<vertex x=""'), item)), /^Error: This 3MF's object 1 has a corner that is not three numbers/);
  refused(threeMF(modelXML('millimeter', box.replace(/z="1"\/>/, 'z=" "/>'), item)), /^Error: This 3MF's object 1 has a corner that is not three numbers/);
  refused(threeMF(modelXML('millimeter', box.replace('v3="7"/>', 'v3=""/>'), item)), /^Error: This 3MF's object 1, triangle 4 uses corner \(none\), but the object has 8 corners/);
  refused(threeMF(modelXML('millimeter', box, '<item objectid="7"/>')), /^Error: This 3MF refers to object 7, which it does not hold\. The file may be damaged/);
  refused(threeMF(modelXML('millimeter', `${box}<object id="2"><components><component objectid="1" p:path="/3D/gone.model"/></components></object>`, '<item objectid="2"/>')),
    /^Error: This 3MF refers to a model file \(3d\/gone\.model\) that it does not hold/);
  refused(threeMF(modelXML('millimeter', '<object id="2"><components><component objectid="3"/></components></object><object id="3"><components><component objectid="2"/></components></object>', '<item objectid="2"/>')),
    /^Error: This 3MF's object 2 holds itself among its parts/);
  refused(threeMF(modelXML('furlong', box, item)), /^Error: This 3MF's unit "furlong" is not one a 3MF may use \(micron, millimeter, centimeter, inch, foot or meter\)/);
  refused(threeMF(modelXML('millimeter', box, '<item objectid="1" transform="1 0 0"/>')), /^Error: This 3MF has a placement \("1 0 0"\) that is not twelve numbers/);
  refused(threeMF(modelXML('millimeter', box, '')), /^Error: This 3MF places nothing on its build plate: there is no surface to import\.$/);
  // Print supports are no part of the form.
  refused(threeMF(modelXML('millimeter', box.replace('type="model"', 'type="support"'), item)), /^Error: This 3MF places no triangles: there is no surface to import\.$/);
});

test('a 3MF too large, unpacking too large or placing too many triangles is refused with its numbers, before its triangles are made', () => {
  assert.equal(THREE_MF_FILE_LIMIT, 256 * 1024 ** 2);
  assert.equal(meshFileRefusal('3mf', 300 * 1024 ** 2, new ArrayBuffer(0)), 'This 3MF is 300 MB; Esper takes 3MF files up to 256 MB. ' +
    'Decimate it to about two million triangles (in ZBrush: Decimation Master), or export it again without textures.');
  assert.match(meshFileRefusal('stl', 300 * 1024 ** 2, text('solid sculpt'.padEnd(84))), /^This STL is 300 MB/);
  // A model that says it unpacks to 600 MB is not unpacked at all.
  const swollen = threeMF(modelXML('millimeter', boxObject(1), '<item objectid="1"/>'));
  const listed = swollen.lastIndexOf(Buffer.from('3D/3dmodel.model')) - 46;
  swollen.writeUInt32LE(600 * 1024 ** 2, listed + 24);
  assert.throws(() => import3MF(asBuffer(swollen)), /^Error: This 3MF's model unpacks to more than 512 MB; Esper takes up to that\. Decimate it/);
  // A box placed 1,000 times in a part placed 200 times: 2,400,000 triangles from a small file.
  const many = (id, of, times) => `<object id="${id}"><components>${`<component objectid="${of}"/>`.repeat(times)}</components></object>`;
  const crowded = threeMF(modelXML('millimeter', `${boxObject(1)}${many(2, 1, 1000)}${many(3, 2, 200)}`, '<item objectid="3"/>'));
  assert.throws(() => import3MF(asBuffer(crowded)), /^Error: This 3MF has 2,400,000 triangles; Esper takes up to 2,000,000\. Decimate it/);
  const fine = threeMF(modelXML('millimeter', `${boxObject(1)}${many(2, 1, 1000)}`, '<item objectid="2"/><item objectid="2"/>'));
  const { geometry } = import3MF(asBuffer(fine)); assert.equal(positionsOf(geometry).length, 24_000 * 9); geometry.dispose();
});

test('the mesh job reads each kind by what it is told, and an STL as before when told nothing', () => {
  const box = boxTriangles(2, 2, 2), stl = asBuffer(binarySTL(box));
  assert.deepEqual(executeMeshTask({ kind: 'import', bytes: stl.slice(0), format: 'stl' }).data, executeMeshTask({ kind: 'import', bytes: stl }).data);
  assert.throws(() => importMeshFile('obj', asBuffer(binarySTL(box))), /^Error: This OBJ has no faces/);
  assert.throws(() => importMeshFile('3mf', text('v 0 0 0')), /not a 3MF package/);
});

test('a large file is read in pieces that never split a line, a carried-on line or a tag', async () => {
  const { textChunks } = await load('mesh-import-shared');
  const source = `v 0 0 0\nf 1 \\\n 2 3\r\nf 1 \\\r\n 2 3\n# Café, Ölçü ✓\n${'x'.repeat(40)}\n<a b="1"/><c>é</c>\nend`;
  const bytes = new TextEncoder().encode(source);
  for (const size of [1, 2, 3, 5, 8, 13, 64]) {
    const lines = [...textChunks(bytes, 10, size)];
    assert.equal(lines.join(''), source);
    for (const piece of lines.slice(0, -1)) { assert(piece.endsWith('\n'), JSON.stringify(piece)); assert(!/\\\r?\n$/.test(piece), JSON.stringify(piece)); }
    const tags = [...textChunks(bytes, 62, size)];
    assert.equal(tags.join(''), source);
    for (const piece of tags.slice(0, -1)) assert(piece.endsWith('>'), JSON.stringify(piece));
  }
});

test('a 3MF whose parts fan out many times over to an empty part is written at once, not walked branch by branch', { timeout: 5000 }, () => {
  // 200 parts of 200 parts of 200 parts of 200 parts of nothing: no triangles, so nothing to walk (1.6 billion branches otherwise).
  const fan = (id, of) => `<object id="${id}" type="model"><components>${`<component objectid="${of}"/>`.repeat(200)}</components></object>`;
  const file = threeMF(modelXML('millimeter', `${boxObject(1)}<object id="9" type="model"/>${fan(8, 9)}${fan(7, 8)}${fan(6, 7)}${fan(5, 6)}`,
    '<item objectid="5"/><item objectid="1"/>'));
  const { geometry } = import3MF(asBuffer(file));
  assert.equal(geometry.getAttribute('position').count, 36, 'the box alone');
});
