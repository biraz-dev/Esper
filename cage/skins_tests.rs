//! What is seen and what is buried, on boxes set out as an artist sets them: on round numbers, so
//! that their faces are often level, in one plane, or touching. What a box holds is known without
//! the engine, so everything here is held to that. Each test names the wrong versions it was seen
//! to fail on.
use super::super::{sign_distances, ScanBins, Triangle, Volume};
use super::*;
use crate::{CageSurface, GuideTriangle, SurfaceTriangle};

pub(crate) type D = [f64; 3];

fn plus(a: D, b: D, t: f64) -> D {
    std::array::from_fn(|i| a[i] + t * b[i])
}
fn times(a: D, b: D) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

/// A box: its middle, half its size along each of its own ways, those ways, and what the clay
/// inside it counts for (less than nothing where it is turned inside out).
#[derive(Clone, Copy, Debug)]
pub(crate) struct Block {
    middle: D,
    half: D,
    ways: [D; 3],
    clay: i32,
}
const STRAIGHT: [D; 3] = [[1., 0., 0.], [0., 1., 0.], [0., 0., 1.]];
/// Three ways square to each other, turned by angles that no face keeps a round number at.
pub(crate) fn turned([a, b, c]: D) -> [D; 3] {
    let ([sa, ca], [sb, cb], [sc, cc]) =
        ([a.sin(), a.cos()], [b.sin(), b.cos()], [c.sin(), c.cos()]);
    STRAIGHT.map(|[x, y, z]| {
        let (y, z) = (y * ca - z * sa, y * sa + z * ca);
        let (x, z) = (x * cb + z * sb, z * cb - x * sb);
        [x * cc - y * sc, x * sc + y * cc, z]
    })
}
impl Block {
    pub(crate) fn new(middle: D, half: D) -> Self {
        Self {
            middle,
            half,
            ways: STRAIGHT,
            clay: 1,
        }
    }
    pub(crate) fn inside_out(self) -> Self {
        Self { clay: -1, ..self }
    }
    /// What it counts for at a place.
    pub(crate) fn at(&self, p: D) -> i32 {
        if self.far(p) < 0. {
            self.clay
        } else {
            0
        }
    }
    /// The same box after the whole scene is turned about its middle and made larger.
    pub(crate) fn laid(&self, ways: &[D; 3], size: f64) -> Self {
        let lay = |v: D| (0..3).fold([0.; 3], |sum, k| plus(sum, ways[k], v[k]));
        Self {
            middle: lay(self.middle).map(|v| v * size),
            half: self.half.map(|v| v * size),
            ways: self.ways.map(lay),
            clay: self.clay,
        }
    }
    /// How far it reaches up from its middle.
    pub(crate) fn top(&self) -> f64 {
        (0..3).map(|k| (self.half[k] * self.ways[k][2]).abs()).sum()
    }
    pub(crate) fn moved(mut self, by: D) -> Self {
        self.middle = plus(self.middle, by, 1.);
        self
    }
    /// Where a place lies in the box, along its own ways from its middle.
    fn within(&self, p: D) -> D {
        let d = plus(p, self.middle, -1.);
        self.ways.map(|way| times(d, way))
    }
    /// The distance of a place from the box, less than nothing inside.
    pub(crate) fn far(&self, p: D) -> f64 {
        let over: D = {
            let at = self.within(p);
            std::array::from_fn(|k| at[k].abs() - self.half[k])
        };
        let out = over.map(|v| v.max(0.));
        times(out, out).sqrt() + over[0].max(over[1]).max(over[2]).min(0.)
    }
    /// Its surface in squares, `n` along each edge, of `cells` cells side by side along its
    /// first way: each triangle's corners, its cell, and the way it faces.
    fn skin(&self, n: usize, cells: usize, first: u32) -> Vec<Facet> {
        let place = |at: [usize; 3]| {
            (0..3).fold(self.middle, |p, k| {
                let along = 2. * at[k] as f64 / n as f64 - 1.;
                plus(p, self.ways[k], self.half[k] * along)
            })
        };
        let mut found = Vec::new();
        for axis in 0..3 {
            let (u, v) = ((axis + 1) % 3, (axis + 2) % 3);
            for side in [0, n] {
                for (i, j) in (0..n).flat_map(|i| (0..n).map(move |j| (i, j))) {
                    let at = |i: usize, j: usize| {
                        let mut at = [side; 3];
                        (at[u], at[v]) = (i, j);
                        at
                    };
                    let square = [at(i, j), at(i + 1, j), at(i + 1, j + 1), at(i, j + 1)];
                    let along = square.iter().map(|q| q[0]).min().unwrap().min(n - 1);
                    let cell = first + (along * cells / n) as u32;
                    let out = self.ways[axis].map(|v| if side == 0 { -v } else { v });
                    for ids in [[0, 1, 2], [0, 2, 3]] {
                        let mut points = ids.map(|k: usize| place(square[k]));
                        if (side == 0) == (self.clay > 0) {
                            points.swap(1, 2);
                        }
                        found.push(Facet { points, cell, out });
                    }
                }
            }
        }
        found
    }
}
/// A triangle of a box's skin.
pub(crate) struct Facet {
    points: [D; 3],
    cell: u32,
    out: D,
}

/// Boxes with faces level, in one plane or touching: a tee, a cross, a hash with four tops in one
/// plane, one standing on another, one side by side with another, one wholly inside another, deep
/// in it, close under its top and level with it, and the same box twice.
fn scenes() -> Vec<(&'static str, Vec<Block>)> {
    let block = Block::new;
    vec![
        (
            "tee",
            vec![
                block([0.; 3], [1., 0.3, 0.3]),
                block([0., -0.6, 0.], [0.3, 0.7, 0.3]),
            ],
        ),
        (
            "cross",
            vec![
                block([0.; 3], [1., 0.3, 0.3]),
                block([0.1, 0., 0.], [0.3, 1., 0.3]),
            ],
        ),
        (
            "cross, one side level",
            vec![
                block([-0.3, 0., 0.2], [0.7, 0.4, 0.4]),
                block([0., 0.1, 0.], [0.4, 0.7, 0.2]),
            ],
        ),
        (
            "hash",
            vec![
                block([0., 0.5, 0.], [1.2, 0.2, 0.2]),
                block([0., -0.5, 0.], [1.2, 0.2, 0.2]),
                block([0.5, 0., 0.], [0.2, 1.2, 0.2]),
                block([-0.5, 0., 0.], [0.2, 1.2, 0.2]),
            ],
        ),
        (
            "standing on another",
            vec![
                block([0.; 3], [0.8, 0.6, 0.2]),
                block([0.1, 0., 0.5], [0.3, 0.3, 0.3]),
            ],
        ),
        (
            "side by side",
            vec![
                block([-0.4, 0., 0.], [0.4, 0.4, 0.4]),
                block([0.3, 0.1, 0.], [0.3, 0.3, 0.4]),
            ],
        ),
        (
            "one inside another",
            vec![
                block([0.; 3], [0.8, 0.6, 0.5]),
                block([0.2, 0.1, 0.1], [0.3, 0.3, 0.3]),
            ],
        ),
        (
            "one inside another, close under its top",
            vec![
                block([0.; 3], [0.8, 0.6, 0.5]),
                block([0.2, 0.1, 0.16], [0.3, 0.3, 0.3]),
            ],
        ),
        (
            "one inside another, level with its top",
            vec![
                block([0.; 3], [0.8, 0.6, 0.5]),
                block([0.2, 0.1, 0.2], [0.3, 0.3, 0.3]),
            ],
        ),
        (
            "the same box twice",
            vec![
                block([0.; 3], [0.8, 0.4, 0.3]),
                block([0.; 3], [0.8, 0.4, 0.3]),
            ],
        ),
    ]
}
/// Boxes at random on tenths, two to four of them.
fn at_random(seed: u32) -> Vec<Block> {
    let mut state = seed.wrapping_mul(0x9e37_79b9) | 1;
    let mut next = |of: u32| {
        state ^= state << 13;
        state ^= state >> 17;
        state ^= state << 5;
        state >> 8 & 0xffff
    } % of;
    (0..2 + next(3) as usize)
        .map(|i| {
            let long = i % 3;
            let half = std::array::from_fn(|k| {
                f64::from(if k == long { 6 + next(7) } else { 2 + next(3) }) / 10.
            });
            let middle = std::array::from_fn(|k| {
                (f64::from(if k == long || next(10) < 4 {
                    next(7)
                } else {
                    3
                }) - 3.)
                    / 10.
            });
            Block::new(middle, half)
        })
        .collect()
}

/// The plain grid of a skin, as build() makes it before anything is hidden or joined.
pub(crate) fn plain(tris: &[Triangle]) -> Volume {
    let ext = crate::volume::bounds(tris.iter().copied());
    let h = (0..3).map(|a| ext[1][a] - ext[0][a]).fold(0., f32::max) / 40.;
    let dims = std::array::from_fn(|a| ((ext[1][a] - ext[0][a]) / h) as usize + 10);
    let mut vol = Volume::new(ext[0].map(|v| v - 4.37 * h), h, dims);
    let mut events = vec![0i16; vol.dist.len()];
    for (i, t) in tris.iter().enumerate() {
        vol.mark_crossings(t, &mut events, 1);
        vol.seed(t, i as u32 + 1);
    }
    let plane = dims[0] * dims[1];
    for i in plane..events.len() {
        events[i] += events[i - plane];
    }
    vol.extend();
    sign_distances(&mut vol.dist, &events);
    vol
}

/// The skins of all the boxes, two cells to each: every triangle with its box.
pub(crate) fn skins(blocks: &[Block], n: usize) -> Vec<(Facet, usize)> {
    let skin = |(b, block): (usize, &Block)| {
        let own = block.skin(n, 2, 2 * b as u32);
        own.into_iter().map(move |t| (t, b))
    };
    blocks.iter().enumerate().flat_map(skin).collect()
}
pub(crate) fn rows(skins: &[(Facet, usize)]) -> Vec<f32> {
    let row = |(t, _): &(Facet, usize)| {
        let points = t.points.map(|p| p.map(|v| v as f32));
        std::iter::once(t.cell as f32).chain(points.into_iter().flatten())
    };
    skins.iter().flat_map(row).collect()
}
/// The same skins as the boundary that the crate is handed.
pub(crate) fn surface(blocks: &[Block]) -> Vec<SurfaceTriangle> {
    let triangle = |(t, _): (Facet, usize)| SurfaceTriangle {
        points: t.points.map(|p| p.map(|v| v as f32)),
        cell: t.cell,
    };
    skins(blocks, 6).into_iter().map(triangle).collect()
}
/// The scenes above, and some at random.
fn all(random: impl IntoIterator<Item = u32>) -> impl Iterator<Item = (String, Vec<Block>)> {
    let named = scenes().into_iter().map(|(name, b)| (name.to_string(), b));
    let random = random.into_iter();
    named.chain(random.map(|seed| (format!("at random {seed}"), at_random(seed))))
}
/// Each scene's last box turned inside out, and then moved so that no two faces are quite level.
fn changed() -> impl Iterator<Item = (String, Vec<Block>)> {
    let last = |change: fn(Block) -> Block, words: &'static str| {
        scenes().into_iter().map(move |(name, mut blocks)| {
            let block = blocks.pop().unwrap();
            blocks.push(change(block));
            (format!("{name}, the last {words}"), blocks)
        })
    };
    last(Block::inside_out, "inside out").chain(last(
        |block| block.moved([0.004, -0.0035, 0.003]),
        "a hair off",
    ))
}
/// The ways a scene is laid: as it is, and turned by awkward angles at a hundred times and at a
/// tenth of its size.
fn layouts() -> [([D; 3], f64); 3] {
    [
        (STRAIGHT, 1.),
        (turned([0.3, 0.4, 0.19]), 100.),
        (turned([1.07, 0.52, 0.91]), 0.1),
    ]
}

/// Whether a place on the skin of one box is seen (0), buried (1) or in the air (-1), by the boxes
/// alone; none within a `hair` of where that changes. (`exact`: not turned. Two faces that touch,
/// once turned, lie apart or through each other by the rounding of their corners, and nobody can
/// say.)
fn seen(blocks: &[Block], b: usize, p: D, out: D, hair: f64, exact: bool) -> Option<i32> {
    let own = blocks[b].clay;
    // What the clay counts for on the outer side of the face, and on its inner.
    let mut sides = [0, own];
    for (_, other) in blocks.iter().enumerate().filter(|&(k, _)| k != b) {
        let at = other.within(p);
        let over: D = std::array::from_fn(|k| at[k].abs() - other.half[k]);
        if over.iter().any(|&v| v > hair) {
            continue;
        }
        let on: Vec<usize> = (0..3).filter(|&k| over[k] >= -hair).collect();
        match on[..] {
            // In its clay.
            [] => sides = sides.map(|side| side + other.clay),
            // On a face of it: level with that, or face to face.
            [k] if over[k].abs() < 1e-9 => {
                let facing = at[k].signum() * times(other.ways[k], out);
                let alike = facing * f64::from(own * other.clay) > 0.;
                if facing.abs() < 0.5 || !alike && !exact {
                    return None;
                }
                sides[usize::from(facing > 0.)] += other.clay;
            }
            _ => return None,
        }
    }
    Some(match sides.map(|side| side > 0) {
        [true, true] => 1,
        [false, false] => -1,
        _ => 0,
    })
}

// What the pass holds of each skin, at six places on every triangle, is what the boxes say: 10
// scenes that an artist's round numbers make, those again with a box inside out and with one a
// hair off, and some at random, each laid three ways. (Of 1.8 million places seen, in 110 such
// scenes, none is told for buried.) Seen failing on: the inner side of a crossing taken for one
// deeper than its outer whatever else lies there; crossed triangles not read again (seen places
// told buried); and one level for a whole patch of triangles joined along their edges.
#[test]
fn level_and_touching_faces_are_known_for_seen_or_buried() {
    let mut count = [0usize; 3];
    let mut wrong = [[0usize; 3]; 2];
    let mut first = None;
    for (name, blocks) in all(0..12).chain(changed()) {
        let own = skins(&blocks, 6);
        for (ways, size) in layouts() {
            let laid: Vec<_> = blocks.iter().map(|b| b.laid(&ways, size)).collect();
            let rows = rows(&skins(&laid, 6));
            let tris: Vec<Triangle> = rows.as_chunks::<10>().0.iter().map(Triangle::new).collect();
            let vol = plain(&tris);
            let guides = GuideTriangle::from_samples(&rows);
            let seams = crate::contact::find(&rows, None);
            let mut bins = ScanBins::new(&vol, &tris);
            let skins = Skins::new(&vol, &tris, &guides, &seams, |_| 0.24, &mut bins);
            let skin = Skin::new(&tris, &guides, &skins, vol.h);
            let hair = 0.02 * f64::from(vol.h) / size;
            let exact = ways == STRAIGHT;
            for (t, (tri, b)) in own.iter().enumerate() {
                for [u, v] in [[1, 1], [1, 4], [4, 1], [2, 2], [1, 2], [2, 1]] {
                    let [u, v] = [u, v].map(|k: i32| f64::from(k) / 6.);
                    let [p, q, r] = tri.points;
                    let place = plus(plus(p.map(|k| k * (1. - u - v)), q, u), r, v);
                    let Some(truth) = seen(&blocks, *b, place, tri.out, hair, exact) else {
                        continue;
                    };
                    let told = skin.level(t, tris[t].at([1. - u - v, u, v].map(|v| v as f32)));
                    let kind = truth.rem_euclid(3) as usize;
                    count[kind] += 1;
                    // (Turned, a skin less than a tenth of a step under a face may pass for seen
                    // with it: that makes no dent.)
                    let deep = blocks.iter().map(|other| -other.far(place));
                    let deep = deep.fold(0., f64::max) > 5. * hair;
                    if told.signum() != truth && (exact || deep || truth == 0) {
                        wrong[usize::from(!exact)][kind] += 1;
                        let word = || format!("{name}, {size}: t{t} at {place:?} {truth} {told}");
                        first.get_or_insert_with(word);
                    }
                }
            }
        }
    }
    println!("seen, buried and in the air {count:?}, told wrongly {wrong:?}, first {first:?}");
    assert!(count.iter().all(|&n| n > 10_000), "{count:?}");
    // A skin that is seen is never left out, however the scene is laid; and one that is buried
    // is known for it, but for one place in a thousand where faces are level but for a rounding.
    assert_eq!((wrong[0], wrong[1][0]), ([0; 3], 0), "{first:?}");
    let missed = wrong[1][1] + wrong[1][2];
    assert!(
        1000 * missed < count[1] + count[2],
        "{wrong:?} of {count:?}"
    );
}

// Two slabs through each other a few degrees apart: where one lies over .15 of a step under the
// other's face it is known to be buried, and where it stands as much clear of it, seen. (Of 752,000
// places buried, in 400 such pairs, 189 are told seen, nearly all less deep than that: a triangle
// with one corner to be seen may count as seen all over. Of 1.2 million seen, none is told buried.)
// Seen failing on: a triangle taken for open to the air by the word of any node before it that has
// it for its nearest (the grid knows a node's nearest only within the two steps that each triangle
// writes itself into; further off, a facet of the slab below could stand in for the one above it,
// and the face was left with dents the shape of those facets); and by the word of a node near it
// that does not stand straight before it.
#[test]
fn a_slab_close_under_the_face_of_another_is_known_to_be_buried() {
    let (mut count, mut wrong) = ([0usize; 2], [0usize; 2]);
    let mut first = None;
    for seed in 1..=16u32 {
        let by = |k: u32| f64::from(seed.wrapping_mul(0x9e37_79b9).rotate_left(5 * k) & 255) / 255.;
        let lower = Block {
            ways: turned([0.03 + 0.06 * by(0), 0.05 * by(1), by(2)]),
            ..Block::new([0.1 * by(3), 0.1, 0.05 * by(4)], [0.8, 0.5, 0.15])
        };
        let ways = turned([1.5 * by(5), 1.5 * by(6), 3. * by(7)]);
        let slabs = [Block::new([0.; 3], [0.9, 0.6, 0.15]), lower].map(|b| b.laid(&ways, 1.));
        let own = skins(&slabs, 6);
        let rows = rows(&own);
        let tris: Vec<Triangle> = rows.as_chunks::<10>().0.iter().map(Triangle::new).collect();
        let vol = plain(&tris);
        let guides = GuideTriangle::from_samples(&rows);
        let seams = crate::contact::find(&rows, None);
        let mut bins = ScanBins::new(&vol, &tris);
        let skins = Skins::new(&vol, &tris, &guides, &seams, |_| 0.24, &mut bins);
        let skin = Skin::new(&tris, &guides, &skins, vol.h);
        for (t, (tri, b)) in own.iter().enumerate() {
            for [u, v] in [[1, 1], [1, 4], [4, 1], [2, 2], [1, 2], [2, 1]] {
                let [u, v] = [u, v].map(|k: i32| f64::from(k) / 6.);
                let [p, q, r] = tri.points;
                let place = plus(plus(p.map(|k| k * (1. - u - v)), q, u), r, v);
                let deep = -slabs[1 - b].far(place) / f64::from(vol.h);
                if deep.abs() < 0.15 {
                    continue;
                }
                let told = skin.level(t, tris[t].at([1. - u - v, u, v].map(|v| v as f32)));
                let buried = usize::from(deep > 0.);
                count[buried] += 1;
                if told != buried as i32 {
                    wrong[buried] += 1;
                    first.get_or_insert_with(|| format!("{seed}: t{t}, {deep:.2} deep, {told}"));
                }
            }
        }
    }
    println!("seen and buried {count:?}, told wrongly {wrong:?}, first {first:?}");
    assert!(count.iter().all(|&n| n > 5_000), "{count:?}");
    assert_eq!(wrong, [0; 2], "{first:?}");
}

// Boxes meet squarely, so a crossing of two faces is a hollow of theirs, where the join lays its
// fillet, where the quarter outside both is air and the other three are clay: with two of clay it
// runs along a level edge, with four under the clay, with one along an edge of the form. Seen
// failing on: the two triangles alone asked, so that a sheet which ends on the crossing has its
// other half passed over (a level edge along a line of the other's grid told a hollow, twice);
// that half read on the triangle across the edge also where that turns a corner; and the inner
// side of a crossing taken for one deeper than its outer.
#[test]
fn a_crossing_is_a_hollow_where_three_quarters_about_it_are_clay() {
    let mut count = [0usize; 2];
    let mut wrong = [0usize; 2];
    let mut first = None;
    for (name, blocks) in all(0..12).chain(changed()) {
        let own = skins(&blocks, 6);
        let rows = rows(&own);
        let tris: Vec<Triangle> = rows.as_chunks::<10>().0.iter().map(Triangle::new).collect();
        let vol = plain(&tris);
        let guides = GuideTriangle::from_samples(&rows);
        let seams = crate::contact::find(&rows, None);
        let mut bins = ScanBins::new(&vol, &tris);
        let skins = Skins::new(&vol, &tris, &guides, &seams, |_| 0.24, &mut bins);
        let h = f64::from(vol.h);
        for crease in &skins.creases {
            let [a, b] = crease.tris.map(|t| tris[t as usize].n.map(f64::from));
            let at = crease.middle().map(f64::from);
            let clay = |[i, j]: [f64; 2]| {
                let p = plus(plus(at, a, 0.02 * h * i), b, 0.02 * h * j);
                let held = blocks.iter().filter(|block| block.far(p) < 0.);
                held.map(|block| block.clay).sum::<i32>() > 0
            };
            let hollow =
                !clay([1., 1.]) && [[1., -1.], [-1., 1.], [-1., -1.]].into_iter().all(clay);
            let told = crease.outside == Some(0);
            count[usize::from(hollow)] += 1;
            // (One shorter than a quarter of a step may be passed over.)
            let short = sq(sub(crease.ends[1], crease.ends[0])).sqrt() < 0.25 * vol.h;
            if told != hollow && (told || !short) {
                wrong[usize::from(hollow)] += 1;
                first.get_or_insert_with(|| format!("{name}: {:?} at {at:?}", crease.tris));
            }
        }
    }
    println!("crossings that are no hollow and that are {count:?}, told wrongly {wrong:?}, first {first:?}");
    assert!(count.iter().all(|&n| n > 1_000), "{count:?}");
    assert_eq!(wrong, [0; 2], "{first:?}");
}

// A hair's move of one box, a hundredth of a step or less (and into the others, not away from
// them), makes no hollow and takes none away: each lies where one lay before it. And boxes that
// are the right way out have no sharp lip. Seen failing on: a wall a hair high told as a wall;
// hollows shorter than a quarter of a step kept, or left out only after the gaps between them were
// closed (58 come or gone); a gap closed on the word of one of its two triangles, however long it
// is (1); and an edge of the form where two boxes lie level told as a lip.
#[test]
fn a_hairs_move_leaves_the_hollows_where_they_are() {
    let hollows = |blocks: &[Block]| {
        let rows = rows(&skins(blocks, 6));
        let tris: Vec<Triangle> = rows.as_chunks::<10>().0.iter().map(Triangle::new).collect();
        let vol = plain(&tris);
        let guides = GuideTriangle::from_samples(&rows);
        let seams = crate::contact::find(&rows, None);
        let mut bins = ScanBins::new(&vol, &tris);
        let skins = Skins::new(&vol, &tris, &guides, &seams, |_| 0.24, &mut bins);
        assert!(skins.creases.iter().all(|c| c.outside != Some(-1)));
        let hollow = skins.creases.into_iter().filter(|c| c.outside == Some(0));
        (hollow.map(|c| c.ends).collect::<Vec<_>>(), vol.h)
    };
    let (mut count, mut strays) = (0, Vec::new());
    for (name, blocks) in all(0..20) {
        let mut moved = blocks.clone();
        let last = moved.pop().unwrap();
        moved.push(last.moved([-1e-4, 0.7e-4, -0.4e-4]));
        let ((still, h), (moved, _)) = (hollows(&blocks), hollows(&moved));
        count += still.len();
        for (here, there) in [(&still, &moved), (&moved, &still)] {
            for &ends in here {
                let middle = std::array::from_fn(|k| 0.5 * (ends[0][k] + ends[1][k]));
                let far = there.iter().map(|&other| from_segment(middle, other).0);
                let far = far.fold(f32::MAX, f32::min) / h;
                if far > 0.1 {
                    strays.push(format!("{name}: {middle:.3?}, {far:.2} steps from any"));
                }
            }
        }
    }
    println!(
        "{count} hollow crossings, {} come or gone, {:?}",
        strays.len(),
        strays.first()
    );
    assert!(count > 5_000 && strays.is_empty(), "{strays:?}");
}

// A round bar lies half in a slab, two of its edge lines in the plane of the slab's top: every
// crossing about it is a hollow, whichever of its facets it is told of. Seen failing where the
// other half of a sheet is read straight on in the plane of the one.
#[test]
fn a_round_part_whose_line_lies_in_a_face_has_a_hollow_all_round() {
    let mut rows = rows(&skins(&[Block::new([0., 0., -0.5], [1., 0.9, 0.5])], 6));
    let ring = |k: usize| (std::f32::consts::TAU * k as f32 / 12.).sin_cos();
    let at = |x: f32, k: usize| match k % 12 {
        0 => [x, 0.4, 0.],
        6 => [x, -0.4, 0.],
        k => [x, 0.4 * ring(k).1, 0.4 * ring(k).0],
    };
    let mut lay = |points: [V; 3]| {
        rows.push(2.);
        rows.extend(points.into_iter().flatten());
    };
    for k in 0..12 {
        for x in [-0.6, -0.2, 0.2] {
            lay([at(x, k), at(x + 0.4, k + 1), at(x + 0.4, k)]);
            lay([at(x, k), at(x, k + 1), at(x + 0.4, k + 1)]);
        }
        lay([[0.6, 0., 0.], at(0.6, k), at(0.6, k + 1)]);
        lay([[-0.6, 0., 0.], at(-0.6, k + 1), at(-0.6, k)]);
    }
    let tris: Vec<Triangle> = rows.as_chunks::<10>().0.iter().map(Triangle::new).collect();
    let vol = plain(&tris);
    let guides = GuideTriangle::from_samples(&rows);
    let seams = crate::contact::find(&rows, None);
    let mut bins = ScanBins::new(&vol, &tris);
    let skins = Skins::new(&vol, &tris, &guides, &seams, |_| 0.24, &mut bins);
    let told = skins
        .creases
        .iter()
        .filter(|c| c.outside == Some(0))
        .count();
    assert!(
        told > 40 && told == skins.creases.len(),
        "{told} of {}",
        skins.creases.len()
    );
}

// Every node of the cells that the surface passes through (the display and the mesher read them
// all) against the boxes: no depth less than the deepest of the boxes that hold it gives it, as a
// skin buried close under a face would leave it; and none that reaches past the air beside it, as
// a face taken for buried would leave it. At a Junction blend of nothing, a very small one and a
// plain one (which only adds clay). Seen failing on: nothing healed at a blend of nothing; or for
// a part wholly inside another; or only beside air along the grid's lines; crossings cut into
// pieces only by what crosses both their triangles; crossed triangles not read again; and the
// rounding between two faces that touch taken for a slit.
#[test]
fn the_grid_beside_the_surface_knows_no_buried_skin_and_lifts_no_face() {
    let (mut count, mut shallow, mut deep) = (0usize, (0f64, String::new()), (0f64, String::new()));
    let (mut dents, mut lifts) = (0, 0);
    for (k, (name, blocks)) in all([1, 4, 5, 14]).enumerate() {
        for (turn, ways) in [STRAIGHT, turned([0.3, 0.4, 0.19])].into_iter().enumerate() {
            let laid: Vec<_> = blocks.iter().map(|b| b.laid(&ways, 1.)).collect();
            let tris = surface(&laid);
            for blend in [[0., 0.24, 0.01][(k + turn) % 3]] {
                let surface = CageSurface::from_boundary_auto(&tris, blend).unwrap();
                let grid = surface.grid();
                let (h, [nx, ny, nz]) = (f64::from(grid.spacing), grid.dimensions);
                // How far each node lies from the clay (less than nothing: how deep in it at
                // least), in steps.
                let far: Vec<f64> = (0..nx * ny * nz)
                    .map(|i| {
                        let at = [i % nx, i / nx % ny, i / (nx * ny)];
                        let p =
                            std::array::from_fn(|k| f64::from(grid.origin[k]) + h * at[k] as f64);
                        laid.iter().map(|b| b.far(p)).fold(f64::MAX, f64::min) / h
                    })
                    .collect();
                for i in 0..nx * ny * nz {
                    let [x, y, z] = [i % nx, i / nx % ny, i / (nx * ny)];
                    let edge = [x, y, z].contains(&0) || x + 1 == nx || y + 1 == ny || z + 1 == nz;
                    if edge || far[i] > -0.05 {
                        continue;
                    }
                    let mut air = f64::MAX;
                    for k in 0..27 {
                        let [a, b, c] = [k % 3, k / 3 % 3, k / 9];
                        let j = i + a + nx * b + nx * ny * c - 1 - nx - nx * ny;
                        if far[j] > 0. {
                            let off = [a, b, c].map(|v| v as f64 - 1.);
                            air = air.min(times(off, off).sqrt() - far[j]);
                        }
                    }
                    if air == f64::MAX {
                        continue;
                    }
                    count += 1;
                    let depth = -f64::from(grid.distances[i]) / h;
                    let word = || format!("{name}, {turn}, blend {blend}, node {x} {y} {z}");
                    dents += usize::from(-far[i] - depth > 0.5);
                    if -far[i] - depth > shallow.0 {
                        shallow = (-far[i] - depth, word());
                    }
                    if blend < 0.1 {
                        lifts += usize::from(depth - air > 0.5);
                        if depth - air > deep.0 {
                            deep = (depth - air, word());
                        }
                    }
                }
            }
        }
    }
    println!(
        "{count} nodes; too shallow at most {shallow:?} ({dents}), too deep {deep:?} ({lifts})"
    );
    assert!(count > 100_000);
    assert_eq!((dents, lifts), (0, 0), "{shallow:?} {deep:?}");
}

// Where all the points round one end of a cage are drawn into one, the facets of that end have no
// area. Such a facet has no plane: measured from it, every place lies on it, and once a search met
// it nothing seemed nearer. A post through a slab narrows to a point, far from the hollow between
// the two or close by, at its end or half way. Seen failing with such facets let into the hollow's
// sheets (up to 1.4 steps too deep), into the grid's seeds (0.7 about a point at the end, 3 to 4.6
// about one half way), into the surface that is seen (15 to 21, with the point half way), and into
// the crisp edges that run to the point (0.11 to 0.25 in eight of the twelve at an end). (With the
// point close under the hollow itself the clay there can read up to 1.8 steps too deep all the
// same, and the surface move by two as the points come together: a limit, less than it was.)
#[test]
fn a_part_drawn_to_a_point_leaves_no_clay_deeper_than_it_is() {
    let mut worst = Vec::new();
    for seed in 0..16 {
        let turn = 0.3 + 0.37 * f64::from(seed);
        let long = [0.9, 0.6][seed as usize % 2];
        let slab = Block::new([0.; 3], [0.9, 0.7, 0.25]);
        let post = Block::new([0.1, 0.05, 0.], [long, 0.35, 0.3]);
        let post = post.laid(&turned([0.2 * turn, 1.2 + 0.11 * turn, turn]), 1.);
        // The post narrows evenly to one point along its first way: at the end, or half way.
        let knot = if seed < 12 { 1. } else { 0. };
        let drawn = |p: D| {
            let along = post.within(p)[0] / post.half[0];
            let axis = plus(post.middle, post.ways[0], along * post.half[0]);
            let left = (along - knot).abs() / (1. + knot);
            if left < 1e-6 {
                axis
            } else {
                plus(axis, plus(p, axis, -1.), left)
            }
        };
        let mut skins = skins(&[slab, post], 6);
        for (facet, _) in skins.iter_mut().filter(|(_, b)| *b == 1) {
            facet.points = facet.points.map(drawn);
        }
        // (As the page hands them over: CageSurface refuses a triangle with no area.)
        let mut data = rows(&skins);
        let guides = GuideTriangle::from_samples(&data);
        let seams = crate::contact::find(&data, None);
        for &(a, b) in seams.keys() {
            data.extend([a as f32, b as f32]);
        }
        let pass = crate::FieldPass::Settled;
        let (vol, ..) =
            super::super::build(&data, skins.len(), 0.2, pass, Some(&seams), &guides, &[]);
        let [nx, ny, _] = vol.dims;
        // How much deeper a node reads than the nearest air within three steps of it lies far.
        let over = |i: usize| {
            let mut air = f32::MAX;
            for k in 0..343 {
                let [a, b, c] = [k % 7, k / 7 % 7, k / 49];
                if vol.dist[i + a + nx * (b + ny * c) - 3 * (1 + nx * (1 + ny))] >= 0. {
                    air = air.min(sq([a, b, c].map(|v| v as f32 - 3.)).sqrt());
                }
            }
            -vol.dist[i] / vol.h - air
        };
        let clay = (0..vol.dist.len()).filter(|&i| vol.dist[i] < -vol.h);
        worst.push(clay.map(over).fold(0., f32::max));
    }
    println!("the deepest clay deeper than the air near it, in steps: {worst:.2?}");
    assert!(worst.iter().all(|&d| d < 0.1), "{worst:?}");
}

// Under a face that lies in the clay the winding can be one at one place and two at the next, where
// a third part runs beneath it: it is buried all the same. It counts as seen only where a reading
// says so, or where they contradict each other. Seen failing on readings held to one number (the
// first of these reads as seen), on the first reading alone, and on the last.
#[test]
fn a_face_is_buried_however_deep_its_readings_are() {
    assert_eq!(agreed([1, 2, 2]), 1);
    assert_eq!(agreed([2, 1]), 2);
    assert_eq!(agreed([-1, -2, -1]), -1);
    assert_eq!(agreed([1, 0, 2]), 0);
    assert_eq!(agreed([1, 2, 0]), 0);
    assert_eq!(agreed([0, 1, 1]), 0);
    assert_eq!(agreed([1, -1]), 0);
    assert_eq!(agreed([]), 0);
}

// Where one crossing ends the next begins, but each works that place out for itself: at times a
// rounding apart, and the two may then fall into neighbouring boxes of the table they are looked up
// in. Every two are found, and no others. Seen failing on a look into a place's own box alone (one
// in four is missed). And each of very many in one place is told of 64 of them, no fewer and no
// more: on stars and folds the surface moved by half a step with each told of one, and nowhere with
// each told of all.
#[test]
fn places_next_to_each_other_are_found_wherever_they_fall() {
    let (count, near) = (1000, 1e-3);
    let at = |k: usize| -> V {
        let turn = std::f32::consts::TAU * k as f32 / count as f32;
        [1.3 * turn.cos(), 0.9 * turn.sin(), 0.7 * (2. * turn).sin()]
    };
    let aside = |k: usize| [0, 1, 2].map(|a| [0.55, -0.55][k >> a & 1] * near);
    let first = (0..count).map(at);
    let second = (0..count).map(|k| add(at(k), aside(k), 1.));
    let places: Vec<V> = first.chain(second).collect();
    let mut found = together(&places, near);
    found.sort_unstable();
    let count = count as u32;
    let missed = (0..count).filter(|&k| !found.contains(&(k, k + count)));
    println!("{} of {count} missed", missed.count());
    assert!(found.iter().copied().eq((0..count).map(|k| (k, k + count))));
    let crowd = |count: usize| together(&vec![[0.3, 0.2, 0.1]; count], near).len();
    assert_eq!([crowd(2), crowd(65), crowd(100)], [1, 2080, 4320]);
}
