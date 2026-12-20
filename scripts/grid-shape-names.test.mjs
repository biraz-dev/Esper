import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { load } from './load-typescript.mjs';

// Converted meshes (To SDF, Bake SDF) and Cages are both shapes whose
// distance comes from a grid (docs/cage-in-esper.md). Everywhere Esper
// handles one it handles the other, through one helper, src/grid-shape.ts,
// so that no feature added later can forget Cages. The page's code names the
// two kinds only there, and in the places below, which are about a converted
// mesh's own mesh (Smooth, Detail, Repair, To SDF, its grid made from its
// triangles): a Cage has none, so they name converted meshes alone, each for
// the reason given.

const HELPER = 'src/grid-shape.ts';
// [file, a piece of the line that names the kind, why it names it]
const ALLOWED = [
  ['src/inspector.ts', "'sdf-volume': 'SDF object (To SDF)", "a converted mesh's caption: it keeps the mesh it was made from"],
  ['src/object-kind.ts', "if (kind === 'sdf-volume') {", "the Scene list's To SDF icon and words, for a shape made from a mesh"],
  ['src/main-files.ts', "mesh.userData.kind = 'sdf-volume';", 'To SDF turns a mesh into a converted mesh'],
  ['src/volume-conversion.ts', "candidate.userData.kind = 'sdf-volume';", 'To SDF turns a mesh into a converted mesh'],
  ['src/main-bake.ts', "mesh.userData.kind = 'sdf-volume';", 'Bake SDF makes a converted mesh of the form'],
  ['src/main-bake.ts', "for (const mesh of sources) if (mesh.userData.kind === 'sdf-volume')", "a bake keeps the finest Detail of the converted meshes in it, a setting of a converted mesh's own"],
  ['src/main-bake.ts', "listed(subject.sources.filter(mesh => mesh.userData.kind === 'sdf-volume'))", 'names the converted meshes whose Detail could be lowered'],
  ['src/main-bake.ts', "lone.userData.kind === 'sdf-volume'", 'a lone converted mesh needs no bake, its Wall and Detail being live; a lone Cage still bakes into one'],
  ['src/main-bake.ts', "standIn.userData = { kind: 'sdf-volume'", 'a stand-in for the converted mesh Bake SDF makes, to judge where its Slice mark keeps it apart'],
  ['src/main-make.ts', "targets.some(mesh => mesh.userData.kind === 'sdf-volume')", "advises a finer Detail on a converted mesh, a setting a Cage does not have"],
  ['src/main-tools.ts', "else if (mesh.userData.kind === 'sdf-volume' && Object.keys(patch)", "applies Detail, Smooth and the converted mesh's other settings for its conversion"],
  ['src/main-tools.ts', "volumeScene: getSelected().some(mesh => mesh.userData.kind === 'sdf-volume')", "whether a converted mesh's own Detail settings are selected"],
  ['src/main.ts', "{ id: 'warm-conversion', kind: 'sdf-volume'", 'warms the converter that turns a mesh into a grid'],
  ['src/main.ts', "if (mesh.userData.kind === 'sdf-volume' && meshless.has(mesh)", "has converted meshes' grids made from their meshes as a project opens"],
  ['src/sdf.ts', "if (entry.mesh.userData.kind !== 'sdf-volume') return null;", "the box of a converted mesh's mesh as Smooth rounds it"],
  ['src/sdf.ts', "const volumes = models.filter(mesh => mesh.userData.kind === 'sdf-volume')", "turns converted meshes' meshes into grids"],
  ['src/sdf-slice.ts', "normalizeVolumeSettings(mesh.userData.volume).smooth !== true", "how far Smooth rounds a converted mesh's mesh"],
  ['src/sdf-slice.ts', "objects.filter(object => object.userData.kind === 'sdf-volume').map(object => object.userData.volume)", "the memory allowance in converted meshes' own conversion settings"],
  ['src/scene-state.ts', "geometry: row.kind === 'sdf-volume' ? geometry.uuid", "a converted mesh's mesh is its source, which Undo keeps; a Cage's surface is made from its points"],
  ['src/options.ts', "if (!object || object.userData.kind !== 'sdf-volume' || options.isBusy()) { sync(); return; }", "a change to the Detail of a converted mesh's conversion"],
  ['src/options.ts', "if (detail.value !== 'custom' && object?.userData.kind === 'sdf-volume'", "a Detail its mesh cannot have"],
  ['src/options.ts', "(kind === 'volume' ? object.userData.kind === 'sdf-volume'", "the step sizes of a converted mesh's conversion"],
  ['src/options.ts', "volume.hidden = kind !== 'sdf-volume';", "the converted mesh's own section: Detail, Smooth, Crisp edges"],
  ['src/options.ts', "select.disabled = options.isBusy() || kind !== 'sdf-volume';", 'the Detail and quality menus of a conversion'],
  ['src/options.ts', "if (!detailNote && kind === 'sdf-volume') {", 'what the Detail menu says of its mesh'],
  ['src/options.ts', "smooth.disabled = crisp.disabled = shading.disabled = finer.disabled", "Smooth, Crisp edges, Smooth shading and Finer, settings of a converted mesh's mesh"],
  ['src/options.ts', "if (kind === 'sdf-volume') {", "the converted mesh's Detail and quality, as set"],
  ['src/options.ts', "const stride = kind === 'sdf-volume'", "how much more coarsely the display draws a converted mesh than its Detail"],
  ['src/options.ts', "const selectedVolume = selected.some(object => object.userData.kind === 'sdf-volume');", 'the hint that a converted mesh has quality settings of its own'],
  ['src/options.ts', "const applies = group === 'volume' ? kind === 'sdf-volume'", "the step sizes of a converted mesh's conversion"],
];
// The kinds named as code names them: in quotes of any of the three kinds.
// (An element's id such as sdf-volume-resolution-hint is not a kind.)
const NAMED = /(['"`])sdf-(volume|cage)\1/;

function sourceFiles(folder) {
  const found = [];
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name);
    // (The page's data, the bundled example projects, and what the build makes, are not code.)
    if (entry.isDirectory()) { if (!['public', 'generated'].includes(entry.name)) found.push(...sourceFiles(path)); }
    else if (/\.(ts|mts|js|mjs|cjs|html|in)$/.test(entry.name)) found.push(path);
  }
  return found;
}

test("the page's code names converted meshes and Cages only through the grid-shape helper, or for a converted mesh's own mesh", () => {
  const unlisted = [], used = new Map(ALLOWED.map(entry => [entry, 0])), cages = [];
  let helperNames = 0;
  for (const path of sourceFiles('src')) {
    readFileSync(path, 'utf8').split('\n').forEach((line, index) => {
      if (!NAMED.test(line)) return;
      if (path === HELPER) { helperNames++; return; }
      // (No place but the helper names a Cage: every one asks it.)
      if (/(['"`])sdf-cage\1/.test(line)) cages.push(`${path}:${index + 1}`);
      const entries = ALLOWED.filter(([file, piece]) => file === path && line.includes(piece));
      if (!entries.length) unlisted.push(`${path}:${index + 1}: ${line.trim().slice(0, 120)}`);
      for (const entry of entries) used.set(entry, used.get(entry) + 1);
    });
  }
  assert.equal(unlisted.length, 0, `named outside src/grid-shape.ts and its list:\n${unlisted.slice(0, 12).join('\n')}`);
  assert.equal(cages.length, 0, `a Cage named outside src/grid-shape.ts: ${cages.slice(0, 12).join(', ')}`);
  // Each place on the list is one line: none left behind by a change, none shared.
  const stale = [...used].filter(([, count]) => count !== 1).map(([[file, piece], count]) => `${file} (${count} lines): ${piece}`);
  assert.equal(stale.length, 0, `list entries that do not name one line each:\n${stale.slice(0, 12).join('\n')}`);
  assert(ALLOWED.every(([, , why]) => why.length > 10 && !why.includes('\n')), 'each place on the list says why in one line');
  assert(helperNames >= 2, 'the helper names both kinds');
});

test('the helper says yes for converted meshes and Cages, and no for any other kind', async () => {
  const { isGridShape, isGridShapeKind, isCage, GRID_SHAPE_KINDS, CAGE_KIND, CAGE_MM_PER_UNIT } = await load('grid-shape');
  const shape = kind => ({ userData: { kind } });
  assert.deepEqual([...GRID_SHAPE_KINDS].sort(), ['sdf-cage', 'sdf-volume']);
  assert.equal(CAGE_KIND, 'sdf-cage');
  assert.deepEqual(['sdf-volume', 'sdf-cage'].map(kind => [isGridShapeKind(kind), isGridShape(shape(kind))]), [[true, true], [true, true]]);
  for (const kind of ['sdf-sphere', 'sdf-cube', 'sdf-polygon', 'stl', 'null', 'lattice', 'volume', 'cage', '', undefined, null, 7]) {
    assert.equal(isGridShapeKind(kind) || isGridShape(shape(kind)), false, String(kind));
  }
  assert.deepEqual([isCage(shape('sdf-cage')), isCage(shape('sdf-volume')), isCage(shape('sdf-cube'))], [true, false, false]);
  // Question 3 of the note: one of the lab's units is 25 mm.
  assert.equal(CAGE_MM_PER_UNIT, 25);
});
