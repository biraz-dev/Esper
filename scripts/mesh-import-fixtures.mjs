import { crc32, deflateRawSync } from 'node:zlib';

// Small OBJ and 3MF files made in the test, for importing as an STL is.

/** The corners and faces of a box `size` wide centred on `centre`, its faces
 * as boxTriangles (volume-experiment-fixtures.mjs) winds them outwards. */
export function boxCorners(size = 2, centre = [0, 0, 0]) {
  return [[-1, -1, -1], [1, -1, -1], [1, 1, -1], [-1, 1, -1], [-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1]]
    .map(p => p.map((v, axis) => v * size / 2 + centre[axis]));
}
export const BOX_FACES = [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [3, 7, 6, 2], [0, 4, 7, 3], [1, 2, 6, 5]];

/** Two boxes in one OBJ as a scanner or ZBrush might write it: quads, the
 * first box by counting back (negative), the second by counting on, every
 * corner form (point, point/texture, point//normal, all three), a line
 * carried on by a backslash, Windows line ends, and lines Esper leaves out. */
export function twoBoxOBJ() {
  const first = boxCorners(2), second = boxCorners(2, [5, 0, 0]);
  const forms = [i => `${i}`, i => `${i}/1`, i => `${i}//1`, i => `${i}/1/1`];
  return [
    '# Two boxes', 'mtllib boxes.mtl', 'o First', 'g first',
    ...first.map(p => `v ${p.join(' ')}`),
    'vt 0 0', 'vt 1 0', 'vn 0 0 1', 'usemtl clay', 's off',
    ...BOX_FACES.map((face, f) => `f ${face.map((corner, k) => forms[(f + k) % 4](corner - 8)).join(' ')}`),
    'o Second', 'g second',
    // Its points carry colours after x y z, as some scanners write them.
    ...second.map(p => `v ${p.join(' ')} 0.5 0.4 0.3`),
    `f ${BOX_FACES[0].map(c => c + 9).slice(0, 2).join(' ')} \\`, `  ${BOX_FACES[0].map(c => c + 9).slice(2).join(' ')}`,
    ...BOX_FACES.slice(1).map(face => `f ${face.map(c => `${c + 9}/2/1`).join(' ')}`),
    'l 1 2', 'p 3', '',
  ].join('\r\n');
}

/** A ZIP of `entries` ([name, text or bytes, { stored, packed, claimed }]):
 * deflated unless stored, or given already deflated (`packed`: any bytes, to
 * damage it); `claimed` gives the size its list says the entry unpacks to. */
export function zip(entries) {
  const locals = [], centrals = [];
  let offset = 0;
  for (const [name, content, { stored = false, packed: given = false, claimed } = {}] of entries) {
    const raw = Buffer.isBuffer(content) ? content : Buffer.from(content), packed = stored || given ? raw : deflateRawSync(raw);
    const fileName = Buffer.from(name), crc = crc32(raw), size = claimed ?? raw.length;
    const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4);
    local.writeUInt16LE(stored ? 0 : 8, 8); local.writeUInt32LE(crc, 14); local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(size, 22); local.writeUInt16LE(fileName.length, 26);
    const central = Buffer.alloc(46); central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6);
    central.writeUInt16LE(stored ? 0 : 8, 10); central.writeUInt32LE(crc, 16); central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(size, 24); central.writeUInt16LE(fileName.length, 28); central.writeUInt32LE(offset, 42);
    locals.push(local, fileName, packed); centrals.push(central, fileName);
    offset += 30 + fileName.length + packed.length;
  }
  const directory = Buffer.concat(centrals), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

const CONTENT_TYPES = '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
  '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
  '<Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>';
export const relationships = (target = '/3D/3dmodel.model') => '<?xml version="1.0" encoding="UTF-8"?>' +
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  `<Relationship Target="${target}" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>`;
/** A 3MF object holding a box mesh, its triangles fanned from each face's
 * first corner; `extra` goes on each triangle (a colour, say). */
export function boxObject(id, size = 2, extra = '') {
  const corners = boxCorners(size).map(([x, y, z]) => `<vertex x="${x}" y="${y}" z="${z}"/>`).join('\n');
  const triangles = BOX_FACES.flatMap(([a, b, c, d]) => [[a, b, c], [a, c, d]])
    .map(([a, b, c]) => `<triangle v1="${a}" v2="${b}" v3="${c}"${extra}/>`).join('\n');
  return `<object id="${id}" type="model" name="Box ${id}">\n<mesh><vertices>\n${corners}\n</vertices><triangles>\n${triangles}\n</triangles></mesh></object>`;
}
export const modelXML = (unit, resources, build) => '<?xml version="1.0" encoding="UTF-8"?>\n' +
  `<model unit="${unit}" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" ` +
  'xmlns:m="http://schemas.microsoft.com/3dmanufacturing/material/2015/02" xmlns:p="http://schemas.microsoft.com/3dmanufacturing/production/2015/06">\n' +
  `<metadata name="Title">A box &amp; its mirror &gt; one</metadata>\n<resources>\n${resources}\n</resources>\n<build>\n${build}\n</build>\n</model>`;
/** A 3MF package of `model` (the 3D/3dmodel.model part) and `more` entries. */
export const threeMF = (model, more = []) => zip([['[Content_Types].xml', CONTENT_TYPES], ['_rels/.rels', relationships()], ['3D/3dmodel.model', model], ...more]);
