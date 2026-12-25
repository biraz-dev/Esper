//! The join of parts that pass through each other: a fillet laid in every hollow between them.
//!
//! It is a pass of its own over the plain form (the form at a Junction blend of nothing), and it
//! knows no cage cells. Where the surface passes through itself, two of its sheets cross along a
//! curve, and the winding about the curve says what is there: a *hollow* (air outside both
//! sheets, clay inside either), a sharp *lip* (clay only inside both), or nothing to be seen (a
//! third part covers it, or it lies in the air). Only a hollow takes a fillet: the smooth union
//! of the distances to its two sheets. A sheet is all the surface within reach of the curve on
//! one of its sides, whatever cell it belongs to, carried on under the other's clay; what is
//! turned inside out is left out of it. So nothing changes where a cell or a triangle ends.
use super::{add, bent, crumbs, dot, skins, sq, sub, Triangle, Volume, FAR, V};
use crate::{norm, GuideTriangle};
use skins::{clear, foot, from_seen, from_segment, tells, Crease, Skin, Skins};
use std::collections::{BinaryHeap, HashMap, HashSet};
use std::ops::Range;

/// How far a sheet runs from its curve, along the surface, in Junction blends (and two steps
/// more), and over how much of that its fillet fades out.
const RUN: f32 = 2.6;
const FADE: f32 = 0.6;
/// How far out from the new surface its distances are worked out, in steps of the grid. (Beyond,
/// they are carried on step by step, and the true-distance pass reads them from the surface.)
const BAND: f32 = 1.2;
pub(super) const NONE: u32 = u32::MAX;
/// How wide a fillet the overlap of two sheets allows: so many times the depth to which the one
/// that goes deeper runs on under the other, and so many times the depth of that other under it.
const DEEPER: f32 = 1.6;
const OTHER: f32 = 5.;
/// How fast that falls off along the curve, from a place where the overlap is deeper.
const SLOPE: f32 = 0.3;
/// The level of a triangle that could not be read (skins.rs).
const UNTOLD: i32 = i32::MIN + 1;

fn ease(t: f32) -> f32 {
    let t = t.clamp(0., 1.);
    t * t * (3. - 2. * t)
}
/// The lesser of two widths, a little under both where they are much the same: so that a fillet
/// has no corner where the one takes over from the other, and goes on growing with either.
fn least(a: f32, b: f32) -> f32 {
    if a <= 0. {
        return 0.;
    }
    let ratio = (b / a).clamp(0., 100.);
    let square = ratio * ratio;
    a * ratio / (1. + square * square).sqrt().sqrt()
}

/// The distance of `p` from a sheet and the sheet's normal there, by the place of it nearest to
/// `p`: `foot` on a flat facet, `weights` of its corners. (And how surely `p`, where it lies
/// behind the sheet, does so.) From that place the smooth surface (bent.rs) runs on as it bends
/// there. Carried on as a flat plane its normal would turn a little at every facet, and a fillet
/// shows that as ribs. What the bend cannot explain of the way aside leads round the sheet's rim,
/// and there the way itself is the normal: round a sharp edge the sheet's normal turns with it,
/// where that of the nearest facet would jump from one face's to the other's.
fn carried(
    p: V,
    foot: V,
    weights: V,
    triangle: &Triangle,
    guide: &GuideTriangle,
    h: f32,
) -> (f32, V, f32) {
    let (point, normal) = if guide.planar {
        (foot, triangle.n)
    } else {
        let there = bent::bent(foot, triangle, guide);
        (there.point, there.normal)
    };
    let off = sub(p, point);
    let height = dot(off, normal);
    let aside = add(off, normal, -height);
    let far = sq(aside).sqrt();
    let crisp = dot(weights, guide.crisp).min(1.);
    let own = (1. - crisp) * (0.5 * height.abs() + 0.1 * h) + 0.001 * h;
    let share = (own / far.max(f32::MIN_POSITIVE)).min(1.);
    let (over, round) = (aside.map(|v| v * share), aside.map(|v| v * (1. - share)));
    // How the normal turns over the way aside: `turn` = B (1 + height B)^-1 `over`, where B is
    // the surface's bend, from its normals at the facet's corners.
    let mut turn = [0.; 3];
    if !guide.planar {
        let [a, b] = [1, 2].map(|c| {
            let d = sub(guide.bend[c], guide.bend[0]);
            add(d, normal, -dot(d, normal))
        });
        let [au, av] = [guide.du, guide.dv].map(|d| dot(a, d));
        let [bu, bv] = [guide.du, guide.dv].map(|d| dot(b, d));
        let (sum, product) = (au + bv, au * bv - av * bu);
        let middle = 0.5 * sum;
        let spread = (middle * middle - product).max(0.).sqrt();
        // Close to where the surface's normals meet, its bend says nothing any more.
        let near = height.abs() * spread - height * middle;
        let height = if near > 0.6 {
            height * 0.6 / near
        } else {
            height
        };
        let whole = 1. + height * sum + height * height * product;
        let bent = add(a.map(|v| v * dot(over, guide.du)), b, dot(over, guide.dv));
        turn = add(bent, over, height * product).map(|v| v / whole);
    }
    let distance = height + 0.5 * dot(turn, over);
    let normal = norm(add(normal, turn, 1.));
    let beyond = sq(round).sqrt();
    if beyond <= 0. {
        return (distance, normal, 1.);
    }
    let long = (distance * distance + beyond * beyond).sqrt();
    let side = if distance < 0. { -1. } else { 1. };
    let way = norm(add(normal.map(|n| n * distance), round, 1.)).map(|v| v * side);
    if distance >= 0. {
        return (long, way, 1.);
    }
    // Behind a sharp edge of its own the sheet is as far off as the edge. Past the open end of a
    // sheet nothing is known of it, and the plain distance is the fair one.
    let sure = ease((-distance / long - 0.5) / 0.4).max(ease(1.5 - long / (0.5 * h)));
    let open = sure * distance + (1. - sure) * long;
    (
        (1. - crisp) * open - crisp * long,
        way,
        crisp + (1. - crisp) * sure,
    )
}
/// Crossings gathered into curves, each with its two sides told apart: `turned` says whether the
/// first triangle of a crossing lies on the other side from that of its curve's first crossing.
struct Sides {
    parent: Vec<u32>,
    turned: Vec<bool>,
}
impl Sides {
    fn root(&self, mut i: u32) -> (u32, bool) {
        let mut turned = false;
        while self.parent[i as usize] != i {
            turned ^= self.turned[i as usize];
            i = self.parent[i as usize];
        }
        (i, turned)
    }
    fn join(&mut self, i: u32, j: u32, swapped: bool) {
        let ((a, s), (b, t)) = (self.root(i), self.root(j));
        // (Where a curve comes back to itself with its sides changed over, it is simply left
        // open there: its two sheets meet along the surface at that place, so the fillet has no
        // width there.)
        if a != b {
            let (low, high) = (a.min(b), a.max(b));
            self.parent[high as usize] = low;
            self.turned[high as usize] = s ^ t ^ swapped;
        }
    }
}

/// Part of the surface, laid out for finding its nearest place: one side of a hollow (the
/// surface within reach of its curve, and how far along it each triangle's corners lie from the
/// curve), or all that is seen.
pub(super) struct Sheet {
    ids: Vec<u32>,
    /// Which of the triangles have parts that do not belong.
    torn: Vec<bool>,
    along: Vec<V>,
    /// How much further each corner lies from the curve over the other side than over this one:
    /// nothing where the one sheet runs on into the other.
    apart: Vec<V>,
    /// The boxes of the triangles, of each eight of them, and of each eight of those.
    boxes: [Vec<Eight>; 3],
    seen_only: bool,
}
/// How a node stands to one sheet.
#[derive(Clone, Copy)]
pub(super) struct Stand {
    pub(super) distance: f32,
    normal: V,
    /// Whether the place lies behind the sheet, by more than its bend.
    behind: f32,
    along: f32,
    apart: f32,
    pub(super) tri: u32,
    pub(super) hint: u32,
}

impl Stand {
    /// Whether the two stand on the same place of the same skin.
    fn same(&self, other: &Stand, h: f32) -> bool {
        self.tri == other.tri
            || (self.distance - other.distance).abs() < 0.02 * h
                && dot(self.normal, other.normal) > 0.99
    }
}

fn box_of(boxes: impl Iterator<Item = [V; 2]>) -> [V; 2] {
    boxes.fold([[FAR; 3], [-FAR; 3]], |a, b| {
        [
            std::array::from_fn(|k| a[0][k].min(b[0][k])),
            std::array::from_fn(|k| a[1][k].max(b[1][k])),
        ]
    })
}
/// Eight boxes side by side, so that a place is measured against all of them at once.
struct Eight {
    lo: [[f32; 8]; 3],
    hi: [[f32; 8]; 3],
}
impl Eight {
    /// Boxes taken eight at a time, and those eights' own boxes.
    fn of(boxes: &[[V; 2]]) -> (Vec<Self>, Vec<[V; 2]>) {
        let eight = |run: &[[V; 2]]| {
            // (Where fewer than eight are left, the others are nowhere.)
            let side = |s: usize, a: usize, none: f32| {
                std::array::from_fn(|k| run.get(k).map_or(none, |b| b[s][a]))
            };
            Self {
                lo: std::array::from_fn(|a| side(0, a, FAR)),
                hi: std::array::from_fn(|a| side(1, a, -FAR)),
            }
        };
        (
            boxes.chunks(8).map(eight).collect(),
            boxes
                .chunks(8)
                .map(|run| box_of(run.iter().copied()))
                .collect(),
        )
    }
    /// How far `p` lies from each, squared, and a hair less, so that no rounding hides a place
    /// that is as near as the best.
    fn away(&self, p: V) -> [f32; 8] {
        let more = |a: f32, b: f32| if a > b { a } else { b };
        let mut sum = [0.; 8];
        for ((lo, hi), p) in self.lo.iter().zip(&self.hi).zip(p) {
            for k in 0..8 {
                let d = more(more(lo[k] - p, p - hi[k]), 0.);
                sum[k] += d * d;
            }
        }
        sum.map(|d| d * 0.99999)
    }
}
/// Whether any part of a triangle can lie on a side of a hollow: it is not turned inside out, or
/// nobody can tell. (Left out, such a one would leave a hole in its sheet, and the fillet a notch.)
fn belongs(skin: &Skin, t: usize) -> bool {
    !skin.has(t, |_| true).0 || skin.has(t, |level| level >= 0 || level == UNTOLD).0
}
impl Sheet {
    /// Walks out from the curve (`side`: the triangles it passes through on this side, each with
    /// its crossing) over the surface that is not inside out, as far as `most`: how far each
    /// corner of the surface lies from it goes into `far`. Returns the corners it came to.
    fn walk(skin: &Skin, side: &[(u32, [V; 2])], most: f32, far: &mut [f32]) -> Vec<u32> {
        let mut reached = Vec::new();
        let mut queue = BinaryHeap::new();
        let mut push = |far: &mut [f32], queue: &mut BinaryHeap<_>, corner: u32, d: f32| {
            let old = far[corner as usize];
            if d <= most && d < old {
                if old == f32::MAX {
                    reached.push(corner);
                }
                far[corner as usize] = d;
                // The heap hands out its greatest: the nearest first, then the lowest corner.
                queue.push((std::cmp::Reverse(d.to_bits()), std::cmp::Reverse(corner)));
            }
        };
        for &(t, ends) in side {
            for (p, &corner) in skin.tris[t as usize]
                .p
                .iter()
                .zip(&skin.guides[t as usize].corners)
            {
                push(far, &mut queue, corner, from_segment(*p, ends).0);
            }
        }
        while let Some((std::cmp::Reverse(bits), std::cmp::Reverse(corner))) = queue.pop() {
            let d = f32::from_bits(bits);
            if far[corner as usize] < d {
                continue;
            }
            for &slot in skin.around.at(corner) {
                let (t, c) = (slot as usize / 3, slot as usize % 3);
                if !belongs(skin, t) {
                    continue;
                }
                let tri = &skin.tris[t];
                for (k, edge) in [((c + 1) % 3, c), ((c + 2) % 3, (c + 2) % 3)] {
                    let length = sq(tri.edge[edge]).sqrt();
                    push(far, &mut queue, skin.guides[t].corners[k], d + length);
                }
            }
        }
        reached
    }
    /// One side of a hollow, from the walks out on both. Where the two sides come together along
    /// the surface (a part that passes through itself), each triangle belongs to the side it is
    /// nearer to: a sheet that ran on into the other would find the other's skin at the curve
    /// itself, and no hollow there.
    fn side(
        skin: &Skin,
        reached: &[u32],
        most: f32,
        own: &[f32],
        other: &[f32],
        first: bool,
    ) -> Self {
        let along = |far: &[f32], t: u32| {
            let corners = skin.guides[t as usize].corners;
            corners.map(|c| far[c as usize].min(2. * most))
        };
        let mut ids: Vec<u32> = reached
            .iter()
            .flat_map(|&c| skin.around.at(c))
            .map(|slot| slot / 3)
            .filter(|&t| belongs(skin, t as usize))
            .collect();
        ids.sort_unstable();
        ids.dedup();
        ids.retain(|&t| {
            let far = |far| along(far, t).iter().sum::<f32>();
            let (own, other) = (far(own), far(other));
            own < other || own == other && first
        });
        let along = |far| ids.iter().map(|&t| along(far, t)).collect::<Vec<V>>();
        let (own, other) = (along(own), along(other));
        let apart = own.iter().zip(&other).map(|(&own, &other)| sub(other, own));
        let apart = apart.collect();
        Self::new(skin, ids, own, apart, false)
    }
    /// All of the surface that is seen: air outside it, clay inside.
    fn seen(skin: &Skin) -> Self {
        let ids: Vec<u32> = (0..skin.tris.len() as u32)
            .filter(|&t| skin.has(t as usize, |level| level == 0).0)
            .collect();
        let none = vec![[0.; 3]; ids.len()];
        Self::new(skin, ids, none.clone(), none, true)
    }
    fn wanted(&self, level: i32) -> bool {
        level == 0 || !self.seen_only && (level > 0 || level == UNTOLD)
    }
    fn new(skin: &Skin, ids: Vec<u32>, along: Vec<V>, apart: Vec<V>, seen_only: bool) -> Self {
        let all: Vec<_> = ids
            .iter()
            .map(|&t| skin.tris[t as usize].extent())
            .collect();
        let (each, blocks) = Eight::of(&all);
        let (blocks, groups) = Eight::of(&blocks);
        let (groups, _) = Eight::of(&groups);
        let mut sheet = Self {
            torn: Vec::new(),
            ids,
            along,
            apart,
            boxes: [each, blocks, groups],
            seen_only,
        };
        sheet.torn = sheet
            .ids
            .iter()
            .map(|&t| !skin.has(t as usize, |level| sheet.wanted(level)).1)
            .collect();
        sheet
    }
    /// The sheet's nearest triangle (the lowest of several as near), begun from a likely one.
    /// `known`: the nearest triangle of the whole surface, where that is known.
    fn nearest(&self, skin: &Skin, p: V, hint: u32, known: Option<u32>) -> u32 {
        if let Some(t) = known {
            if let Ok(k) = self.ids.binary_search(&t) {
                if !self.torn[k] {
                    return k as u32;
                }
            }
        }
        let reach = |k: usize| {
            let t = self.ids[k] as usize;
            if self.torn[k] {
                let part = skin.part(t, p, |level| self.wanted(level));
                part.map_or(f32::MAX, |(_, foot)| sq(sub(p, foot)))
            } else {
                skin.tris[t].distance2(p)
            }
        };
        let (mut index, mut best) = if (hint as usize) < self.ids.len() {
            (hint as usize, reach(hint as usize))
        } else {
            (usize::MAX, f32::MAX)
        };
        let [each, blocks, groups] = &self.boxes;
        for (i, group) in groups.iter().enumerate() {
            for (i, away) in (8 * i..blocks.len()).zip(group.away(p)) {
                if away > best {
                    continue;
                }
                for (i, away) in (8 * i..each.len()).zip(blocks[i].away(p)) {
                    if away > best {
                        continue;
                    }
                    for (k, away) in (8 * i..self.ids.len()).zip(each[i].away(p)) {
                        if away > best {
                            continue;
                        }
                        let d = reach(k);
                        if d < best || (d == best && k < index) {
                            (best, index) = (d, k);
                        }
                    }
                }
            }
        }
        index as u32
    }
    pub(super) fn stand(&self, skin: &Skin, p: V, hint: u32, known: Option<u32>) -> Option<Stand> {
        let index = self.nearest(skin, p, hint, known);
        let tri = *self.ids.get(index as usize)?;
        let (t, guide) = (&skin.tris[tri as usize], &skin.guides[tri as usize]);
        let (weights, foot) = if self.torn[index as usize] {
            skin.part(tri as usize, p, |level| self.wanted(level))?
        } else {
            foot(p, t, guide)
        };
        let (distance, normal, sure) = carried(p, foot, weights, t, guide, skin.h);
        Some(Stand {
            distance,
            normal,
            behind: ease(-sure * distance / (0.4 * skin.h) - 0.75),
            along: dot(weights, self.along[index as usize]),
            apart: dot(weights, self.apart[index as usize]),
            tri,
            hint: index,
        })
    }
}

/// One hollow curve: its crossings, how wide a fillet the overlap of its two sheets allows at the
/// two ends of each, and the sheets.
struct Curve {
    ends: Vec<[V; 2]>,
    outs: Vec<V>,
    allowed: Vec<[f32; 2]>,
    boxes: Vec<Eight>,
    /// The width asked for on this curve, and the sheets as far as its fillet runs at that.
    blend: f32,
    sheets: [Sheet; 2],
    /// The widest asked for anywhere on the form, and if that is another's, the sheets as far as
    /// a fillet that wide would run from here: so far this curve has its say in it.
    widest: f32,
    further: Option<[Sheet; 2]>,
    /// Flat faces that both sheets keep below, such as a roof they share: the fillet does too.
    roofs: Vec<(V, V)>,
}
impl Curve {
    /// What the overlap allows at the place of the curve nearest to `p`.
    fn allowed(&self, p: V) -> f32 {
        let mut best = (f32::MAX, 0.);
        for (i, eight) in self.boxes.iter().enumerate() {
            for (i, away) in (8 * i..self.ends.len()).zip(eight.away(p)) {
                if away > best.0 * best.0 {
                    continue;
                }
                let (d, t) = from_segment(p, self.ends[i]);
                if d < best.0 {
                    let [a, b] = self.allowed[i];
                    best = (d, a + t * (b - a));
                }
            }
        }
        best.1
    }
}

/// How much of its width a fillet has between two sheets that face these ways: as much as their
/// distances part from each other on the way over them (the square root of 1 less the cosine of
/// the angle between the normals). So it reaches about as far over either sheet whatever their
/// angle, as a finger does; it bends by about as much all the way across; and it ends by itself,
/// with no mark, where the one sheet turns away to run side by side with the other. Levelled off
/// where the two come to face each other.
fn opening(a: V, b: V) -> f32 {
    let open = 1. - dot(a, b);
    (0.87 * open * (1. - open * open * open / 16.))
        .max(0.)
        .sqrt()
}

/// How one hollow stands at one node.
struct Touch {
    node: u32,
    /// Nothing where another part of the form lies between; how much of its width the angle
    /// between the sheets leaves the fillet; and how wide their overlap allows it to be.
    before: f32,
    opening: f32,
    allowed: f32,
    /// The width asked for on this curve; how far from it this is, along both sheets; and how
    /// much it still says here where another curve between the same two asks for another width.
    asked: f32,
    far: f32,
    say: f32,
    floor: f32,
    stands: [Stand; 2],
}

/// How far a fillet's sheets run from its curve.
fn run(width: f32, h: f32) -> f32 {
    RUN * width + 2. * h
}
/// How much of a fillet of this width is left so far along both its sheets. It fades out at the
/// end of their run, and as softly towards the line where the one sheet runs on into the other, as
/// round the end of a fold: the two are one skin there, with no hollow between them.
fn left(width: f32, [a, b]: &[Stand; 2], h: f32) -> f32 {
    let over = (FADE * width).max(f32::MIN_POSITIVE);
    let [a, b] = [a, b].map(|s| ease((run(width, h) - s.along) / over) * ease(s.apart / over));
    a * b
}

impl Touch {
    fn left(&self, asked: f32, h: f32) -> f32 {
        self.before * left(asked, &self.stands, h)
    }
    fn width(&self, asked: f32, h: f32) -> f32 {
        self.left(asked, h) * self.opening * least(asked, self.allowed)
    }
}

/// The width a curve's fillet is to have at a node, where between the same two sheets several
/// curves run, as at the two ends of a post through a bar, and each asks for one of its own. Near
/// its curve that holds, whatever the others ask; a curve less than twice as far has a say too.
fn agreed<'a>(here: impl Iterator<Item = &'a Touch> + Clone) -> f32 {
    let nearest = |a: &&Touch, b: &&Touch| a.far.total_cmp(&b.far);
    let Some(nearest) = here.clone().min_by(nearest) else {
        return 0.;
    };
    let (mut more, mut all) = (0., 0.);
    for touch in here {
        let say = touch.say * ease(2. * nearest.far / touch.far - 1.);
        more += say * (touch.asked - nearest.asked);
        all += say;
    }
    nearest.asked + more / all
}

/// The least of the distances to several sheets, rounded where a hollow lies between two of
/// them: over every mix of the sheets, the mix's distance less `width` for each pair's share. For
/// two it is the usual smooth union, min(a, b) - (width - |a - b|)^2 / (4 width); for three that
/// meet at one place it is as smooth, in whatever order they come.
fn rounded(distances: &[f32], width: impl Fn(usize, usize) -> f32) -> f32 {
    roofed(distances, width, |_, _| -FAR)
}
/// The same, where each two keep below a roof of their own: `floor`, the least that the distance
/// can be between them. Another two that meet at this place neither lift it nor press on it.
fn roofed(
    distances: &[f32],
    width: impl Fn(usize, usize) -> f32,
    floor: impl Fn(usize, usize) -> f32,
) -> f32 {
    let count = distances.len();
    let mut least = distances.iter().copied().fold(FAR, f32::min);
    for i in 0..count {
        for j in i + 1..count {
            let (k, a, b) = (width(i, j), distances[i], distances[j]);
            let lap = k - (a - b).abs();
            if lap > 0. {
                least = least.min((a.min(b) - lap * lap / (4. * k)).max(floor(i, j)));
            }
        }
    }
    for i in 0..count {
        for j in i + 1..count {
            for l in j + 1..count {
                let (x, y, z) = (width(i, j), width(i, l), width(j, l));
                let [a, b, c] = [distances[i], distances[j], distances[l]];
                // Shares u of the first and v of the second, the rest of the third, where the
                // mix's distance is level: y + ... from its two slopes.
                let (p, q, r) = (2. * y, y + z - x, 2. * z);
                let (s, t) = (y + c - a, z + c - b);
                let whole = p * r - q * q;
                if whole <= 1e-6 * p * r {
                    continue;
                }
                let (u, v) = ((s * r - t * q) / whole, (p * t - q * s) / whole);
                let w = 1. - u - v;
                if u > 0. && v > 0. && w > 0. {
                    let mix = u * a + v * b + w * c - x * u * v - y * u * w - z * v * w;
                    let floor = floor(i, j).min(floor(i, l)).min(floor(j, l));
                    least = least.min(mix.max(floor));
                }
            }
        }
    }
    least
}

/// Lays the fillets into the plain form.
pub(super) fn lay(
    vol: &mut Volume,
    tris: &[Triangle],
    guides: &[GuideTriangle],
    winding: &[i16],
    skins: &Skins,
) {
    if skins.whole() {
        return;
    }
    let skin = Skin::new(tris, guides, skins, vol.h);
    let seen = Sheet::seen(&skin);
    let mut marks = vec![0u64; vol.dist.len().div_ceil(64)];
    let mut far = [0, 1].map(|_| vec![f32::MAX; skin.around.start.len()]);
    let mut touches = Vec::new();
    let hollows = skins.creases.iter().filter(|c| c.outside == Some(0));
    let widest = hollows.map(|c| c.width).fold(0., f32::max);
    let curves = curves(&skin, &skins.creases, &skins.links, widest, &mut far);
    let mut own = Vec::new();
    for curve in &curves {
        let first = touches.len();
        if curve.blend > 0. {
            flood(vol, &skin, curve, &mut marks, &mut touches);
        }
        own.push(first..touches.len());
    }
    let every = 0..touches.len();
    for (curve, own) in curves.iter().zip(own) {
        curve.have_a_say(vol, &skin, every.clone(), own, &mut touches);
    }
    clear(vol, &skin, &seen, winding);
    let changed = settle(vol, &skin, &seen, winding, touches);
    crumbs::tidy(vol, &changed, &mut marks);
    spread(vol, changed.into_iter().map(|c| c.0).collect());
}

fn curves(
    skin: &Skin,
    creases: &[Crease],
    links: &[(u32, u32)],
    widest: f32,
    far: &mut [Vec<f32>; 2],
) -> Vec<Curve> {
    let near = |t: u32, u: u32| {
        let there = skin.guides[u as usize].corners;
        t == u
            || skin.guides[t as usize]
                .corners
                .iter()
                .any(|c| there.contains(c))
    };
    // (One that is given a width of nothing has its say about the nodes near it all the same.)
    let hollow = |i: u32| creases[i as usize].outside == Some(0);
    let mut sides = Sides {
        parent: (0..creases.len() as u32).collect(),
        turned: vec![false; creases.len()],
    };
    let mut joints = Vec::new();
    for &(i, j) in links {
        if !hollow(i) || !hollow(j) {
            continue;
        }
        let ([a, b], [c, d]) = (creases[i as usize].tris, creases[j as usize].tris);
        // Which triangle of the one goes on in which of the other. Near a place where the two
        // sheets come together along the surface, both ways can seem to hold: then a triangle
        // the two have in common says, or nothing does.
        let (straight, crossed) = (near(a, c) && near(b, d), near(a, d) && near(b, c));
        let swapped = if straight != crossed {
            crossed
        } else if !straight {
            // Two curves that meet where three sheets do.
            continue;
        } else {
            let (straight, crossed) = (a == c || b == d, a == d || b == c);
            if straight == crossed {
                continue;
            }
            crossed
        };
        sides.join(i, j, swapped);
        joints.push((i, j));
    }
    let mut groups = std::collections::BTreeMap::<u32, Vec<(u32, bool)>>::new();
    for i in (0..creases.len() as u32).filter(|&i| hollow(i)) {
        let (root, turned) = sides.root(i);
        groups.entry(root).or_default().push((i, turned));
    }
    let lips: Vec<_> = creases
        .iter()
        .filter(|c| c.outside == Some(-1))
        .map(|c| c.ends)
        .collect();
    groups
        .into_values()
        .filter_map(|pieces| Curve::new(skin, creases, &pieces, &joints, &lips, widest, far))
        .collect()
}

impl Curve {
    fn new(
        skin: &Skin,
        creases: &[Crease],
        pieces: &[(u32, bool)],
        joints: &[(u32, u32)],
        lips: &[[V; 2]],
        widest: f32,
        far: &mut [Vec<f32>; 2],
    ) -> Option<Self> {
        let h = skin.h;
        let blend = pieces
            .iter()
            .map(|&(i, _)| creases[i as usize].width)
            .fold(0., f32::max);
        let side = |first: bool| -> Vec<(u32, [V; 2])> {
            pieces
                .iter()
                .map(|&(i, turned)| {
                    let c = &creases[i as usize];
                    (c.tris[usize::from(turned == first)], c.ends)
                })
                .collect()
        };
        let feet = [side(true), side(false)];
        let middles: Vec<V> = pieces
            .iter()
            .map(|&(i, _)| creases[i as usize].middle())
            .collect();
        // The two sheets, run out as far as `most`.
        let mut walked = |most: f32| {
            let reached = [0, 1].map(|s| Sheet::walk(skin, &feet[s], most, &mut far[s]));
            let sheets =
                [0, 1].map(|s| Sheet::side(skin, &reached[s], most, &far[s], &far[1 - s], s == 0));
            for (far, reached) in far.iter_mut().zip(&reached) {
                for &corner in reached {
                    far[corner as usize] = f32::MAX;
                }
            }
            sheets
        };
        let sheets = walked(run(blend, h));
        if sheets.iter().any(|s| s.ids.is_empty()) {
            return None;
        }
        // How wide a fillet each crossing allows. It grows from nothing with the overlap of the
        // two parts, and it closes towards a sharp lip.
        // (One of the crossings in each cell of the grid is measured; those beside it take theirs
        // from it.)
        let mut measured = HashSet::new();
        let deep: Vec<f32> = middles
            .iter()
            .enumerate()
            .map(|(i, &at)| {
                if !measured.insert(at.map(|v| (v / h).floor() as i32)) {
                    return 0.;
                }
                let normals = [0, 1].map(|s| {
                    let t = feet[s][i].0 as usize;
                    bent::bent(at, &skin.tris[t], &skin.guides[t]).normal
                });
                lap(skin, &sheets, at, normals, blend)
            })
            .collect();
        let mut allowed: Vec<f32> = middles
            .iter()
            .zip(&deep)
            .map(|(&p, &own)| {
                middles.iter().zip(&deep).fold(own, |best, (&q, &w)| {
                    if w <= best {
                        return best;
                    }
                    best.max(w - SLOPE * sq(sub(p, q)).sqrt())
                })
            })
            .collect();
        for (w, &at) in allowed.iter_mut().zip(&middles) {
            for &ends in lips {
                *w = w.min(0.7 * from_segment(at, ends).0);
            }
        }
        if blend == widest && allowed.iter().all(|&w| w < 0.02 * h) {
            return None;
        }
        let further = (blend < widest).then(|| walked(run(widest, h)));
        let ends: Vec<_> = pieces
            .iter()
            .map(|&(i, _)| creases[i as usize].ends)
            .collect();
        let allowed = at_ends(pieces, &ends, &allowed, joints);
        let roofs = roofs(skin, &sheets);
        let outs = pieces
            .iter()
            .map(|&(i, _)| creases[i as usize].out)
            .collect();
        let extents: Vec<_> = ends
            .iter()
            .map(|e: &[V; 2]| box_of(e.iter().map(|&p| [p; 2])))
            .collect();
        Some(Self {
            ends,
            outs,
            allowed,
            boxes: Eight::of(&extents).0,
            blend,
            sheets,
            widest,
            further,
            roofs,
        })
    }
}

/// The width at both ends of every crossing: the mean of those that meet there, so that it runs
/// on from one to the next without a step.
fn at_ends(
    pieces: &[(u32, bool)],
    ends: &[[V; 2]],
    widths: &[f32],
    joints: &[(u32, u32)],
) -> Vec<[f32; 2]> {
    let place: HashMap<u32, usize> = pieces.iter().map(|p| p.0).zip(0..).collect();
    let mut sums: Vec<_> = widths.iter().map(|&w| [(w, 1.); 2]).collect();
    for (i, j) in joints {
        let (Some(&i), Some(&j)) = (place.get(i), place.get(j)) else {
            continue;
        };
        for (i, j) in [(i, j), (j, i)] {
            let gap = |p: V| {
                ends[j]
                    .map(|q| sq(sub(p, q)))
                    .into_iter()
                    .fold(FAR, f32::min)
            };
            let end = usize::from(gap(ends[i][1]) < gap(ends[i][0]));
            sums[i][end].0 += widths[j];
            sums[i][end].1 += 1.;
        }
    }
    sums.iter()
        .map(|s| s.map(|(sum, count)| sum / count))
        .collect()
}

/// The width that the overlap of two sheets allows at a place on their curve, by how deep each of
/// them runs on under the other: followed along itself from there, square to the curve, as far as
/// a blend. Where two parts only just touch, both lie shallow, and the fillet grows from nothing.
/// A thin bar that goes right through a thick one has no more than its own breadth over the
/// other's sheet, but runs deep into it itself, and has all the width that was asked for: the depth
/// of the clay that lies in both would call the two the same.
fn lap(skin: &Skin, sheets: &[Sheet; 2], at: V, normals: [V; 2], blend: f32) -> f32 {
    let cosine = dot(normals[0], normals[1]);
    let mut deep = [0f32; 2];
    for s in 0..2 {
        let way = add(normals[s].map(|n| n * cosine), normals[1 - s], -1.);
        let length = sq(way).sqrt();
        if length < 1e-4 {
            return 0.;
        }
        let mut hints = [NONE; 2];
        for step in [
            0.05, 0.065, 0.085, 0.11, 0.145, 0.19, 0.25, 0.32, 0.42, 0.55, 0.73, 0.95,
        ] {
            let ahead = add(at, way, step * blend / length);
            let Some(on) = sheets[s].stand(skin, ahead, hints[0], None) else {
                break;
            };
            let place = add(ahead, on.normal, -on.distance);
            let Some(under) = sheets[1 - s].stand(skin, place, hints[1], None) else {
                break;
            };
            hints = [on.hint, under.hint];
            deep[s] = deep[s].max(-under.distance);
        }
    }
    least(DEEPER * deep[0].max(deep[1]), OTHER * deep[0].min(deep[1]))
}

/// The flat faces of two sheets that have all of both below them.
fn roofs(skin: &Skin, sheets: &[Sheet; 2]) -> Vec<(V, V)> {
    let all = || sheets.iter().flat_map(|s| &s.ids).map(|&t| t as usize);
    let tolerance = 0.002 * skin.h;
    let mut planes = Vec::<(V, V)>::new();
    for t in all().filter(|&t| skin.guides[t].planar) {
        let (p, n) = (skin.tris[t].p[0], skin.tris[t].n);
        let known = |&(q, m): &(V, V)| dot(m, n) > 0.99999 && dot(m, sub(p, q)).abs() < tolerance;
        if !planes.iter().any(known) {
            planes.push((p, n));
        }
    }
    planes.retain(|&(q, n)| {
        all().all(|t| {
            skin.tris[t]
                .p
                .iter()
                .all(|&p| dot(n, sub(p, q)) <= tolerance)
        })
    });
    planes
}

/// Works out one hollow's fillet at every node about it: through the air from the curve as far as
/// the fillet reaches, and the clay close under that.
fn flood(vol: &Volume, skin: &Skin, curve: &Curve, marks: &mut [u64], touches: &mut Vec<Touch>) {
    let h = vol.h;
    let [nx, ny, nz] = vol.dims;
    let mut queue: Vec<(u32, [u32; 2])> = Vec::new();
    let mut clay: Vec<(u32, [u32; 2])> = Vec::new();
    let mut visit = |queue: &mut Vec<_>, clay: &mut Vec<_>, node: usize, hints: [u32; 2]| {
        let (word, bit) = (node / 64, 1u64 << (node % 64));
        if marks[word] & bit == 0 {
            marks[word] |= bit;
            let list = if vol.dist[node] >= 0. { queue } else { clay };
            list.push((node as u32, hints));
        }
    };
    // From the curve, the way out between the two sheets: air, but in a narrow wedge there may
    // be no node in it until some way on.
    for (&ends, &out) in curve.ends.iter().zip(&curve.outs) {
        let length = sq(sub(ends[1], ends[0])).sqrt();
        for part in 0..(length / h).ceil().max(1.) as usize {
            let t = (part as f32 + 0.5) * h / length.max(h);
            let from = add(ends[0], sub(ends[1], ends[0]), t.min(1.));
            for step in 0..(curve.blend / h).ceil().max(2.) as usize {
                let at = add(from, out, step as f32 * h);
                let [lo, hi] = vol.region([at, at], 0.);
                let mut open = false;
                for corner in 0..8 {
                    let pick = |a: usize| if corner >> a & 1 == 0 { lo[a] } else { hi[a] };
                    let node = vol.idx(pick(0), pick(1), pick(2));
                    open |= vol.dist[node] >= 0.;
                    visit(&mut queue, &mut clay, node, [NONE; 2]);
                }
                if open && step > 0 {
                    break;
                }
            }
        }
    }
    let mut all = Vec::new();
    let mut next = 0;
    // The air first; then two nodes deep into the clay under what was changed.
    for layer in 0..3 {
        let mut under = Vec::new();
        while next < queue.len() {
            let (node, hints) = queue[next];
            next += 1;
            let i = node as usize;
            let at = [i % nx, i / nx % ny, i / (nx * ny)];
            let Some(touch) = curve.touch(vol, skin, node, hints, None) else {
                continue;
            };
            let hints = touch.stands.map(|s| s.hint);
            let [a, b] = touch.stands.map(|s| s.distance);
            let reach = touch.width(curve.blend, h);
            let reaches = reach > (a - b).abs();
            let near = reaches && rounded(&[a, b], |_, _| reach) < BAND * h;
            if layer > 0 || reaches {
                touches.push(touch);
            }
            if layer == 0 && near || layer == 1 {
                for (axis, stride) in [1, nx, nx * ny].into_iter().enumerate() {
                    let down = (at[axis] > 0).then(|| i - stride);
                    let up = (at[axis] + 1 < [nx, ny, nz][axis]).then(|| i + stride);
                    for j in [down, up].into_iter().flatten() {
                        if layer == 0 || vol.dist[j] < 0. {
                            visit(&mut queue, &mut under, j, hints);
                        }
                    }
                }
            }
        }
        all.append(&mut queue);
        next = 0;
        queue.append(&mut clay);
        queue.append(&mut under);
    }
    all.append(&mut queue);
    for (node, _) in all {
        marks[node as usize / 64] = 0;
    }
}
impl Curve {
    /// How this curve stands at a node: within its own fillet's reach by its own sheets, or by
    /// those that go further.
    fn touch(
        &self,
        vol: &Volume,
        skin: &Skin,
        node: u32,
        hints: [u32; 2],
        further: Option<&[Sheet; 2]>,
    ) -> Option<Touch> {
        let ([nx, ny, _], i, h) = (vol.dims, node as usize, vol.h);
        let p = vol.world(i % nx, i / nx % ny, i / (nx * ny));
        // Within two steps the grid holds the nearest triangle of all.
        let known = (vol.guide[i] & 0x00ff_ffff).checked_sub(1);
        let known = known.filter(|&t| skin.tris[t as usize].distance2(p) <= 4. * h * h);
        let sheets = further.unwrap_or(&self.sheets);
        let a = sheets[0].stand(skin, p, hints[0], known)?;
        let b = sheets[1].stand(skin, p, hints[1], known)?;
        // In the air behind a sheet another part of the form lies between, and the hollow is on
        // its far side.
        let before = if vol.dist[i] >= 0. {
            (1. - a.behind) * (1. - b.behind)
        } else {
            1.
        };
        let stands = [a, b];
        let say = before * left(self.widest, &stands, h);
        let there = match further {
            Some(_) => say,
            None => before * left(self.blend, &stands, h),
        };
        if there <= 0. {
            return None;
        }
        let above = self.roofs.iter().map(|&(q, n)| dot(n, sub(p, q)));
        Some(Touch {
            node,
            before,
            opening: opening(stands[0].normal, stands[1].normal),
            allowed: self.allowed(p),
            asked: self.blend,
            far: sq([stands[0].along, stands[1].along, h]).sqrt(),
            say,
            floor: above.fold(-FAR, f32::max),
            stands,
        })
    }
    /// Where a wider curve between the same two sheets has its fillet, this one has its say as
    /// well, also past the end of its own (`every` curve's touches, and its `own`).
    fn have_a_say(
        &self,
        vol: &Volume,
        skin: &Skin,
        every: Range<usize>,
        own: Range<usize>,
        touches: &mut Vec<Touch>,
    ) {
        let Some(further) = &self.further else {
            return;
        };
        let mut known: HashSet<u32> = touches[own].iter().map(|t| t.node).collect();
        let mut hints = [NONE; 2];
        for i in every {
            let (node, asked) = (touches[i].node, touches[i].asked);
            if asked <= self.blend || known.contains(&node) {
                continue;
            }
            let Some(touch) = self.touch(vol, skin, node, hints, Some(further)) else {
                continue;
            };
            hints = touch.stands.each_ref().map(|s| s.hint);
            let [a, b] = &touch.stands;
            let [c, d] = &touches[i].stands;
            let same = |a: &Stand, b: &Stand| a.same(b, vol.h);
            if same(a, c) && same(b, d) || same(a, d) && same(b, c) {
                known.insert(node);
                touches.push(touch);
            }
        }
    }
}

/// Puts the fillets into the grid. Where several hollows meet, their sheets are taken together.
/// Returns the nodes that changed, each with the distance it had.
fn settle(
    vol: &mut Volume,
    skin: &Skin,
    seen: &Sheet,
    winding: &[i16],
    mut touches: Vec<Touch>,
) -> Vec<(usize, f32)> {
    let h = vol.h;
    let [nx, ny, _] = vol.dims;
    touches.sort_by_key(|t| t.node);
    let mut changed = Vec::new();
    let mut hint = NONE;
    for here in touches.chunk_by(|a, b| a.node == b.node) {
        let i = here[0].node as usize;
        let plain = vol.dist[i];
        let mut sheets: Vec<Stand> = Vec::with_capacity(2 * here.len());
        let mut pairs = Vec::with_capacity(here.len());
        for touch in here {
            pairs.push((
                touch.stands.map(|s| {
                    let known = sheets.iter().position(|o| o.same(&s, h));
                    known.unwrap_or_else(|| {
                        sheets.push(s);
                        sheets.len() - 1
                    })
                }),
                touch,
            ));
        }
        let distances: Vec<f32> = sheets.iter().map(|s| s.distance).collect();
        let widths: Vec<_> = pairs
            .iter()
            .map(|&(pair, touch)| {
                let same =
                    move |&&([i, j], _): &&([usize; 2], &Touch)| [i, j] == pair || [j, i] == pair;
                let asked = agreed(pairs.iter().filter(same).map(|p| p.1));
                (pair, touch.width(asked, h), touch.left(asked, h))
            })
            .collect();
        let width = |i: usize, j: usize| {
            let these = widths
                .iter()
                .filter(|(pair, ..)| *pair == [i, j] || *pair == [j, i]);
            these.map(|w| w.1).fold(0., f32::max)
        };
        let nearer = *sheets
            .iter()
            .min_by(|a, b| a.distance.total_cmp(&b.distance))
            .unwrap();
        // Two sheets can say how the hollow between them is filled, but never that the clay
        // reaches further than they do: each pair keeps below its own roof.
        let floor = |i: usize, j: usize| {
            pairs
                .iter()
                .filter(|(p, _)| *p == [i, j] || *p == [j, i])
                .map(|p| p.1.floor)
                .fold(FAR, f32::min)
        };
        let fillet = nearer.distance - roofed(&distances, width, floor);
        // The form's own distance here. In the clay the grid's may be that of a skin buried in it:
        // there it is the distance to the nearest skin that is seen.
        let p = vol.world(i % nx, i / nx % ny, i / (nx * ny));
        let own = if plain >= 0. {
            // (Further out than this the grid's distances run a little long.)
            plain.min(1.5 * h)
        } else {
            if tells(vol, skin, winding, i, p) {
                plain
            } else if let Some((far, _)) = from_seen(skin, seen, p, &mut hint) {
                plain.min(-far)
            } else {
                plain
            }
        };
        let fade = widths.iter().map(|w| w.2).fold(0., f32::max);
        let joined = nearer.distance.max(own) - fillet;
        if joined < plain {
            let new = plain + fade * (joined - plain);
            vol.dist[i] = new;
            changed.push((i, plain));
            // The nearer sheet is what is seen here, not a skin buried under it; and the more the
            // fillet changed the distance, the more the shading follows the field itself.
            let altered = (((plain - new) * (4. / h)).min(1.) * 255.) as u32;
            vol.guide[i] = (nearer.tri + 1) | (altered << 24);
        }
    }
    changed
}

/// Carries the changed distances out into the air, step by step, as the grid's own were.
fn spread(vol: &mut Volume, mut queue: Vec<usize>) {
    let [nx, ny, nz] = vol.dims;
    let mut next = 0;
    while next < queue.len() {
        let i = queue[next];
        next += 1;
        let limit = vol.dist[i] + vol.h;
        if limit < vol.h {
            continue;
        }
        let at = [i % nx, i / nx % ny, i / (nx * ny)];
        for (axis, stride) in [1, nx, nx * ny].into_iter().enumerate() {
            let mut reach = |j: usize| {
                if vol.dist[j] > limit {
                    vol.dist[j] = limit;
                    queue.push(j);
                }
            };
            if at[axis] > 0 {
                reach(i - stride);
            }
            if at[axis] + 1 < [nx, ny, nz][axis] {
                reach(i + stride);
            }
        }
    }
}

#[cfg(test)]
#[path = "fillet_tests.rs"]
mod tests;
