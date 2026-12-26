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
use std::cell::{Cell, OnceCell};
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
        let (each, blocks) = Eight::of(&all);
        let (blocks, groups) = Eight::of(&blocks);
        let (groups, _) = Eight::of(&groups);
        let mut sheet = Self {
            torn: Vec::new(),
            through: vec![false; ids.len()],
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
    fn within(&self, p: V, most: f32, look: impl FnMut(usize) -> f32) {
        self.among(|_, _| true, p, most, look);
    }
    /// The same, but passes over the eights of triangles (0), and the eights of those (1), that
    /// are not among `some`.
    fn among(
        &self,
        some: impl Fn(usize, usize) -> bool,
        p: V,
        mut most: f32,
        mut look: impl FnMut(usize) -> f32,
    ) {
        let [each, blocks, groups] = &self.boxes;
        for (i, group) in groups.iter().enumerate() {
            for (i, away) in (8 * i..blocks.len()).zip(group.away(p)) {
                if away > most || !some(1, i) {
                    continue;
                }
                for (i, away) in (8 * i..each.len()).zip(blocks[i].away(p)) {
                    if away > most || !some(0, i) {
                        continue;
                    }
                    for (k, away) in (8 * i..self.ids.len()).zip(each[i].away(p)) {
                        if away <= most {
                            most = look(k);
                        }
                    }
                }
            }
        }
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
    roofs: Roofs,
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
    /// The least that the distance can be under the roofs at `p`, which stands so to the two
    /// sheets and where a fillet between them can be so wide.
    fn floor(&self, skin: &Skin, p: V, stands: &[Stand; 2], width: f32) -> f32 {
        let far = stands.map(|s| s.distance);
        let (near, lap) = (far[0].min(far[1]), filled(far[0], far[1], width));
        let planes = self.roofs.planes.iter().enumerate();
        let above = planes.map(|(plane, &(q, n))| (plane, dot(n, sub(p, q))));
        let rises = |plane| self.roofs.rises(skin, &self.sheets, self.widest, plane);
        let own = |rises: &Rises| [0, 1].map(|s| rises.each[s][stands[s].hint as usize]);
        // Between the two nearest places.
        let (mut floor, mut roof) = (-FAR, None);
        for (plane, above) in above.clone() {
            // (No clay that sheets come to here, two or three, lies deeper than half a width: the
            // widest of all, as other hollows between the same two can be wider than this one.)
            if above > floor.max(near - 0.5 * self.widest) {
                let rises = rises(plane);
                let [a, b] = own(rises);
                if above - a.max(b) > floor {
                    (floor, roof) = (above - a.max(b), Some((above, rises)));
                }
            }
        }
        let Some((high, roof)) = roof.filter(|_| floor > lap) else {
            return floor;
        };
        // Where the surface goes on higher a little way off, it fills the hollow from there.
        let floor = Cell::new(floor.min(near));
        let roofs = OnceCell::new();
        let roofs = || {
            roofs.get_or_init(|| -> Vec<_> {
                let over = above.clone().filter(|a| a.1 > lap);
                let over = over.map(|(plane, above)| (above, rises(plane)));
                over.map(|(above, rises)| (above, rises, own(rises)))
                    .collect()
            })
        };
        for (s, sheet) in self.sheets.iter().enumerate() {
            let other = far[1 - s];
            // How far off, squared, a place of this sheet can be and come to less than that
            // together with the other.
            let reach = || {
                let floor = floor.get();
                let reach = floor + ((other - floor).sqrt() - width.sqrt()).powi(2);
                reach.max(0.) * reach
            };
            let higher = |rise: f32| high - rise < floor.get();
            let some = |size: usize, i: usize| higher(roof.most[s][size][i]);
            sheet.among(some, p, reach(), |k| {
                if higher(roof.each[s][k]) {
                    let there = filled(sheet.away(skin, k, p).sqrt(), other, width);
                    if there < floor.get() {
                        let under = roofs()
                            .iter()
                            .map(|(above, rises, own)| above - rises.each[s][k].max(own[1 - s]));
                        floor.set(floor.get().min(under.fold(there, f32::max)));
                    }
                }
                reach()
            });
        }
        floor.get()
    }
}

/// How high a fillet may stand in the way that each flat face of its two sheets looks. What it
/// fills between a place of the one sheet and a place of the other lies in the hollow of those
/// two: no higher than the surface goes on from either. So it keeps below a face that the parts
/// share, and below one that has all of both under it, though a wall stands on that face further
/// off (near the wall it fills the hollow between that and the other part); and where the other
/// part stands a little over such a face, as with two blocks that lie all but level, the fillet
/// may too, by as much and no more. (However far from the curve such a face lies: its sheets run
/// on round the parts, to where they may be level again.)
struct Roofs {
    /// A place of each flat face, and the way it looks.
    planes: Vec<(V, V)>,
    /// In which of them each triangle of the two sheets lies, if in any.
    faces: [Vec<u32>; 2],
    /// Worked out for the few that are asked for.
    rises: Vec<OnceCell<Rises>>,
}
/// How high the surface goes on over one plane from each triangle of the two sheets; and the most
/// that is in each eight of them, and in each eight of those.
struct Rises {
    each: [Vec<f32>; 2],
    most: [[Vec<f32>; 2]; 2],
}
impl Roofs {
    fn new(skin: &Skin, sheets: &[Sheet; 2]) -> Self {
        let tolerance = 0.002 * skin.h;
        let mut planes = Vec::<(V, V)>::new();
        let faces = sheets.each_ref().map(|sheet| {
            let face = |&t: &u32| {
                if !skin.guides[t as usize].flat {
                    return NONE;
                }
                let (p, n) = (skin.tris[t as usize].p[0], skin.tris[t as usize].n);
                let same =
                    |&(q, m): &(V, V)| dot(m, n) > 0.99999 && dot(m, sub(p, q)).abs() < tolerance;
                let known = planes.iter().position(same).unwrap_or_else(|| {
                    planes.push((p, n));
                    planes.len() - 1
                });
                known as u32
            };
            sheet.ids.iter().map(face).collect()
        });
        let rises = planes.iter().map(|_| OnceCell::new()).collect();
        Self {
            planes,
            faces,
            rises,
        }
    }
    fn rises(&self, skin: &Skin, sheets: &[Sheet; 2], widest: f32, plane: usize) -> &Rises {
        self.rises[plane].get_or_init(|| {
            let mut each = [0, 1].map(|s| self.over(skin, &sheets[s].ids, &self.faces[s], plane));
            for (each, sheet) in each.iter_mut().zip(sheets) {
                for (rise, &t) in each.iter_mut().zip(&sheet.ids) {
                    // A part that looks back at the plane ends what is filled between them, but
                    // there the clay goes on: with the roof just in its face, it would have next
                    // to no depth where the fillet meets the part. (In full from 18 degrees off
                    // looking straight back, and from 37 a little.)
                    let back = -dot(skin.tris[t as usize].n, self.planes[plane].1);
                    *rise += widest * ease((back - 0.8) / 0.15);
                }
            }
            let eights = |all: &[f32]| -> Vec<f32> {
                let most = |eight: &[f32]| eight.iter().copied().fold(0., f32::max);
                all.chunks(8).map(most).collect()
            };
            let most = each.each_ref().map(|each| {
                let blocks = eights(each);
                let groups = eights(&blocks);
                [blocks, groups]
            });
            Rises { each, most }
        })
    }
    /// How high the surface goes on over a plane from each of these triangles: on a flat face, as
    /// far as that goes straight up from there; on a round part, which has no one way up, as far
    /// as any of it goes.
    fn over(&self, skin: &Skin, ids: &[u32], faces: &[u32], plane: usize) -> Vec<f32> {
        let (q, n) = self.planes[plane];
        let corners = |t: u32| skin.tris[t as usize].p.map(|p| sub(p, q));
        let top = |&t: &u32| corners(t).map(|p| dot(n, p)).into_iter().fold(0., f32::max);
        let mut tops: Vec<f32> = ids.iter().map(top).collect();
        if tops.iter().all(|&top| top <= 0.) {
            return tops;
        }
        // Each face in strips that run up it, a tenth of a step wide. A triangle lies in those
        // whose middle it covers, so that two on either side of a line share none; and in one at
        // the least. (A face that looks the way the plane does has no way up: it is one strip.)
        let round = self.planes.len();
        let mut all = vec![Vec::new(); round + 1];
        for (k, &face) in faces.iter().enumerate() {
            all[(face as usize).min(round)].push(k);
        }
        for (face, all) in all.iter().enumerate() {
            let across = self.planes.get(face).map_or([0.; 3], |f| cross(f.1, n));
            let long = sq(across).sqrt();
            let across = across.map(|v| {
                if long < 1e-3 {
                    0.
                } else {
                    v / (0.1 * skin.h * long)
                }
            });
            let strips = |&k: &usize| {
                let at = corners(ids[k]).map(|p| dot(across, p));
                let (lo, hi) = (at[0].min(at[1]).min(at[2]), at[0].max(at[1]).max(at[2]));
                let [from, to] = [lo, hi].map(|x| (x - 0.5).ceil() as i32);
                let middle = (0.5 * (lo + hi)).floor() as i32;
                if from < to {
                    from..to
                } else {
                    middle..middle + 1
                }
            };
            let strips: Vec<Range<i32>> = all.iter().map(strips).collect();
            let first = strips.iter().map(|s| s.start).min().unwrap_or(0);
            let last = strips.iter().map(|s| s.end).max().unwrap_or(0);
            let mut high = vec![0f32; (last - first) as usize];
            let at = |s: &Range<i32>| (s.start - first) as usize..(s.end - first) as usize;
            for (&k, strips) in all.iter().zip(&strips) {
                for high in &mut high[at(strips)] {
                    *high = high.max(tops[k]);
                }
            }
            for (&k, strips) in all.iter().zip(&strips) {
                tops[k] = high[at(strips)].iter().copied().fold(0., f32::max);
            }
        }
        tops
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
    roofed(distances, width, |_, _| -FAR)
}
/// The same, where each two keep below a roof of their own: `floor`, the least that the distance
/// can be between them. Another two that meet at this place neither lift it nor press on it. Where
/// a third sheet comes to two that share a roof, the three together are no more than that roof
/// rounded with the third (or, where it is a roof of all three, than that roof): a post through
/// two blocks that lie flush has a fillet on their one flat face, and nothing rises from it where
/// the edge of the one lies in the face of the other.
fn roofed(
    distances: &[f32],
    width: impl Fn(usize, usize) -> f32,
    floor: impl Fn(usize, usize) -> f32,
) -> f32 {
    let mut least = distances.iter().copied().fold(FAR, f32::min);
    mixes(distances, width, floor, |_, distance, _| {
        least = least.min(distance);
    });
    least
}
/// Tells of every two of these sheets, and of every three, how far the clay is that they come to,
/// and how much of it is there by them alone: of two, what is filled between them; of three, what
/// they add to that of any two of them.
fn mixes(
    distances: &[f32],
    width: impl Fn(usize, usize) -> f32,
    floor: impl Fn(usize, usize) -> f32,
    mut each: impl FnMut(&[usize], f32, f32),
) {
    let count = distances.len();
    for i in 0..count {
        for j in i + 1..count {
            let (a, b) = (distances[i], distances[j]);
            let mix = filled(a, b, width(i, j)).max(floor(i, j));
            each(&[i, j], mix, a.min(b) - mix);
        }
    }
    for i in 0..count {
        for j in i + 1..count {
            for l in j + 1..count {
                let (x, y, z) = (width(i, j), width(i, l), width(j, l));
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
                let [f, g, e] = [floor(i, j), floor(i, l), floor(j, l)];
                let under = filled(f, c, y.max(z))
                    .max(filled(g, b, x.max(z)))
                    .max(filled(e, a, x.max(y)))
                    .max(f.min(g).min(e));
                let mix = mix.max(under);
                let [f, g, e] = [pairs[0].max(f), pairs[1].max(g), pairs[2].max(e)];
                each(&[i, j, l], mix, f.min(g).min(e) - mix);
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
    for curve in curves.iter().filter(|c| c.blend > 0.) {
        flood(vol, &skin, curve, &mut marks, &mut touches);
    }
    touches.sort_by_key(|t| t.node);
    meet(vol, &skin, &curves, &mut touches);
    let every = 0..touches.len();
    for curve in &curves {
        curve.have_a_say(vol, &skin, every.clone(), &mut touches);
    }
    clear(vol, &skin, &seen, winding);
    let changed = settle(vol, &skin, &seen, winding, touches);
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
        let roofs = Roofs::new(skin, &sheets);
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
            roofs,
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
        let opening = opening(stands[0].normal, stands[1].normal);
        let allowed = self.allowed(p);
        let floor = match further {
            // (It has its say in how wide another curve's fillet is, not in how high.)
            Some(_) => FAR,
            None => self.floor(skin, p, &stands, opening * least(self.widest, allowed)),
        };
        Some(Touch {
            node,
            curve: self.index,
            before,
            opening,
            allowed,
            asked: self.blend,
            far: sq([stands[0].along, stands[1].along, h]).sqrt(),
            say,
            floor,
            stands,
        })
    }
    /// Where a wider curve between the same two sheets has its fillet, this one has its say as
    /// well, also past the end of its own (`every` curve's touches).
    fn have_a_say(&self, vol: &Volume, skin: &Skin, every: Range<usize>, touches: &mut Vec<Touch>) {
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
struct About {
    sheets: Vec<Stand>,
    hollows: Vec<Between>,
}
/// One of them: between which two of the sheets it lies, how wide its fillet is there, how much
/// is left of that so far from its curve, and the roof that it keeps below.
struct Between {
    pair: [usize; 2],
    width: f32,
    left: f32,
    floor: f32,
}
impl About {
    fn new(here: &[Touch], h: f32) -> Self {
        let (sheets, pairs) = sheets_of(here, h);
        let hollows = pairs.iter().zip(here).map(|(&pair, touch)| {
            let same = pairs.iter().zip(here).filter(|(p, _)| alike(**p, pair));
            let asked = agreed(same.map(|p| p.1));
            Between {
                pair,
                width: touch.width(asked, h),
                left: touch.left(asked, h),
                floor: touch.floor,
            }
        });
        let hollows = hollows.collect();
        Self { sheets, hollows }
    }
    fn mixes(&self, each: impl FnMut(&[usize], f32, f32)) {
        let distances: Vec<f32> = self.sheets.iter().map(|s| s.distance).collect();
        // Of each two sheets, the lower first: the widest of the hollows between them and the
        // lowest of their roofs. (Two sheets can say how the hollow between them is filled, but
        // never that the clay reaches further than they do: each pair keeps below its own roof.)
        // Told once for each two: every three sheets ask for theirs, and at a sharp fold of short
        // cells some forty come together at one node.
        let count = distances.len();
        let mut told = vec![(0f32, FAR); count * count];
        for o in &self.hollows {
            let [i, j] = o.pair;
            let two = &mut told[i.min(j) * count + i.max(j)];
            *two = (two.0.max(o.width), two.1.min(o.floor));
        }
        let of = |i: usize, j: usize| told[i * count + j];
        mixes(&distances, |i, j| of(i, j).0, |i, j| of(i, j).1, each);
    }
    fn nearest(&self) -> &Stand {
        let nearer = |a: &&Stand, b: &&Stand| a.distance.total_cmp(&b.distance);
        self.sheets.iter().min_by(nearer).unwrap()
    }
    /// How far the clay is that all of them come to.
    fn distance(&self) -> f32 {
        let mut least = self.nearest().distance;
        self.mixes(|_, distance, _| least = least.min(distance));
        least
    }
    /// That, and which of them count for it, by themselves or with another two: they add to the
    /// clay, and come to as much of it as any others.
    fn counting(&self, h: f32) -> (f32, Vec<bool>) {
        let little = 0.02 * h;
        let mut least = self.nearest().distance;
        let mut adding = Vec::new();
        self.mixes(|of, distance, adds| {
            least = least.min(distance);
            if adds > little {
                adding.push(([of[0], of[1], of[of.len() - 1]], distance));
            }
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
    fn lapping(&self, vol: &Volume, skin: &Skin, node: u32, hints: [u32; 2]) -> Option<Touch> {
        let touch = self.touch(vol, skin, node, hints, None)?;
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
fn thirds(vol: &Volume, skin: &Skin, curves: &[Curve], node: u32, here: &mut Vec<Touch>) {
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
        let mut about = About::new(here, h);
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
                    width: opening * least(curve.blend, allowed),
                    left: 1.,
                    floor: curve.floor(skin, p, &stands, opening * least(curve.widest, allowed)),
                });
            }
        }
        let known = here.len();
        let counts = about.counting(h).1.split_off(known);
        let counting = might.iter().zip(counts).filter(|(_, counts)| *counts);
        here.extend(counting.filter_map(|(m, _)| m.0.lapping(vol, skin, node, m.1)));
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
fn meet(vol: &Volume, skin: &Skin, curves: &[Curve], touches: &mut Vec<Touch>) {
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
            thirds(vol, skin, curves, known[0].node, &mut all);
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
        let (distance, counts) = About::new(&here, h).counting(h);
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
                match curve.lapping(vol, skin, j as u32, touch.stands.map(|s| s.hint)) {
                    Some(touch) => there.more.push(touch),
                    None => there.vain.push(touch.curve),
                }
            }
            if there.more.len() > before {
                let mut all = there.all();
                thirds(vol, skin, curves, j as u32, &mut all);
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
        let about = About::new(here, h);
        let (nearer, distance) = (about.nearest(), about.distance());
        let fade = about.hollows.iter().map(|o| o.left).fold(0., f32::max);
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
