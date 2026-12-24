//! What of the surface is seen, and what is buried or lies in the air. Where the surface passes
//! through itself, the winding just outside each piece of it says which: this file finds the
//! crossings' own pieces, the level of every triangle and of every place on one, and heals the
//! distances close over skins that are buried. The join (fillet.rs) is laid from it.
use super::{add, dot, fillet::Sheet, fillet::NONE, sq, sub, ScanBins, Triangle, Volume, V};
use crate::{contact::Seams, GuideTriangle};
use std::collections::HashMap;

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
    pub(super) ends: [V; 2],
    pub(super) tris: [u32; 2],
    /// Away from both sheets.
    pub(super) out: V,
    pub(super) width: f32,
    /// The winding outside both sheets, where it could be read; inside one of them it is one
    /// more, inside both two more. Nothing: a hollow, air between two parts of the clay. One less:
    /// a sharp lip, clay only inside both. More: a third part covers the crossing.
    pub(super) outside: Option<i32>,
}
impl Crease {
    pub(super) fn middle(&self) -> V {
        std::array::from_fn(|a| 0.5 * (self.ends[0][a] + self.ends[1][a]))
    }
}

/// The surface as the join needs it: its crossings with itself, in the order of their triangles
/// (whatever the cells are called), and the level of every triangle no crossing touches: the
/// winding just outside it. At nothing it is seen; above, it is buried in clay; below, it is
/// turned inside out and lies in the air.
#[derive(Default)]
pub(super) struct Skins {
    pub(super) creases: Vec<Crease>,
    pub(super) links: Vec<(u32, u32)>,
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

/// The triangles round each corner of the surface.
#[derive(Default)]
pub(super) struct Around {
    pub(super) start: Vec<u32>,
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
    pub(super) fn at(&self, corner: u32) -> &[u32] {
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
pub(super) struct Skin<'a> {
    pub(super) tris: &'a [Triangle],
    pub(super) guides: &'a [GuideTriangle],
    pub(super) around: &'a Around,
    levels: &'a [i32],
    /// The crossings of each crossed triangle, one after another; `start` says where each
    /// triangle's begin.
    cuts: Vec<Cut>,
    start: Vec<u32>,
    pub(super) h: f32,
}
impl<'a> Skin<'a> {
    pub(super) fn new(
        tris: &'a [Triangle],
        guides: &'a [GuideTriangle],
        skins: &'a Skins,
        h: f32,
    ) -> Self {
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
    pub(super) fn level(&self, t: usize, at: V) -> i32 {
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
    pub(super) fn has(&self, t: usize, wanted: impl Fn(i32) -> bool) -> (bool, bool) {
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
    pub(super) fn part(&self, t: usize, p: V, wanted: impl Fn(i32) -> bool) -> Option<(V, V)> {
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

pub(super) fn from_segment(p: V, [a, b]: [V; 2]) -> (f32, f32) {
    let (edge, d) = (sub(b, a), sub(p, a));
    let t = (dot(d, edge) / sq(edge).max(f32::MIN_POSITIVE)).clamp(0., 1.);
    (sq(add(d, edge, -t)).sqrt(), t)
}

/// Whether the skin that gives a node of the clay its distance is one that is seen. (Between the
/// two lies no other, so the node's own winding says so: clay inside that skin, air outside. But
/// a node between a flat facet and the smooth surface over it may count as on either side, so the
/// skin's own level has its say too.)
pub(super) fn tells(vol: &Volume, skin: &Skin, winding: &[i16], i: usize, p: V) -> bool {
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
pub(super) fn clear(vol: &mut Volume, skin: &Skin, seen: &Sheet, winding: &[i16]) {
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
