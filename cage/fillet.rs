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
/// How far from the new surface its distances are worked out, in steps of the grid.
const BAND: f32 = 2.5;
const NONE: u32 = u32::MAX;

fn ease(t: f32) -> f32 {
    let t = t.clamp(0., 1.);
    t * t * (3. - 2. * t)
}

/// What a crossing of two sheets is, from the winding outside both.
#[derive(Clone, Copy, PartialEq, Debug)]
enum Kind {
    /// Nothing outside both: air between two parts of the clay.
    Hollow,
    /// Clay only inside both: the sharp edge where the surface was turned inside out.
    Lip,
    /// Clay all round: a third part covers the crossing.
    Covered,
    /// Air all round.
    Bare,
    /// The winding could not be read: other sheets lie too close.
    Unsure,
}

/// One crossing of two triangles.
pub(super) struct Crease {
    ends: [V; 2],
    tris: [u32; 2],
    /// Away from both sheets.
    out: V,
    width: f32,
    kind: Kind,
}
impl Crease {
    fn middle(&self) -> V {
        std::array::from_fn(|a| 0.5 * (self.ends[0][a] + self.ends[1][a]))
    }
}

/// The crossings of the surface with itself, each judged by the winding about it, in the order of
/// their triangles, whatever the cells are called.
pub(super) fn creases(
    vol: &Volume,
    tris: &[Triangle],
    seams: &Seams,
    width: impl Fn(usize) -> f32,
    bins: &mut ScanBins,
) -> Vec<Crease> {
    let mut found: Vec<_> = seams
        .values()
        .flatten()
        .enumerate()
        .map(|(i, seam)| Crease {
            ends: seam.ends,
            tris: seam.triangles,
            out: seam.inward.map(|v| -v),
            width: width(i),
            kind: Kind::Unsure,
        })
        .collect();
    found.sort_by_key(|c| c.tris);
    found.dedup_by_key(|c| c.tris);
    for crease in &mut found {
        crease.kind = judge(vol, tris, bins, crease);
    }
    found
}

fn judge(vol: &Volume, tris: &[Triangle], bins: &mut ScanBins, crease: &Crease) -> Kind {
    if !crease.out.iter().all(|v| v.is_finite()) {
        return Kind::Unsure;
    }
    let at = crease.middle();
    for step in [0.1, 0.03, 0.3, 0.01] {
        let mut side = |t: f32| bins.winding(vol, tris, add(at, crease.out, t * vol.h));
        let (outside, inside) = (side(step), side(-step));
        if inside - outside == 2 {
            return match outside {
                0 => Kind::Hollow,
                -1 => Kind::Lip,
                1.. => Kind::Covered,
                _ => Kind::Bare,
            };
        }
    }
    Kind::Unsure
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

/// What the pass reads: the triangles, their smooth normals and which of them are inside out.
struct Skin<'a> {
    tris: &'a [Triangle],
    guides: &'a [GuideTriangle],
    around: Around,
    hidden: Vec<bool>,
    h: f32,
}

/// One side of a hollow: the surface within reach of its curve, and how far along it each
/// triangle's corners lie from the curve.
struct Sheet {
    ids: Vec<u32>,
    along: Vec<V>,
    blocks: Vec<[V; 2]>,
    groups: Vec<[V; 2]>,
}
/// How a node stands to one sheet.
#[derive(Clone, Copy)]
struct Stand {
    distance: f32,
    normal: V,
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
fn outside_box(p: V, [lo, hi]: [V; 2]) -> f32 {
    let away: V = std::array::from_fn(|a| (lo[a] - p[a]).max(p[a] - hi[a]).max(0.));
    sq(away)
}
fn from_segment(p: V, [a, b]: [V; 2]) -> (f32, f32) {
    let (edge, d) = (sub(b, a), sub(p, a));
    let t = (dot(d, edge) / sq(edge).max(f32::MIN_POSITIVE)).clamp(0., 1.);
    (sq(add(d, edge, -t)).sqrt(), t)
}

impl Sheet {
    /// Walks out from the curve (`side`: the triangles it passes through on this side, each with
    /// its crossing) over the surface that is not inside out, as far as `most`.
    fn walk(skin: &Skin, side: &[(u32, [V; 2])], most: f32, far: &mut [f32]) -> Self {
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
                if skin.hidden[t] {
                    continue;
                }
                let tri = &skin.tris[t];
                for (k, edge) in [((c + 1) % 3, c), ((c + 2) % 3, (c + 2) % 3)] {
                    let length = sq(tri.edge[edge]).sqrt();
                    push(far, &mut queue, skin.guides[t].corners[k], d + length);
                }
            }
        }
        let mut ids: Vec<u32> = reached
            .iter()
            .flat_map(|&c| skin.around.at(c))
            .map(|slot| slot / 3)
            .filter(|&t| !skin.hidden[t as usize])
            .collect();
        ids.sort_unstable();
        ids.dedup();
        let along = ids
            .iter()
            .map(|&t| {
                skin.guides[t as usize]
                    .corners
                    .map(|c| far[c as usize].min(2. * most))
            })
            .collect();
        for corner in reached {
            far[corner as usize] = f32::MAX;
        }
        let blocks: Vec<_> = ids
            .chunks(8)
            .map(|run| box_of(run.iter().map(|&t| skin.tris[t as usize].extent())))
            .collect();
        let groups = blocks
            .chunks(8)
            .map(|run| box_of(run.iter().copied()))
            .collect();
        Self {
            ids,
            along,
            blocks,
            groups,
        }
    }
    /// The sheet's nearest triangle (the lowest of several as near), begun from a likely one.
    fn nearest(&self, skin: &Skin, p: V, hint: u32) -> u32 {
        let reach = |k: usize| skin.tris[self.ids[k] as usize].distance2(p);
        let (mut index, mut best) = if (hint as usize) < self.ids.len() {
            (hint as usize, reach(hint as usize))
        } else {
            (usize::MAX, f32::MAX)
        };
        for (g, &group) in self.groups.iter().enumerate() {
            if outside_box(p, group) > best {
                continue;
            }
            for b in 8 * g..(8 * g + 8).min(self.blocks.len()) {
                if outside_box(p, self.blocks[b]) > best {
                    continue;
                }
                for k in 8 * b..(8 * b + 8).min(self.ids.len()) {
                    let d = reach(k);
                    if d < best || (d == best && k < index) {
                        (best, index) = (d, k);
                    }
                }
            }
        }
        index as u32
    }
    /// `air`: whether the place is outside the clay, where no sheet's inside can be.
    fn stand(&self, skin: &Skin, p: V, hint: u32, air: bool) -> Option<Stand> {
        let index = self.nearest(skin, p, hint);
        let tri = *self.ids.get(index as usize)?;
        let (t, guide) = (&skin.tris[tri as usize], &skin.guides[tri as usize]);
        let (weights, foot) = bent::foot(p, t, guide);
        let smooth = bent::bent_at(p, weights, foot, t, guide);
        let away = sub(p, foot);
        let flat = sq(away).sqrt();
        // Beyond a sheet's end, or round a sharp edge of its own, the way to it is not along its
        // normal: there its plain distance is the fair one, and the way itself the normal.
        let along_normal = dot(away, smooth.normal).abs() / flat.max(f32::MIN_POSITIVE);
        let keep = ease((along_normal - 0.5) / 0.4).max(ease(1.5 - flat / (0.5 * skin.h)));
        let mut distance = keep * smooth.distance + (1. - keep) * flat;
        if air && distance < 0. {
            // In the air behind a sheet: its side cannot be told, so only its distance counts.
            distance += ease(-distance / (0.4 * skin.h) - 1.) * (flat - distance);
        }
        let normal = if keep < 1. {
            let way = away.map(|v| v / flat.max(f32::MIN_POSITIVE));
            norm(std::array::from_fn(|a| {
                keep * smooth.normal[a] + (1. - keep) * way[a]
            }))
        } else {
            smooth.normal
        };
        Some(Stand {
            distance,
            normal,
            along: dot(weights, self.along[index as usize]),
            tri,
            hint: index,
        })
    }
}

/// Which triangles are inside out, wholly or in part: outside them the winding is below nothing.
/// Between a node and the nearest triangle to it lies no other, so the node's own winding is the
/// winding on its side of that triangle.
fn hidden(
    vol: &Volume,
    tris: &[Triangle],
    events: &[i16],
    inverted: bool,
    creases: &[Crease],
) -> Vec<bool> {
    let mut hidden = vec![false; tris.len()];
    for crease in creases {
        if matches!(crease.kind, Kind::Lip | Kind::Bare) {
            for t in crease.tris {
                hidden[t as usize] = true;
            }
        }
    }
    if !inverted {
        return hidden;
    }
    let [nx, ny, _] = vol.dims;
    for (i, (&guide, &winding)) in vol.guide.iter().zip(events).enumerate() {
        let id = (guide & 0x00ff_ffff) as usize;
        if id == 0 || winding > 0 || hidden[id - 1] {
            continue;
        }
        let t = &tris[id - 1];
        let p = vol.world(i % nx, i / nx % ny, i / (nx * ny));
        let height = dot(sub(p, t.p[0]), t.n);
        // (Only straight above or below the triangle is its side plain.)
        if height.abs() >= 0.9 * t.distance2(p).sqrt() && (height < 0. || winding < 0) {
            hidden[id - 1] = true;
        }
    }
    hidden
}

/// One hollow curve: its crossings, how wide the fillet may be at the two ends of each, and its
/// two sheets.
struct Curve {
    ends: Vec<[V; 2]>,
    widths: Vec<[f32; 2]>,
    even: bool,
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
        for (&ends, widths) in self.ends.iter().zip(&self.widths) {
            let (d, t) = from_segment(p, ends);
            if d < best.0 {
                best = (d, widths[0] + t * (widths[1] - widths[0]));
            }
        }
        best.1
    }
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
    events: &[i16],
    inverted: bool,
    mut creases: Vec<Crease>,
) {
    if guides.len() != tris.len() || !creases.iter().any(|c| c.kind == Kind::Hollow) {
        return;
    }
    let links = links(&creases);
    // What a crossing cannot say of itself, its neighbours along the curve say.
    for _ in 0..8 {
        let mut told = Vec::new();
        for &(i, j) in &links {
            for (i, j) in [(i as usize, j as usize), (j as usize, i as usize)] {
                if creases[i].kind == Kind::Unsure && creases[j].kind != Kind::Unsure {
                    told.push((i, creases[j].kind));
                }
            }
        }
        if told.is_empty() {
            break;
        }
        for (i, kind) in told {
            creases[i].kind = kind;
        }
    }
    let skin = Skin {
        tris,
        guides,
        around: Around::new(guides),
        hidden: hidden(vol, tris, events, inverted, &creases),
        h: vol.h,
    };
    let mut touches = Vec::new();
    let mut seen = vec![0u64; vol.dist.len().div_ceil(64)];
    let mut far = vec![f32::MAX; skin.around.start.len()];
    for curve in curves(&skin, &creases, &links, &mut far) {
        flood(vol, &skin, &curve, &mut seen, &mut touches);
    }
    settle(vol, touches);
}

fn curves(
    skin: &Skin,
    creases: &[Crease],
    links: &[(u32, u32)],
    far: &mut [f32],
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
        c.kind == Kind::Hollow && c.width > 0.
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
        .filter(|c| c.kind == Kind::Lip)
        .map(|c| {
            let edges = c.tris.iter().flat_map(|&t| skin.tris[t as usize].edge);
            (c.ends, edges.map(sq).fold(0., f32::max).sqrt())
        })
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
        lips: &[([V; 2], f32)],
        far: &mut [f32],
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
        let sheets = [0, 1].map(|s| Sheet::walk(skin, &feet[s], most, far));
        if sheets.iter().any(|s| s.ids.is_empty()) {
            return None;
        }
        // How wide the fillet may be at each crossing. It grows from nothing with the depth to
        // which the two parts overlap; it closes where the two sheets come together along the
        // surface, for there they are one sheet; and it closes towards a sharp lip.
        let middles: Vec<V> = pieces
            .iter()
            .map(|&(i, _)| creases[i as usize].middle())
            .collect();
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
        for ((w, &at), (first, second)) in widths
            .iter_mut()
            .zip(&middles)
            .zip(feet[0].iter().zip(&feet[1]))
        {
            for (sheet, t) in [(&sheets[0], second.0), (&sheets[1], first.0)] {
                if let Ok(k) = sheet.ids.binary_search(&t) {
                    let (weights, _) =
                        bent::foot(at, &skin.tris[t as usize], &skin.guides[t as usize]);
                    *w = w.min(0.5 * dot(weights, sheet.along[k]));
                }
            }
            for &(ends, edge) in lips {
                *w = w.min((0.7 * (from_segment(at, ends).0 - edge)).max(0.));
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
        Some(Self {
            ends,
            widths,
            even,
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
            let gap = |p: V| ends[j].map(|q| sq(sub(p, q))).into_iter().fold(FAR, f32::min);
            let end = usize::from(gap(ends[i][1]) < gap(ends[i][0]));
            sums[i][end].0 += widths[j];
            sums[i][end].1 += 1.;
        }
    }
    sums.iter().map(|s| s.map(|(sum, count)| sum / count)).collect()
}

/// The width that the overlap of the two sheets allows at a place on their curve: four times the
/// depth of the clay that is inside both, looked for on the way in from there.
fn lap(skin: &Skin, sheets: &[Sheet; 2], at: V, out: V, blend: f32) -> f32 {
    let mut width = 0f32;
    let mut hints = [NONE; 2];
    for step in [0.5, 0.35, 0.25, 0.175, 0.125, 0.0875, 0.0625, 0.04, 0.025, 0.0125] {
        let p = add(at, out, -step * blend);
        let mut depth = f32::MAX;
        for (sheet, hint) in sheets.iter().zip(&mut hints) {
            if let Some(stand) = sheet.stand(skin, p, *hint, false) {
                *hint = stand.hint;
                depth = depth.min(-stand.distance);
            }
        }
        width = width.max((8. * depth).min(2. * blend) - 0.25 * step * blend);
        if width >= blend {
            return blend;
        }
    }
    width.max(0.)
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
        all().all(|t| skin.tris[t].p.iter().all(|&p| dot(n, sub(p, q)) <= tolerance))
    });
    planes
}

/// Works out one hollow's fillet at every node about it, spreading from the curve.
fn flood(vol: &Volume, skin: &Skin, curve: &Curve, seen: &mut [u64], touches: &mut Vec<Touch>) {
    let h = vol.h;
    let [nx, ny, nz] = vol.dims;
    let mut queue: Vec<(u32, [u32; 2])> = Vec::new();
    let mut visit = |queue: &mut Vec<_>, node: usize, hints: [u32; 2]| {
        let (word, bit) = (node / 64, 1u64 << (node % 64));
        if seen[word] & bit == 0 {
            seen[word] |= bit;
            queue.push((node as u32, hints));
        }
    };
    for &ends in &curve.ends {
        let around = box_of(ends.iter().map(|&p| [p, p]));
        let [lo, hi] = vol.region(around, 1.8 * h);
        for z in lo[2]..=hi[2] {
            for y in lo[1]..=hi[1] {
                for x in lo[0]..=hi[0] {
                    if from_segment(vol.world(x, y, z), ends).0 <= 1.8 * h {
                        visit(&mut queue, vol.idx(x, y, z), [NONE; 2]);
                    }
                }
            }
        }
    }
    let mut next = 0;
    while next < queue.len() {
        let (node, hints) = queue[next];
        next += 1;
        let i = node as usize;
        let at = [i % nx, i / nx % ny, i / (nx * ny)];
        let p = vol.world(at[0], at[1], at[2]);
        let plain = vol.dist[i];
        let stand = |s: usize| curve.sheets[s].stand(skin, p, hints[s], plain >= 0.);
        let (Some(a), Some(b)) = (stand(0), stand(1)) else {
            continue;
        };
        if a.tri == b.tri {
            continue;
        }
        let fade = [a, b]
            .iter()
            .map(|s| ease((curve.most - s.along) / (FADE * curve.blend)))
            .product::<f32>();
        if fade <= 0. {
            continue;
        }
        let width = fade * curve.width(p) * ease(1. - dot(a.normal, b.normal));
        let joined = rounded(&[a.distance, b.distance], |_, _| width);
        let bent = width > (a.distance - b.distance).abs();
        if bent || joined < plain - 0.01 * h {
            let above = curve.roofs.iter().map(|&(q, n)| dot(n, sub(p, q)));
            touches.push(Touch {
                node,
                width,
                fade,
                floor: above.fold(-FAR, f32::max),
                stands: [a, b],
            });
            if joined < BAND * h && plain > -2. * h {
                let hints = [a.hint, b.hint];
                for (axis, stride) in [1, nx, nx * ny].into_iter().enumerate() {
                    if at[axis] > 0 {
                        visit(&mut queue, i - stride, hints);
                    }
                    if at[axis] + 1 < [nx, ny, nz][axis] {
                        visit(&mut queue, i + stride, hints);
                    }
                }
            }
        }
    }
    for (node, _) in queue {
        seen[node as usize / 64] = 0;
    }
}

/// Puts the fillets into the grid. Where several hollows meet, their sheets are taken together.
fn settle(vol: &mut Volume, mut touches: Vec<Touch>) {
    let h = vol.h;
    touches.sort_by_key(|t| t.node);
    let mut changed = Vec::new();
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
        let floor = here.iter().map(|t| t.floor).fold(FAR, f32::min);
        let fade = here.iter().map(|t| t.fade).fold(0., f32::max);
        let joined = rounded(&distances, width).max(floor);
        if joined < plain {
            let new = plain + fade * (joined - plain);
            vol.dist[i] = new;
            changed.push(i);
            // The nearer sheet is what is seen here, not a skin buried under it; and the more the
            // fillet changed the distance, the more the shading follows the field itself.
            let nearer = sheets
                .iter()
                .min_by(|a, b| a.distance.total_cmp(&b.distance))
                .unwrap();
            let altered = (((plain - new) * (4. / h)).min(1.) * 255.) as u32;
            vol.guide[i] = (nearer.tri + 1) | (altered << 24);
        }
    }
    spread(vol, changed);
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
