import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from './load-typescript.mjs';
import { binarySTL, boxTriangles } from './volume-experiment-fixtures.mjs';
const { importSTL, stlRefusal, STL_FILE_LIMIT, STL_TRIANGLE_LIMIT } = await load('stl');
const asBuffer = bytes => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);

test('STL file and binary face limits reject before allocating geometry', () => {
  assert.equal(STL_FILE_LIMIT, 128 * 1024 * 1024); assert.equal(STL_TRIANGLE_LIMIT, 2_000_000);
  assert.throws(() => importSTL(new ArrayBuffer(STL_FILE_LIMIT + 1)), /This STL is 129 MB; Esper takes STL files up to 128 MB\..*binary STL.*decimate/);
  const excessive = new ArrayBuffer(84 + (STL_TRIANGLE_LIMIT + 1) * 50);
  new DataView(excessive).setUint32(80, STL_TRIANGLE_LIMIT + 1, true);
  assert.throws(() => importSTL(excessive), /This STL has 2,000,001 triangles; Esper takes up to 2,000,000\. Decimate it to about two million first \(in ZBrush: Decimation Master\)/);
  const source = boxTriangles(), geometry = importSTL(asBuffer(binarySTL(source)));
  assert.deepEqual(Array.from(geometry.getAttribute('position').array), Array.from(source)); geometry.dispose();
});

test('an STL too large or of too many triangles is refused from its size and header alone, with its numbers', () => {
  // A binary STL's header: 80 bytes of anything, then its triangle count.
  const head = count => { const bytes = new ArrayBuffer(84); new DataView(bytes).setUint32(80, count, true); return bytes; };
  const sized = count => 84 + count * 50;
  assert.equal(stlRefusal(sized(STL_TRIANGLE_LIMIT), head(STL_TRIANGLE_LIMIT)), null, 'two million triangles are taken (95 MB)');
  assert.match(stlRefusal(sized(3_412_000), head(3_412_000)), /^This STL has 3,412,000 triangles; Esper takes up to 2,000,000\./);
  // Counted before the size is looked at: a sculpt past both is told its triangles.
  assert.match(stlRefusal(sized(5_242_880), head(5_242_880)), /^This STL has 5,242,880 triangles/);
  // A header that does not fit the size is no binary STL: a text one, told by its size.
  assert.equal(stlRefusal(1000, head(3_412_000)), null);
  assert.match(stlRefusal(300 * 1024 ** 2, new TextEncoder().encode('solid sculpt\n'.padEnd(84)).buffer), /^This STL is 300 MB; Esper takes STL files up to 128 MB\. Save it as a binary STL/);
  assert.equal(stlRefusal(STL_FILE_LIMIT, new ArrayBuffer(10)), null);
});

test('ASCII facets and malformed oversized vertex blocks are bounded before STLLoader', () => {
  const encode = text => new TextEncoder().encode(text).buffer;
  const facets = `solid many\n${'facet\nendfacet\n'.repeat(STL_TRIANGLE_LIMIT + 1)}endsolid many`;
  assert.throws(() => importSTL(encode(facets)), /more than 2,000,000 triangles; Esper takes up to 2,000,000/);
  const malformed = `solid excessive\nfacet normal 0 0 1\n${'vertex 0 0 0\n'.repeat(STL_TRIANGLE_LIMIT * 3 + 1)}endfacet\nendsolid excessive`;
  assert.throws(() => importSTL(encode(malformed)), /more than 2,000,000 triangles/);
});

// A text STL's facet with other than three corners (a damaged or hand-edited
// file) shifts every corner after it: the loader reads corners in a row, so
// a facet of two and one of four made two wrong triangles without a word.
test('a text STL facet without exactly three readable corners is refused, saying which', () => {
  const encode = text => new TextEncoder().encode(text).buffer;
  const facet = (...corners) => `facet normal 0 0 1\nouter loop\n${corners.map(c => `vertex ${c}\n`).join('')}endloop\nendfacet\n`;
  const good = facet('0 0 0', '1 0 0', '0 1 0');
  const shifted = `solid damaged\n${good}${facet('0 0 0', '1 0 0')}${facet('0 0 1', '1 0 1', '0 1 1', '1 1 1')}endsolid damaged\n`;
  assert.throws(() => importSTL(encode(shifted)), /^Error: This STL's triangle 2 has 2 readable corners; a triangle has three\./);
  // A corner that is not three numbers (a comma for a point) is not read: the same.
  const comma = `solid comma\n${facet('0 0 0', '1,5 0 0', '0 1 0')}${facet('0 0 0', '1 0 0', '0 1 0', '0 0 1')}endsolid comma\n`;
  assert.throws(() => importSTL(encode(comma)), /^Error: This STL's triangle 1 has 2 readable corners/);
  // Whole files import as before.
  const geometry = importSTL(encode(`solid fine\n${good}${good}endsolid fine\n`));
  assert.equal(geometry.getAttribute('position').count, 6); geometry.dispose();
});

test('Extra Fine-sized binary STL files above the previous face ceiling import without losing triangles', () => {
  const faces = 534_000, positions = new Float32Array(faces * 9), triangle = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  for (let offset = 0; offset < positions.length; offset += 9) positions.set(triangle, offset);
  const geometry = importSTL(asBuffer(binarySTL(positions)));
  try {
    const result = geometry.getAttribute('position');
    assert.equal(result.count, faces * 3);
    assert.deepEqual(result.array.subarray(0, 9), triangle);
    assert.deepEqual(result.array.subarray(-9), triangle);
    assert.equal(geometry.getAttribute('normal').count, faces * 3);
  } finally { geometry.dispose(); }
});
