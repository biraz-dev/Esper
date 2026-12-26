//! What of the surface is seen, and what is buried or lies in the air. Where the surface passes
//! through itself, the winding on the two sides of each piece of it says which: this file finds
//! the crossings' own pieces, the level of every triangle and of every place on one, and heals the
//! distances close over skins that are buried. The join (fillet.rs) is laid from it.
//!
//! One rule holds all through: a skin is left out only where it is known to be buried, or known to
//! lie in the air. Whatever cannot be told counts as seen. That can leave a dent where the form
//! had one; the other way about, a face would be lifted off its own place.
use super::{add, bent, dot, fillet::Sheet, fillet::NONE, sq, sub, ScanBins, Triangle, Volume, V};
use crate::{contact::Seams, cross, norm, GuideTriangle};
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
    /// What lies about it. Nothing: a hollow, air between two parts of the clay. One less: a sharp
    /// lip, clay only inside both sheets. More: a third part covers it (as many deep), or it is
    /// neither, as along an edge that lies level with the other sheet (`NOTHING`).
    pub(super) outside: Option<i32>,
    /// The level of each of the two triangles beside the crossing: outside the other's sheet,
    /// then inside it.
    levels: [[i32; 2]; 2],
}
impl Crease {
    pub(super) fn middle(&self) -> V {
        std::array::from_fn(|a| 0.5 * (self.ends[0][a] + self.ends[1][a]))
    }
    pub(super) fn long(&self) -> f32 {
        sq(sub(self.ends[1], self.ends[0])).sqrt()
    }
}

/// The surface as the join needs it: its crossings with itself, in the order of their triangles
/// (whatever the cells are called), and the level of every triangle no crossing touches.
#[derive(Default)]
pub(super) struct Skins {
    pub(super) creases: Vec<Crease>,
    pub(super) links: Vec<(u32, u32)>,
    levels: Vec<i32>,
    around: Around,
    /// The crossings of each crossed triangle, one after another; `start` says where each
    /// triangle's begin.
    cuts: Vec<Cut>,
    start: Vec<u32>,
}
impl Skins {
    /// Whether the whole of the surface is there to be seen.
    pub fn whole(&self) -> bool {
        self.levels.iter().all(|&level| level == 0)
    }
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
                levels: [[0; 2]; 2],
            })
            .collect();
        // So near to each other two places are one: some fifty times what the rounding of any place
        // on the grid can move it.
        let size = vol.dims.into_iter().max().unwrap_or(0) as f32;
        let one = (3e-6 * size).max(5e-4) * vol.h;
        creases.retain(|c| cuts(tris, c, one, vol.h));
        creases.sort_by_key(|c| c.tris);
        creases.dedup_by_key(|c| c.tris);
        let mut creases = pieces(tris, creases, one, vol.h);
        let around = Around::new(guides);
        for crease in &mut creases {
            let (outside, levels) = about(vol, tris, bins, crease);
            (crease.outside, crease.levels) = (Some(outside), levels);
        }
        let links = links(&creases, one);
        specks(&mut creases, &links, vol.h);
        gaps(&mut creases, &links, vol.h);
        let levels = levels(vol, tris, guides, &creases, &around, bins);
        let mut rows = Vec::with_capacity(2 * creases.len());
        for c in &creases {
            for (k, levels) in c.levels.into_iter().enumerate() {
                let [t, other] = [c.tris[k], c.tris[1 - k]];
                let cut = Cut {
                    ends: c.ends,
                    way: across(c.ends, &tris[t as usize], &tris[other as usize]),
                    levels,
                };
                rows.push((t, other, cut));
            }
        }
        rows.sort_by_key(|&(t, other, _)| (t, other));
        let mut start = vec![0; tris.len() + 1];
        for (t, ..) in &rows {
            start[*t as usize + 1] += 1;
        }
        for t in 0..tris.len() {
            start[t + 1] += start[t];
        }
        let mut skins = Self {
            creases,
            links,
            levels,
            around,
            cuts: rows.into_iter().map(|(.., cut)| cut).collect(),
            start,
        };
        skins.doubt(vol, tris, guides, bins);
        skins
    }
    /// Reads each crossed triangle at a few places. Where one is seen that its crossings say is
    /// not, a crossing of it was missed (faces that touch, their places rounded), and the whole of
    /// it counts as seen.
    fn doubt(
        &mut self,
        vol: &Volume,
        tris: &[Triangle],
        guides: &[GuideTriangle],
        bins: &ScanBins,
    ) {
        let skin = Skin::new(tris, guides, self, vol.h);
        let crossed = (0..tris.len()).filter(|&t| self.levels[t] == CROSSED);
        let doubtful: Vec<usize> = crossed
            .filter(|&t| {
                PLACES.iter().any(|&weights| {
                    let at = tris[t].at(weights);
                    let clear = |c: &Cut| from_segment(at, c.ends).0 > 0.02 * vol.h;
                    skin.level(t, at) != 0
                        && skin.cuts(t).iter().all(clear)
                        && read(vol, tris, bins, t, at) == 0
                })
            })
            .collect();
        for t in doubtful {
            for cut in &mut self.cuts[self.start[t] as usize..self.start[t + 1] as usize] {
                cut.levels = [0; 2];
            }
        }
    }
}
/// Where a triangle is read: about its middle, and near each of its corners. (Not at round parts
/// of it: there the walls of other parts stand, where a form is set out on round numbers.)
const PLACES: [V; 4] = [
    [0.341, 0.322, 0.337],
    [0.793, 0.117, 0.09],
    [0.086, 0.803, 0.111],
    [0.121, 0.092, 0.787],
];
impl Triangle {
    /// The place in it where its corners have these weights.
    fn at(&self, [u, v, w]: V) -> V {
        std::array::from_fn(|a| u * self.p[0][a] + v * self.p[1][a] + w * self.p[2][a])
    }
}
/// The level of a triangle, read at one of its places.
fn read(vol: &Volume, tris: &[Triangle], bins: &ScanBins, t: usize, at: V) -> i32 {
    let [outside, inside] =
        [HAIR, -HAIR].map(|off| bins.winding_at(vol, tris, add(at, tris[t].n, off * vol.h)));
    level(outside, inside)
}

/// Whether two triangles cross to any effect. Where one merely touches the other at a point (or
/// their crossing is no longer than two places that are `one`), or the two lie in one plane but for
/// the rounding of their places, nothing is parted by it, and what lies on its two sides is one.
fn cuts(tris: &[Triangle], crease: &Crease, one: f32, h: f32) -> bool {
    let [a, b] = crease.tris.map(|t| &tris[t as usize]);
    let size = |t: &Triangle| t.edge.iter().map(|&e| sq(e)).fold(0., f32::max);
    let apart = sq(cross(a.n, b.n)) * size(a).min(size(b));
    crease.long() > one && apart > (HAIR * h).powi(2)
}

/// A crossing that a third part of the surface cuts is taken as the pieces it is cut into: what
/// lies about them is not the same.
fn pieces(tris: &[Triangle], creases: Vec<Crease>, one: f32, h: f32) -> Vec<Crease> {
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
            .chain(&others[&b])
            .filter(|&&t| t != a && t != b)
            .filter_map(|&t| {
                let third = &tris[t as usize];
                let [from, to] = c.ends.map(|p| dot(sub(p, third.p[0]), third.n));
                let part = from / (from - to);
                let at = add(c.ends[0], along, part);
                // (Or past its edge by no more than a rounding.)
                let within = |i: usize| {
                    dot(sub(at, third.p[i]), third.inward[i]) * third.inv_len[i].sqrt() >= -1e-4 * h
                };
                ((from < 0.) != (to < 0.) && (0..3).all(within)).then_some(part)
            })
            .collect();
        cuts.sort_by(f32::total_cmp);
        cuts.push(1.);
        let (least, mut last) = (2. * one / sq(along).sqrt().max(2. * one), 0.);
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

/// How far off a skin its two sides are read, in steps of the grid: nearer than any gap that
/// matters, further than any rounding.
pub(super) const HAIR: f32 = 0.003;

/// The level of a piece of the surface from the winding just outside and just inside it. At
/// nothing it is seen: clay on one side of it alone, however many skins lie in that one place.
/// Above, it is buried, clay on both sides; below, it lies in the air (it is turned inside out).
fn level(outside: i32, inside: i32) -> i32 {
    match (outside > 0, inside > 0) {
        (true, true) => outside,
        (false, false) => outside.min(-1),
        _ => 0,
    }
}
/// What several readings of one piece come to. Where they are not all one, it counts as seen.
fn agreed(readings: impl IntoIterator<Item = i32>) -> i32 {
    let mut readings = readings.into_iter();
    let first = readings.next().unwrap_or(0);
    if first != 0 && readings.all(|level| level.signum() == first.signum()) {
        first
    } else {
        0
    }
}

/// What lies about a crossing: what kind it is (`Crease::outside`), and the levels of its two
/// triangles on either side of it.
fn about(
    vol: &Volume,
    tris: &[Triangle],
    bins: &ScanBins,
    crease: &Crease,
) -> (i32, [[i32; 2]; 2]) {
    let [a, b] = crease.tris.map(|t| &tris[t as usize]);
    let at = crease.middle();
    let levels = |bins: &ScanBins| {
        [(a, b), (b, a)].map(|(t, other)| halves(vol, tris, bins, crease.ends, t, other))
    };
    let own = |levels: [[Option<i32>; 2]; 2]| {
        levels.map(|[out, under]| {
            // (The side that a triangle does not reach takes the level of the other, for the
            // places on its very edge.)
            let either = out.or(under).unwrap_or(0);
            [out.unwrap_or(either), under.unwrap_or(either)]
        })
    };
    let between = sub(a.n, b.n);
    if sq(between).min(sq(add(a.n, b.n, 1.))) <= 2e-3 {
        // The two all but lie in one plane, and there is no reading between them: a hollow where
        // nothing on either triangle says otherwise.
        let levels = levels(bins);
        let hollow = levels.iter().all(|[out, under]| {
            out.is_none_or(|level| level == 0) && under.is_none_or(|level| level > 0)
        });
        return (if hollow { 0 } else { NOTHING }, own(levels));
    }
    // The four quarters that the two sheets part, a twentieth of a step from the crossing. So a
    // wall that stands less than that above another part's face is level with it: a hair's move
    // then changes nothing of what the crossing is. (Nor is it read past the ends of a short one.)
    let (reach, between) = ((0.05 * vol.h).min(0.5 * crease.long()), norm(between));
    let [open, deep, left, right] = [
        (crease.out, reach),
        (crease.out, -reach),
        (between, reach),
        (between, -reach),
    ]
    .map(|(way, t)| bins.winding_at(vol, tris, add(at, way, t)));
    if [deep, left, right] == [open + 2, open + 1, open + 1] {
        // Two sheets that pass through each other, and nothing else near.
        let levels = [open, open + 1].map(|outside| level(outside, outside + 1));
        return (open, [levels; 2]);
    }
    // Something else lies there too, such as a wall's own end, level with the other sheet.
    let kind = match [open, left, right, deep].map(|winding| winding > 0) {
        [false, true, true, true] => 0,
        [false, false, false, true] if open < 0 => -1,
        _ => NOTHING,
    };
    (kind, own(levels(bins)))
}
/// A crossing that is neither a hollow nor a lip: nothing is to be seen of it, or it lies along
/// the edge of one of its sheets, level with the other.
const NOTHING: i32 = i32::MAX;

/// In the plane of a triangle, square to its crossing with another: the way out of the other's
/// sheet.
fn across(ends: [V; 2], t: &Triangle, other: &Triangle) -> V {
    let lean = add(other.n, t.n, -dot(other.n, t.n));
    let size = sq(lean).sqrt();
    if size > 1e-3 {
        return lean.map(|v| v / size);
    }
    // The two all but lie in one plane, and the crossing itself must say.
    let way = cross(sub(ends[1], ends[0]), t.n);
    let size = sq(way).sqrt().max(f32::MIN_POSITIVE) * if dot(way, lean) < 0. { -1. } else { 1. };
    way.map(|v| v / size)
}

/// The levels of the two sides of a triangle beside its crossing with another, each read on the
/// triangle itself, close by; none for a side that it does not reach.
fn halves(
    vol: &Volume,
    tris: &[Triangle],
    bins: &ScanBins,
    ends: [V; 2],
    t: &Triangle,
    other: &Triangle,
) -> [Option<i32>; 2] {
    let h = vol.h;
    let at: V = std::array::from_fn(|a| 0.5 * (ends[0][a] + ends[1][a]));
    let way = across(ends, t, other);
    let sine = sq(cross(t.n, other.n)).sqrt();
    [1., -1.].map(|side| {
        // How far the triangle runs that way, straight out from the crossing's middle.
        let far = (0..3)
            .map(|i| {
                let falls = -side * dot(way, t.inward[i]);
                let inside = dot(sub(at, t.p[i]), t.inward[i]);
                if falls > 0. {
                    inside / falls
                } else {
                    f32::MAX
                }
            })
            .fold(f32::MAX, f32::min);
        if far < 1e-3 * h {
            return None;
        }
        // The flatter the two sheets meet, the further from the crossing they come apart.
        let near = (0.03 * h).max(1e-3 * h / sine.max(1e-9));
        Some(agreed([1., 3.].map(|times| {
            let away = (times * near).min(0.5 * far);
            let off = (0.3 * away * sine).clamp(0.1 * HAIR * h, HAIR * h);
            let on = add(at, way, side * away);
            let [outside, inside] =
                [off, -off].map(|off| bins.winding_at(vol, tris, add(on, t.n, off)));
            level(outside, inside)
        })))
    })
}

const CROSSED: i32 = i32::MIN;

/// Which triangles have a node of the air straight before them that is nearest to them: nothing
/// lies between the two, so unless they are turned inside out they are seen. (Only within two
/// steps: so far each triangle writes itself into the grid about it, and further off the nearest
/// that a node knows of need not be the nearest there is.)
fn open(vol: &Volume, tris: &[Triangle]) -> Vec<bool> {
    let mut open = vec![false; tris.len()];
    let [nx, ny, nz] = vol.dims;
    for z in 0..nz {
        for y in 0..ny {
            let row = vol.idx(0, y, z);
            for x in 0..nx {
                let Some(t) = (vol.guide[row + x] as usize).checked_sub(1) else {
                    continue;
                };
                if vol.dist[row + x] >= 0. && !open[t] {
                    let (p, tri) = (vol.world(x, y, z), &tris[t]);
                    let before = |k: usize| dot(sub(p, tri.p[k]), tri.inward[k]) > 0.;
                    let height = dot(sub(p, tri.p[0]), tri.n);
                    open[t] = height > 0. && height < 1.99 * vol.h && (0..3).all(before);
                }
            }
        }
    }
    open
}

/// The level of every triangle that no crossing touches. Those joined along their edges share one,
/// and a few of each such patch are read. But a patch can hold triangles of two levels, where a
/// skin ends within a hair of another and no crossing is found (and nobody looks for one inside a
/// cell). So a triangle that is not plainly open to the air, nor deep in the clay with the rest of
/// its patch, is read by itself.
fn levels(
    vol: &Volume,
    tris: &[Triangle],
    guides: &[GuideTriangle],
    creases: &[Crease],
    around: &Around,
    bins: &ScanBins,
) -> Vec<i32> {
    let mut levels = vec![0; tris.len()];
    for t in creases.iter().flat_map(|c| c.tris) {
        levels[t as usize] = CROSSED;
    }
    let open = open(vol, tris);
    let read = |t: usize, k: usize| read(vol, tris, bins, t, tris[t].at(PLACES[k]));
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
            let [a, b, c] = guides[patch[next]].corners;
            for (a, b) in [(a, b), (b, c), (c, a)] {
                for &slot in around.at(a) {
                    let t = slot as usize / 3;
                    if !done[t] && levels[t] != CROSSED && guides[t].corners.contains(&b) {
                        done[t] = true;
                        patch.push(t);
                    }
                }
            }
            next += 1;
        }
        let count = patch.len();
        let told = [0, count / 4, count / 2, 3 * count / 4, count - 1].map(|k| read(patch[k], 0));
        let shared = told[0] != 0 && told.iter().all(|&level| level == told[0]);
        let upright = told.iter().all(|&level| level >= 0);
        for &t in &patch {
            if upright && open[t] {
                continue;
            }
            levels[t] = if shared && !between(vol, &tris[t]) {
                told[0]
            } else {
                match read(t, 0) {
                    0 => 0,
                    told => agreed([told, read(t, 1), read(t, 2), read(t, 3)]),
                }
            };
        }
    }
    levels
}
/// Whether both air and clay lie within a step of a triangle.
fn between(vol: &Volume, t: &Triangle) -> bool {
    let [lo, hi] = vol.region(t.extent(), vol.h);
    let (mut air, mut clay) = (false, false);
    for z in lo[2]..=hi[2] {
        for y in lo[1]..=hi[1] {
            let row = vol.idx(0, y, z);
            for d in &vol.dist[row + lo[0]..=row + hi[0]] {
                air |= *d >= 0.;
                clay |= *d < 0.;
            }
        }
    }
    air && clay
}

/// Pairs of crossings that meet end to end. (Where a curve runs through a triangle close by its
/// corner, that piece of it is too short to be kept: the two about it, whose ends meet no other,
/// follow each other across it.)
fn links(creases: &[Crease], one: f32) -> Vec<(u32, u32)> {
    let ends: Vec<V> = creases.iter().flat_map(|c| c.ends).collect();
    let mut met = together(&ends, one);
    let mut alone = vec![true; ends.len()];
    for &(a, b) in &met {
        (alone[a as usize], alone[b as usize]) = (false, false);
    }
    let loose: Vec<u32> = (0..ends.len() as u32)
        .filter(|&k| alone[k as usize])
        .collect();
    let places: Vec<V> = loose.iter().map(|&k| ends[k as usize]).collect();
    let across = together(&places, 4. * one);
    met.extend(
        across
            .into_iter()
            .map(|(a, b)| (loose[a as usize], loose[b as usize])),
    );
    let pairs = met
        .into_iter()
        .map(|(a, b)| (a / 2, b / 2))
        .filter(|(i, j)| i != j);
    let mut found: Vec<_> = pairs.map(|(i, j)| (i.min(j), i.max(j))).collect();
    found.sort_unstable();
    found.dedup();
    found
}
/// Pairs of these places that lie no further from each other than `near`. (Where very many lie in
/// one place, as in the middle of a sharp fold of short cells, each is told of the first few dozen
/// about it alone: they all hang together by those.)
fn together(places: &[V], near: f32) -> Vec<(u32, u32)> {
    let low = |k: usize| places.iter().map(|p| p[k]).fold(f32::INFINITY, f32::min);
    let lo = [0, 1, 2].map(low);
    // Boxes several times as wide, so that few places look into more than their own.
    let within = |p: V, off: f32| -> [i32; 3] {
        std::array::from_fn(|k| ((p[k] - lo[k] + off) / (6. * near)).floor() as i32)
    };
    let mut boxes = HashMap::<[i32; 3], Vec<u32>>::new();
    let mut found = Vec::new();
    for (i, &p) in places.iter().enumerate() {
        let (from, to) = (within(p, -1.01 * near), within(p, 1.01 * near));
        for x in from[0]..=to[0] {
            for y in from[1]..=to[1] {
                for z in from[2]..=to[2] {
                    let there = boxes.get(&[x, y, z]).into_iter().flatten();
                    let close = |&&j: &&u32| sq(sub(p, places[j as usize])) <= near * near;
                    found.extend(there.filter(close).take(64).map(|&j| (j, i as u32)));
                }
            }
        }
        boxes.entry(within(p, 0.)).or_default().push(i as u32);
    }
    found
}

/// The runs of crossings of one kind that follow each other: the first crossing of each one's run,
/// and how long that run is in all, from end to end.
pub(super) fn runs(creases: &[Crease], links: &[(u32, u32)], kind: i32) -> Vec<(u32, f32)> {
    let mut first: Vec<u32> = (0..creases.len() as u32).collect();
    fn root(first: &mut [u32], mut i: u32) -> u32 {
        while first[i as usize] != i {
            first[i as usize] = first[first[i as usize] as usize];
            i = first[i as usize];
        }
        i
    }
    let of = |i: u32| creases[i as usize].outside == Some(kind);
    for &(i, j) in links {
        if of(i) && of(j) {
            let (i, j) = (root(&mut first, i), root(&mut first, j));
            first[i.max(j) as usize] = i.min(j);
        }
    }
    let mut long = vec![0.; creases.len()];
    let first: Vec<u32> = (0..creases.len() as u32)
        .map(|i| root(&mut first, i))
        .collect();
    for (c, &first) in creases.iter().zip(&first) {
        long[first as usize] += c.long();
    }
    first.iter().map(|&i| (i, long[i as usize])).collect()
}
/// A short gap in a hollow is none: a crossing or two so close by an edge that the quarters about
/// them (`about`) take in what lies past it. Whether they do hangs on a hair, and a hollow broken
/// there would be two for as long, each with an end of its own, about which far less of the parts'
/// overlap is found, and with it a far narrower fillet all along. A gap may be three steps long
/// where both its triangles, read closer by, tell of a hollow. (They too can lie past an edge as
/// near as that, but for no more than a step and a quarter of it in all: where edges of two parts
/// lie on each other, they part one hollow from the next.)
fn gaps(creases: &mut [Crease], links: &[(u32, u32)], h: f32) {
    let runs = runs(creases, links, NOTHING);
    let mut untold = vec![0.; creases.len()];
    for (c, (first, _)) in creases.iter().zip(&runs) {
        let [[out_a, under_a], [out_b, under_b]] = c.levels;
        if (out_a, out_b) != (0, 0) || under_a.min(under_b) <= 0 {
            untold[*first as usize] += c.long();
        }
    }
    let mut beside = HashMap::<u32, Vec<u32>>::new();
    for (i, j) in links.iter().flat_map(|&(i, j)| [(i, j), (j, i)]) {
        let of = |i: u32| creases[i as usize].outside;
        let (first, long) = runs[i as usize];
        let short = long < 3. * h && untold[first as usize] < 1.25 * h;
        if of(i) == Some(NOTHING) && of(j) == Some(0) && short {
            let there = beside.entry(first).or_default();
            if !there.contains(&j) {
                there.push(j);
            }
        }
    }
    for (c, (first, _)) in creases.iter_mut().zip(runs) {
        if c.outside == Some(NOTHING) && beside.get(&first).is_some_and(|of| of.len() == 2) {
            c.outside = Some(0);
        }
    }
}
/// A hollow of less than a quarter of a step in all is none either: it comes and goes with the
/// rounding of places where walls stand level, and holds nothing that the grid could show.
fn specks(creases: &mut [Crease], links: &[(u32, u32)], h: f32) {
    let runs = runs(creases, links, 0);
    for (c, (_, long)) in creases.iter_mut().zip(runs) {
        if c.outside == Some(0) && long < 0.25 * h {
            c.outside = Some(NOTHING);
        }
    }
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
    /// In the triangle's plane, square to the crossing: the way out of the other's sheet.
    way: V,
    /// The triangle's level on that side, and on the other.
    levels: [i32; 2],
}

/// What the pass reads: the triangles, their smooth normals and their levels.
pub(super) struct Skin<'a> {
    pub(super) tris: &'a [Triangle],
    pub(super) guides: &'a [GuideTriangle],
    pub(super) around: &'a Around,
    levels: &'a [i32],
    cuts: &'a [Cut],
    start: &'a [u32],
    pub(super) h: f32,
}
impl<'a> Skin<'a> {
    pub(super) fn new(
        tris: &'a [Triangle],
        guides: &'a [GuideTriangle],
        skins: &'a Skins,
        h: f32,
    ) -> Self {
        Self {
            tris,
            guides,
            around: &skins.around,
            levels: &skins.levels,
            cuts: &skins.cuts,
            start: &skins.start,
            h,
        }
    }
    fn cuts(&self, t: usize) -> &[Cut] {
        &self.cuts[self.start[t] as usize..self.start[t + 1] as usize]
    }
    /// The level of a triangle at one of its places: that of the side of the nearest of its
    /// crossings on which the place lies.
    pub(super) fn level(&self, t: usize, at: V) -> i32 {
        if self.levels[t] != CROSSED {
            return self.levels[t];
        }
        let mut best = (f32::MAX, 0., 0);
        for cut in self.cuts(t) {
            let far = from_segment(at, cut.ends).0;
            let off = dot(sub(at, cut.ends[0]), cut.way);
            // (At a bend of the curve two crossings are as near: the one it stands clearer of
            // tells its side.)
            let close = 1e-4 * self.h;
            let clearer = off.abs() > best.1 || off.abs() == best.1 && far < best.0;
            if far < best.0 - close || (far < best.0 + close && clearer) {
                let level = cut.levels[usize::from(off < 0.)];
                best = (far.min(best.0), off.abs(), level);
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
        let mut levels = self.cuts(t).iter().flat_map(|c| c.levels);
        (levels.clone().any(&wanted), levels.all(&wanted))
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
            if cut.levels.into_iter().any(&wanted) {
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
    let Some(t) = id.checked_sub(1).filter(|_| winding[i] > 0) else {
        return false;
    };
    let (tri, guide) = (&skin.tris[t], &skin.guides[t]);
    let level = || match skin.levels[t] {
        CROSSED => skin.level(t, foot(p, tri, guide).1),
        level => level,
    };
    dot(sub(p, tri.p[0]), tri.n) < 0. && level() == 0
}

/// How far a place lies from the nearest skin that is seen, measured as the plain form's own
/// distances are, and which triangle that is.
pub(super) fn from_seen(skin: &Skin, seen: &Sheet, p: V, hint: &mut u32) -> Option<(f32, u32)> {
    let near = seen.stand(skin, p, *hint, None)?;
    *hint = near.hint;
    let t = near.tri as usize;
    let (tri, guide) = (&skin.tris[t], &skin.guides[t]);
    let (_, at) = skin.part(t, p, |level| level == 0)?;
    let far = if at == foot(p, tri, guide).1 {
        bent::bent(p, tri, guide).distance.abs()
    } else {
        // At the end of what is seen of it.
        sq(sub(p, bent::bent(at, tri, guide).point)).sqrt()
    };
    Some((far, near.tri))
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
                if !near[block + x / 8] || !(-2. * vol.h..=0.).contains(&d) || winding[i] <= 0 {
                    continue;
                }
                let p = vol.world(x, y, z);
                if tells(vol, skin, winding, i, p) || !beside_air(vol, i) {
                    continue;
                }
                match from_seen(skin, seen, p, &mut hint) {
                    Some((far, t)) if -far < d => found.push((i, -far, t + 1)),
                    _ => {}
                }
            }
        }
    }
    for (i, depth, guide) in found {
        vol.dist[i] = depth;
        vol.guide[i] = guide;
    }
}
/// Whether air lies beside a node, or two nodes off along the grid: whether the surface between
/// the nodes, and the way it faces, can be read from this one. (Any of the 26 about it counts:
/// where the surface runs aslant, the air can lie across a corner alone.)
fn beside_air(vol: &Volume, i: usize) -> bool {
    let [row, slab] = [vol.dims[0], vol.dims[0] * vol.dims[1]];
    let air = |j: usize| vol.dist[j] >= 0.;
    [i - slab, i, i + slab]
        .into_iter()
        .flat_map(|i| [i - row, i, i + row])
        .any(|i| air(i - 1) || air(i) || air(i + 1))
        || [1, row, slab]
            .into_iter()
            .any(|by| air(i - 2 * by) || air(i + 2 * by))
}

#[cfg(test)]
#[path = "skins_tests.rs"]
pub(super) mod tests;
