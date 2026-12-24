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
use super::{add, bent, dot, sq, sub, ScanBins, Triangle, Volume, FAR, V};
use crate::{contact::Seams, norm, GuideTriangle};
use std::collections::{BinaryHeap, HashMap};

/// How far a sheet runs from its curve, along the surface, in Junction blends (and two steps
/// more), and over how much of that its fillet fades out.
const RUN: f32 = 2.6;
const FADE: f32 = 0.6;
/// How far out from the new surface its distances are worked out, in steps of the grid. (Beyond,
/// they are carried on step by step, and the true-distance pass reads them from the surface.)
const BAND: f32 = 1.2;
const NONE: u32 = u32::MAX;

fn ease(t: f32) -> f32 {
    let t = t.clamp(0., 1.);
    t * t * (3. - 2. * t)
}

/// The distance of `p` from the smooth surface (bent.rs) over one place of a flat facet, and that
/// surface's normal there: carried on beyond the facet as it runs at that place.
fn bent_at(p: V, foot: V, triangle: &Triangle, guide: &GuideTriangle) -> (f32, V) {
    if guide.planar {
        return (dot(sub(p, triangle.p[0]), triangle.n), triangle.n);
    }
    let there = bent::bent(foot, triangle, guide);
    (dot(sub(p, there.point), there.normal), there.normal)
}
/// The nearest point of the flat triangle to `p`, and the weights of its corners there.
pub(super) fn foot(p: V, triangle: &Triangle, guide: &GuideTriangle) -> (V, V) {
    let mut best = f32::MAX;
    let mut found = ([0.; 3], [0.; 3]);
    for i in 0..3 {
        let d = sub(p, triangle.p[i]);
        if dot(d, triangle.inward[i]) >= 0. {
            continue;
        }
        let t = (dot(triangle.edge[i], d) * triangle.inv_len[i]).clamp(0., 1.);
        let away = add(d, triangle.edge[i], -t);
        let far = sq(away);
        if far < best {
            best = far;
            let mut weights = [0.; 3];
            weights[i] = 1. - t;
            weights[(i + 1) % 3] = t;
            found = (weights, sub(p, away));
        }
    }
    if best < f32::MAX {
        return found;
    }
    let d = sub(p, guide.origin);
    let (u, v) = (dot(d, guide.du), dot(d, guide.dv));
    let height = dot(sub(p, triangle.p[0]), triangle.n);
    ([1. - u - v, u, v], add(p, triangle.n, -height))
}

/// One crossing of two triangles.
pub(super) struct Crease {
    ends: [V; 2],
    tris: [u32; 2],
    /// Away from both sheets.
    out: V,
    width: f32,
    /// The winding outside both sheets, where it could be read; inside one of them it is one
    /// more, inside both two more. Nothing: a hollow, air between two parts of the clay. One less:
    /// a sharp lip, clay only inside both. More: a third part covers the crossing.
    outside: Option<i32>,
}
impl Crease {
    fn middle(&self) -> V {
        std::array::from_fn(|a| 0.5 * (self.ends[0][a] + self.ends[1][a]))
    }
}

/// The surface as the join needs it: its crossings with itself, in the order of their triangles
/// (whatever the cells are called), and the level of every triangle no crossing touches: the
/// winding just outside it. At nothing it is seen; above, it is buried in clay; below, it is
/// turned inside out and lies in the air.
#[derive(Default)]
pub(super) struct Skins {
    creases: Vec<Crease>,
    links: Vec<(u32, u32)>,
    levels: Vec<i32>,
    around: Around,
}
impl Skins {
    pub fn new(
        vol: &Volume,
        tris: &[Triangle],
        guides: &[GuideTriangle],
        seams: &Seams,
        width: impl Fn(usize) -> f32,
        bins: &mut ScanBins,
    ) -> Self {
        if guides.len() != tris.len() {
            return Self::default();
        }
        let mut creases: Vec<_> = seams
            .values()
            .flatten()
            .enumerate()
            .map(|(i, seam)| Crease {
                ends: seam.ends,
                tris: seam.triangles,
                out: seam.inward.map(|v| -v),
                width: width(i),
                outside: None,
            })
            .collect();
        creases.sort_by_key(|c| c.tris);
        creases.dedup_by_key(|c| c.tris);
        let mut creases = pieces(tris, creases, vol.h);
        for crease in &mut creases {
            crease.outside = outside(vol, tris, bins, crease);
        }
        let links = links(&creases);
        // What a crossing cannot say of itself, its neighbours along the curve say.
        for _ in 0..8 {
            let mut told = Vec::new();
            for &(i, j) in &links {
                for (i, j) in [(i as usize, j as usize), (j as usize, i as usize)] {
                    if creases[i].outside.is_none() && creases[j].outside.is_some() {
                        told.push((i, creases[j].outside));
                    }
                }
            }
            if told.is_empty() {
                break;
            }
            for (i, outside) in told {
                creases[i].outside = outside;
            }
        }
        if !creases.iter().any(|c| c.outside == Some(0) && c.width > 0.) {
            return Self::default();
        }
        let around = Around::new(guides);
        let levels = levels(vol, tris, guides, &creases, &around, bins);
        Self {
            creases,
            links,
            levels,
            around,
        }
    }
}

/// A crossing that a third part of the surface cuts is taken as the pieces it is cut into: what
/// lies about them is not the same.
fn pieces(tris: &[Triangle], creases: Vec<Crease>, h: f32) -> Vec<Crease> {
    let mut others = HashMap::<u32, Vec<u32>>::new();
    for c in &creases {
        let [a, b] = c.tris;
        others.entry(a).or_default().push(b);
        others.entry(b).or_default().push(a);
    }
    let mut found = Vec::with_capacity(creases.len());
    for c in creases {
        let [a, b] = c.tris;
        let along = sub(c.ends[1], c.ends[0]);
        let mut cuts: Vec<f32> = others[&a]
            .iter()
            .filter(|&&t| t != b && others[&b].contains(&t))
            .filter_map(|&t| {
                let third = &tris[t as usize];
                let [from, to] = c.ends.map(|p| dot(sub(p, third.p[0]), third.n));
                let part = from / (from - to);
                let at = add(c.ends[0], along, part);
                let within = |i: usize| dot(sub(at, third.p[i]), third.inward[i]) >= 0.;
                ((from < 0.) != (to < 0.) && (0..3).all(within)).then_some(part)
            })
            .collect();
        cuts.sort_by(f32::total_cmp);
        cuts.push(1.);
        let (least, mut last) = (1e-3 * h / sq(along).sqrt().max(1e-3 * h), 0.);
        for (k, &part) in cuts.iter().enumerate() {
            let end = k + 1 == cuts.len();
            // (A piece too short to look about is left to the one beside it.)
            if part - last > least && (end || 1. - part > least) || end {
                found.push(Crease {
                    ends: [last, part].map(|part| {
                        if part == 1. {
                            c.ends[1]
                        } else {
                            add(c.ends[0], along, part)
                        }
                    }),
                    ..c
                });
                last = part;
            }
        }
    }
    found
}

/// The winding outside both sheets of a crossing: read a little way off to either side, where the
/// two readings differ by the two sheets between them and nothing else.
fn outside(vol: &Volume, tris: &[Triangle], bins: &mut ScanBins, crease: &Crease) -> Option<i32> {
    let at = crease.middle();
    if !crease.out.iter().all(|v| v.is_finite()) {
        return None;
    }
    [0.1, 0.03, 0.3, 0.01].into_iter().find_map(|step| {
        let mut side = |t: f32| bins.winding(vol, tris, add(at, crease.out, t * vol.h));
        let (outside, inside) = (side(step), side(-step));
        (inside - outside == 2).then_some(outside)
    })
}

const CROSSED: i32 = i32::MIN;
const UNKNOWN: i32 = i32::MIN + 1;

/// The level of every triangle that no crossing touches. Those joined at their corners share
/// one, so a few of each such patch are read; where they do not agree (a crossing inside one cell,
/// which nobody looks for), every one is.
fn levels(
    vol: &Volume,
    tris: &[Triangle],
    guides: &[GuideTriangle],
    creases: &[Crease],
    around: &Around,
    bins: &mut ScanBins,
) -> Vec<i32> {
    let mut levels = vec![UNKNOWN; tris.len()];
    for t in creases.iter().flat_map(|c| c.tris) {
        levels[t as usize] = CROSSED;
    }
    let mut read = |t: usize| {
        let tri = &tris[t];
        let at: V = std::array::from_fn(|a| (tri.p[0][a] + tri.p[1][a] + tri.p[2][a]) / 3.);
        [0.05, 0.01, 0.2].into_iter().find_map(|step| {
            let mut side = |t: f32| bins.winding(vol, tris, add(at, tri.n, t * vol.h));
            let (outside, inside) = (side(step), side(-step));
            (inside - outside == 1).then_some(outside)
        })
    };
    let mut patch = Vec::new();
    let mut done = vec![false; tris.len()];
    for first in 0..tris.len() {
        if done[first] || levels[first] == CROSSED {
            continue;
        }
        patch.clear();
        patch.push(first);
        done[first] = true;
        let mut next = 0;
        while next < patch.len() {
            for corner in guides[patch[next]].corners {
                for &slot in around.at(corner) {
                    let t = slot as usize / 3;
                    if !done[t] && levels[t] != CROSSED {
                        done[t] = true;
                        patch.push(t);
                    }
                }
            }
            next += 1;
        }
        let count = patch.len();
        let told: Vec<_> = [0, count / 4, count / 2, 3 * count / 4, count - 1]
            .into_iter()
            .filter_map(|k| read(patch[k]))
            .collect();
        if !told.is_empty() && told.iter().all(|&level| level == told[0]) {
            for &t in &patch {
                levels[t] = told[0];
            }
        } else {
            for &t in &patch {
                levels[t] = read(t).unwrap_or(UNKNOWN);
            }
        }
    }
    levels
}

/// Pairs of crossings that meet end to end.
fn links(creases: &[Crease]) -> Vec<(u32, u32)> {
    let mut lo = [f32::INFINITY; 3];
    let mut hi = [f32::NEG_INFINITY; 3];
    for p in creases.iter().flat_map(|c| c.ends) {
        for k in 0..3 {
            lo[k] = lo[k].min(p[k]);
            hi[k] = hi[k].max(p[k]);
        }
    }
    let size = (0..3).map(|k| hi[k] - lo[k]).fold(0., f32::max);
    let near = (size * 3e-6).max(1e-30);
    let mut ends = HashMap::<[i32; 3], Vec<(V, u32)>>::new();
    let mut found = Vec::new();
    for (i, crease) in creases.iter().enumerate() {
        for p in crease.ends {
            let key: [i32; 3] = std::array::from_fn(|k| ((p[k] - lo[k]) / near).floor() as i32);
            for shift in 0..27 {
                let cell = [
                    key[0] + shift % 3 - 1,
                    key[1] + shift / 3 % 3 - 1,
                    key[2] + shift / 9 - 1,
                ];
                for &(q, j) in ends.get(&cell).into_iter().flatten() {
                    if j != i as u32 && sq(sub(p, q)) <= near * near {
                        found.push((j, i as u32));
                    }
                }
            }
            ends.entry(key).or_default().push((p, i as u32));
        }
    }
    found.sort_unstable();
    found.dedup();
    found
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

/// The triangles round each corner of the surface.
#[derive(Default)]
struct Around {
    start: Vec<u32>,
    slots: Vec<u32>,
}
impl Around {
    fn new(guides: &[GuideTriangle]) -> Self {
        let corners = guides.iter().flat_map(|g| g.corners);
        let count = corners.clone().max().map_or(0, |c| c as usize + 1);
        let mut start = vec![0; count + 1];
        for c in corners.clone() {
            start[c as usize + 1] += 1;
        }
        for i in 0..count {
            start[i + 1] += start[i];
        }
        let mut next = start.clone();
        let mut slots = vec![0; 3 * guides.len()];
        for (slot, c) in corners.enumerate() {
            slots[next[c as usize] as usize] = slot as u32;
            next[c as usize] += 1;
        }
        Self { start, slots }
    }
    fn at(&self, corner: u32) -> &[u32] {
        &self.slots[self.start[corner as usize] as usize..self.start[corner as usize + 1] as usize]
    }
}

/// A crossing as one of its two triangles sees it.
struct Cut {
    ends: [V; 2],
    other: u32,
    outside: i32,
}

/// What the pass reads: the triangles, their smooth normals and their levels.
struct Skin<'a> {
    tris: &'a [Triangle],
    guides: &'a [GuideTriangle],
    around: &'a Around,
    levels: &'a [i32],
    /// The crossings of each crossed triangle, one after another; `start` says where each
    /// triangle's begin.
    cuts: Vec<Cut>,
    start: Vec<u32>,
    h: f32,
}
impl<'a> Skin<'a> {
    fn new(tris: &'a [Triangle], guides: &'a [GuideTriangle], skins: &'a Skins, h: f32) -> Self {
        let mut rows = Vec::new();
        for c in &skins.creases {
            let Some(outside) = c.outside else {
                continue;
            };
            for (t, other) in [(c.tris[0], c.tris[1]), (c.tris[1], c.tris[0])] {
                rows.push((
                    t,
                    Cut {
                        ends: c.ends,
                        other,
                        outside,
                    },
                ));
            }
        }
        rows.sort_by_key(|(t, cut)| (*t, cut.other));
        let mut start = vec![0; tris.len() + 1];
        for (t, _) in &rows {
            start[*t as usize + 1] += 1;
        }
        for t in 0..tris.len() {
            start[t + 1] += start[t];
        }
        Self {
            tris,
            guides,
            around: &skins.around,
            levels: &skins.levels,
            cuts: rows.into_iter().map(|(_, cut)| cut).collect(),
            start,
            h,
        }
    }
    fn cuts(&self, t: usize) -> &[Cut] {
        &self.cuts[self.start[t] as usize..self.start[t + 1] as usize]
    }
    /// The level of a triangle at one of its places: across the nearest of its crossings it
    /// changes by one, up on the inner side of the other sheet.
    fn level(&self, t: usize, at: V) -> i32 {
        if self.levels[t] != CROSSED {
            return self.levels[t];
        }
        let mut best = (f32::MAX, 0., UNKNOWN);
        for cut in self.cuts(t) {
            let far = from_segment(at, cut.ends).0;
            let other = &self.tris[cut.other as usize];
            let height = dot(sub(at, other.p[0]), other.n);
            // (At a bend of the curve two crossings are as near: the one it stands clearer of
            // tells its side.)
            let close = 1e-4 * self.h;
            let clearer = height.abs() > best.1 || height.abs() == best.1 && far < best.0;
            if far < best.0 - close || (far < best.0 + close && clearer) {
                let inside = i32::from(height < 0.);
                best = (far.min(best.0), height.abs(), cut.outside + inside);
            }
        }
        best.2
    }
    /// Whether any part of a triangle has a level that is wanted, and whether every part has.
    fn has(&self, t: usize, wanted: impl Fn(i32) -> bool) -> (bool, bool) {
        if self.levels[t] != CROSSED {
            let all = wanted(self.levels[t]);
            return (all, all);
        }
        let mut levels = self.cuts(t).iter().flat_map(|c| [c.outside, c.outside + 1]);
        (
            levels.clone().any(&wanted),
            levels.clone().next().is_some() && levels.all(&wanted),
        )
    }
    /// The nearest point to `p` of the parts of a triangle that are wanted: its corners' weights
    /// and its place.
    fn part(&self, t: usize, p: V, wanted: impl Fn(i32) -> bool) -> Option<(V, V)> {
        let (tri, guide) = (&self.tris[t], &self.guides[t]);
        let whole = foot(p, tri, guide);
        if wanted(self.level(t, whole.1)) {
            return Some(whole);
        }
        // Its own nearest point is not wanted: the nearest that is lies on one of the crossings
        // where the wanted part ends.
        let mut best = f32::MAX;
        let mut found = None;
        for cut in self.cuts(t) {
            if wanted(cut.outside) || wanted(cut.outside + 1) {
                let (far, u) = from_segment(p, cut.ends);
                if far < best {
                    best = far;
                    found = Some(add(cut.ends[0], sub(cut.ends[1], cut.ends[0]), u));
                }
            }
        }
        found.map(|at| (foot(at, tri, guide).0, at))
    }
}

/// Part of the surface, laid out for finding its nearest place: one side of a hollow (the
/// surface within reach of its curve, and how far along it each triangle's corners lie from the
/// curve), or all that is seen.
struct Sheet {
    ids: Vec<u32>,
    /// Which of the triangles have parts that do not belong.
    torn: Vec<bool>,
    along: Vec<V>,
    /// The boxes of the triangles, of each eight of them, and of each eight of those.
    boxes: [Vec<Eight>; 3],
    seen_only: bool,
}
/// How a node stands to one sheet.
#[derive(Clone, Copy)]
struct Stand {
    distance: f32,
    normal: V,
    /// Whether the place lies behind the sheet, by more than its bend.
    behind: f32,
    along: f32,
    tri: u32,
    hint: u32,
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
fn from_segment(p: V, [a, b]: [V; 2]) -> (f32, f32) {
    let (edge, d) = (sub(b, a), sub(p, a));
    let t = (dot(d, edge) / sq(edge).max(f32::MIN_POSITIVE)).clamp(0., 1.);
    (sq(add(d, edge, -t)).sqrt(), t)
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
                if !skin.has(t, |level| level >= 0).0 {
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
            .filter(|&t| skin.has(t as usize, |level| level >= 0).0)
            .collect();
        ids.sort_unstable();
        ids.dedup();
        ids.retain(|&t| {
            let far = |far| along(far, t).iter().sum::<f32>();
            let (own, other) = (far(own), far(other));
            own < other || own == other && first
        });
        let along = ids.iter().map(|&t| along(own, t)).collect();
        Self::new(skin, ids, along, false)
    }
    /// All of the surface that is seen: air outside it, clay inside.
    fn seen(skin: &Skin) -> Self {
        let ids: Vec<u32> = (0..skin.tris.len() as u32)
            .filter(|&t| skin.has(t as usize, |level| level == 0).0)
            .collect();
        let along = vec![[0.; 3]; ids.len()];
        Self::new(skin, ids, along, true)
    }
    fn wanted(&self, level: i32) -> bool {
        level == 0 || level > 0 && !self.seen_only
    }
    fn new(skin: &Skin, ids: Vec<u32>, along: Vec<V>, seen_only: bool) -> Self {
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
    fn stand(&self, skin: &Skin, p: V, hint: u32, known: Option<u32>) -> Option<Stand> {
        let index = self.nearest(skin, p, hint, known);
        let tri = *self.ids.get(index as usize)?;
        let (t, guide) = (&skin.tris[tri as usize], &skin.guides[tri as usize]);
        let (weights, foot) = if self.torn[index as usize] {
            skin.part(tri as usize, p, |level| self.wanted(level))?
        } else {
            foot(p, t, guide)
        };
        let (distance, smooth) = bent_at(p, foot, t, guide);
        let away = sub(p, foot);
        let flat = sq(away).sqrt();
        // Beyond a sheet's end, or round a sharp edge of its own, the way to it is not along its
        // normal: there its plain distance is the fair one, and the way itself the normal.
        let along_normal = dot(away, smooth).abs() / flat.max(f32::MIN_POSITIVE);
        let keep = ease((along_normal - 0.5) / 0.4).max(ease(1.5 - flat / (0.5 * skin.h)));
        let normal = if keep < 1. {
            let way = away.map(|v| v / flat.max(f32::MIN_POSITIVE));
            norm(std::array::from_fn(|a| {
                keep * smooth[a] + (1. - keep) * way[a]
            }))
        } else {
            smooth
        };
        Some(Stand {
            distance: keep * distance + (1. - keep) * flat,
            normal,
            behind: ease(-keep * distance / (0.4 * skin.h) - 0.75),
            along: dot(weights, self.along[index as usize]),
            tri,
            hint: index,
        })
    }
}

/// One hollow curve: its crossings, how wide the fillet may be at the two ends of each, and its
/// two sheets.
struct Curve {
    ends: Vec<[V; 2]>,
    outs: Vec<V>,
    widths: Vec<[f32; 2]>,
    boxes: Vec<Eight>,
    even: bool,
    /// How the angle of the hollow narrows the fillet, along the curve: places on it, how much of
    /// it each stands for, and the share of the width there.
    angles: Vec<(V, f32, f32)>,
    blend: f32,
    most: f32,
    sheets: [Sheet; 2],
    /// Flat faces that both sheets keep below, such as a roof they share: the fillet does too.
    roofs: Vec<(V, V)>,
}
impl Curve {
    fn width(&self, p: V) -> f32 {
        if self.even {
            return self.blend;
        }
        let mut best = (f32::MAX, 0.);
        for (i, eight) in self.boxes.iter().enumerate() {
            for (i, away) in (8 * i..self.ends.len()).zip(eight.away(p)) {
                if away > best.0 * best.0 {
                    continue;
                }
                let (d, t) = from_segment(p, self.ends[i]);
                if d < best.0 {
                    let [a, b] = self.widths[i];
                    best = (d, a + t * (b - a));
                }
            }
        }
        best.1
    }
    /// The share of the width that the hollow's angle leaves at a node: that of the curve about
    /// it, the nearer places counting for more. (The angle between the two sheets as the node
    /// itself sees them will not do: where a sheet bends inwards, the nearest place on it jumps
    /// from one node to the next, and its normal with it.)
    fn angle(&self, p: V) -> f32 {
        let near = (0.35 * self.blend).powi(2);
        let (mut sum, mut whole) = (0., 0.);
        for &(at, length, share) in &self.angles {
            let far = 1. + sq(sub(p, at)) / near;
            let weight = length / (far * far);
            sum += weight * share;
            whole += weight;
        }
        sum / whole
    }
}

/// How much of its width a fillet keeps between two sheets: all of it where they meet squarely or
/// more sharply, nothing where they run on as one.
fn opening(a: V, b: V) -> f32 {
    ease(1. - dot(a, b))
}

/// The hollow's angle along a curve, gathered into places a quarter of a blend apart.
fn angles(
    skin: &Skin,
    ends: &[[V; 2]],
    middles: &[V],
    feet: &[Vec<(u32, [V; 2])>; 2],
    blend: f32,
) -> Vec<(V, f32, f32)> {
    let mut places = std::collections::BTreeMap::<[i32; 3], (V, f32, f32)>::new();
    for (i, &at) in middles.iter().enumerate() {
        let [a, b] = [0, 1].map(|s| {
            let t = feet[s][i].0 as usize;
            bent::bent(at, &skin.tris[t], &skin.guides[t]).normal
        });
        let length = sq(sub(ends[i][1], ends[i][0])).sqrt() / blend;
        let key = at.map(|v| (v / (0.25 * blend)).floor() as i32);
        let place = places.entry(key).or_insert(([0.; 3], 0., 0.));
        place.0 = add(place.0, at, length);
        place.1 += length;
        place.2 += length * opening(a, b);
    }
    places
        .into_values()
        .filter(|place| place.1 > 0.)
        .map(|(at, length, share)| (at.map(|v| v / length), length, share / length))
        .collect()
}

/// How one hollow stands at one node.
struct Touch {
    node: u32,
    /// The fillet's width here, already faded.
    width: f32,
    fade: f32,
    floor: f32,
    stands: [Stand; 2],
}

/// The least of the distances to several sheets, rounded where a hollow lies between two of
/// them: over every mix of the sheets, the mix's distance less `width` for each pair's share. For
/// two it is the usual smooth union, min(a, b) - (width - |a - b|)^2 / (4 width); for three that
/// meet at one place it is as smooth, in whatever order they come.
fn rounded(distances: &[f32], width: impl Fn(usize, usize) -> f32) -> f32 {
    let count = distances.len();
    let mut least = distances.iter().copied().fold(FAR, f32::min);
    for i in 0..count {
        for j in i + 1..count {
            let (k, a, b) = (width(i, j), distances[i], distances[j]);
            let lap = k - (a - b).abs();
            if lap > 0. {
                least = least.min(a.min(b) - lap * lap / (4. * k));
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
                    least = least.min(mix);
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
    if skins.creases.is_empty() {
        return;
    }
    let skin = Skin::new(tris, guides, skins, vol.h);
    let seen = Sheet::seen(&skin);
    let mut marks = vec![0u64; vol.dist.len().div_ceil(64)];
    let mut far = [0, 1].map(|_| vec![f32::MAX; skin.around.start.len()]);
    let mut touches = Vec::new();
    for curve in curves(&skin, &skins.creases, &skins.links, &mut far) {
        flood(vol, &skin, &curve, &mut marks, &mut touches);
    }
    clear(vol, &skin, &seen, winding);
    let changed = settle(vol, &skin, &seen, winding, touches);
    tidy(vol, &changed, &mut marks);
    spread(vol, changed.into_iter().map(|c| c.0).collect());
}

fn curves(
    skin: &Skin,
    creases: &[Crease],
    links: &[(u32, u32)],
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
    let hollow = |i: u32| {
        let c = &creases[i as usize];
        c.outside == Some(0) && c.width > 0.
    };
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
        .filter_map(|pieces| Curve::new(skin, creases, &pieces, &joints, &lips, far))
        .collect()
}

impl Curve {
    fn new(
        skin: &Skin,
        creases: &[Crease],
        pieces: &[(u32, bool)],
        joints: &[(u32, u32)],
        lips: &[[V; 2]],
        far: &mut [Vec<f32>; 2],
    ) -> Option<Self> {
        let h = skin.h;
        let blend = pieces
            .iter()
            .map(|&(i, _)| creases[i as usize].width)
            .fold(0., f32::max);
        let most = RUN * blend + 2. * h;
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
        let reached = [0, 1].map(|s| Sheet::walk(skin, &feet[s], most, &mut far[s]));
        let sheets =
            [0, 1].map(|s| Sheet::side(skin, &reached[s], most, &far[s], &far[1 - s], s == 0));
        // How wide the fillet may be at each crossing. It grows from nothing with the depth to
        // which the two parts overlap; it closes where the two sheets come together along the
        // surface, for there they are one sheet; and it closes towards a sharp lip.
        let middles: Vec<V> = pieces
            .iter()
            .map(|&(i, _)| creases[i as usize].middle())
            .collect();
        let apart: Vec<f32> = middles
            .iter()
            .zip(feet[0].iter().zip(&feet[1]))
            .map(|(&at, (first, second))| {
                let along = |far: &[f32], t: u32| {
                    let (tri, guide) = (&skin.tris[t as usize], &skin.guides[t as usize]);
                    let corners = guide.corners.map(|c| far[c as usize].min(2. * most));
                    dot(foot(at, tri, guide).0, corners)
                };
                along(&far[0], second.0).min(along(&far[1], first.0))
            })
            .collect();
        for (far, reached) in far.iter_mut().zip(&reached) {
            for &corner in reached {
                far[corner as usize] = f32::MAX;
            }
        }
        if sheets.iter().any(|s| s.ids.is_empty()) {
            return None;
        }
        let deep: Vec<f32> = pieces
            .iter()
            .zip(&middles)
            .map(|(&(i, _), &at)| lap(skin, &sheets, at, creases[i as usize].out, blend))
            .collect();
        let mut widths: Vec<f32> = if deep.iter().all(|&w| w >= blend) {
            deep
        } else {
            middles
                .iter()
                .map(|&p| {
                    middles
                        .iter()
                        .zip(&deep)
                        .map(|(&q, &w)| w - 0.5 * sq(sub(p, q)).sqrt())
                        .fold(0., f32::max)
                })
                .collect()
        };
        for ((w, &at), &apart) in widths.iter_mut().zip(&middles).zip(&apart) {
            *w = w.min(0.5 * apart);
            for &ends in lips {
                *w = w.min(0.7 * from_segment(at, ends).0);
            }
        }
        if widths.iter().all(|&w| w < 0.02 * h) {
            return None;
        }
        let even = widths.iter().all(|&w| w >= blend);
        let ends: Vec<_> = pieces
            .iter()
            .map(|&(i, _)| creases[i as usize].ends)
            .collect();
        let widths = if even {
            Vec::new()
        } else {
            at_ends(pieces, &ends, &widths, joints)
        };
        let roofs = roofs(skin, &sheets);
        let angles = angles(skin, &ends, &middles, &feet, blend);
        if angles.is_empty() {
            return None;
        }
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
            widths,
            boxes: Eight::of(&extents).0,
            even,
            angles,
            blend,
            most,
            sheets,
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

/// The width that the overlap of the two sheets allows at a place on their curve, by the greatest
/// depth of the clay that is inside both, looked for on the way in from there: three times that
/// depth, and where it is slight, more, by its square root, so that parts which only just touch
/// are fused.
fn lap(skin: &Skin, sheets: &[Sheet; 2], at: V, out: V, blend: f32) -> f32 {
    let mut hints = [NONE; 2];
    let mut allowed = |step: f32| {
        let p = add(at, out, -step * blend);
        let mut depth = f32::MAX;
        for (sheet, hint) in sheets.iter().zip(&mut hints) {
            if let Some(stand) = sheet.stand(skin, p, *hint, None) {
                *hint = stand.hint;
                depth = depth.min(-stand.distance);
            }
        }
        let grown = (3. * depth).max(0.7 * (depth.max(0.) * blend).sqrt());
        grown.min(1.1 * blend) - 0.1 * step * blend
    };
    let steps = [
        0.5, 0.35, 0.25, 0.175, 0.125, 0.0875, 0.0625, 0.04, 0.025, 0.0125,
    ];
    let mut best = (0., 0);
    for (k, &step) in steps.iter().enumerate() {
        let width = allowed(step);
        if width >= blend {
            return blend;
        }
        if width > best.0 {
            best = (width, k);
        }
    }
    if best.0 <= 0. {
        return 0.;
    }
    // The deepest place lies between the two beside the deepest of those: close in on it, each
    // time keeping the part of the way that has the greater width in it (by the golden section,
    // so that one of its two readings serves again).
    let gold = 0.618_034;
    let (mut near, mut far) = (
        steps.get(best.1 + 1).copied().unwrap_or(0.),
        steps[best.1.saturating_sub(1)],
    );
    let (mut a, mut b) = (far - gold * (far - near), near + gold * (far - near));
    let (mut at_a, mut at_b) = (allowed(a), allowed(b));
    for _ in 0..5 {
        best.0 = best.0.max(at_a).max(at_b);
        if at_a > at_b {
            far = b;
            (b, at_b) = (a, at_a);
            a = far - gold * (far - near);
            at_a = allowed(a);
        } else {
            near = a;
            (a, at_a) = (b, at_b);
            b = near + gold * (far - near);
            at_b = allowed(b);
        }
    }
    best.0.max(at_a).max(at_b).min(blend)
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
            let p = vol.world(at[0], at[1], at[2]);
            let Some(touch) = curve.touch(vol, skin, node, p, hints) else {
                continue;
            };
            let hints = touch.stands.map(|s| s.hint);
            let [a, b] = touch.stands.map(|s| s.distance);
            let reaches = touch.width > (a - b).abs();
            let near = reaches && rounded(&[a, b], |_, _| touch.width) < BAND * h;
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
    fn touch(&self, vol: &Volume, skin: &Skin, node: u32, p: V, hints: [u32; 2]) -> Option<Touch> {
        // Within two steps the grid holds the nearest triangle of all.
        let known = (vol.guide[node as usize] & 0x00ff_ffff).checked_sub(1);
        let known = known.filter(|&t| skin.tris[t as usize].distance2(p) <= 4. * vol.h * vol.h);
        let a = self.sheets[0].stand(skin, p, hints[0], known)?;
        let b = self.sheets[1].stand(skin, p, hints[1], known)?;
        let mut fade = [a, b]
            .iter()
            .map(|s| ease((self.most - s.along) / (FADE * self.blend)))
            .product::<f32>();
        if vol.dist[node as usize] >= 0. {
            // In the air behind a sheet: another part of the form lies between, and the hollow
            // is on its far side.
            fade *= (1. - a.behind) * (1. - b.behind);
        }
        if fade <= 0. {
            return None;
        }
        let above = self.roofs.iter().map(|&(q, n)| dot(n, sub(p, q)));
        Some(Touch {
            node,
            // (Where the two sheets run on as one away from the curve, nothing is to be filled.)
            width: fade
                * self.width(p)
                * self.angle(p)
                * ease((1. - dot(a.normal, b.normal)) / 0.3),
            fade,
            floor: above.fold(-FAR, f32::max),
            stands: [a, b],
        })
    }
}

/// Whether the skin that gives a node of the clay its distance is one that is seen. (Between the
/// two lies no other, so the node's own winding says so: clay inside that skin, air outside. But
/// a node between a flat facet and the smooth surface over it may count as on either side, so the
/// skin's own level has its say too.)
fn tells(vol: &Volume, skin: &Skin, winding: &[i16], i: usize, p: V) -> bool {
    let id = (vol.guide[i] & 0x00ff_ffff) as usize;
    let Some(t) = id.checked_sub(1).filter(|_| winding[i] == 1) else {
        return false;
    };
    let (tri, guide) = (&skin.tris[t], &skin.guides[t]);
    let level = || match skin.levels[t] {
        CROSSED => skin.level(t, foot(p, tri, guide).1),
        level => level,
    };
    dot(sub(p, tri.p[0]), tri.n) < 0. && matches!(level(), 0 | UNKNOWN)
}

/// Close under the surface, a node of the clay can be nearer to a skin buried in it than to the
/// surface itself: read as the form's own depth, that leaves a dent. Such nodes take their
/// distance to the nearest skin that is seen.
fn clear(vol: &mut Volume, skin: &Skin, seen: &Sheet, winding: &[i16]) {
    let [nx, ny, nz] = vol.dims;
    // Only about the skins that are buried: in blocks of eight nodes each way.
    let blocks = vol.dims.map(|n| n.div_ceil(8));
    let mut near = vec![false; blocks.iter().product()];
    for t in (0..skin.tris.len()).filter(|&t| skin.has(t, |level| level != 0).0) {
        let [lo, hi] = vol.region(skin.tris[t].extent(), 2. * vol.h);
        for z in lo[2] / 8..=hi[2] / 8 {
            for y in lo[1] / 8..=hi[1] / 8 {
                let row = (z * blocks[1] + y) * blocks[0];
                near[row + lo[0] / 8..=row + hi[0] / 8].fill(true);
            }
        }
    }
    let mut found = Vec::new();
    let mut hint = NONE;
    for z in 2..nz.saturating_sub(2) {
        for y in 2..ny.saturating_sub(2) {
            let row = vol.idx(0, y, z);
            let block = (z / 8 * blocks[1] + y / 8) * blocks[0];
            for x in 2..nx.saturating_sub(2) {
                let i = row + x;
                let d = vol.dist[i];
                if !near[block + x / 8] || !(-2. * vol.h..0.).contains(&d) {
                    continue;
                }
                let open = |by: usize| vol.dist[i - by] >= 0. || vol.dist[i + by] >= 0.;
                if ![1, nx, nx * ny].iter().any(|&by| open(by) || open(2 * by)) {
                    continue;
                }
                let p = vol.world(x, y, z);
                if tells(vol, skin, winding, i, p) {
                    continue;
                }
                if let Some(stand) = seen.stand(skin, p, hint, None) {
                    hint = stand.hint;
                    let depth = -stand.distance.abs();
                    if depth < d {
                        found.push((i, depth, stand.tri + 1));
                    }
                }
            }
        }
    }
    for (i, depth, guide) in found {
        vol.dist[i] = depth;
        vol.guide[i] = guide;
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
                    let same = |o: &Stand| {
                        o.tri == s.tri
                            || (o.distance - s.distance).abs() < 0.02 * h
                                && dot(o.normal, s.normal) > 0.99
                    };
                    sheets.iter().position(same).unwrap_or_else(|| {
                        sheets.push(s);
                        sheets.len() - 1
                    })
                }),
                touch.width,
            ));
        }
        let distances: Vec<f32> = sheets.iter().map(|s| s.distance).collect();
        let width = |i: usize, j: usize| {
            pairs
                .iter()
                .filter(|(p, _)| *p == [i, j] || *p == [j, i])
                .map(|p| p.1)
                .fold(0., f32::max)
        };
        let nearer = *sheets
            .iter()
            .min_by(|a, b| a.distance.total_cmp(&b.distance))
            .unwrap();
        let fillet = nearer.distance - rounded(&distances, width);
        // The form's own distance here. In the clay the grid's may be that of a skin buried in it:
        // there it is the distance to the nearest skin that is seen.
        let p = vol.world(i % nx, i / nx % ny, i / (nx * ny));
        let own = if plain >= 0. {
            // (Further out than this the grid's distances run a little long.)
            plain.min(1.5 * h)
        } else {
            if tells(vol, skin, winding, i, p) {
                plain
            } else if let Some(stand) = seen.stand(skin, p, hint, None) {
                hint = stand.hint;
                plain.min(-stand.distance.abs())
            } else {
                plain
            }
        };
        // Two sheets can say how the hollow between them is filled, but never that the clay
        // reaches further than it does.
        let floor = here.iter().map(|t| t.floor).fold(FAR, f32::min);
        let fade = here.iter().map(|t| t.fade).fold(0., f32::max);
        let joined = (nearer.distance.max(own) - fillet).max(floor);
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

/// The nodes beside a node along the grid's lines.
fn beside(dims: [usize; 3], i: usize) -> impl Iterator<Item = usize> {
    let [nx, ny, nz] = dims;
    let at = [i % nx, i / nx % ny, i / (nx * ny)];
    [(0, 1), (1, nx), (2, nx * ny)]
        .into_iter()
        .flat_map(move |(axis, stride)| {
            let down = (at[axis] > 0).then(|| i - stride);
            let up = (at[axis] + 1 < [nx, ny, nz][axis]).then(|| i + stride);
            [down, up].into_iter().flatten()
        })
}

/// The largest pocket that is filled, in nodes: eight steps each way.
const POCKET: usize = 512;

/// Leaves no loose crumb and no shut pocket: clay that the fillets put into the air without
/// touching the form's own is taken away again, and air that they shut in is filled.
fn tidy(vol: &mut Volume, changed: &[(usize, f32)], marks: &mut [u64]) {
    let is = |marks: &[u64], i: usize| marks[i / 64] >> (i % 64) & 1 == 1;
    let set = |marks: &mut [u64], i: usize| marks[i / 64] |= 1 << (i % 64);
    // The clay that is new, less all that holds to the form's own through more of it.
    let new = || changed.iter().filter(|&&(_, plain)| plain >= 0.);
    let fresh: Vec<_> = new().filter(|&&(i, _)| vol.dist[i] < 0.).copied().collect();
    for &(i, _) in &fresh {
        set(marks, i);
    }
    let own = |i: usize| beside(vol.dims, i).any(|j| vol.dist[j] < 0. && !is(marks, j));
    let mut queue: Vec<usize> = fresh.iter().map(|c| c.0).filter(|&i| own(i)).collect();
    for &i in &queue {
        marks[i / 64] &= !(1 << (i % 64));
    }
    let mut next = 0;
    while next < queue.len() {
        for j in beside(vol.dims, queue[next]) {
            if is(marks, j) {
                marks[j / 64] &= !(1 << (j % 64));
                queue.push(j);
            }
        }
        next += 1;
    }
    for &(i, plain) in &fresh {
        if is(marks, i) {
            marks[i / 64] &= !(1 << (i % 64));
            vol.dist[i] = plain;
        }
    }
    // The air beside what is left, as far as it goes: shut in, or known to be open.
    let mut open = Vec::new();
    for &from in &queue {
        for seed in beside(vol.dims, from) {
            if vol.dist[seed] < 0. || is(marks, seed) {
                continue;
            }
            let mut air = vec![seed];
            set(marks, seed);
            let mut next = 0;
            let mut out = false;
            while next < air.len() && air.len() <= POCKET && !out {
                for j in beside(vol.dims, air[next]) {
                    if vol.dist[j] < 0. {
                        continue;
                    }
                    if !is(marks, j) {
                        set(marks, j);
                        air.push(j);
                    } else if !air.contains(&j) {
                        out = true;
                        break;
                    }
                }
                next += 1;
            }
            if out || air.len() > POCKET {
                open.append(&mut air);
            } else {
                for i in air {
                    vol.dist[i] = -vol.dist[i].max(0.1 * vol.h);
                    marks[i / 64] &= !(1 << (i % 64));
                }
            }
        }
    }
    for i in open {
        marks[i / 64] = 0;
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
