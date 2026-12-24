import type * as THREE from 'three';
import { unzipSync } from 'three/addons/libs/fflate.module.js';
import { importedGeometry, textChunks } from './mesh-import-shared';
import { tooManyTriangles, VOLUME_TRIANGLE_LIMIT } from './volume-types';
import { noRoom } from './worker-stop';

/** A 3MF is packed (a ZIP), and may carry pictures besides its model: it is
 * allowed twice an STL's size. */
export const THREE_MF_FILE_LIMIT = 256 * 1024 * 1024;
/** The most its model parts may unpack to, told from the package's own list
 * before anything is unpacked (two million triangles are about 200 MB). */
export const THREE_MF_MODEL_LIMIT = 512 * 1024 * 1024;
const megabytes = (bytes: number) => Math.ceil(bytes / 1024 ** 2).toLocaleString('en-GB');
const count = (value: number) => value.toLocaleString('en-GB');
const DAMAGED = 'The file may be damaged: export it again from the program that made it.';
/** Millimetres in each unit a 3MF may be written in. */
const MILLIMETRES: Record<string, number> = { micron: 0.001, millimeter: 1, centimeter: 10, inch: 25.4, foot: 304.8, meter: 1000 };
const UNIT_WORDS: Record<string, string> = { micron: 'microns', centimeter: 'centimetres', inch: 'inches', foot: 'feet', meter: 'metres' };
/** The relationship that names a package's model part. */
const MODEL_RELATIONSHIP = 'http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel';
/** How deep parts may sit within parts. */
const NESTING_LIMIT = 1000;

/** Why a 3MF of `size` bytes is not imported, or null: told from its size alone. */
export function threeMFRefusal(size: number): string | null {
  return size > THREE_MF_FILE_LIMIT ? `This 3MF is ${megabytes(size)} MB; Esper takes 3MF files up to ${megabytes(THREE_MF_FILE_LIMIT)} MB. ` +
    'Decimate it to about two million triangles (in ZBrush: Decimation Master), or export it again without textures.' : null;
}

/** A 3MF transform: a 3 by 4 matrix, rows m00 m01 m02 / m10 m11 m12 / m20 m21
 * m22 / m30 m31 m32, a point (x y z 1) times it. */
type Transform = number[];
const IDENTITY: Transform = [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0];
/** `a`, then `b`. */
function then(a: Transform, b: Transform): Transform {
  const result = new Array<number>(12);
  for (let row = 0; row < 4; row++) for (let column = 0; column < 3; column++)
    result[row * 3 + column] = a[row * 3] * b[column] + a[row * 3 + 1] * b[3 + column] + a[row * 3 + 2] * b[6 + column] + (row === 3 ? b[9 + column] : 0);
  return result;
}
const determinant = (m: Transform) => m[0] * (m[4] * m[8] - m[5] * m[7]) - m[1] * (m[3] * m[8] - m[5] * m[6]) + m[2] * (m[3] * m[7] - m[4] * m[6]);

type Reference = { part: string; id: string; transform: Transform };
type ModelObject = {
  id: string; support: boolean;
  vertices: Float64Array; vertexCount: number; triangles: Int32Array; triangleCount: number;
  components: Reference[];
};
type Model = { unit: string; objects: Map<string, ModelObject>; items: Reference[] };

function grown<T extends Float64Array | Int32Array>(array: T, needed: number): T {
  if (needed <= array.length) return array;
  const next = new (array.constructor as new (length: number) => T)(Math.max(needed, array.length * 2));
  next.set(array); return next;
}
/** A part's name as the package lists it: no leading slash, its escapes read, any case. */
function partName(path: string): string {
  let name = path.replace(/^\/+/, '');
  try { name = decodeURIComponent(name); } catch { /* A stray percent sign: the name as written. */ }
  return name.toLowerCase();
}
const attributePattern = (name: string) => new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`);
const ATTRIBUTES = {
  x: attributePattern('x'), y: attributePattern('y'), z: attributePattern('z'),
  v1: attributePattern('v1'), v2: attributePattern('v2'), v3: attributePattern('v3'),
  id: attributePattern('id'), objectid: attributePattern('objectid'), type: attributePattern('type'),
  transform: attributePattern('transform'), unit: attributePattern('unit'), path: attributePattern('(?:[\\w.-]+:)?path'),
};
function attribute(attributes: string, name: keyof typeof ATTRIBUTES): string | undefined {
  const match = ATTRIBUTES[name].exec(attributes);
  return match ? match[1] ?? match[2] : undefined;
}
// The usual order, read at once; any other order is read attribute by attribute.
const VERTEX = /^\s+x="([^"]*)"\s+y="([^"]*)"\s+z="([^"]*)"/, TRIANGLE = /^\s+v1="([^"]*)"\s+v2="([^"]*)"\s+v3="([^"]*)"/;
const TAG = /<(\/?)(?:[A-Za-z_][\w.-]*:)?(model|object|vertex|triangle|component|item)(?=[\s/>])([^>]*)>/g;

function transformOf(attributes: string): Transform {
  const written = attribute(attributes, 'transform');
  if (written === undefined) return IDENTITY;
  const numbers = written.trim().split(/\s+/).map(Number);
  if (numbers.length !== 12 || !numbers.every(Number.isFinite))
    throw new Error(`This 3MF has a placement ("${written.slice(0, 60)}") that is not twelve numbers. ${DAMAGED}`);
  return numbers;
}

// A number as written, or NaN: an empty or blank one is no number (Number('') is 0).
function numberOf(text: string | undefined): number {
  return text === undefined || !text.trim() ? NaN : Number(text);
}

/** One model part's objects and build list, with its unit. Colours,
 * materials, textures and the rest are not read. */
function readModel(bytes: Uint8Array, part: string, budget: { triangles: number }): Model {
  const model: Model = { unit: 'millimeter', objects: new Map(), items: [] };
  let object: ModelObject | null = null;
  for (const chunk of textChunks(bytes, 62)) {
    TAG.lastIndex = 0;
    for (let tag; (tag = TAG.exec(chunk));) {
      const [, closing, name, attributes] = tag;
      if (closing) { if (name === 'object') object = null; continue; }
      if (name === 'vertex' && object) {
        const usual = VERTEX.exec(attributes);
        const x = numberOf(usual ? usual[1] : attribute(attributes, 'x')), y = numberOf(usual ? usual[2] : attribute(attributes, 'y'));
        const z = numberOf(usual ? usual[3] : attribute(attributes, 'z'));
        if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z))
          throw new Error(`This 3MF's object ${object.id} has a corner that is not three numbers. ${DAMAGED}`);
        object.vertices = grown(object.vertices, (object.vertexCount + 1) * 3);
        object.vertices.set([x, y, z], object.vertexCount * 3); object.vertexCount++;
      } else if (name === 'triangle' && object) {
        const usual = TRIANGLE.exec(attributes);
        const corners = usual ? [usual[1], usual[2], usual[3]] : [attribute(attributes, 'v1'), attribute(attributes, 'v2'), attribute(attributes, 'v3')];
        if (++budget.triangles > VOLUME_TRIANGLE_LIMIT) throw new Error(tooManyTriangles('This 3MF', VOLUME_TRIANGLE_LIMIT, 'Esper', true));
        object.triangles = grown(object.triangles, (object.triangleCount + 1) * 3);
        for (let k = 0; k < 3; k++) {
          const corner = numberOf(corners[k]);
          if (!Number.isInteger(corner) || corner < 0 || corner >= object.vertexCount)
            throw new Error(`This 3MF's object ${object.id}, triangle ${count(object.triangleCount + 1)} uses corner ${corners[k]?.trim() || '(none)'}, ` +
              `but the object has ${count(object.vertexCount)} corner${object.vertexCount === 1 ? '' : 's'}. ${DAMAGED}`);
          object.triangles[object.triangleCount * 3 + k] = corner;
        }
        object.triangleCount++;
      } else if (name === 'component' && object) {
        const id = attribute(attributes, 'objectid'), path = attribute(attributes, 'path');
        if (id === undefined) throw new Error(`This 3MF's object ${object.id} has a part that names no object. ${DAMAGED}`);
        object.components.push({ part: path === undefined ? part : partName(path), id: id.trim(), transform: transformOf(attributes) });
      } else if (name === 'item') {
        const id = attribute(attributes, 'objectid'), path = attribute(attributes, 'path');
        if (id === undefined) throw new Error(`This 3MF's build list has an entry that names no object. ${DAMAGED}`);
        model.items.push({ part: path === undefined ? part : partName(path), id: id.trim(), transform: transformOf(attributes) });
      } else if (name === 'object') {
        const id = (attribute(attributes, 'id') ?? '').trim(), type = attribute(attributes, 'type')?.trim();
        object = { id, support: type === 'support' || type === 'solidsupport', vertices: new Float64Array(3 * 64), vertexCount: 0,
          triangles: new Int32Array(3 * 64), triangleCount: 0, components: [] };
        model.objects.set(id, object);
        if (/\/\s*$/.test(attributes)) object = null;
      } else if (name === 'model') model.unit = attribute(attributes, 'unit')?.trim() ?? 'millimeter';
    }
  }
  return model;
}

/** A 3MF's surface as an STL's is imported: every object its build list
 * places, with its parts (components) and their placements, in one mesh, in
 * millimetres (`note` says from what, when the file was in another unit).
 * Colours, materials, textures and print supports are left out. Parts kept
 * in other model files of the package (as Bambu Studio and PrusaSlicer
 * write them) are read too. A damaged file is refused, saying what. */
export function import3MF(bytes: ArrayBuffer): { geometry: THREE.BufferGeometry; note?: string } {
  const refusal = threeMFRefusal(bytes.byteLength);
  if (refusal) throw new Error(refusal);
  const data = new Uint8Array(bytes);
  const notPackage = `Choose a valid 3MF file: this one is not a 3MF package. ${DAMAGED}`;
  if (data[0] !== 0x50 || data[1] !== 0x4b) throw new Error(notPackage);
  // Only the model parts and the package's list of them are unpacked; pictures and the rest stay packed.
  let unpacked = 0, tooLarge = false;
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(data, { filter: file => {
      const name = file.name.toLowerCase();
      if (tooLarge || !(name.endsWith('.model') || name === '_rels/.rels')) return false;
      unpacked += file.originalSize;
      if (unpacked > THREE_MF_MODEL_LIMIT) { tooLarge = true; return false; }
      return true;
    } });
  } catch (error) {
    // (The browser without room for the unpacked model is not a damaged file: that failure goes on as it is, and
    // Import says that memory ran out, in its own words: worker-stop.ts.)
    if (noRoom(error)) throw error;
    if ((error as { code?: number }).code === 13) throw new Error(notPackage);
    throw new Error(`This 3MF cannot be unpacked (${error instanceof Error ? error.message : String(error)}). ${DAMAGED}`);
  }
  if (tooLarge) throw new Error(`This 3MF's model unpacks to more than ${megabytes(THREE_MF_MODEL_LIMIT)} MB; Esper takes up to that. ` +
    'Decimate it to about two million triangles (in ZBrush: Decimation Master).');
  const parts = new Map<string, Uint8Array>();
  for (const [name, content] of Object.entries(files)) parts.set(partName(name), content);
  // The package says which part is its model; most call it 3D/3dmodel.model.
  let root = '3d/3dmodel.model';
  const relationships = parts.get('_rels/.rels');
  if (relationships) for (const [element] of new TextDecoder().decode(relationships).matchAll(/<(?:[\w.-]+:)?Relationship\b[^>]*>/g)) {
    const type = /\sType\s*=\s*["']([^"']*)["']/.exec(element)?.[1], target = /\sTarget\s*=\s*["']([^"']*)["']/.exec(element)?.[1];
    if (type === MODEL_RELATIONSHIP && target) { root = partName(target); break; }
  }
  if (!parts.has(root)) throw new Error(`This 3MF holds no 3D model (3D/3dmodel.model). ${DAMAGED}`);
  const budget = { triangles: 0 }, models = new Map<string, Model>();
  const modelOf = (part: string) => {
    let model = models.get(part);
    if (!model) {
      const content = parts.get(part);
      if (!content) throw new Error(`This 3MF refers to a model file (${part}) that it does not hold. ${DAMAGED}`);
      model = readModel(content, part, budget); models.set(part, model);
    }
    return model;
  };
  const rootModel = modelOf(root);
  // The root model's unit sizes everything, its parts in other files too.
  const scale = MILLIMETRES[rootModel.unit];
  if (scale === undefined) throw new Error(`This 3MF's unit "${rootModel.unit.slice(0, 40)}" is not one a 3MF may use (micron, millimeter, centimeter, inch, foot or meter). ${DAMAGED}`);
  const objectOf = (reference: Reference) => {
    const object = modelOf(reference.part).objects.get(reference.id);
    if (!object) throw new Error(`This 3MF refers to object ${reference.id.slice(0, 40)}${reference.part === root ? '' : ` in ${reference.part}`}, which it does not hold. ${DAMAGED}`);
    return object;
  };
  // Triangles counted first, parts repeated as often as they are placed, before any is made.
  const counted = new Map<ModelObject, number>(), open = new Set<ModelObject>();
  const triangles = (object: ModelObject): number => {
    const known = counted.get(object);
    if (known !== undefined) return known;
    if (open.has(object)) throw new Error(`This 3MF's object ${object.id} holds itself among its parts. ${DAMAGED}`);
    if (open.size >= NESTING_LIMIT) throw new Error(`This 3MF nests its parts more than ${count(NESTING_LIMIT)} deep. ${DAMAGED}`);
    open.add(object);
    let sum = object.support ? 0 : object.triangleCount;
    if (!object.support) for (const component of object.components) sum = Math.min(Number.MAX_SAFE_INTEGER, sum + triangles(objectOf(component)));
    open.delete(object); counted.set(object, sum);
    return sum;
  };
  let total = 0;
  for (const item of rootModel.items) total = Math.min(Number.MAX_SAFE_INTEGER, total + triangles(objectOf(item)));
  if (total > VOLUME_TRIANGLE_LIMIT) throw new Error(tooManyTriangles('This 3MF', total, 'Esper', total === Number.MAX_SAFE_INTEGER));
  if (!total) throw new Error(rootModel.items.length ? 'This 3MF places no triangles: there is no surface to import.'
    : 'This 3MF places nothing on its build plate: there is no surface to import.');
  const positions = new Float32Array(total * 9);
  let written = 0;
  const write = (object: ModelObject, placement: Transform) => {
    // (A part with no triangles, its own or its parts', is not walked: one fanned out many times over is quick.)
    if (object.support || !counted.get(object)) return;
    // A mirroring placement turns the surface inside out: its triangles are turned back.
    const mirrored = determinant(placement) < 0, m = placement;
    for (let t = 0; t < object.triangleCount; t++) for (let k = 0; k < 3; k++) {
      const corner = object.triangles[t * 3 + (mirrored && k ? 3 - k : k)] * 3, v = object.vertices;
      const x = v[corner], y = v[corner + 1], z = v[corner + 2], at = written++ * 3;
      positions[at] = (x * m[0] + y * m[3] + z * m[6] + m[9]) * scale;
      positions[at + 1] = (x * m[1] + y * m[4] + z * m[7] + m[10]) * scale;
      positions[at + 2] = (x * m[2] + y * m[5] + z * m[8] + m[11]) * scale;
    }
    for (const component of object.components) write(objectOf(component), then(component.transform, placement));
  };
  for (const item of rootModel.items) write(objectOf(item), item.transform);
  return { geometry: importedGeometry(positions, '3MF'), note: scale === 1 ? undefined : `converted from ${UNIT_WORDS[rootModel.unit]} to millimetres` };
}
