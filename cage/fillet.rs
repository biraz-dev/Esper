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
use super::{add, bent, cross, crumbs, dot, skins, sq, sub, Triangle, Volume, FAR, V};
use crate::{norm, GuideTriangle};
use skins::{clear, foot, from_seen, from_segment, tells, Crease, Skin, Skins};
use std::cell::{Cell, OnceCell, RefCell};
use std::collections::{BinaryHeap, HashMap, HashSet};
use std::ops::Range;
use std::rc::Rc;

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
/// How far along itself from its curve a sheet counts for the depth of a place under it: so many
/// times as far as that place is from the curve. (The foot of the place lies no further than the
/// place does; as a sheet is measured, from edge to edge of its triangles, up to half as far
/// again.) What lies beyond is another side of the part, such as the far face of a thin plate
/// round its rim: were it counted, a blend wide enough to reach it would come out narrower than
/// one that is not.
const BESIDE: f32 = 1.5;
/// The places at which a depth is looked at: each so many times as far from the curve as the one
/// before, and the same ones for every blend as far as it goes, so that a wider one finds no less.
const STRIDE: f32 = 1.3;
/// How many times the way along a curve counts beside the way across it, where a place's depth is
/// measured. The fillet lies across it: that two bars crossing in one plane end a little above and
/// below that plane says less about the corners between them than how broad they are.
const ALONG: f32 = 1.5;
/// How fast that falls off along the curve, from a place where the overlap is deeper.
const SLOPE: f32 = 0.3;
/// How far apart along a curve the depth is measured, in steps of the grid, but where it is
/// greatest.
const APART: f32 = 2.5;

/// How many short curves are too many to lay.
const MANY: usize = 64;
/// How far a place must stand out of a flat face, in steps of the grid, to be no part of it.
const OUT: f32 = 0.05;
/// The opening of two flat faces from which on the one is a side of a hollow over the other by
/// itself, and no other side of its sheet is looked for: below it they all but run side by side.
const BESIDE_FACE: f32 = 0.3;
/// How much wider than itself a fillet is taken to be where it is asked how high it may stand over
/// a flat face, so that none is cut that lies between that face and another part; and the same
/// where three sheets come together, which fill more than two.
const OVER: [f32; 2] = [1.1, 1.3];
/// How far a face's normals may turn off its plane before it is no flat face at all.
const FLAT: f32 = 0.0045;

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
    let (point, normal) = if guide.flat {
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
    // (From half crisp on, each face about an edge has a normal of its own there: guide_fans.rs.
    // Nothing of the way aside is the bend's then, and it is the same way told from either face.)
    let split = dot(weights, guide.crisp.map(|c| if c < 0.5 { c } else { 1. })).min(1.);
    let own = (1. - split) * (0.5 * height.abs() + 0.1 * h) + 0.001 * h;
    let share = (own / far.max(f32::MIN_POSITIVE)).min(1.);
    let (over, round) = (aside.map(|v| v * share), aside.map(|v| v * (1. - share)));
    // How the normal turns over the way aside: `turn` = B (1 + height B)^-1 `over`, where B is
    // the surface's bend, from its normals at the facet's corners.
    let mut turn = [0.; 3];
    if !guide.flat {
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
    /// Which of the triangles the curve itself passes through.
    through: Vec<bool>,
    boxes: Boxes,
    seen_only: bool,
    /// The triangle of the last side found over a face of the other sheet (`standing_out`): the
    /// next is looked for from there, as it is most often the same face.
    side: Cell<u32>,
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
    /// How far any place of each reaches this way.
    fn along(&self, way: V) -> [f32; 8] {
        let mut sum = [0.; 8];
        for ((lo, hi), way) in self.lo.iter().zip(&self.hi).zip(way) {
            let side = if way > 0. { hi } else { lo };
            for k in 0..8 {
                sum[k] += way * side[k];
            }
        }
        sum
    }
}
/// Many boxes, laid out eight by eight, those eights eight by eight, and so once more.
struct Boxes {
    count: usize,
    layers: [Vec<Eight>; 3],
}
impl Boxes {
    fn of(all: &[[V; 2]]) -> Self {
        let (each, blocks) = Eight::of(all);
        let (blocks, groups) = Eight::of(&blocks);
        let (groups, _) = Eight::of(&groups);
        Self {
            count: all.len(),
            layers: [each, blocks, groups],
        }
    }
    /// How far `p` lies from one of them.
    fn away(&self, k: usize, p: V) -> f32 {
        self.layers[0][k / 8].away(p)[k % 8].sqrt()
    }
    /// Shows `look` each of the boxes that lies no further from `p` than `most`, squared: at first
    /// the one given, then what `look` returns. `some`: which of an eight of one of the layers (0:
    /// the boxes themselves) are worth it.
    fn near(
        &self,
        some: impl Fn(usize, usize) -> [bool; 8],
        p: V,
        mut most: f32,
        mut look: impl FnMut(usize, f32) -> f32,
    ) {
        let [each, blocks, groups] = &self.layers;
        let there = |away: &[f32; 8], most: f32| away.iter().any(|&a| a <= most);
        for (i, group) in groups.iter().enumerate() {
            let away = group.away(p);
            if !there(&away, most) {
                continue;
            }
            let of = (8 * i..blocks.len()).zip(away).zip(some(2, i));
            for ((i, away), some_there) in of {
                if away > most || !some_there {
                    continue;
                }
                let away = blocks[i].away(p);
                if !there(&away, most) {
                    continue;
                }
                let of = (8 * i..each.len()).zip(away).zip(some(1, i));
                for ((i, away), some_there) in of {
                    if away > most || !some_there {
                        continue;
                    }
                    let away = each[i].away(p);
                    if !there(&away, most) {
                        continue;
                    }
                    let of = (8 * i..self.count).zip(away).zip(some(0, i));
                    for ((k, away), some_there) in of {
                        if away <= most && some_there {
                            most = look(k, away);
                        }
                    }
                }
            }
        }
    }
}
/// Whether any part of a triangle can lie on a side of a hollow: it is not turned inside out, or
/// nobody can tell. (Left out, such a one would leave a hole in its sheet, and the fillet a notch.)
fn belongs(skin: &Skin, t: usize) -> bool {
    !skin.has(t, |_| true).0 || skin.has(t, |level| level >= 0).0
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
        curve: &[(u32, [V; 2])],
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
            .filter(|&t| belongs(skin, t as usize) && !skin.tris[t as usize].is_line())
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
        let mut sheet = Self::new(skin, ids, own, apart, false);
        for (t, _) in curve {
            if let Ok(k) = sheet.ids.binary_search(t) {
                sheet.through[k] = true;
            }
        }
        sheet
    }
    /// All of the surface that is seen: air outside it, clay inside.
    fn seen(skin: &Skin) -> Self {
        let ids: Vec<u32> = (0..skin.tris.len() as u32)
            .filter(|&t| skin.has(t as usize, |level| level == 0).0)
            .filter(|&t| !skin.tris[t as usize].is_line())
            .collect();
        let none = vec![[0.; 3]; ids.len()];
        Self::new(skin, ids, none.clone(), none, true)
    }
    fn wanted(&self, level: i32) -> bool {
        level == 0 || !self.seen_only && level > 0
    }
    fn new(skin: &Skin, ids: Vec<u32>, along: Vec<V>, apart: Vec<V>, seen_only: bool) -> Self {
        let all: Vec<_> = ids
            .iter()
            .map(|&t| skin.tris[t as usize].extent())
            .collect();
        let mut sheet = Self {
            torn: Vec::new(),
            through: vec![false; ids.len()],
            ids,
            along,
            apart,
            boxes: Boxes::of(&all),
            seen_only,
            side: Cell::new(NONE),
        };
        sheet.torn = sheet
            .ids
            .iter()
            .map(|&t| !skin.has(t as usize, |level| sheet.wanted(level)).1)
            .collect();
        sheet
    }
    /// The sheet's nearest triangle, begun from a likely one. `known`: the nearest triangle of the
    /// whole surface, where that is known.
    fn nearest(&self, skin: &Skin, p: V, hint: u32, known: Option<u32>) -> u32 {
        if let Some(Ok(k)) = known.map(|t| self.ids.binary_search(&t)) {
            if !self.torn[k] && self.squarely(skin, k, p, self.away(skin, k, p)) {
                return k as u32;
            }
        }
        self.search(skin, p, hint, |k| self.away(skin, k, p))
    }
    /// How far `p` lies from a triangle, or from the part of it that belongs, squared.
    fn away(&self, skin: &Skin, k: usize, p: V) -> f32 {
        let t = self.ids[k] as usize;
        if self.torn[k] {
            let part = skin.part(t, p, |level| self.wanted(level));
            part.map_or(f32::MAX, |(_, foot)| sq(sub(p, foot)))
        } else {
            skin.tris[t].distance2(p)
        }
    }
    /// How far `p` lies off the plane of a triangle, either way.
    fn height(&self, skin: &Skin, k: usize, p: V) -> f32 {
        let tri = &skin.tris[self.ids[k] as usize];
        dot(sub(p, tri.p[0]), tri.n).abs()
    }
    /// Whether `p`, so far from a triangle (squared), stands about squarely before it.
    fn squarely(&self, skin: &Skin, k: usize, p: V, far: f32) -> bool {
        let height = self.height(skin, k, p);
        height * height >= 0.5 * far
    }
    /// The triangle whose `reach` is least, begun from a likely one. A triangle's reach is its
    /// distance from `p`, squared, or more than that. Where an edge is the nearest place, the
    /// triangles on both its sides are as near, and only the one that `p` stands more squarely
    /// before says on which side of the sheet it lies: beyond the edge of a flat face, just in its
    /// plane, that face itself would call it deep behind the sheet for a hair's move one way, and
    /// as far in front of it for one the other way.
    fn search(&self, skin: &Skin, p: V, hint: u32, reach: impl Fn(usize) -> f32) -> u32 {
        let (mut index, mut best) = if (hint as usize) < self.ids.len() {
            (hint as usize, reach(hint as usize))
        } else {
            (usize::MAX, f32::MAX)
        };
        self.within(p, best, |k| {
            let d = reach(k);
            if d < best || (d == best && k < index) {
                (best, index) = (d, k);
            }
            best
        });
        self.squarest(skin, p, index, best, reach)
    }
    /// Of the triangles as near as the nearest that was found (`index`, with its reach), the one
    /// that `p` stands most squarely before.
    fn squarest(
        &self,
        skin: &Skin,
        p: V,
        mut index: usize,
        best: f32,
        reach: impl Fn(usize) -> f32,
    ) -> u32 {
        if best == f32::MAX || self.squarely(skin, index, p, best) {
            return index as u32;
        }
        let level = best * (1. + 4e-6);
        let mut most = self.height(skin, index, p);
        self.within(p, level, |k| {
            let height = self.height(skin, k, p);
            if (height > most || height == most && k < index) && reach(k) <= level {
                (most, index) = (height, k);
            }
            level
        });
        index as u32
    }
    /// Shows `look` each triangle whose box lies no further from `p` than `most`, squared: at
    /// first the one given, then what `look` returns.
    fn within(&self, p: V, most: f32, mut look: impl FnMut(usize) -> f32) {
        self.boxes.near(|_, _| [true; 8], p, most, |k, _| look(k));
    }
    /// The same for those triangles alone whose boxes reach further along `way` than `over`.
    fn within_out(&self, p: V, way: V, over: f32, most: f32, mut look: impl FnMut(usize) -> f32) {
        let layers = &self.boxes.layers;
        let out = |layer: usize, i: usize| layers[layer][i].along(way).map(|along| along > over);
        self.boxes.near(out, p, most, |k, _| look(k));
    }
    pub(super) fn stand(&self, skin: &Skin, p: V, hint: u32, known: Option<u32>) -> Option<Stand> {
        self.stand_at(skin, p, self.nearest(skin, p, hint, known))
    }
    /// How `p` stands to the nearest flat face of the sheet that stands out of a plane (some
    /// corner of its triangle lies further along `way` than `over`) and that `p` stands before,
    /// no further off than `most`; begun from the last one found. Not the face of the triangle
    /// `own`, where that comes up through the plane. And `p` stands before a face squarely, or
    /// round a crisp edge of it, as round the top of a low wall. Past any other end of a
    /// triangle the face goes on in the next, or the sheet bends away: the way from that end to
    /// `p` would be taken for the facing of a wall that is not there.
    fn standing_out(
        &self,
        skin: &Skin,
        p: V,
        (way, over): (V, f32),
        (own, same): (u32, V),
        most: f32,
        met: impl Fn(u32) -> f32,
    ) -> Option<Stand> {
        let h = skin.h;
        let own = &skin.tris[own as usize];
        let reach = |k: usize| {
            let t = self.ids[k] as usize;
            let (tri, guide) = (&skin.tris[t], &skin.guides[t]);
            let height = dot(sub(p, tri.p[0]), tri.n);
            let out = |corner: &V| dot(way, *corner) > over;
            if height <= 0. || self.torn[k] || !guide.flat || !tri.p.iter().any(out) {
                return f32::MAX;
            }
            if met(t as u32) <= 0. {
                return f32::MAX;
            }
            let level = dot(own.n, sub(tri.p[0], own.p[0])).abs() < 0.002 * h;
            if level && dot(tri.n, own.n) > 0.99999 {
                return f32::MAX;
            }
            // A face through the sheet's own nearest place is no other side either: it meets the
            // own face there, as the rim of a floor does along the floor's edge, and the place is
            // the same one told from beyond that edge. (By the face's plane, not by the triangle:
            // the next triangle of the same face would answer with its nearest corner.)
            if dot(sub(same, tri.p[0]), tri.n).abs() < 0.02 * h {
                return f32::MAX;
            }
            let (weights, at) = foot(p, tri, guide);
            let off = sub(p, at);
            let aside = sq(add(off, tri.n, -height)).sqrt();
            if aside > 0.5 * height + 0.1 * h && dot(weights, guide.crisp) < 0.5 {
                return f32::MAX;
            }
            sq(off)
        };
        let (mut index, mut best) = (usize::MAX, most * most);
        let hint = self.side.get() as usize;
        if hint < self.ids.len() {
            let d = reach(hint);
            if d <= best {
                (index, best) = (hint, d);
            }
        }
        self.within_out(p, way, over, best, |k| {
            let d = reach(k);
            if d < best || (d == best && k < index) {
                (best, index) = (d, k);
            }
            best
        });
        if index == usize::MAX {
            return None;
        }
        self.side.set(index as u32);
        self.stand_at(skin, p, self.squarest(skin, p, index, best, reach))
    }
    /// The side that this sheet has in a hollow over a flat face of the other sheet (`face`: how
    /// `p` stands to that), where its `own` nearest place is no such side. A hollow over a face
    /// lies in front of it, between it and what stands out of it. A flat face of this sheet that
    /// lies level with that face, or behind it, or faces the same way a little before it, bounds
    /// no hollow over it: such is a part's own floor at the foot of its wall, where the other part
    /// lies in that floor with its top flush, or a little higher, or a little lower. The side is
    /// then the wall: the nearest face of this sheet that does stand out of the other's, if a
    /// fillet reaches from the one to the other (`reach`: how wide it can be here at most).
    fn over(
        &self,
        roofs: &Roofs,
        p: V,
        own: &Stand,
        face: &Stand,
        reach: impl FnOnce() -> f32,
    ) -> Option<(Stand, f32)> {
        let skin = roofs.skin;
        let flat = |s: &Stand| skin.guides[s.tri as usize].flat;
        if !flat(own) || !flat(face) {
            return None;
        }
        // (On most faces nothing of another part stands.)
        let meeting = roofs.meeting(
            *roofs
                .within
                .get(face.tri as usize)
                .filter(|&&f| f != NONE)?,
        );
        if meeting.is_empty() {
            return None;
        }
        let plane = &skin.tris[face.tri as usize];
        let level = dot(plane.n, plane.p[0]) + OUT * skin.h;
        // The sheet's own nearest place: straight back along the way it is carried. Whether
        // another side counts hangs on that place alone, never on where the triangle it lies in
        // happens to end, nor on which of two faces that meet in it the place is told from.
        // Level with the other's face or behind it, the place bounds no hollow over that face,
        // and the other side counts in full. Before it, the other side counts as far as a face
        // that the place lies on runs side by side with the other's face: the own triangle's, and
        // where the place is on an edge or a corner of that, the faces that meet it there (round
        // the rim of a floor the place is the rim's edge, whether told from the floor or from the
        // rim's own face).
        let place = add(p, own.normal, -own.distance);
        let counts = if dot(plane.n, place) <= level {
            1.
        } else {
            let t = own.tri as usize;
            let beside = |n: V| 1. - ease(opening(n, plane.n) / BESIDE_FACE);
            let mut counts = beside(skin.tris[t].n);
            let (weights, _) = foot(p, &skin.tris[t], &skin.guides[t]);
            let corners = skin.guides[t].corners;
            let on = |u: usize| {
                let there = skin.guides[u].corners;
                (0..3).all(|c| weights[c] <= 1e-6 || there.contains(&corners[c]))
            };
            if counts < 1. && weights.iter().any(|&w| w <= 1e-6) {
                let first = (0..3).find(|&c| weights[c] > 1e-6).unwrap_or(0);
                for &slot in skin.around.at(corners[first]) {
                    let u = slot as usize / 3;
                    if u != t
                        && on(u)
                        && skin.guides[u].flat
                        && self.ids.binary_search(&(u as u32)).is_ok()
                    {
                        counts = counts.max(beside(skin.tris[u].n));
                    }
                }
            }
            counts
        };
        if counts <= 0. {
            return None;
        }
        // (`p` stands before the side: it is no nearer to it than nothing.)
        let most = face.distance + reach();
        if most <= 0. {
            return None;
        }
        // (Nor is a search worth while where none of them can be the side: where each is out of
        // reach, or `p` stands behind all of it, or it lies in the own triangle's plane, or it
        // goes through the own nearest place. `standing_out` says so of every triangle by itself;
        // here it is said of a whole face at once, and only where it holds for every triangle
        // the face can have.)
        let (h, floor) = (skin.h, &skin.tris[own.tri as usize]);
        let may = |met: &Met| {
            let wall = &roofs.faces[met.face as usize];
            let [lo, hi] = roofs.extents[met.face as usize];
            let corner = |i: usize| -> V { std::array::from_fn(|k| [lo, hi][i >> k & 1][k]) };
            let far = |q: V| (0..8).map(|i| sq(sub(corner(i), q))).fold(0., f32::max);
            let slack = |q: V| wall.off + wall.spread * far(q).sqrt();
            let near = |k: usize| (lo[k] - p[k]).max(p[k] - hi[k]).max(0.);
            let level = |i: usize| dot(floor.n, sub(corner(i), floor.p[0])).abs() < 0.002 * h;
            sq([near(0), near(1), near(2)]) <= most * most
                && dot(wall.way, sub(p, wall.place)) + slack(p) > 0.
                && !(dot(wall.way, floor.n) - wall.spread > 0.99999 && (0..8).all(level))
                && dot(sub(place, wall.place), wall.way).abs() + slack(place) >= 0.02 * h
        };
        if !meeting.iter().any(may) {
            return None;
        }
        let met = |t: u32| {
            let lies = roofs.within[t as usize];
            let met = meeting.binary_search_by_key(&lies, |met| met.face);
            met.map_or(0., |at| meeting[at].counts)
        };
        let side = self.standing_out(skin, p, (plane.n, level), (own.tri, place), most, met)?;
        // The next node looks for its nearest place from this node's, as ever.
        Some((
            Stand {
                hint: own.hint,
                ..side
            },
            counts * met(side.tri),
        ))
    }
    /// How `p` stands to one of the sheet's triangles.
    fn stand_at(&self, skin: &Skin, p: V, index: u32) -> Option<Stand> {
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
    /// The place nearest to `p` on the part of the sheet that lies no further than `within` from
    /// its curve, the normal there, and its triangle (begun from a likely one). `far` says how far
    /// a way is: its length, or one that counts for more along the curve.
    fn beside(
        &self,
        skin: &Skin,
        p: V,
        within: f32,
        far: impl Fn(V) -> V,
        hint: u32,
    ) -> Option<(V, V, u32)> {
        let nearest = |k: usize| {
            let (t, along) = (self.ids[k] as usize, self.along[k]);
            let corners = skin.tris[t].p.map(|corner| far(sub(corner, p)));
            let weights = if self.torn[k] {
                skin.part(t, p, |level| self.wanted(level))?.0
            } else {
                closest(corners)
            };
            // (Where the curve passes through a triangle itself, its corners all lie some way off
            // and say nothing of the places between them.)
            if self.through[k] || dot(weights, along) <= within {
                return Some((weights, sq(mixed(corners, weights))));
            }
            // The part ends within this triangle, on a line across it.
            let mut ends = (0..3).filter_map(|a| {
                let b = (a + 1) % 3;
                let mut weights = [0.; 3];
                weights[b] = (within - along[a]) / (along[b] - along[a]);
                weights[a] = 1. - weights[b];
                ((along[a] <= within) != (along[b] <= within)).then_some(weights)
            });
            let ends = [ends.next()?, ends.next()?];
            let (away, part) = from_segment([0.; 3], ends.map(|w| mixed(corners, w)));
            Some((add(ends[0], sub(ends[1], ends[0]), part), away * away))
        };
        let reach = |k: usize| nearest(k).map_or(f32::MAX, |(_, away)| away);
        let index = self.search(skin, p, hint, reach);
        let tri = *self.ids.get(index as usize)? as usize;
        let foot = mixed(skin.tris[tri].p, nearest(index as usize)?.0);
        let (tri, guide) = (&skin.tris[tri], &skin.guides[tri]);
        if guide.flat {
            return Some((foot, tri.n, index));
        }
        let there = bent::bent(foot, tri, guide);
        Some((there.point, there.normal, index))
    }
}
fn mixed(corners: [V; 3], weights: V) -> V {
    let mix = |a: usize| (0..3).map(|c| weights[c] * corners[c][a]).sum();
    std::array::from_fn(mix)
}
/// The place of a triangle nearest to nothing, by the weights of its corners.
fn closest([a, b, c]: [V; 3]) -> V {
    let (ab, ac) = (sub(b, a), sub(c, a));
    let [(a1, a2), (b1, b2), (c1, c2)] = [a, b, c].map(|p| (-dot(ab, p), -dot(ac, p)));
    let across = [b1 * c2 - c1 * b2, c1 * a2 - a1 * c2, a1 * b2 - b1 * a2];
    let share = |from: f32, to: f32| from / (from - to).max(f32::MIN_POSITIVE);
    if a1 <= 0. && a2 <= 0. {
        return [1., 0., 0.];
    }
    if b1 >= 0. && b2 <= b1 {
        return [0., 1., 0.];
    }
    if across[2] <= 0. && a1 >= 0. && b1 <= 0. {
        let t = share(a1, b1);
        return [1. - t, t, 0.];
    }
    if c2 >= 0. && c1 <= c2 {
        return [0., 0., 1.];
    }
    if across[1] <= 0. && a2 >= 0. && c2 <= 0. {
        let t = share(a2, c2);
        return [1. - t, 0., t];
    }
    if across[0] <= 0. && b2 >= b1 && c1 >= c2 {
        let t = share(b2 - b1, c2 - c1);
        return [0., 1. - t, t];
    }
    let whole = across.iter().sum::<f32>().max(f32::MIN_POSITIVE);
    across.map(|part| part / whole)
}

/// One hollow curve: its crossings, how wide a fillet the overlap of its two sheets allows at the
/// two ends of each, and the sheets.
struct Curve {
    index: u32,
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

/// How far two stretches lie apart, squared.
fn stretches([p, q]: [V; 2], [r, s]: [V; 2]) -> f32 {
    let (u, v, w) = (sub(q, p), sub(s, r), sub(p, r));
    let (a, b, c, e, f) = (sq(u), dot(u, v), dot(u, w), sq(v), dot(v, w));
    let whole = a * e - b * b;
    // Where along each the two lines come nearest: and where that is past an end, that end.
    let mut i = if whole > 1e-9 * a * e {
        ((b * f - c * e) / whole).clamp(0., 1.)
    } else {
        0.
    };
    let mut j = if e > 0. { (b * i + f) / e } else { 0. };
    if !(0. ..=1.).contains(&j) {
        j = j.clamp(0., 1.);
        i = if a > 0. {
            ((b * j - c) / a).clamp(0., 1.)
        } else {
            0.
        };
    }
    sq(sub(add(p, u, i), add(r, v, j)))
}
/// How far two triangles lie apart, squared: nothing where they cross. (The least of what lies
/// between a corner or an edge of the one and the other: and where an edge goes through the
/// other's plane, between that place and the other.)
fn apart(a: &Triangle, b: &Triangle) -> f32 {
    let mut least = FAR;
    for (one, other) in [(a, b), (b, a)] {
        let high = one.p.map(|p| dot(other.n, sub(p, other.p[0])));
        for i in 0..3 {
            let j = (i + 1) % 3;
            least = least.min(other.distance2(one.p[i]));
            if (high[i] < 0.) != (high[j] < 0.) {
                let along = high[i] / (high[i] - high[j]);
                let through = add(one.p[i], sub(one.p[j], one.p[i]), along);
                least = least.min(other.distance2(through));
            }
        }
    }
    for i in 0..3 {
        for j in 0..3 {
            let (one, other) = ([a.p[i], a.p[(i + 1) % 3]], [b.p[j], b.p[(j + 1) % 3]]);
            least = least.min(stretches(one, other));
        }
    }
    least
}
/// How high a fillet may stand over each flat face of the form.
struct Roofs<'a> {
    skin: &'a Skin<'a>,
    /// All that is seen, and which ways its triangles look.
    seen: &'a Sheet,
    /// Which part of the form each triangle lies on: all that hangs together along the surface;
    /// and of each part, all of it that is seen.
    parts: Vec<u32>,
    whole: Vec<Whole>,
    /// The flat faces, the boxes round them, and which of them each triangle lies in.
    faces: Vec<Face>,
    boxes: Boxes,
    within: Vec<u32>,
    /// The triangles that lie in a face, one face after another.
    lying: Vec<u32>,
    extents: Vec<[V; 2]>,
    /// The flat faces of other parts that a flat face meets, for those asked about (`meeting`).
    meets: RefCell<HashMap<u32, Rc<[Met]>>>,
    /// What stood highest where that was looked for of late: the latest first.
    late: Cell<[u32; LATE]>,
    /// What the search has done, counted in the tests alone: the triangles it looked at, and how
    /// often it went through a part's boxes.
    #[cfg(test)]
    work: Cell<[u64; 2]>,
}
/// The seen triangles of one part (their places in the seen sheet), with their boxes and those of
/// the ways they look.
const LATE: usize = 6;
struct Whole {
    part: u32,
    seen: Vec<u32>,
    boxes: Boxes,
    looks: Boxes,
}
/// A flat face of another part that stands on a face, and how far it counts as standing on it.
struct Met {
    face: u32,
    counts: f32,
}
struct Face {
    place: V,
    way: V,
    /// How bent it is, of what still counts as flat.
    bent: f32,
    part: u32,
    /// Its triangles: which of `Roofs::lying`.
    tris: Range<u32>,
    /// How far at most a corner of its triangles lies off the plane through `place`, and how far
    /// at most one of them looks from `way`.
    off: f32,
    spread: f32,
}
impl<'a> Roofs<'a> {
    fn new(skin: &'a Skin<'a>, seen: &'a Sheet) -> Self {
        let count = skin.tris.len();
        // Every triangle that hangs together with others takes the number of the first of them.
        let gathered = |joins: &dyn Fn(usize, usize) -> bool| {
            let mut of = vec![NONE; count];
            let mut queue = Vec::new();
            for first in 0..count {
                if of[first] != NONE || !joins(first, first) {
                    continue;
                }
                of[first] = first as u32;
                queue.push(first);
                while let Some(t) = queue.pop() {
                    for &corner in &skin.guides[t].corners {
                        for &slot in skin.around.at(corner) {
                            let next = slot as usize / 3;
                            if of[next] == NONE && joins(first, next) {
                                of[next] = first as u32;
                                queue.push(next);
                            }
                        }
                    }
                }
            }
            of
        };
        let parts = gathered(&|_, _| true);
        // How far a triangle's smooth surface turns off its plane, of what still counts as flat.
        let bent = |t: usize| {
            let (guide, n) = (&skin.guides[t], skin.tris[t].n);
            let off = guide.bend.map(|bend| sq(sub(bend, n)));
            off[0].max(off[1]).max(off[2]).sqrt() / FLAT
        };
        let level = |first: usize, t: usize| {
            let (face, tri) = (&skin.tris[first], &skin.tris[t]);
            let mut off = tri.p.iter().map(|&p| dot(face.n, sub(p, face.p[0])).abs());
            bent(t) < 1.
                && !tri.is_line()
                && dot(face.n, tri.n) > 0.9
                && off.all(|off| off < 0.02 * skin.h)
        };
        let of = gathered(&level);
        let mut known = HashMap::<u32, usize>::new();
        let (mut faces, mut boxes) = (Vec::<Face>::new(), Vec::<[V; 2]>::new());
        let mut within = vec![NONE; count];
        for (t, &first) in of.iter().enumerate().filter(|(_, &first)| first != NONE) {
            let tri = &skin.tris[t];
            let face = *known.entry(first).or_insert_with(|| {
                boxes.push([[FAR; 3], [-FAR; 3]]);
                faces.push(Face {
                    place: tri.p[0],
                    way: tri.n,
                    bent: 1.,
                    part: parts[t],
                    tris: 0..0,
                    off: 0.,
                    spread: 0.,
                });
                faces.len() - 1
            });
            within[t] = face as u32;
            faces[face].bent = faces[face].bent.min(bent(t));
            let (place, way) = (faces[face].place, faces[face].way);
            let off = tri.p.map(|corner| dot(way, sub(corner, place)).abs());
            faces[face].off = off.into_iter().fold(faces[face].off, f32::max);
            faces[face].spread = faces[face].spread.max(sq(sub(tri.n, way)).sqrt());
            boxes[face] = box_of([boxes[face], tri.extent()].into_iter());
        }
        let lies = |t: &u32| within[*t as usize] != NONE;
        let mut lying: Vec<u32> = (0..count as u32).filter(lies).collect();
        lying.sort_by_key(|&t| within[t as usize]);
        let mut from = 0;
        for (i, face) in faces.iter_mut().enumerate() {
            let its = |t: &&u32| within[**t as usize] == i as u32;
            let to = from + lying[from..].iter().take_while(its).count();
            face.tris = from as u32..to as u32;
            from = to;
        }
        let mut whole = Vec::<Whole>::new();
        let mut known = HashMap::<u32, usize>::new();
        for (k, &t) in seen.ids.iter().enumerate() {
            let part = parts[t as usize];
            let which = *known.entry(part).or_insert_with(|| {
                whole.push(Whole {
                    part,
                    seen: Vec::new(),
                    boxes: Boxes::of(&[]),
                    looks: Boxes::of(&[]),
                });
                whole.len() - 1
            });
            whole[which].seen.push(k as u32);
        }
        for one in &mut whole {
            let tris = one
                .seen
                .iter()
                .map(|&k| &skin.tris[seen.ids[k as usize] as usize]);
            one.boxes = Boxes::of(&tris.clone().map(|tri| tri.extent()).collect::<Vec<_>>());
            one.looks = Boxes::of(&tris.map(|tri| [tri.n; 2]).collect::<Vec<_>>());
        }
        Self {
            skin,
            seen,
            parts,
            whole,
            faces,
            boxes: Boxes::of(&boxes),
            extents: boxes,
            within,
            lying,
            meets: RefCell::new(HashMap::new()),
            late: Cell::new([NONE; LATE]),
            #[cfg(test)]
            work: Cell::new([0; 2]),
        }
    }
    #[cfg(test)]
    fn did(&self, which: usize) {
        let mut work = self.work.get();
        work[which] += 1;
        self.work.set(work);
    }
    /// Whether a node's two nearest places lie on flat faces that all but run side by side and
    /// within a step of one plane, on one of which something of another part stands.
    fn level_under_a_wall(&self, p: V, stands: [Stand; 2]) -> bool {
        let skin = self.skin;
        let face = |s: &Stand| {
            let face = self.within.get(s.tri as usize).copied()?;
            (face != NONE && skin.guides[s.tri as usize].flat).then_some(face)
        };
        let [Some(a), Some(b)] = [face(&stands[0]), face(&stands[1])] else {
            return false;
        };
        let [m, n] = stands.map(|s| skin.tris[s.tri as usize].n);
        let [one, other] = stands.map(|s| add(p, s.normal, -s.distance));
        opening(m, n) < BESIDE_FACE
            && dot(m, sub(one, other)).abs() < skin.h
            && (!self.meeting(a).is_empty() || !self.meeting(b).is_empty())
    }
    /// The flat faces of other parts that stand on a flat face, each with how far it counts as
    /// standing on it: in full where what stands out of the face's plane comes within a tenth of a
    /// step of the face, not at all from two steps off. A wall is a side of the hollow over
    /// another part's face where it stands on that face. Where the face ends a little way off, the
    /// corner at the wall's foot is the wall's own part's, and the wall has nothing of the other
    /// part to be rounded into there. (The fillet under the corner's middle is all but gone a step
    /// off already: a side that counts for half leaves a fiftieth of it.) In the order of the
    /// faces.
    fn meeting(&self, face: u32) -> Rc<[Met]> {
        if let Some(kept) = self.meets.borrow().get(&face) {
            return kept.clone();
        }
        let (skin, h) = (self.skin, self.skin.h);
        let of = |face: usize| {
            let tris = &self.faces[face].tris;
            &self.lying[tris.start as usize..tris.end as usize]
        };
        let apart_boxes = |[lo, hi]: [V; 2], [low, high]: [V; 2]| {
            let off = |k: usize| (lo[k] - high[k]).max(low[k] - hi[k]).max(0.);
            sq([off(0), off(1), off(2)])
        };
        let (near, most) = (0.1 * h, 2.1 * h);
        let (floor, extent) = (&self.faces[face as usize], self.extents[face as usize]);
        let part = floor.part;
        let out = |c: &V| dot(floor.way, sub(*c, floor.place)) > OUT * h;
        let mut found = Vec::new();
        for (other, &there) in self.extents.iter().enumerate() {
            if self.faces[other].part == part || apart_boxes(extent, there) >= most * most {
                continue;
            }
            let mut gap = most * most;
            let stands: Vec<_> = of(other).iter().map(|&b| &skin.tris[b as usize]).collect();
            let stands: Vec<_> = stands.into_iter().filter(|b| b.p.iter().any(out)).collect();
            'all: for &a in of(face as usize) {
                let a = &skin.tris[a as usize];
                if apart_boxes(a.extent(), there) >= gap {
                    continue;
                }
                for &b in &stands {
                    if apart_boxes(a.extent(), b.extent()) < gap {
                        gap = gap.min(apart(a, b));
                        if gap <= near * near {
                            break 'all;
                        }
                    }
                }
            }
            let counts = 1. - ease((gap.sqrt() - near) / (2. * h));
            if counts > 0. {
                found.push(Met {
                    face: other as u32,
                    counts,
                });
            }
        }
        let found: Rc<[Met]> = found.into();
        self.meets.borrow_mut().insert(face, found.clone());
        found
    }
    /// How high the highest corner of a triangle stands over a face: what a fillet so wide has to
    /// reach up to there.
    fn over(&self, t: u32, face: &Face, wide: f32) -> f32 {
        let tri = &self.skin.tris[t as usize];
        let [a, b, c] = tri.p.map(|p| dot(face.way, sub(p, face.place)));
        let top = a.max(b).max(c);
        if top <= 0.002 * self.skin.h {
            return 0.;
        }
        top + deeper(-dot(face.way, tri.n), wide)
    }
    /// How high over a face a fillet so wide may stand at `p`: as high as it does against a
    /// triangle of these parts that stands over the face, begun from the height `from` that goes
    /// with the triangle's part. `best` is found already, and `enough` is the most.
    fn rise(
        &self,
        p: V,
        face: &Face,
        parts: [u32; 3],
        from: [f32; 3],
        [wide, best, enough]: [f32; 3],
    ) -> f32 {
        let (level, back) = (dot(face.way, face.place), face.way.map(|w| -w));
        let (best, root) = (Cell::new(best), wide.sqrt());
        let found = Cell::new(NONE);
        // What a triangle of the seen sheet lifts, if it is no further than `least`, squared.
        let look = |k: usize, least: f32, from: f32| {
            #[cfg(test)]
            self.did(0);
            let t = self.seen.ids[k];
            let over = self.over(t, face, wide);
            if over <= best.get() {
                return;
            }
            // (No nearer than its box, nor than its plane: so most need no more than that.)
            let tri = &self.skin.tris[t as usize];
            let off = dot(tri.n, sub(p, tri.p[0]));
            let least = least.max(off * off).sqrt();
            if from + reaching(root, least) <= best.get() {
                return;
            }
            let far = self.seen.away(self.skin, k, p).sqrt();
            let there = over.min(from + reaching(root, far));
            if there > best.get() {
                best.set(there);
                found.set(k as u32);
            }
        };
        // Those of late first: where the triangles are small the nearest seldom stands high
        // enough, but one that did near by does, and then there is nothing to search for.
        let late = self.late.get();
        let latest = |found: u32| {
            if found != NONE && found != late[0] {
                let mut late = late;
                let at = late.iter().position(|&k| k == found).unwrap_or(LATE - 1);
                late.copy_within(0..at, 1);
                late[0] = found;
                self.late.set(late);
            }
        };
        for k in late {
            let Some(&t) = self.seen.ids.get(k as usize) else {
                break;
            };
            let of = self.parts[t as usize];
            if let Some(which) = parts.iter().position(|&part| part == of) {
                // (No further off than the search below would look, or the answer would hang
                // on which nodes were asked before this one.)
                let [lo, hi] = self.skin.tris[t as usize].extent();
                let near = |a: usize| (lo[a] - p[a]).max(p[a] - hi[a]).max(0.);
                let away = 0.99999 * sq([near(0), near(1), near(2)]);
                let most = (root - (best.get() - from[which]).max(0.).sqrt())
                    .max(0.)
                    .powi(4);
                if away > most {
                    continue;
                }
                look(k as usize, 0., from[which]);
                if best.get() >= enough {
                    latest(found.get());
                    return enough;
                }
            }
        }
        for (which, &part) in parts.iter().enumerate() {
            // (Each part once. One that makes no fillet here lifts nothing.)
            if parts[..which].contains(&part) || from[which] <= -0.5 * FAR {
                continue;
            }
            let Some(whole) = self.whole.iter().find(|whole| whole.part == part) else {
                continue;
            };
            let from = from[which];
            let reach = || {
                if best.get() >= enough {
                    -1.
                } else {
                    (root - (best.get() - from).max(0.).sqrt()).max(0.).powi(4)
                }
            };
            let some = |layer: usize, i: usize| {
                let tops = whole.boxes.layers[layer][i].along(face.way);
                let looks = whole.looks.layers[layer][i].along(back);
                std::array::from_fn(|k| {
                    let top = tops[k] - level;
                    top > 0. && top + deeper(looks[k], wide) > best.get()
                })
            };
            #[cfg(test)]
            self.did(1);
            whole.boxes.near(some, p, reach(), |i, least| {
                look(whole.seen[i] as usize, least, from);
                reach()
            });
        }
        latest(found.get());
        best.get().min(enough)
    }
}
/// How far up a fillet reaches against what stands so far off (`root`: the root of its width).
fn reaching(root: f32, far: f32) -> f32 {
    let reach = (root - far.max(0.).sqrt()).max(0.);
    reach * reach
}
/// A part that looks back at a face (`looks`: how squarely) ends what is filled between them, but
/// there the clay goes on: with the roof just in its own face, it would have next to no depth where
/// the fillet meets the part. (In full from 18 degrees off looking straight back, and from 37 a
/// little.)
fn deeper(looks: f32, wide: f32) -> f32 {
    wide * ease((looks - 0.8) / 0.15)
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
#[derive(Clone, Copy)]
struct Touch {
    node: u32,
    /// Which of the curves this is.
    curve: u32,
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

/// The lesser of two distances, rounded with a fillet of this width.
fn filled(a: f32, b: f32, width: f32) -> f32 {
    let lap = (width - (a - b).abs()).max(0.);
    a.min(b) - lap * lap / (4. * width).max(f32::MIN_POSITIVE)
}
/// The least of the distances to several sheets, rounded where a hollow lies between two of
/// them: over every mix of the sheets, the mix's distance less `width` for each pair's share. For
/// two it is the usual smooth union, min(a, b) - (width - |a - b|)^2 / (4 width); for three that
/// meet at one place it is as smooth, in whatever order they come.
fn rounded(distances: &[f32], width: impl Fn(usize, usize) -> f32) -> f32 {
    roofed(distances, width, |_, least| least)
}
/// The same, where each two keep below a roof of their own: `floor`, the least that the distance
/// can be between them (or what is given with them, if it is no more than that). Another two that
/// meet at this place neither lift it nor press on it. Where a third sheet comes to two that
/// share a roof, the three together are no more than that roof rounded with the third, and what
/// the third adds keeps under a roof too: `floor` of the two and then the third. A post through
/// two blocks that lie flush has a fillet on their one flat face, and nothing rises from it where
/// the edge of the one lies in the face of the other.
fn roofed(
    distances: &[f32],
    width: impl Fn(usize, usize) -> f32,
    floor: impl Fn(&[usize], f32) -> f32,
) -> f32 {
    let mut least = distances.iter().copied().fold(FAR, f32::min);
    mixes(distances, width, floor, least, |_, distance, _| {
        least = least.min(distance);
        least
    });
    least
}
/// Tells of every two of these sheets, and of every three, how far the clay is that they come to,
/// and how much of it is there by them alone: of two, what is filled between them; of three, what
/// they add to that of any two of them. Only of what comes nearer than `most`: at first what is
/// given, then what `each` returns.
fn mixes(
    distances: &[f32],
    width: impl Fn(usize, usize) -> f32,
    floor: impl Fn(&[usize], f32) -> f32,
    mut most: f32,
    mut each: impl FnMut(&[usize], f32, f32) -> f32,
) {
    let count = distances.len();
    for i in 0..count {
        for j in i + 1..count {
            let (a, b) = (distances[i], distances[j]);
            let lap = filled(a, b, width(i, j));
            if lap < most {
                let mix = lap.max(floor(&[i, j], lap));
                most = each(&[i, j], mix, a.min(b) - mix);
            }
        }
    }
    for i in 0..count {
        for j in i + 1..count {
            for l in j + 1..count {
                let (x, y, z) = (width(i, j), width(i, l), width(j, l));
                // (Three of which two have no hollow between them are their pairs and no more.)
                if x.min(y).min(z) <= 0. {
                    continue;
                }
                let [a, b, c] = [distances[i], distances[j], distances[l]];
                // The three as they would be with no roof over any two of them: the least of
                // the pairs, or less than those.
                let pairs = [filled(a, b, x), filled(a, c, y), filled(b, c, z)];
                let mut mix = pairs[0].min(pairs[1]).min(pairs[2]);
                // Shares u of the first and v of the second, the rest of the third, where the
                // mix's distance is level: y + ... from its two slopes.
                let (p, q, r) = (2. * y, y + z - x, 2. * z);
                let (s, t) = (y + c - a, z + c - b);
                let whole = p * r - q * q;
                if whole > 1e-6 * p * r {
                    let (u, v) = ((s * r - t * q) / whole, (p * t - q * s) / whole);
                    let w = 1. - u - v;
                    if u > 0. && v > 0. && w > 0. {
                        mix = mix.min(u * a + v * b + w * c - x * u * v - y * u * w - z * v * w);
                    }
                }
                if mix >= most {
                    continue;
                }
                // Each two under their own roof, rounded with the third: whichever two are taken
                // first, the three come to no more than that. (A roof of two that is no more than
                // what those two come to by themselves holds the three down no further.) And what
                // the third adds to the two keeps under a roof too, asked for that way of taking
                // them.
                let two = [[i, j], [i, l], [j, l]];
                let [f, g, e] = [0, 1, 2].map(|k| pairs[k].max(floor(&two[k], pairs[k])));
                let ways = [
                    (f, [i, j, l], filled(f, c, y.max(z))),
                    (g, [i, l, j], filled(g, b, x.max(z))),
                    (e, [j, l, i], filled(e, a, x.max(y))),
                ];
                for (_, _, met) in ways {
                    mix = mix.max(met);
                }
                // (Held down no further than the way that holds them least: what one way of
                // taking them may fill, they may.)
                let mut lift = FAR;
                for (held, of, met) in ways {
                    if lift > mix && mix < most {
                        lift = lift.min(held.min(floor(&of, met.max(mix))));
                    }
                }
                mix = mix.max(lift.min(most));
                if mix >= most {
                    continue;
                }
                most = each(&[i, j, l], mix, f.min(g).min(e) - mix);
            }
        }
    }
}

/// Lays the fillets into the plain form. Returns the nodes that they turned to clay.
pub(super) fn lay(
    vol: &mut Volume,
    tris: &[Triangle],
    guides: &[GuideTriangle],
    winding: &[i16],
    skins: &Skins,
) -> Vec<usize> {
    if skins.whole() {
        return Vec::new();
    }
    let skin = Skin::new(tris, guides, skins, vol.h);
    let seen = Sheet::seen(&skin);
    let mut marks = vec![0u64; vol.dist.len().div_ceil(64)];
    let mut far = [0, 1].map(|_| vec![f32::MAX; skin.around.start.len()]);
    let mut touches = Vec::new();
    let hollows = skins.creases.iter().filter(|c| c.outside == Some(0));
    let widest = hollows.map(|c| c.width).fold(0., f32::max);
    let curves = curves(&skin, &skins.creases, &skins.links, widest, &mut far);
    let roofs = Roofs::new(&skin, &seen);
    for curve in curves.iter().filter(|c| c.blend > 0.) {
        flood(vol, &roofs, curve, &mut marks, &mut touches);
    }
    touches.sort_by_key(|t| t.node);
    meet(vol, &roofs, &curves, &mut touches);
    let every = 0..touches.len();
    for curve in &curves {
        curve.have_a_say(vol, &roofs, every.clone(), &mut touches);
    }
    clear(vol, &skin, &seen, winding);
    let changed = settle(vol, &roofs, winding, touches);
    let laid = crumbs::tidy(vol, &changed, &mut marks);
    hold(vol, &changed);
    spread(vol, changed.into_iter().map(|c| c.0).collect());
    laid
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
    // At a sharp fold of short cells there are hundreds of less than half a step in all. There they
    // change nothing that the grid could show, and each takes as long to lay as a long one. (A few
    // do count: many bars through one place cross each other in curves as short as that. So the
    // crowd is counted among hollows that hang together: a fold has no say about bars elsewhere.)
    let short = |curve: &Vec<(u32, bool)>| {
        let long = curve.iter().map(|&(i, _)| creases[i as usize].long());
        long.sum::<f32>() < 0.5 * skin.h
    };
    let runs = skins::runs(creases, links, 0);
    let run = |curve: &Vec<(u32, bool)>| runs[curve[0].0 as usize].0;
    let mut crowds = HashMap::<u32, usize>::new();
    for curve in groups.values().filter(|curve| short(curve)) {
        *crowds.entry(run(curve)).or_default() += 1;
    }
    let crowded = |curve: &Vec<(u32, bool)>| crowds[&run(curve)] > MANY;
    let mut curves: Vec<_> = groups
        .into_values()
        .filter(|curve| !short(curve) || !crowded(curve))
        .filter_map(|pieces| Curve::new(skin, creases, &pieces, &joints, &lips, widest, far))
        .collect();
    for (index, curve) in (0..).zip(&mut curves) {
        curve.index = index;
    }
    curves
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
            let sheets = [0, 1].map(|s| {
                Sheet::side(
                    skin,
                    &feet[s],
                    &reached[s],
                    most,
                    &far[s],
                    &far[1 - s],
                    s == 0,
                )
            });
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
        let measured = |i: usize| {
            let normals = [0, 1].map(|s| {
                let t = feet[s][i].0 as usize;
                bent::bent(middles[i], &skin.tris[t], &skin.guides[t]).normal
            });
            lap(skin, &sheets, middles[i], normals, blend)
        };
        let mut deep = vec![0.; pieces.len()];
        for run in runs(pieces, &middles, joints) {
            for (&(i, _), width) in run.places.iter().zip(run.widths(h, measured)) {
                deep[i] = width;
            }
        }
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
        let outs = pieces
            .iter()
            .map(|&(i, _)| creases[i as usize].out)
            .collect();
        let extents: Vec<_> = ends
            .iter()
            .map(|e: &[V; 2]| box_of(e.iter().map(|&p| [p; 2])))
            .collect();
        Some(Self {
            index: 0,
            ends,
            outs,
            allowed,
            boxes: Eight::of(&extents).0,
            blend,
            sheets,
            widest,
            further,
        })
    }
}

/// Crossings of a curve in the order in which it runs through them, each with how far along it its
/// middle lies.
struct Run {
    places: Vec<(usize, f32)>,
    /// Whether the last is joined to the first.
    closed: bool,
}
/// A curve's runs: from its one end to the other, or once round. (Where it branches, what is left
/// over is a run of its own.)
fn runs(pieces: &[(u32, bool)], middles: &[V], joints: &[(u32, u32)]) -> Vec<Run> {
    let place: HashMap<u32, usize> = pieces.iter().map(|p| p.0).zip(0..).collect();
    let mut beside = vec![Vec::new(); pieces.len()];
    for (i, j) in joints {
        if let (Some(&i), Some(&j)) = (place.get(i), place.get(j)) {
            beside[i].push(j);
            beside[j].push(i);
        }
    }
    let mut left = vec![true; pieces.len()];
    let mut runs = Vec::new();
    let ends = (0..pieces.len()).filter(|&i| beside[i].len() < 2);
    for first in ends.chain(0..pieces.len()) {
        if !left[first] {
            continue;
        }
        left[first] = false;
        let mut places = vec![(first, 0.)];
        let mut here = (first, 0.);
        while let Some(&next) = beside[here.0].iter().find(|&&j| left[j]) {
            left[next] = false;
            let step = sq(sub(middles[next], middles[here.0])).sqrt();
            here = (next, here.1 + step);
            places.push(here);
        }
        let closed = places.len() > 2 && beside[here.0].contains(&first);
        runs.push(Run { places, closed });
    }
    runs
}
impl Run {
    /// The width at every crossing. It is `measured` at one every few steps, and between them only
    /// where it is greatest, closing in by halves: the greatest widths decide how wide the whole
    /// fillet is, and must not hang on where along the curve the measuring began. The crossings
    /// between have a width between. And a width counts only as far as a neighbour has it too:
    /// where the way to the deepest place leaps from one part of the form to another, a single
    /// crossing can come out twice as deep as all those about it.
    fn widths(&self, h: f32, measured: impl Fn(usize) -> f32) -> Vec<f32> {
        let last = self.places.len() - 1;
        let mut found = vec![None; last + 1];
        let mut from = -FAR;
        for (n, &(i, along)) in self.places.iter().enumerate() {
            if along - from >= APART * h || n == last {
                (found[n], from) = (Some(measured(i)), along);
            }
        }
        let known = |found: &[Option<f32>]| -> Vec<(usize, f32)> {
            let known = found.iter().enumerate();
            known.filter_map(|(n, w)| Some((n, (*w)?))).collect()
        };
        // The widths before and after one of those known.
        let beside = |known: &[(usize, f32)], k: usize| {
            let end = known.len() - 1;
            let round = |open: usize, on: usize| known[if self.closed { on } else { open }].1;
            [
                if k > 0 { known[k - 1].1 } else { round(k, end) },
                if k < end { known[k + 1].1 } else { round(k, 0) },
            ]
        };
        let coarse = known(&found);
        for (k, &here) in coarse.iter().enumerate() {
            let [before, after] = beside(&coarse, k);
            if here.1 < before.max(after) || 0.97 * here.1 <= before.min(after) {
                continue;
            }
            let next = (k + 1).min(coarse.len() - 1);
            let mut about = [coarse[k.max(1) - 1], here, coarse[next]];
            for _ in 0..3 {
                let [a, b, c] = about;
                let [ab, bc] = [(a.0 + b.0) / 2, (b.0 + c.0) / 2].map(|n| {
                    (
                        n,
                        *found[n].get_or_insert_with(|| measured(self.places[n].0)),
                    )
                });
                about = if ab.1 > b.1.max(bc.1) {
                    [a, ab, b]
                } else if bc.1 > b.1 {
                    [b, bc, c]
                } else {
                    [ab, b, bc]
                };
            }
        }
        let known = known(&found);
        let held = |k: usize| {
            let [before, after] = beside(&known, k);
            known[k].1.min(before.max(after))
        };
        let along = |k: usize| self.places[known[k].0].1;
        let mut next = 0;
        let mut width = |n: usize, here: f32| {
            next += usize::from(known[next].0 < n);
            if known[next].0 == n {
                return held(next);
            }
            let [from, to] = [along(next - 1), along(next)];
            let part = (here - from) / (to - from).max(f32::MIN_POSITIVE);
            held(next - 1) + part * (held(next) - held(next - 1))
        };
        let places = self.places.iter().enumerate();
        places.map(|(n, &(_, along))| width(n, along)).collect()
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
    let end = 0.95 * blend;
    let way = |s: usize| add(normals[s].map(|n| n * cosine), normals[1 - s], -1.);
    let length = sq(way(0)).sqrt();
    // (Nor does one of next to nothing: the least numbers there are, made smaller by a stride, are
    // rounded back to what they were, and the way in to it below would never end.)
    if length < 1e-4 || end <= 1e-4 * skin.h {
        return 0.;
    }
    let curve = norm(cross(normals[0], normals[1]));
    let wide = |d: V| add(d, curve, (ALONG - 1.) * dot(d, curve));
    let mut far = 8.;
    while far >= end {
        far /= STRIDE;
    }
    let mut places = [end; 13];
    for place in places.iter_mut().rev().skip(1) {
        *place = far;
        far /= STRIDE;
    }
    let deep = [0, 1].map(|s| {
        let mut hints = [NONE; 2];
        let mut depth = |far: f32| {
            let ahead = add(at, way(s), far / length);
            let within = BESIDE * far;
            let (place, _, on) = sheets[s].beside(skin, ahead, within, |d| d, hints[0])?;
            let (over, normal, under) =
                sheets[1 - s].beside(skin, place, within, wide, hints[1])?;
            hints = [on, under];
            let way = sub(place, over);
            (dot(way, normal) < 0.).then(|| sq(wide(way)).sqrt())
        };
        let mut depth = |far: f32| depth(far).unwrap_or(0.);
        let (mut best, mut most) = (0, 0.);
        for (k, &far) in places.iter().enumerate().rev() {
            // No place lies deeper under the other sheet than it lies far from the curve.
            if most > BESIDE * ALONG * far {
                break;
            }
            let here = depth(far);
            if here >= most {
                (best, most) = (k, here);
            }
        }
        // The deepest place may lie between two of them.
        let mut far = places[best];
        let mut sides = [
            places[best.saturating_sub(1)],
            places[(best + 1).min(places.len() - 1)],
        ];
        for _ in 0..3 {
            let middles = sides.map(|side| 0.5 * (side + far));
            let [a, b] = middles.map(&mut depth);
            if a.max(b) <= most {
                sides = middles;
            } else if a > b {
                sides = [sides[0], far];
                (far, most) = (middles[0], a);
            } else {
                sides = [far, sides[1]];
                (far, most) = (middles[1], b);
            }
        }
        most
    });
    least(DEEPER * deep[0].max(deep[1]), OTHER * deep[0].min(deep[1]))
}

/// Works out one hollow's fillet at every node about it: through the air from the curve as far as
/// the fillet reaches, and the clay close under that.
fn flood(vol: &Volume, roofs: &Roofs, curve: &Curve, marks: &mut [u64], touches: &mut Vec<Touch>) {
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
            let Some(touch) = curve.touch(vol, roofs, node, hints, None) else {
                continue;
            };
            let hints = touch.stands.map(|s| s.hint);
            let [a, b] = touch.stands.map(|s| s.distance);
            let reach = touch.width(curve.blend, h);
            let reaches = reach > (a - b).abs();
            // (Over a flat face in which the other sheet's lies level no fillet reaches, but one
            // may begin again further on, at the foot of a wall that stands on it: see
            // `Sheet::over`. So the way there is gone too, along the face.)
            let near = if reaches {
                rounded(&[a, b], |_, _| reach) < BAND * h
            } else {
                a.min(b) < BAND * h
                    && roofs.level_under_a_wall(vol.world(at[0], at[1], at[2]), touch.stands)
            };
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
        roofs: &Roofs,
        node: u32,
        hints: [u32; 2],
        further: Option<&[Sheet; 2]>,
    ) -> Option<Touch> {
        let skin = roofs.skin;
        let ([nx, ny, _], i, h) = (vol.dims, node as usize, vol.h);
        let p = vol.world(i % nx, i / nx % ny, i / (nx * ny));
        // Within two steps the grid holds the nearest triangle of all.
        let known = (vol.guide[i] & 0x00ff_ffff).checked_sub(1);
        let known = known.filter(|&t| skin.tris[t as usize].distance2(p) <= 4. * h * h);
        let sheets = further.unwrap_or(&self.sheets);
        let a = sheets[0].stand(skin, p, hints[0], known)?;
        let b = sheets[1].stand(skin, p, hints[1], known)?;
        let allowed = OnceCell::new();
        let allowed = || *allowed.get_or_init(|| self.allowed(p));
        let told = |stands: [Stand; 2], counts: f32| -> Option<Touch> {
            // In the air behind a sheet another part of the form lies between, and the hollow is
            // on its far side.
            let before = if vol.dist[i] >= 0. {
                (1. - stands[0].behind) * (1. - stands[1].behind)
            } else {
                1.
            };
            let before = counts * before;
            let say = before * left(self.widest, &stands, h);
            let there = match further {
                Some(_) => say,
                None => before * left(self.blend, &stands, h),
            };
            if there <= 0. {
                return None;
            }
            Some(Touch {
                node,
                curve: self.index,
                before,
                opening: opening(stands[0].normal, stands[1].normal),
                allowed: allowed(),
                asked: self.blend,
                far: sq([stands[0].along, stands[1].along, h]).sqrt(),
                say,
                stands,
            })
        };
        let mut best = told([a, b], 1.);
        // The nearest place of a sheet is one side of the hollow, but for a flat face that bounds
        // none over the other sheet's face (`Sheet::over`): the sheet's side is then what stands
        // out of that face, if that makes the deeper fillet. In the corner at the foot of a wall,
        // over another part's top that lies flush in the wall's own floor, a sheet of wall and
        // floor is nearest at the wall on the wall's side of the corner's middle, and at the
        // floor on the other. With the floor for its side the fillet between wall and top lay on
        // the wall's side alone and ended at the middle in a cliff, a quarter of its width high;
        // and a node on the middle is as near to the one as to the other, so that a hair's move
        // took it across.
        let (wide, asked) = (self.blend.max(self.widest), self.asked(further.is_some()));
        let deep = |touch: &Touch| {
            let [a, b] = touch.stands.map(|s| s.distance);
            rounded(&[a, b], |_, _| touch.width(asked, h))
        };
        for s in 0..2 {
            let (own, face) = ([a, b][s], [a, b][1 - s]);
            // (At its widest a fillet's opening is a little over 1.)
            let reach = || 1.02 * least(wide, allowed());
            let Some((side, counts)) = sheets[s].over(roofs, p, &own, &face, reach) else {
                continue;
            };
            let mut stands = [a, b];
            stands[s] = side;
            best = match (best, told(stands, counts)) {
                (Some(one), Some(other)) if deep(&other) < deep(&one) => Some(other),
                (one, other) => one.or(other),
            };
        }
        best
    }
    /// The width asked for where this curve's fillet is laid: its own, or with its further
    /// sheets the widest.
    fn asked(&self, further: bool) -> f32 {
        if further {
            self.widest
        } else {
            self.blend
        }
    }
    /// Where a wider curve between the same two sheets has its fillet, this one has its say as
    /// well, also past the end of its own (`every` curve's touches).
    fn have_a_say(
        &self,
        vol: &Volume,
        roofs: &Roofs,
        every: Range<usize>,
        touches: &mut Vec<Touch>,
    ) {
        let Some(further) = &self.further else {
            return;
        };
        let own = touches[every.clone()].iter();
        let own = own.filter(|t| t.curve == self.index);
        let mut known: HashSet<u32> = own.map(|t| t.node).collect();
        let mut hints = [NONE; 2];
        for i in every {
            let (node, asked) = (touches[i].node, touches[i].asked);
            if asked <= self.blend || known.contains(&node) {
                continue;
            }
            let Some(touch) = self.touch(vol, roofs, node, hints, Some(further)) else {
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

/// The sheets that these hollows lie between, each once; and between which two of them each lies.
fn sheets_of(here: &[Touch], h: f32) -> (Vec<Stand>, Vec<[usize; 2]>) {
    let mut sheets: Vec<Stand> = Vec::with_capacity(2 * here.len());
    let pairs = here.iter().map(|touch| {
        touch.stands.map(|s| {
            let known = sheets.iter().position(|o| o.same(&s, h));
            known.unwrap_or_else(|| {
                sheets.push(s);
                sheets.len() - 1
            })
        })
    });
    let pairs = pairs.collect();
    (sheets, pairs)
}
/// Whether these are the same two sheets.
fn alike([a, b]: [usize; 2], other: [usize; 2]) -> bool {
    [a, b] == other || [b, a] == other
}

/// All the hollows about one node.
struct About<'a> {
    roofs: &'a Roofs<'a>,
    p: V,
    sheets: Vec<Stand>,
    hollows: Vec<Between>,
    /// The flat faces near by, each with how high over it the node is, and how far from it.
    faces: OnceCell<Vec<(&'a Face, f32, f32)>>,
}
/// One of them: between which two of the sheets it lies, how wide a fillet is asked for there and
/// how wide it is, and how much is left of that so far from its curve.
struct Between {
    pair: [usize; 2],
    asked: f32,
    width: f32,
    left: f32,
}
impl<'a> About<'a> {
    fn new(roofs: &'a Roofs<'a>, p: V, here: &[Touch]) -> Self {
        let h = roofs.skin.h;
        let (sheets, pairs) = sheets_of(here, h);
        let hollows = pairs.iter().zip(here).map(|(&pair, touch)| {
            let same = pairs.iter().zip(here).filter(|(p, _)| alike(**p, pair));
            let asked = agreed(same.map(|p| p.1));
            Between {
                pair,
                asked,
                width: touch.width(asked, h),
                left: touch.left(asked, h),
            }
        });
        let hollows = hollows.collect();
        Self {
            roofs,
            p,
            sheets,
            hollows,
            faces: OnceCell::new(),
        }
    }
    fn mixes(&self, most: f32, each: impl FnMut(&[usize], f32, f32) -> f32) {
        let distances: Vec<f32> = self.sheets.iter().map(|s| s.distance).collect();
        // Of each two sheets, the lower first: the widest of the hollows between them, and their
        // roof. (Two sheets can say how the hollow between them is filled, but never that the clay
        // reaches further than they do: each pair keeps below its own roof.) Told once for each
        // two: every three sheets ask for theirs, and at a sharp fold of short cells some forty
        // come together at one node.
        let count = distances.len();
        let told = vec![Cell::new((0f32, None)); count * count];
        for o in &self.hollows {
            let [i, j] = o.pair;
            let two = &told[i.min(j) * count + i.max(j)];
            two.set((two.get().0.max(o.width), None));
        }
        let width = |i: usize, j: usize| told[i * count + j].get().0;
        let floor = |of: &[usize], least: f32| {
            let &[i, j] = of else {
                // (The first two of a way: as they are rounded under their own roof.)
                let (width, held) = told[of[0] * count + of[1]].get();
                let lap = filled(distances[of[0]], distances[of[1]], width);
                return self.roof(
                    of,
                    OVER[1],
                    least,
                    held.map_or(lap, |held: f32| held.max(lap)),
                );
            };
            let two = &told[i * count + j];
            let floor = two.get().1;
            let floor = floor.unwrap_or_else(|| self.roof(of, OVER[0], least, FAR));
            two.set((two.get().0, Some(floor)));
            floor
        };
        mixes(&distances, width, floor, most, each);
    }
    /// The least that the distance can be between these of the sheets, so that no clay stands
    /// higher over a flat face of theirs than it may; or `least`, if that is no more. `of`: two
    /// sheets, or two and a third that they are rounded with: the last is the one side, the
    /// others the other (`held`: what those two come to under their own roof). Over a face the
    /// clay may stand as a fillet does against a triangle of theirs that stands over the face
    /// near by: the fillet between that triangle and what is on the other side from it, no higher
    /// than the triangle. (Of two distances a and b, a fillet so wide has its surface where their
    /// square roots together are the width's: so far off a triangle, the clay is no deeper than
    /// what is left of the width's root, squared, less the distance to the other side.) So a
    /// post on a flat top has its fillet there, and what a block flush with that top would raise
    /// along its edge is held down; and a wall of the top's own part, further along it, lifts
    /// nothing there, for no fillet between that wall and the block reaches so far. Only a part
    /// that has a hollow with the other side makes a fillet with it: another, near by, lifts
    /// nothing. `over`: how much wider the fillet is taken to be.
    fn roof(&self, of: &[usize], over: f32, least: f32, held: f32) -> f32 {
        let (ours, theirs) = of.split_at(of.len() - 1);
        let across = |o: &&Between| {
            let [a, b] = o.pair;
            ours.contains(&a) && theirs.contains(&b) || ours.contains(&b) && theirs.contains(&a)
        };
        let asked = self.hollows.iter().filter(across).map(|o| o.asked);
        let wide = over * asked.fold(0., f32::max);
        let faces = self.faces.get_or_init(|| self.near());
        let roofs = self.roofs;
        let three = [of[0], of[1], of[of.len() - 1]];
        let stands = three.map(|i| &self.sheets[i]);
        // The faces that the sheets' own feet lie on.
        let own = stands.map(|stand| roofs.faces.get(roofs.within[stand.tri as usize] as usize));
        if wide <= 0. || faces.is_empty() && own.iter().all(Option::is_none) {
            return least;
        }
        let parts = stands.map(|s| roofs.parts[s.tri as usize]);
        // Which of the three are the first side.
        let first = [true, of.len() > 2, false];
        // How far that is which a triangle of each part makes its fillet with: the sheets of the
        // other side that have a hollow with a sheet of that part (with none, it makes no fillet
        // here); and where those are the two of a way, the two as they are rounded.
        let joined = |a: usize, b: usize| {
            let known = |o: &Between| o.pair == [a, b] || o.pair == [b, a];
            self.hollows.iter().any(known)
        };
        let other: [f32; 3] = std::array::from_fn(|k| {
            let mut least = FAR;
            for s in (0..3).filter(|&s| parts[s] == parts[k]) {
                for m in (0..3).filter(|&m| first[m] != first[s] && joined(three[s], three[m])) {
                    let far = stands[m].distance;
                    let far = if of.len() > 2 && first[m] {
                        far.min(held)
                    } else {
                        far
                    };
                    least = least.min(far);
                }
            }
            least
        });
        let root = wide.sqrt();
        let mut floor = least;
        let same = |a: &Face, b: &Face| std::ptr::eq(a, b);
        let theirs = faces
            .iter()
            .filter(|near| !own.iter().flatten().any(|o| same(o, near.0)));
        let theirs = theirs.map(|&(face, above, away)| (face, Some(above), away));
        let ours = (0..3).filter_map(|k| {
            // (Once, where two of the sheets stand on one face. Beside it: how far the foot is
            // from under the place.)
            let face = own[k].filter(|face| !own[..k].iter().flatten().any(|o| same(o, face)))?;
            let above = dot(face.way, sub(self.p, face.place));
            let beside = (stands[k].distance * stands[k].distance - above * above).max(0.);
            Some((face, None, beside.sqrt()))
        });
        // (The sheets' own faces first, then the others from the highest down: once a face
        // holds, those that lie lower have nothing to say.)
        for (face, known, away) in ours.chain(theirs) {
            let above = known.unwrap_or_else(|| dot(face.way, sub(self.p, face.place)));
            if above <= floor {
                if known.is_some() {
                    break;
                }
                continue;
            }
            if !parts.contains(&face.part) {
                continue;
            }
            // Away from a face, and higher over it than a quarter of a width, nothing is filled
            // but what others make: but a face under a sheet's own foot holds at any height. And
            // as a face bends it lets go.
            let up = known.map_or(0., |above| above / wide);
            let out = up.max(away / wide - 0.25);
            let less = 3. * ease(4. * out - 1.) + 0.25 * face.bent;
            let high = above - wide * less;
            if out >= 0.5 || high <= floor || !parts.contains(&face.part) {
                continue;
            }
            let enough = high - floor;
            let from = other.map(|other| above - other);
            let mut best = 0f32;
            for k in (0..3).filter(|&k| other[k] < FAR) {
                // (In the air beside the fillet a sheet's own triangle lifts no less than the two
                // would be rounded there: a roof says no more than the fill it holds down.)
                let far = stands[k].distance;
                let lift = reaching(root, far).max(other[k] - filled(other[k], far, wide));
                best = best.max(roofs.over(stands[k].tri, face, wide).min(from[k] + lift));
            }
            if best < enough {
                best = roofs.rise(self.p, face, parts, from, [wide, best, enough]);
            }
            floor = floor.max(high - best);
        }
        floor
    }
    fn near(&self) -> Vec<(&'a Face, f32, f32)> {
        let (Roofs { faces, boxes, .. }, mut all) = (self.roofs, Vec::new());
        let asked = self.hollows.iter().map(|o| o.asked).fold(0., f32::max);
        let far = 0.75 * OVER[1] * asked;
        boxes.near(
            |_, _| [true; 8],
            self.p,
            far * far,
            |k, _| {
                let above = dot(faces[k].way, sub(self.p, faces[k].place));
                all.push((&faces[k], above, boxes.away(k, self.p)));
                far * far
            },
        );
        // (The highest first: a face that holds leaves those below it nothing to say.)
        all.sort_by(|a, b| b.1.total_cmp(&a.1));
        all
    }
    fn nearest(&self) -> &Stand {
        let nearer = |a: &&Stand, b: &&Stand| a.distance.total_cmp(&b.distance);
        self.sheets.iter().min_by(nearer).unwrap()
    }
    /// How far the clay is that all of them come to. (Further out than two steps it need not be
    /// known.)
    fn distance(&self) -> f32 {
        let (mut least, far) = (self.nearest().distance, 2. * self.roofs.skin.h);
        self.mixes(least.min(far), |_, distance, _| {
            least = least.min(distance);
            least.min(far)
        });
        least
    }
    /// That, and which of them count for it, by themselves or with another two: they add to the
    /// clay, and come to as much of it as any others.
    fn counting(&self) -> (f32, Vec<bool>) {
        let little = 0.02 * self.roofs.skin.h;
        let (mut least, far) = (self.nearest().distance, 2. * self.roofs.skin.h);
        let mut adding = Vec::new();
        self.mixes((least + little).min(far), |of, distance, adds| {
            least = least.min(distance);
            if adds > little {
                adding.push(([of[0], of[1], of[of.len() - 1]], distance));
            }
            (least + little).min(far)
        });
        adding.retain(|a| a.1 < least + little);
        let counts = self.hollows.iter().map(|o| {
            let of = |a: &([usize; 3], f32)| o.pair.iter().all(|i| a.0.contains(i));
            adding.iter().any(of)
        });
        (least, counts.collect())
    }
}

impl Curve {
    /// How this curve stands at a node, if its fillet laps both its sheets there.
    fn lapping(&self, vol: &Volume, roofs: &Roofs, node: u32, hints: [u32; 2]) -> Option<Touch> {
        let touch = self.touch(vol, roofs, node, hints, None)?;
        let [a, b] = touch.stands.map(|s| s.distance);
        (touch.width(self.blend, vol.h) > (a - b).abs()).then_some(touch)
    }
    /// How a node that stands so to two sheets stands to this curve's two, in their order, if its
    /// nearest places on them are the same.
    fn holds(&self, a: Stand, b: Stand) -> Option<[Stand; 2]> {
        let on = |s: usize, stand: Stand| {
            let hint = self.sheets[s].ids.binary_search(&stand.tri).ok()? as u32;
            Some(Stand { hint, ..stand })
        };
        let both = |a, b| Some([on(0, a)?, on(1, b)?]);
        both(a, b).or_else(|| both(b, a))
    }
}
/// Adds to the hollows known of at a node any other that lies between two of their sheets, if it
/// counts there. Where two hollows meet at a third part, the one between their other two sheets
/// may run buried in their clay, so far from here that it never came near by itself.
fn thirds(vol: &Volume, roofs: &Roofs, curves: &[Curve], node: u32, here: &mut Vec<Touch>) {
    let ([nx, ny, _], i, h) = (vol.dims, node as usize, vol.h);
    let p = vol.world(i % nx, i / nx % ny, i / (nx * ny));
    loop {
        let (sheets, pairs) = sheets_of(here, h);
        let has = |i, j| pairs.iter().any(|&p| alike(p, [i, j]));
        let count = sheets.len();
        let two = (0..count).flat_map(|i| (i + 1..count).map(move |j| [i, j]));
        let mut lacking = two
            .filter(|&[i, j]| !has(i, j) && (0..count).any(|k| has(i, k) && has(j, k)))
            .peekable();
        if lacking.peek().is_none() {
            return;
        }
        let mut about = About::new(roofs, p, here);
        let mut might = Vec::new();
        for pair in lacking {
            let [a, b] = pair.map(|i| sheets[i]);
            for curve in curves.iter().filter(|c| c.blend > 0.) {
                let Some(stands) = curve.holds(a, b) else {
                    continue;
                };
                if here.iter().any(|t| t.curve == curve.index) {
                    continue;
                }
                might.push((curve, stands.map(|s| s.hint)));
                let (opening, allowed) = (opening(a.normal, b.normal), curve.allowed(p));
                about.hollows.push(Between {
                    pair,
                    asked: curve.blend,
                    width: opening * least(curve.blend, allowed),
                    left: 1.,
                });
            }
        }
        let known = here.len();
        let counts = about.counting().1.split_off(known);
        let counting = might.iter().zip(counts).filter(|(_, counts)| *counts);
        here.extend(counting.filter_map(|(m, _)| m.0.lapping(vol, roofs, node, m.1)));
        if here.len() == known {
            return;
        }
    }
}

/// A node at which `meet` looks: the hollows that came there by themselves, those that it added,
/// and those that it asked for in vain.
#[derive(Default)]
struct Place<'a> {
    known: &'a [Touch],
    more: Vec<Touch>,
    vain: Vec<u32>,
}
impl Place<'_> {
    fn all(&self) -> Vec<Touch> {
        [self.known, &self.more].concat()
    }
    fn asked(&self, curve: u32) -> bool {
        let there = |t: &Touch| t.curve == curve;
        self.known.iter().any(there) || self.more.iter().any(there) || self.vain.contains(&curve)
    }
}
/// The numbers of the nodes, dealt out to a map's places by one multiplication.
#[derive(Default)]
struct Dealt(u64);
impl std::hash::Hasher for Dealt {
    fn write(&mut self, bytes: &[u8]) {
        for &byte in bytes {
            self.write_u32(u32::from(byte));
        }
    }
    fn write_u32(&mut self, node: u32) {
        self.0 = (self.0 ^ u64::from(node)).wrapping_mul(0x9e37_79b9_7f4a_7c15);
    }
    fn finish(&self) -> u64 {
        self.0
    }
}

/// Carries each of the hollows that lie about one place on as far as it counts there. A hollow's
/// own way round (`flood`) ends a step above its own fillet, and at another part's clay. But where
/// three sheets count together the clay stands higher than any two of them say, by up to a twelfth
/// of the fillet's width; and past a third part that lies in it a hollow goes on. Where it was not
/// known of there, the clay would come to a ragged end. `touches`: by their nodes, as they are left.
fn meet(vol: &Volume, roofs: &Roofs, curves: &[Curve], touches: &mut Vec<Touch>) {
    let runs = || touches.chunk_by(|a, b| a.node == b.node);
    if runs().all(|run| run.len() == 1) {
        return;
    }
    let h = vol.h;
    let [nx, ny, nz] = vol.dims;
    type Places<'a> = HashMap<u32, Place<'a>, std::hash::BuildHasherDefault<Dealt>>;
    let mut places = Places::default();
    let mut queue = Vec::new();
    for known in runs() {
        let mut more = Vec::new();
        if known.len() > 1 {
            let mut all = known.to_vec();
            thirds(vol, roofs, curves, known[0].node, &mut all);
            more.extend(all.drain(known.len()..));
            queue.push(known[0].node);
        }
        let vain = Vec::new();
        places.insert(known[0].node, Place { known, more, vain });
    }
    let mut next = 0;
    while next < queue.len() {
        let i = queue[next] as usize;
        next += 1;
        let at = [i % nx, i / nx % ny, i / (nx * ny)];
        let axes = [(1, nx), (nx, ny), (nx * ny, nz)].into_iter().zip(at);
        let beside = axes.flat_map(|((on, count), at)| {
            let down = (at > 0).then(|| i - on);
            [down, (at + 1 < count).then(|| i + on)]
                .into_iter()
                .flatten()
        });
        // Through the air and the first of the clay, and from there one node deeper.
        if vol.dist[i] < 0. && beside.clone().all(|j| vol.dist[j] < 0.) {
            continue;
        }
        let here = places[&(i as u32)].all();
        let ends = |j: usize| match places.get(&(j as u32)) {
            Some(there) => here.iter().any(|t| !there.asked(t.curve)),
            None => true,
        };
        let beside: Vec<usize> = beside.filter(|&j| ends(j)).collect();
        if beside.is_empty() {
            continue;
        }
        let p = vol.world(at[0], at[1], at[2]);
        let (distance, counts) = About::new(roofs, p, &here).counting();
        if distance >= BAND * h {
            continue;
        }
        for j in beside {
            let there = places.entry(j as u32).or_default();
            let before = there.more.len();
            for (touch, _) in here.iter().zip(&counts).filter(|c| *c.1) {
                if there.asked(touch.curve) {
                    continue;
                }
                let curve = &curves[touch.curve as usize];
                let hints = touch.stands.map(|s| s.hint);
                match curve.lapping(vol, roofs, j as u32, hints) {
                    Some(touch) => there.more.push(touch),
                    None => there.vain.push(touch.curve),
                }
            }
            if there.more.len() > before {
                let mut all = there.all();
                thirds(vol, roofs, curves, j as u32, &mut all);
                there.more = all.split_off(there.known.len());
                queue.push(j as u32);
            }
        }
    }
    let mut more: Vec<Touch> = places.into_values().flat_map(|p| p.more).collect();
    more.sort_unstable_by_key(|t| (t.node, t.curve));
    touches.extend(more);
}

/// Puts the fillets into the grid. Where several hollows meet, their sheets are taken together.
/// Returns the nodes that changed, each with the distance it had.
fn settle(
    vol: &mut Volume,
    roofs: &Roofs,
    winding: &[i16],
    mut touches: Vec<Touch>,
) -> Vec<(usize, f32)> {
    let (skin, seen) = (roofs.skin, roofs.seen);
    let h = vol.h;
    let [nx, ny, _] = vol.dims;
    touches.sort_by_key(|t| t.node);
    let mut changed = Vec::new();
    let mut hint = NONE;
    for here in touches.chunk_by(|a, b| a.node == b.node) {
        let i = here[0].node as usize;
        let plain = vol.dist[i];
        let p = vol.world(i % nx, i / nx % ny, i / (nx * ny));
        let about = About::new(roofs, p, here);
        let (nearer, distance) = (about.nearest(), about.distance());
        let fade = about.hollows.iter().map(|o| o.left).fold(0., f32::max);
        // The form's own distance here. In the clay the grid's may be that of a skin buried in it:
        // there it is the distance to the nearest skin that is seen.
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
        let joined = nearer.distance.max(own) - (nearer.distance - distance);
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

/// Holds the clay beside the surface to what it can be: a node lies no deeper than the nearest air
/// about it lies far, along a line of the grid, across a square of it or across a whole cell. A
/// fillet that ends at once, as at a crisp edge almost level with the other part, leaves such a
/// node as deep as the fillet is thick. A Shell's wall would open there.
fn hold(vol: &mut Volume, changed: &[(usize, f32)]) {
    let [nx, ny, _] = vol.dims;
    for &(i, _) in changed {
        if vol.dist[i] >= -vol.h {
            continue;
        }
        // (Clay never reaches the edge of the grid, so there are nodes all about it.)
        let first = i - 1 - nx * (1 + ny);
        let air = |k: &usize| vol.dist[first + k % 3 + nx * (k / 3 % 3 + ny * (k / 9))] >= 0.;
        let steps = |k: usize| {
            [k % 3, k / 3 % 3, k / 9]
                .into_iter()
                .filter(|&a| a != 1)
                .count()
        };
        if let Some(steps) = (0..27).filter(air).map(steps).min() {
            vol.dist[i] = vol.dist[i].max(-(steps as f32).sqrt() * vol.h);
        }
    }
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
