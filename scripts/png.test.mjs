import test from 'node:test';
import assert from 'node:assert/strict';
import { inflateSync } from 'node:zlib';
import { load } from './load-typescript.mjs';

// PNG pictures and ZIP folders written in the browser (src/png.ts), read
// back here as any reader would: the samples, the checksums, the entries.
const { crc32, encodePNG, zipFiles } = await load('png');

function readPNG(bytes) {
  assert.deepEqual([...bytes.slice(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 'the signature');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 8, header, idat = [];
  while (at < bytes.length) {
    const length = view.getUint32(at), type = String.fromCharCode(...bytes.slice(at + 4, at + 8)), data = bytes.slice(at + 8, at + 8 + length);
    assert.equal(view.getUint32(at + 8 + length), crc32(bytes.slice(at + 4, at + 8 + length)), `${type}'s checksum`);
    if (type === 'IHDR') header = { width: view.getUint32(at + 8), height: view.getUint32(at + 12), depth: data[8], colour: data[9] };
    if (type === 'IDAT') idat.push(data);
    at += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const channels = { 0: 1, 2: 3, 6: 4 }[header.colour], bpp = channels * header.depth / 8, stride = header.width * bpp;
  const out = new Uint8Array(stride * header.height), above = new Uint8Array(stride);
  for (let y = 0; y < header.height; y++) {
    const filter = raw[y * (stride + 1)], row = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)), line = out.subarray(y * stride, (y + 1) * stride);
    assert.equal(filter, 4, 'Paeth');
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? line[i - bpp] : 0, b = above[i], c = i >= bpp ? above[i - bpp] : 0;
      const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
      line[i] = (row[i] + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)) & 0xff;
    }
    above.set(line);
  }
  const samples = header.depth === 8 ? Array.from(out) : Array.from({ length: out.length / 2 }, (_, i) => (out[2 * i] << 8) | out[2 * i + 1]);
  return { ...header, channels, samples };
}

test('CRC-32 as PNG and ZIP check it', () => {
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
  assert.equal(crc32(new Uint8Array(0)), 0);
});

test('a PNG reads back as written: 8 and 16 bits, grey, RGB and RGBA', async () => {
  const width = 37, height = 11;
  for (const [channels, depth] of [[1, 8], [3, 8], [4, 8], [1, 16], [3, 16]]) {
    const max = depth === 8 ? 255 : 65535, samples = (depth === 8 ? Uint8Array : Uint16Array).from({ length: width * height * channels },
      (_, i) => Math.round(max * (0.5 + 0.5 * Math.sin(i * 0.37 + (i % 7))))) ;
    const png = await encodePNG(width, height, channels, depth, samples);
    const read = readPNG(png);
    assert.equal(read.width, width); assert.equal(read.height, height); assert.equal(read.depth, depth); assert.equal(read.channels, channels);
    assert.deepEqual(read.samples, Array.from(samples), `${channels} channels, ${depth} bits`);
  }
  await assert.rejects(encodePNG(4, 4, 3, 8, new Uint8Array(10)), /too few samples/);
});

test('a smooth 16-bit gradient deflates far below its raw size', async () => {
  const width = 256, height = 256, samples = Uint16Array.from({ length: width * height }, (_, i) => 100 * (i % width) + 60 * Math.floor(i / width));
  const png = await encodePNG(width, height, 1, 16, samples);
  assert(png.length < width * height * 2 / 8, `${png.length} bytes`);
});

test('a ZIP lists its files, each whole and checked, as stored', () => {
  const files = [{ name: 'Esper render/01 beauty.png', data: new Uint8Array([1, 2, 3]) }, { name: 'Esper render/render.json', data: new TextEncoder().encode('{"a":1}') }];
  const zip = zipFiles(files, new Date(2026, 10, 8, 15, 4, 6));
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength), end = zip.length - 22;
  assert.equal(view.getUint32(end, true), 0x06054b50, 'the end record');
  assert.equal(view.getUint16(end + 10, true), 2, 'two entries');
  let at = view.getUint32(end + 16, true);
  for (const file of files) {
    assert.equal(view.getUint32(at, true), 0x02014b50);
    const length = view.getUint16(at + 28, true), name = new TextDecoder().decode(zip.slice(at + 46, at + 46 + length)), offset = view.getUint32(at + 42, true);
    assert.equal(name, file.name);
    assert.equal(view.getUint32(at + 16, true), crc32(file.data));
    assert.equal(view.getUint32(offset, true), 0x04034b50, 'its local header');
    const start = offset + 30 + view.getUint16(offset + 26, true);
    assert.deepEqual([...zip.slice(start, start + file.data.length)], [...file.data], 'stored whole');
    at += 46 + length;
  }
});
