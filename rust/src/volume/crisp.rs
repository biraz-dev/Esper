//! Crisp edges for a converted mesh's display texture (the Inspector's
//! Crisp edges, off unless ticked; display only).
//!
//! A grid's values are right at its nodes, but the display joins them with
//! straight lines across each cell, and a straight line cannot follow the
//! fold a sharp edge makes in the distance: each cell cuts the edge off at
//! its own depth (a third of a cell on a right angle), and the depth
//! changing from cell to cell is what looks stepped.
//!
//! Here the texture holds two values a texel. Beside a crease of the source
//! (an edge whose faces turn more than a given angle from one another, as
//! Smooth judges a hard edge), a node keeps the distances to the two faces
//! apart: the first channel the one face's own distance, the second the
//! other's, stored one band higher beside a convex crease and one band
//! lower beside a concave one. Each face's own distance is flat (or as
//! gently curved as the face), so straight lines follow it exactly, and the
//! shader joins the two after its one filtered read:
//!
//!   min(max(R, G - 1), G + 1)
//!
//! which is the larger of the two beside a convex crease, the smaller beside
//! a concave one, and plain R wherever the second channel is within one of
//! the first: everywhere else it holds R itself, and beside a crease's
//! nodes R one band up or down, rounded towards R so that the line gives R
//! back to the bit.
//!
//! Of a crease's two faces the smaller goes in the first channel. A narrow
//! face between two creases (a rim's top, a chamfer) is then the first
//! channel of both, their nodes can stand side by side, and both its edges
//! stay crisp however near they are (measured down to three cells apart).
//!
//! What stays as it was: corners where three faces meet (nodes of two
//! creases side by side go back to plain unless they share their first
//! face and their kind), creases that end part-way across a face (the face
//! is one patch: it has no distance of its own on either side), faces
//! narrower than a cell and a half, and whatever lies deeper than two
//! texels short of the band. Where a convex crease and a concave one lie
//! within a few cells of one another (a wall's outer edge and its inner
//! corner, where the wall is under about six cells thick), the one whose
//! nodes lie nearer the surface keeps them and the other is partly crisp.
//!
//! A node is a crease's only where its two faces alone give the value the
//! grid stores there (or, beside the edge itself, its mitre), so that a
//! form of small folds is drawn no farther from itself than the plain
//! texture draws it (measured in scripts/crisp-edges.test.mjs).

use super::*;
use crate::fasthash::{FastMap, Ids};

/// A node is a crease's where the sheet on which its two faces' distances
/// are equal passes within this many texels: every corner of a cell the
/// sheet crosses (a cell's diagonal is 1.73).
const SHEET_TEXELS: f64 = 1.8;
/// A crease is kept only where both its faces run on this far from it, in
/// texels, to within `RUN_SLACK`: a facet smaller than the grid's cells
/// would have its plane drawn far past its end.
const RUN_TEXELS: f64 = 1.5;
const RUN_SLACK: f64 = 0.25;
/// How far a stored value may be from what the two faces give, in texels,
/// for the node to be theirs alone (the grid's values are within a
/// thousandth of a cell of the exact distance).
const AGREE_TEXELS: f64 = 0.02;
/// Nodes farther from a crease than this many texels stay plain, however
/// wide the band.
const REACH_TEXELS: f64 = 12.;
/// Creases are read a stretch of this many texels at a time.
const PIECE_TEXELS: f64 = 4.;

/// A sharp edge between two patches of the source, both of which run on.
struct Crease {
    a: Vec3,
    b: Vec3,
    /// The patches it parts: the smaller in area first (the lower number
    /// of two alike), whose distance the first channel holds.
    first: u32,
    second: u32,
    /// 1 where the solid is convex along it, -1 where concave.
    kind: i8,
}

/// A node that is a crease's: its two faces' own distances there, what its
/// neighbours must share with it (its crease's first patch, and in the
/// lowest bit whether the crease is convex), and how far it lies from the
/// surface.
struct Kept {
    first: f32,
    second: f32,
    which: u64,
    depth: f32,
}

/// The source as the creases see it: each triangle's patch (triangles
/// joined across edges that are not sharp), and which of its sides (bits 0
/// to 2: ab, bc, ca) and corners (bits 3 to 5) lie on a sharp edge.
struct Patches {
    patch: Vec<u32>,
    border: Vec<u8>,
    creases: Vec<Crease>,
}

fn unit(v: Vec3) -> Vec3 {
    let length = dot(v, v).sqrt();
    if length > 0. && length.is_finite() {
        v * (1. / length)
    } else {
        Vec3::default()
    }
}

fn normal(t: &Triangle) -> Vec3 {
    unit(cross(t.b - t.a, t.c - t.a))
}

fn corner(t: &Triangle, index: usize) -> Vec3 {
    [t.a, t.b, t.c][index]
}

fn key(p: Vec3) -> [u32; 6] {
    let mut words = [0u32; 6];
    for (axis, value) in [p.x, p.y, p.z].into_iter().enumerate() {
        let bits = value.to_bits();
        words[axis * 2] = bits as u32;
        words[axis * 2 + 1] = (bits >> 32) as u32;
    }
    words
}

fn root(parents: &mut [u32], mut at: u32) -> u32 {
    while parents[at as usize] != at {
        parents[at as usize] = parents[parents[at as usize] as usize];
        at = parents[at as usize];
    }
    at
}

fn segment_distance(p: Vec3, a: Vec3, b: Vec3) -> f64 {
    let span = b - a;
    let length = dot(span, span);
    let t = if length > 0. {
        (dot(p - a, span) / length).clamp(0., 1.)
    } else {
        0.
    };
    let away = p - (a + span * t);
    dot(away, away).sqrt()
}

impl Patches {
    /// The patches and creases of `bvh`'s triangles: edges whose faces turn
    /// more than `degrees` from one another are sharp. `spacing`: the
    /// texture's, by which a crease's faces must run on.
    fn new(bvh: &Bvh, degrees: f64, spacing: f64) -> Patches {
        let triangles = &bvh.triangles;
        let count = triangles.len();
        let limit = degrees.to_radians().cos();
        let mut vertices = Ids::<6>::new(count * 3, count / 2 + 16);
        let mut ids = Vec::with_capacity(count * 3);
        for t in triangles {
            for index in 0..3 {
                ids.push(vertices.id(key(corner(t, index))).0);
            }
        }
        let vertex_count = ids.iter().map(|&id| id as usize + 1).max().unwrap_or(0);
        drop(vertices);
        let normals: Vec<Vec3> = triangles.iter().map(normal).collect();
        let mut edges = Ids::<2>::new(count * 3, count * 3 / 2 + 16);
        // The first face met along each edge: its triangle and side.
        let mut first: Vec<(u32, u8)> = Vec::with_capacity(count * 3 / 2 + 16);
        let mut parents: Vec<u32> = (0..count as u32).collect();
        let mut border = vec![0u8; count];
        let mut on_crease = vec![false; vertex_count];
        // Sharp edges: the two triangles and the side of each.
        let mut sharp: Vec<(u32, u8, u32, u8)> = Vec::new();
        for t in 0..count {
            for side in 0..3 {
                let (a, b) = (ids[t * 3 + side], ids[t * 3 + (side + 1) % 3]);
                let (edge, new) = edges.id([a.min(b), a.max(b)]);
                if new {
                    first.push((t as u32, side as u8));
                    continue;
                }
                let (other, other_side) = first[edge as usize];
                if other == u32::MAX {
                    continue;
                }
                // (A third face along an edge is no mesh the converter takes: left alone.)
                first[edge as usize].0 = u32::MAX;
                if dot(normals[t], normals[other as usize]) >= limit {
                    let (one, two) = (root(&mut parents, other), root(&mut parents, t as u32));
                    parents[two as usize] = one;
                } else {
                    border[t] |= 1 << side;
                    border[other as usize] |= 1 << other_side;
                    on_crease[a as usize] = true;
                    on_crease[b as usize] = true;
                    sharp.push((other, other_side, t as u32, side as u8));
                }
            }
        }
        drop((edges, first));
        for t in 0..count {
            for index in 0..3 {
                if on_crease[ids[t * 3 + index] as usize] {
                    border[t] |= 8 << index;
                }
            }
        }
        let patch: Vec<u32> = (0..count as u32).map(|t| root(&mut parents, t)).collect();
        // Each patch's area (twice it), kept at its own number.
        let mut area = vec![0f64; count];
        for (t, triangle) in triangles.iter().enumerate() {
            let twice = cross(triangle.b - triangle.a, triangle.c - triangle.a);
            area[patch[t] as usize] += dot(twice, twice).sqrt();
        }
        // Whether the face of triangle `t` runs on from the middle of its side `side`.
        let runs = |t: u32, side: u8| {
            let triangle = &triangles[t as usize];
            let (a, b) = (
                corner(triangle, side as usize),
                corner(triangle, (side as usize + 1) % 3),
            );
            let along = unit(b - a);
            let across = corner(triangle, (side as usize + 2) % 3) - a;
            let into = unit(across - along * dot(across, along));
            let probe = (a + b) * 0.5 + into * (RUN_TEXELS * spacing);
            bvh.distance(probe, 2. * RUN_SLACK * spacing) <= RUN_SLACK * spacing
        };
        let mut creases = Vec::new();
        for (mut one, mut one_side, mut two, mut two_side) in sharp {
            if patch[one as usize] == patch[two as usize] {
                continue;
            }
            let (ours, theirs) = (patch[one as usize], patch[two as usize]);
            if (area[ours as usize], ours) > (area[theirs as usize], theirs) {
                (one, one_side, two, two_side) = (two, two_side, one, one_side);
            }
            if !runs(one, one_side) || !runs(two, two_side) {
                continue;
            }
            let (low, high) = (&triangles[one as usize], &triangles[two as usize]);
            let a = corner(low, one_side as usize);
            let b = corner(low, (one_side as usize + 1) % 3);
            let opposite = corner(high, (two_side as usize + 2) % 3);
            let convex = dot(normals[one as usize], opposite - a) < 0.;
            creases.push(Crease {
                a,
                b,
                first: patch[one as usize],
                second: patch[two as usize],
                kind: if convex { 1 } else { -1 },
            });
        }
        Patches {
            patch,
            border,
            creases,
        }
    }

    /// The triangle of `patch` nearest `p` within the squared distance
    /// `best`, as `Bvh::nearest_index` finds the nearest of all.
    fn nearest(&self, bvh: &Bvh, id: u32, p: Vec3, patch: u32, best: &mut f64, index: &mut u32) {
        let node = &bvh.nodes[id as usize];
        if node.count > 0 {
            let begin = node.begin as usize;
            for at in begin..begin + node.count as usize {
                if self.patch[at] != patch {
                    continue;
                }
                let d = triangle_distance_squared(p, &bvh.triangles[at]);
                if d < *best {
                    *best = d;
                    *index = at as u32;
                }
            }
            return;
        }
        let l = bvh.nodes[node.left as usize].bounds.distance_squared(p);
        let r = bvh.nodes[node.right as usize].bounds.distance_squared(p);
        let (near, near_bound, far, far_bound) = if l < r {
            (node.left, l, node.right, r)
        } else {
            (node.right, r, node.left, l)
        };
        if near_bound < *best {
            self.nearest(bvh, near, p, patch, best, index);
        }
        if far_bound < *best {
            self.nearest(bvh, far, p, patch, best, index);
        }
    }

    /// A patch's own distance at `p`, no farther than `within`: signed by
    /// its nearest triangle's side, and past the patch's border (where its
    /// nearest point lies on a sharp edge) carried on in that triangle's
    /// plane. With it that triangle's normal, the distance to the patch
    /// itself, and whether the border was passed.
    fn own(&self, bvh: &Bvh, p: Vec3, patch: u32, within: f64) -> Option<(f64, Vec3, f64, bool)> {
        let (mut best, mut index) = (within * within, u32::MAX);
        self.nearest(bvh, 0, p, patch, &mut best, &mut index);
        if index == u32::MAX {
            return None;
        }
        let triangle = &bvh.triangles[index as usize];
        let weights = closest_barycentric(p, triangle);
        let nearest = triangle.a * weights[0] + triangle.b * weights[1] + triangle.c * weights[2];
        let zero = weights.map(|weight| weight == 0.);
        let bits = self.border[index as usize];
        let passed = match zero {
            // On a corner.
            [false, true, true] => bits & 8 != 0,
            [true, false, true] => bits & 16 != 0,
            [true, true, false] => bits & 32 != 0,
            // On a side: ab, bc, ca.
            [false, false, true] => bits & 1 != 0,
            [true, false, false] => bits & 2 != 0,
            [false, true, false] => bits & 4 != 0,
            _ => false,
        };
        let n = normal(triangle);
        let plane = dot(p - nearest, n);
        let distance = best.sqrt();
        let signed = if passed {
            plane
        } else if plane < 0. {
            -distance
        } else {
            distance
        };
        Some((signed, n, distance, passed))
    }
}

/// A half float's value.
fn half_value(bits: u16) -> f64 {
    let (exponent, fraction) = (((bits >> 10) & 0x1f) as i32, (bits & 0x3ff) as f64);
    let magnitude = match exponent {
        0 => fraction * 2f64.powi(-24),
        31 => f64::INFINITY,
        _ => (1024. + fraction) * 2f64.powi(exponent - 25),
    };
    if bits & 0x8000 != 0 {
        -magnitude
    } else {
        magnitude
    }
}

/// The half float nearest `value` that is no farther from nought than it.
fn half_towards_zero(value: f64) -> u16 {
    let bits = half_bits(value as f32);
    if half_value(bits).abs() > value.abs() && bits & 0x7fff != 0 {
        bits - 1
    } else {
        bits
    }
}

impl Grid<'_> {
    /// `texture`, with a second value a texel that keeps the faces either
    /// side of the source's creases apart (see this file's head): the same
    /// eight floats, then two half floats a texel. `bvh`: the source's
    /// triangles; `degrees`: faces that turn more than this from one
    /// another make a crease. Where no node is a crease's, the texture as
    /// `texture` makes it, one half float a texel: by its length the two
    /// are told apart.
    pub(crate) fn crisp_texture(
        &self,
        max_texels: usize,
        max_count: i32,
        bvh: &Bvh,
        degrees: f64,
    ) -> Vec<u8> {
        let plain = self.texture(max_texels, max_count);
        let header: Vec<f32> = plain[..32]
            .as_chunks::<4>()
            .0
            .iter()
            .map(|&bytes| f32::from_le_bytes(bytes))
            .collect();
        let counts = [header[4] as i32, header[5] as i32, header[6] as i32];
        // (The texture's own spacing, not its header's float of it.)
        let stride = (header[3] as f64 / self.voxel).round().max(1.) as i32;
        let spacing = self.voxel * stride as f64;
        let band = self.band as f64;
        let origin = [0, 1, 2].map(|axis| self.origin[axis] - spacing);
        let patches = Patches::new(bvh, degrees, spacing);
        if patches.creases.is_empty() {
            return plain;
        }
        let place = |x: i32, y: i32, z: i32| Vec3 {
            x: origin[0] + x as f64 * spacing,
            y: origin[1] + y as f64 * spacing,
            z: origin[2] + z as f64 * spacing,
        };
        let texel = |x: i32, y: i32, z: i32| ((z * counts[1] + y) * counts[0] + x) as u32;
        let stored = |x: i32, y: i32, z: i32| {
            self.value((x - 1) * stride, (y - 1) * stride, (z - 1) * stride) as f64
        };
        // No deeper than two texels short of the band: beyond, the far
        // texture answers with the true distance, and the two must meet.
        let deepest = band - (2. * spacing).min(band * 0.5);
        let reach = (1.5 * band + 2. * spacing).min(REACH_TEXELS * spacing);
        // Each node near a crease, with its nearest: how far, and which.
        let mut nearest: FastMap<u32, (f32, u32)> = FastMap::default();
        for (index, crease) in patches.creases.iter().enumerate() {
            let span = crease.b - crease.a;
            let pieces = (dot(span, span).sqrt() / (PIECE_TEXELS * spacing))
                .ceil()
                .max(1.) as usize;
            for piece in 0..pieces {
                let from = crease.a + span * (piece as f64 / pieces as f64);
                let to = crease.a + span * ((piece + 1) as f64 / pieces as f64);
                let mut low = [0i32; 3];
                let mut high = [0i32; 3];
                for axis in 0..3 {
                    let (least, most) = (
                        min(from.at(axis), to.at(axis)) - reach,
                        max(from.at(axis), to.at(axis)) + reach,
                    );
                    low[axis] = (((least - origin[axis]) / spacing).floor().max(0.)) as i32;
                    high[axis] = (((most - origin[axis]) / spacing).ceil())
                        .min((counts[axis] - 1) as f64) as i32;
                }
                for z in low[2]..=high[2] {
                    for y in low[1]..=high[1] {
                        for x in low[0]..=high[0] {
                            let distance = segment_distance(place(x, y, z), from, to);
                            if distance > reach || stored(x, y, z).abs() > deepest {
                                continue;
                            }
                            let entry = nearest
                                .entry(texel(x, y, z))
                                .or_insert((f32::INFINITY, index as u32));
                            if (distance as f32) < entry.0 {
                                *entry = (distance as f32, index as u32);
                            }
                        }
                    }
                }
            }
        }
        // The nodes that are a crease's: its two faces' distances, and
        // what its neighbours must share (its first patch and its kind).
        let agree = AGREE_TEXELS * spacing;
        let mut found: FastMap<u32, Kept> = FastMap::default();
        for (&at, &(distance, index)) in &nearest {
            let crease = &patches.creases[index as usize];
            let (x, y, z) = (
                (at % counts[0] as u32) as i32,
                (at / counts[0] as u32 % counts[1] as u32) as i32,
                (at / (counts[0] * counts[1]) as u32) as i32,
            );
            let p = place(x, y, z);
            // (The crease lies in both patches: neither is farther than it.)
            let within = distance as f64 * (1. + 1e-6) + agree;
            let (Some((da, na, to_a, passed_a)), Some((db, nb, to_b, passed_b))) = (
                patches.own(bvh, p, crease.first, within),
                patches.own(bvh, p, crease.second, within),
            ) else {
                continue;
            };
            let turn = na - nb;
            let slope = dot(turn, turn).sqrt();
            if slope < 0.3 || (da - db).abs() > SHEET_TEXELS * spacing * slope {
                continue;
            }
            // Theirs alone: nothing else of the source is nearer (another
            // face, a corner's third; a crease buried in the solid).
            let value = stored(x, y, z);
            if (min(to_a, to_b) - value.abs()).abs() > agree {
                continue;
            }
            // And the two joined are the stored value, or beside the edge
            // itself its mitre: no farther from nought, on the same side.
            let joined = if crease.kind > 0 {
                max(da, db)
            } else {
                min(da, db)
            };
            let mitred = passed_a
                && passed_b
                && (to_a - to_b).abs() <= agree
                && (joined * value > 0. || value.abs() <= agree)
                && joined.abs() <= value.abs() + agree;
            if (joined - value).abs() > agree && !mitred {
                continue;
            }
            let which = (crease.first as u64) << 1 | (crease.kind > 0) as u64;
            found.insert(
                at,
                Kept {
                    first: da as f32,
                    second: db as f32,
                    which,
                    depth: value.abs() as f32,
                },
            );
        }
        drop(nearest);
        let around = |at: u32, each: &mut dyn FnMut(u32)| {
            let (x, y, z) = (
                (at % counts[0] as u32) as i32,
                (at / counts[0] as u32 % counts[1] as u32) as i32,
                (at / (counts[0] * counts[1]) as u32) as i32,
            );
            for dz in -1..=1 {
                for dy in -1..=1 {
                    for dx in -1..=1 {
                        let (i, j, k) = (x + dx, y + dy, z + dz);
                        if (dx, dy, dz) != (0, 0, 0)
                            && i >= 0
                            && j >= 0
                            && k >= 0
                            && i < counts[0]
                            && j < counts[1]
                            && k < counts[2]
                        {
                            each(texel(i, j, k));
                        }
                    }
                }
            }
        };
        // Where the nodes of two creases meet that do not share their first
        // patch and kind (a corner), both go back to plain: one cell cannot
        // blend one face's distances with another's.
        //
        // And a plain node beside a crease's carries that crease's kind
        // (below), which it cannot do for a convex crease and a concave one
        // at once (a ridge and a valley a cell or two apart; a wall's
        // outer edge and its inner corner). It carries the kind of the
        // crease node beside it that lies nearest the surface, and the
        // other kind's nodes beside it go back to plain: left as they were,
        // their cells blended the two and drew a sheet up to a cell from
        // the form. Until nothing more goes: a node gone back is itself a
        // plain node beside those that stay.
        loop {
            // For each plain node beside a crease's: how near the surface the
            // nearest such node of each kind lies (convex, concave).
            let mut nearest: FastMap<u32, [f32; 2]> = FastMap::default();
            for (&at, kept) in &found {
                let kind = (kept.which & 1 == 0) as usize;
                around(at, &mut |other| {
                    if !found.contains_key(&other) {
                        let depths = nearest.entry(other).or_insert([f32::INFINITY; 2]);
                        depths[kind] = depths[kind].min(kept.depth);
                    }
                });
            }
            let mut back = Vec::new();
            for (&at, kept) in &found {
                let (kind, mut goes) = ((kept.which & 1 == 0) as usize, false);
                around(at, &mut |other| {
                    goes |= match found.get(&other) {
                        Some(theirs) => theirs.which != kept.which,
                        // (Alike, the convex stays.)
                        None => nearest.get(&other).is_some_and(|depths| {
                            depths[1 - kind] < depths[kind]
                                || depths[1 - kind] == depths[kind] && kind == 1
                        }),
                    };
                });
                if goes {
                    back.push(at);
                }
            }
            if back.is_empty() {
                break;
            }
            for at in back {
                found.remove(&at);
            }
        }
        if found.is_empty() {
            return plain;
        }
        // Every texel twice: the second channel holds the first itself.
        let texels = (plain.len() - 32) / 2;
        let mut output = Vec::with_capacity(32 + texels * 4);
        output.extend_from_slice(&plain[..32]);
        for at in 0..texels {
            let value = &plain[32 + at * 2..34 + at * 2];
            output.extend_from_slice(value);
            output.extend_from_slice(value);
        }
        drop(plain);
        let put = |output: &mut [u8], at: u32, channel: usize, bits: u16| {
            let offset = 32 + at as usize * 4 + channel * 2;
            output[offset..offset + 2].copy_from_slice(&bits.to_le_bytes());
        };
        // Plain nodes beside a crease's carry its kind: the first channel a
        // band up or down, towards the first, which the join then gives back.
        let mut beside: FastMap<u32, i8> = FastMap::default();
        for (&at, kept) in &found {
            let kind = if kept.which & 1 == 1 { 1i8 } else { -1 };
            around(at, &mut |other| {
                if !found.contains_key(&other) {
                    beside.entry(other).or_insert(kind);
                }
            });
        }
        for (&at, &kind) in &beside {
            let offset = 32 + at as usize * 4;
            let first = half_value(u16::from_le_bytes([output[offset], output[offset + 1]]));
            // (Above nought a half float nearer nought is lower; below, higher.)
            put(&mut output, at, 1, half_towards_zero(first + kind as f64));
        }
        for (&at, kept) in &found {
            let (da, db) = (kept.first, kept.second);
            let kind = if kept.which & 1 == 1 { 1. } else { -1. };
            put(
                &mut output,
                at,
                0,
                half_bits((da as f64 / band).clamp(-1., 1.) as f32),
            );
            put(
                &mut output,
                at,
                1,
                half_bits(((db as f64 / band).clamp(-1., 1.) + kind) as f32),
            );
        }
        output
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A box of half sizes `half`, turned about z then x (radians), its faces outward.
    fn turned_box(half: [f64; 3], about_z: f64, about_x: f64) -> Vec<f32> {
        let turn = |p: [f64; 3]| {
            let (x, y) = (
                p[0] * about_z.cos() - p[1] * about_z.sin(),
                p[0] * about_z.sin() + p[1] * about_z.cos(),
            );
            let (y, z) = (
                y * about_x.cos() - p[2] * about_x.sin(),
                y * about_x.sin() + p[2] * about_x.cos(),
            );
            [x as f32, y as f32, z as f32]
        };
        let corner = |index: usize| {
            turn([0, 1, 2].map(|axis| {
                if index >> axis & 1 == 1 {
                    half[axis]
                } else {
                    -half[axis]
                }
            }))
        };
        // Each face's corners, counter-clockwise from outside.
        let faces = [
            [0, 4, 6, 2],
            [1, 3, 7, 5],
            [0, 1, 5, 4],
            [2, 6, 7, 3],
            [0, 2, 3, 1],
            [4, 5, 7, 6],
        ];
        let mut xyz = Vec::new();
        for face in faces {
            for triangle in [[0, 1, 2], [0, 2, 3]] {
                for index in triangle {
                    xyz.extend(corner(face[index]));
                }
            }
        }
        xyz
    }

    fn halves(bytes: &[u8]) -> Vec<f64> {
        bytes[32..]
            .as_chunks::<2>()
            .0
            .iter()
            .map(|&pair| half_value(u16::from_le_bytes(pair)))
            .collect()
    }

    fn join(r: f64, g: f64) -> f64 {
        r.max(g - 1.).min(g + 1.)
    }

    #[test]
    fn half_floats_towards_nought_never_pass_their_value() {
        for value in [
            0., 0.3, 0.999_99, 1., 1.000_3, 1.999, -0.3, -1.000_3, -1.999, 1e-9,
        ] {
            let rounded = half_value(half_towards_zero(value));
            assert!(rounded.abs() <= value.abs(), "{value} became {rounded}");
            assert!(
                (rounded - value).abs() <= 2f64.powi(-10),
                "{value} became {rounded}"
            );
            assert!(rounded * value >= 0.);
        }
        assert_eq!(half_value(half_bits(1.5)), 1.5);
        assert_eq!(half_value(half_bits(-0.25)), -0.25);
    }

    #[test]
    fn a_box_keeps_its_faces_apart_beside_its_edges_and_nowhere_else() {
        let xyz = turned_box([1., 0.7, 0.5], 0.4, 0.3);
        let voxel = 2. / 48.;
        let bytes = grid_from_mesh(&xyz, voxel as f32, 4, 1 << 30, true).unwrap();
        let grid = Grid::read(&bytes).unwrap();
        let bvh = Bvh::from_mesh(&xyz, false).unwrap();
        let plain = grid.texture(1 << 24, 256);
        let crisp = grid.crisp_texture(1 << 24, 256, &bvh, 60.);
        assert_eq!(crisp[..32], plain[..32]);
        assert_eq!(
            crisp.len() - 32,
            (plain.len() - 32) * 2,
            "two values a texel"
        );
        let (one, two) = (halves(&plain), halves(&crisp));
        let band = 4. * voxel;
        // Every texel joins to the plain texture's value, but a crease's own
        // nodes: those join to no more than it beside a convex edge (the
        // mitre), and to it exactly wherever a face is nearest.
        let (mut creased, mut beside) = (0, 0);
        for (at, &plain_value) in one.iter().enumerate() {
            let (r, g) = (two[at * 2], two[at * 2 + 1]);
            if r == plain_value && (g - r).abs() <= 1. {
                assert_eq!(join(r, g), plain_value);
                beside += (g != r) as usize;
                continue;
            }
            creased += 1;
            assert!(g > r - 2.5 && g < r + 2.5);
            let joined = join(r, g);
            assert!(
                joined <= plain_value + 0.02 * voxel / band + 2e-3,
                "a box has convex edges only"
            );
            assert!(joined.abs() < 1., "within the band");
        }
        assert!(
            creased > 1000 && beside > 1000,
            "{creased} crease nodes, {beside} beside them"
        );
        assert!(creased < one.len() / 4);
        // A ball has no crease: its texture is the plain one.
        let ball = super::super::tests::ball_mesh(1., 24, 12);
        let bytes = grid_from_mesh(&ball, voxel as f32, 4, 1 << 30, true).unwrap();
        let grid = Grid::read(&bytes).unwrap();
        let bvh = Bvh::from_mesh(&ball, false).unwrap();
        assert_eq!(
            grid.crisp_texture(1 << 24, 256, &bvh, 60.),
            grid.texture(1 << 24, 256)
        );
    }

    #[test]
    fn a_face_narrower_than_the_grids_cells_makes_no_crease() {
        // A plate half a cell thick: its sides do not run on a cell and a
        // half from the edges round its two large faces, so only the four
        // short edges where two sides meet are creases.
        let thickness = 0.04;
        let xyz = turned_box([1., 0.7, thickness / 2.], 0.4, 0.3);
        let bvh = Bvh::from_mesh(&xyz, false).unwrap();
        let patches = Patches::new(&bvh, 60., 2. / 24.);
        assert_eq!(patches.creases.len(), 4);
        for crease in &patches.creases {
            let span = crease.b - crease.a;
            assert!((dot(span, span).sqrt() - thickness).abs() < 1e-6);
            assert_eq!(crease.kind, 1);
        }
        // At a fine grid every edge is one: twelve, each convex.
        assert_eq!(Patches::new(&bvh, 60., thickness / 4.).creases.len(), 12);
        // Faces that turn less than the angle asked make none.
        assert!(Patches::new(&bvh, 100., thickness / 4.).creases.is_empty());
    }
}
