// PNG pictures and ZIP folders, written in the browser (render-export.ts):
// 8 or 16 bits a channel, grey, RGB or RGBA, each row Paeth-filtered and
// deflated with the platform's CompressionStream; a ZIP stores files as
// they are (pictures are deflated already).

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();
/** CRC-32 (as PNG chunks and ZIP entries check), continued from `crc`. */
export function crc32(bytes: Uint8Array, crc = 0): number {
  let c = ~crc >>> 0;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return ~c >>> 0;
}

async function deflate(bytes: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(new CompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export type PictureChannels = 1 | 3 | 4;
/**
 * A PNG of `width` x `height` pixels, `channels` samples each (grey, RGB or
 * RGBA), `depth` bits a sample, from `samples` row by row from the top
 * (0 to 255 or 0 to 65535). Each row is Paeth filtered (smooth pictures,
 * as renders are, deflate far smaller so).
 */
export async function encodePNG(width: number, height: number, channels: PictureChannels, depth: 8 | 16, samples: Uint8Array | Uint16Array): Promise<Uint8Array> {
  const bytesPerSample = depth / 8, bpp = channels * bytesPerSample, stride = width * bpp;
  if (samples.length < width * height * channels) throw new Error('encodePNG: too few samples');
  const raw = new Uint8Array((stride + 1) * height);
  const row = new Uint8Array(stride), above = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    // The row's bytes, big-endian.
    const base = y * width * channels;
    if (depth === 8) for (let i = 0; i < stride; i++) row[i] = samples[base + i];
    else for (let i = 0, j = 0; i < width * channels; i++, j += 2) { const value = samples[base + i]; row[j] = value >>> 8; row[j + 1] = value & 0xff; }
    const out = y * (stride + 1);
    raw[out] = 4; // Paeth
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? row[i - bpp] : 0, b = y > 0 ? above[i] : 0, c = i >= bpp && y > 0 ? above[i - bpp] : 0;
      const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
      const predictor = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      raw[out + 1 + i] = (row[i] - predictor) & 0xff;
    }
    above.set(row);
  }
  const header = new Uint8Array(13), view = new DataView(header.buffer);
  view.setUint32(0, width); view.setUint32(4, height);
  header[8] = depth; header[9] = channels === 1 ? 0 : channels === 3 ? 2 : 6; header[10] = 0; header[11] = 0; header[12] = 0;
  const chunks = [chunk('IHDR', header), chunk('IDAT', await deflate(raw)), chunk('IEND', new Uint8Array(0))];
  return join([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), ...chunks]);
}
function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length), view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}
function join(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) { out.set(part, at); at += part.length; }
  return out;
}

/** A ZIP of `files` (name, bytes), stored as they are, dated `date`. */
export function zipFiles(files: readonly { name: string; data: Uint8Array }[], date = new Date()): Uint8Array {
  const time = (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1);
  const day = ((Math.max(1980, date.getFullYear()) - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  const encoder = new TextEncoder(), locals: Uint8Array[] = [], central: Uint8Array[] = [];
  let offset = 0;
  for (const file of files) {
    const name = encoder.encode(file.name), crc = crc32(file.data);
    const local = new Uint8Array(30 + name.length), l = new DataView(local.buffer);
    l.setUint32(0, 0x04034b50, true); l.setUint16(4, 20, true); l.setUint16(6, 0x0800, true); l.setUint16(8, 0, true);
    l.setUint16(10, time, true); l.setUint16(12, day, true); l.setUint32(14, crc, true);
    l.setUint32(18, file.data.length, true); l.setUint32(22, file.data.length, true); l.setUint16(26, name.length, true); l.setUint16(28, 0, true);
    local.set(name, 30);
    const entry = new Uint8Array(46 + name.length), c = new DataView(entry.buffer);
    c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true); c.setUint16(10, 0, true);
    c.setUint16(12, time, true); c.setUint16(14, day, true); c.setUint32(16, crc, true);
    c.setUint32(20, file.data.length, true); c.setUint32(24, file.data.length, true); c.setUint16(28, name.length, true);
    c.setUint32(42, offset, true);
    entry.set(name, 46);
    locals.push(local, file.data); central.push(entry);
    offset += local.length + file.data.length;
  }
  const directory = join(central), end = new Uint8Array(22), e = new DataView(end.buffer);
  e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true);
  e.setUint32(12, directory.length, true); e.setUint32(16, offset, true);
  return join([...locals, directory, end]);
}
