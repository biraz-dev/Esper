
// ---- Scratch (skeptic of the Slice guards): appended to a copy of screen-slice.test.mjs, never in the repository. ----
test('skeptic L1: a small shape past the cutters\' reach that a Field of the set carries across the line, the cutter\'s face outside the Field\'s sphere: nothing of it is lost', async () => {
  const fieldOf = workerFieldIn(await workerKernel());
  for (const [label, blend, at, move] of [
    ['beads without blend', 0, [.2, 4.85], [-.3, -.52, 0]],
    ['beads of blend .25', .25, [.14, 4.95], [-.25, -.433, 0]],
  ]) {
    const [a, b] = beads(), x = stood(sphere(0, 'X', .1), ...at);
    a.userData.sdf.blend = b.userData.sdf.blend = blend; x.userData.sdf.blend = 0;
    const set = group('Set', [a, b, x]), bend = field(null, set);
    bend.position.copy(x.position); bend.updateMatrixWorld();
    bend.userData.field = { ...bend.userData.field, radius: .5, translation: move };
    const objects = [set, a, b, x, bend];
    const points = samples([at[0] + move[0] - .3, at[1] + move[1] - .3, -.2], [at[0] + .15, at[1] + .15, .2], 44);
    const { piece, lost, added, reach } = sliceField(objects, { set, chosen: [a, b], make: upAt(0), points, fieldOf });
    const held = holds(piece, objects, at);
    assert.equal(lost, 0, `${label}: nothing of the form in neither piece (lost ${lost}; the cutters reach ${reach.toFixed(2)}; the copy ${held ? 'holds' : 'leaves out'} X)`);
  }
});
test('skeptic R1: only the copied shape is bent, by a Field of the set naming it alone, which carries it to X: each shape\'s own bend counts (d)', async () => {
  const fieldOf = workerFieldIn(await workerKernel());
  for (const mirrored of [false, true]) {
    // X plain and unbent, blend .5; Y of blend .25 above it (above its far end, mirrored: X a long box, so that the sweep meets X first).
    const yx = mirrored ? 9.5 : 2.5, y = stood(sphere(0, 'Y', .4), yx, 6.1);
    const x = mirrored ? shaped('sdf-cube', 'X', { blend: .5, width: 7.8, height: .8, depth: .8 }) : sphere(0, 'X', .4);
    x.userData.sdf.blend = .5; stood(x, mirrored ? 6 : 2.5, 3.2);
    const hole = plainHole(yx + .27, 4.37, .15), pair = ballBeside().slice(0, 2), set = group('Set', [...pair, y, hole, x]);
    const bend = field([y], set);
    bend.position.copy(y.position); bend.updateMatrixWorld();
    bend.userData.field = { ...bend.userData.field, radius: 3, translation: [0, -2, 0] };
    const objects = [set, ...pair, y, hole, x, bend];
    const { piece, lost, added } = sliceField(objects, { set, chosen: pair, make: upAt(0), points: samples([yx, 4.1, -.3], [yx + .55, 4.65, .3], 44), fieldOf });
    assert.equal(added, 0, `${mirrored ? 'mirrored' : 'plain'}: nothing at the copy's hole that was not in the form (added ${added})`);
    assert.equal(lost, 0, `${mirrored ? 'mirrored' : 'plain'}: nothing lost (lost ${lost})`);
    assert.ok(holds(piece, objects, [x.position.x, 3.2]), `${mirrored ? 'mirrored' : 'plain'}: the copy holds X`);
  }
});
test('skeptic R2: a plain ball stretched eight times that a Field of the set bends keeps its stretch in the worker, where its blend joins the ball (d)', async () => {
  const fieldOf = workerFieldIn(await workerKernel());
  const x = stood(sphere(0, 'X', .4), 9.7, -.6); x.userData.sdf.blend = .5; x.scale.set(8, 1, 1); x.updateMatrixWorld();
  const about = set => { const bend = field(null, set); bend.position.copy(x.position); bend.updateMatrixWorld(); bend.userData.field = { ...bend.userData.field, radius: 1, translation: [0, .05, 0] }; return [bend]; };
  const { held, lost, added } = besideBeads(x, holedBall(), { extra: about, points: aboutBallHole(), fieldOf });
  assert.equal(added, 0, `nothing at the copy's hole that was not in the form (added ${added})`);
  assert.equal(lost, 0, `nothing lost (lost ${lost})`);
  assert.ok(held, 'the copy holds the stretched ball');
});
