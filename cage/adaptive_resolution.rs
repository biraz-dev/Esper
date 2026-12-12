//! Recover narrow positive-winding regions before the common distance lattice
//! feeds the renderer, picker and meshers. All dimensions are in world units.
use super::{add, dot, sq, sub, ScanBins, Triangle, Volume, V};
use std::collections::{BTreeMap, HashMap};

struct Witness {
    center: V,
    radius: f32,
    owner: usize,
}

#[derive(Default)]
pub(super) struct Detail {
    witnesses: Vec<Witness>,
    pub cells: usize,
    radius: f32,
    lock_pitch: bool,
}

// Sample a chord through the material, not the air between two facing sheets.
// A normal ray works even when the entire chord misses all three grid planes.
// A subdivision emits nearby triangles together. Bound short runs of
// each chart once for the dense pass, then reject runs that the chord
// cannot reach. Keep the original triangle order and exact edge decisions.
struct Chords<'a> {
    skin: &'a [Triangle],
    bounds: Vec<[V; 2]>,
}
impl<'a> Chords<'a> {
    const RUN: usize = 8;
    fn new(skin: &'a [Triangle]) -> Self {
        let bounds = skin
            .chunks(Self::RUN)
            .map(|triangles| super::bounds(triangles.iter().copied()))
            .collect();
        Self { skin, bounds }
    }
    fn probe(&self, p: V, source: &Triangle, limit: f32) -> Option<Witness> {
        let mut shortest = limit;
        let end = add(p, source.n, -limit);
        // Allow for roundoff at a shared edge and for offset world frames.
        let pad: V = std::array::from_fn(|i| p[i].abs() * f32::EPSILON * 8. + limit * 0.001);
        let lo: V = std::array::from_fn(|i| p[i].min(end[i]) - pad[i]);
        let hi: V = std::array::from_fn(|i| p[i].max(end[i]) + pad[i]);
        for ([a, b], group) in self.bounds.iter().zip(self.skin.chunks(Self::RUN)) {
            if b[2] < lo[2]
                || a[2] > hi[2]
                || b[0] < lo[0]
                || a[0] > hi[0]
                || b[1] < lo[1]
                || a[1] > hi[1]
            {
                continue;
            }
            shortest = nearest(p, source, group, shortest);
        }
        witness(p, source, shortest, limit)
    }
}
fn chord(p: V, source: &Triangle, skin: &[Triangle], limit: f32) -> Option<Witness> {
    witness(p, source, nearest(p, source, skin, limit), limit)
}
fn nearest(p: V, source: &Triangle, skin: &[Triangle], limit: f32) -> f32 {
    let mut shortest = limit;
    for target in skin {
        let cosine = dot(target.n, source.n);
        if cosine > -0.72 {
            continue;
        }
        let distance = dot(sub(p, target.p[0]), target.n) / cosine;
        if distance <= 0. || distance >= shortest {
            continue;
        }
        let hit = add(p, source.n, -distance);
        if (0..3).all(|k| dot(sub(hit, target.p[k]), target.inward[k]) >= 0.) {
            shortest = distance;
        }
    }
    shortest
}
fn witness(p: V, source: &Triangle, shortest: f32, limit: f32) -> Option<Witness> {
    if shortest == limit {
        return None;
    }
    let radius = shortest * 0.5;
    Some(Witness {
        center: add(p, source.n, -radius),
        radius,
        owner: source.owner,
    })
}

fn center(t: &Triangle) -> V {
    std::array::from_fn(|a| (t.p[0][a] + t.p[1][a] + t.p[2][a]) / 3.)
}

impl Detail {
    pub fn inspect(tris: &[Triangle], h: f32, seams: &crate::contact::Seams) -> Self {
        let mut result = Self {
            radius: 1.5 * h,
            ..Default::default()
        };
        // Opposing contact pairs have their own sub-pitch scan, gap and
        // fillet reconstruction. Keep their common lattice, including on the
        // hard side of the blend slider. Coplanar guide joins do not count.
        result.lock_pitch = seams.values().flatten().any(|s| s.facing < 0.);
        // Cage charts normally arrive grouped. Native boundary callers may
        // interleave owners. Keep the original indexing for guide lookup.
        let mut grouped;
        let tris = if tris.windows(2).any(|pair| pair[1].owner < pair[0].owner) {
            grouped = tris.to_vec();
            grouped.sort_by_key(|t| t.owner);
            &grouped
        } else {
            tris
        };
        for skin in tris.chunk_by(|a, b| a.owner == b.owner) {
            // The subdivision sampler emits each cell's exterior together.
            // Probe a sparse subset first so a regular skin stays inexpensive.
            let limit = 3. * h;
            let mut hits = skin
                .iter()
                .step_by(skin.len().div_ceil(48))
                .filter_map(|t| chord(center(t), t, skin, limit));
            if hits.nth(1).is_none() {
                continue;
            }
            // Limit the expensive second pass per owner. A user-provided
            // triangle soup can be much denser than subdivision samples.
            let rays = (8_000_000 / skin.len()).clamp(48, 8_192);
            let extra = (rays / skin.len()).saturating_sub(1);
            let start = result.witnesses.len();
            let chords = Chords::new(skin);
            for t in skin.iter().step_by(skin.len().div_ceil(rays)) {
                let Some(w) = chords.probe(center(t), t, limit) else {
                    continue;
                };
                result.radius = result.radius.min(w.radius);
                result.witnesses.push(w);
                // Long, skinny facets need multiple interior samples down the
                // spine. Slice in their longest direction at sub-cell spacing.
                let k = (0..3)
                    .max_by(|&a, &b| sq(t.edge[a]).total_cmp(&sq(t.edge[b])))
                    .unwrap();
                let length = sq(t.edge[k]).sqrt();
                let altitude =
                    dot(sub(t.p[(k + 2) % 3], t.p[k]), t.inward[k]) / length.max(f32::MIN_POSITIVE);
                let steps = if altitude < 0.5 * h {
                    ((length / (0.5 * h)).ceil() as usize).min(extra)
                } else {
                    1
                };
                if steps > 1 {
                    for i in 0..steps {
                        let p = add(t.p[k], t.edge[k], (i as f32 + 0.5) / steps as f32);
                        if let Some(w) = chords.probe(p, t, limit) {
                            result.witnesses.push(w);
                        }
                    }
                }
            }
            if result.witnesses.len() > start {
                result.cells += 1;
            }
        }
        result
    }

    pub fn into_report(self, h: f32) -> super::Refinement {
        let mut risks = Vec::new();
        for w in &self.witnesses {
            if w.radius >= h
                || risks
                    .iter()
                    .any(|&p| sq(sub(p, w.center)) < (2.5 * h).powi(2))
            {
                continue;
            }
            risks.push(w.center);
            if risks.len() == 128 {
                break;
            }
        }
        super::Refinement {
            cells: self.cells,
            risks,
            thin_owners: self
                .witnesses
                .iter()
                .filter(|w| w.radius < h)
                .map(|w| w.owner)
                .collect(),
        }
    }

    // Aim for three intervals across the thinnest material. Cap the global
    // increase at 35% per axis and resolve the remainder only near its guide.
    pub fn spacing(&self, h: f32) -> f32 {
        if self.cells == 0 || self.lock_pitch {
            h
        } else {
            (self.radius / 1.5).max(h / 1.35)
        }
    }

    // Center a sample on a narrow cluster when every affected point fits
    // within one step on this axis. Moving a distant control then cannot
    // sweep a straight spine or a tiny component between two sample rows.
    pub fn register(&self, mut origin: V, h: f32) -> V {
        if self.cells == 0 || self.lock_pitch {
            return origin;
        }
        for (a, value) in origin.iter_mut().enumerate() {
            let lo = self
                .witnesses
                .iter()
                .map(|w| w.center[a])
                .fold(f32::INFINITY, f32::min);
            let hi = self
                .witnesses
                .iter()
                .map(|w| w.center[a])
                .fold(f32::NEG_INFINITY, f32::max);
            if hi - lo < h {
                let center = (hi + lo) * 0.5;
                *value = center - ((center - *value) / h).round() * h;
            }
        }
        origin
    }

    pub fn resolve(&self, vol: &mut Volume, tris: &[Triangle], bins: &mut Option<ScanBins>) {
        if self.cells == 0 {
            return;
        }
        // A medial chord sample should lie approximately one radius inside.
        // Estimate the loss to trilinear averaging there. Preserve already
        // well-seated spines, then fade in a half-diagonal of support with
        // the interpolation error. A slight negative floor keeps the center
        // visible in an oblique view even between occupied grid rows.
        let mut probes = BTreeMap::<(usize, [usize; 3]), (f32, &Witness)>::new();
        for w in &self.witnesses {
            if w.radius > vol.h {
                continue;
            }
            let d = vol.sample(w.center);
            let error = d + w.radius;
            if error < 0.12 * vol.h && d < -0.14 * vol.h {
                continue;
            }
            let required = (d + 0.14 * vol.h)
                .max((0.72 * vol.h - w.radius) * (error * (4. / vol.h)).clamp(0., 1.));
            if required <= 0. && error < 0.30 * vol.h {
                continue;
            }
            // Retain a single strongest sample per local half-pitch bin.
            let key =
                std::array::from_fn(|a| ((w.center[a] - vol.origin[a]) * (2. / vol.h)) as usize);
            let entry = probes.entry((w.owner, key)).or_insert((required, w));
            if required > entry.0 {
                *entry = (required, w);
            }
        }
        // Read the original field at every probe first. Only the strongest
        // local adjustment wins, so neither triangle count nor visit order
        // accumulates thickness. The subsequent slit pass still owns gaps.
        let mut corrections = HashMap::<usize, f32>::new();
        let mut centers = BTreeMap::<usize, (f32, V, f32)>::new();
        for (_, (required, w)) in probes {
            let bins = bins.get_or_insert_with(|| ScanBins::new(vol, tris));
            if bins.winding(vol, tris, w.center) <= 0 {
                continue;
            }
            let [lo, hi] = vol.region([w.center; 2], vol.h);
            for z in lo[2]..=hi[2] {
                for y in lo[1]..=hi[1] {
                    for x in lo[0]..=hi[0] {
                        let i = vol.idx(x, y, z);
                        let id = vol.guide[i] as usize;
                        if id == 0 || tris[id - 1].owner != w.owner {
                            continue;
                        }
                        let delta = sub(w.center, vol.world(x, y, z));
                        let r = sq(delta).sqrt() / vol.h;
                        if r < 0.90 {
                            let nearest = centers.entry(i).or_insert((r, delta, w.radius));
                            if r < nearest.0 {
                                *nearest = (r, delta, w.radius);
                            }
                        }
                        let offset = required.min(vol.h) * (2.35 - r).clamp(0., 1.);
                        if offset > 0. {
                            let old = corrections.entry(i).or_default();
                            *old = old.max(offset);
                        }
                    }
                }
            }
        }
        // A real air sample between distinct wall owners is irreplaceable
        // when the gap is thinner than a step. Identify these on the untouched
        // lattice so no earlier correction can influence a later decision.
        let strides = [1, vol.dims[0], vol.dims[0] * vol.dims[1]];
        corrections.retain(|&i, offset| {
            vol.dist[i] <= 0.
                || vol.dist[i] >= *offset
                || !strides.iter().any(|&s| {
                    let left = vol.guide[i - s] as usize;
                    let right = vol.guide[i + s] as usize;
                    vol.dist[i - s] < 0.
                        && vol.dist[i + s] < 0.
                        && left != 0
                        && right != 0
                        && tris[left - 1].owner != tris[right - 1].owner
                })
        });
        for (i, offset) in corrections {
            vol.dist[i] -= offset;
        }
        // Even a row of negative nodes can pinch to a thread in profile.
        // For an edge with endpoints -d and +b, its crossing fraction is
        // d/(d+b). Bound b to give the closest medial sample some room,
        // retaining positive signs and the topology of the previous pass.
        for (i, (_, delta, radius)) in centers {
            let d = -vol.dist[i];
            if d <= 0. {
                continue;
            }
            for (a, stride) in strides.into_iter().enumerate() {
                for (j, dir) in [(i + stride, 1.), (i - stride, -1.)] {
                    let t = (radius / vol.h * 0.9).clamp(0.68, 0.80) + dir * delta[a] / vol.h;
                    if t < 0.05
                        || vol.dist[j] <= 0.
                        || vol.guide[j] == 0
                        || tris[vol.guide[i] as usize - 1].owner
                            != tris[vol.guide[j] as usize - 1].owner
                    {
                        continue;
                    }
                    let limit = (d * (1. - t) / t).max(0.03 * vol.h);
                    vol.dist[j] = vol.dist[j].min(limit);
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{HexCage, MeshDensity};

    #[test]
    fn subpitch_component_survives_picking_and_meshing_beside_a_large_body() {
        let cage = HexCage::new(
            16,
            &[[0, 1, 2, 3, 4, 5, 6, 7], [8, 9, 10, 11, 12, 13, 14, 15]],
        )
        .unwrap();
        let pins: [_; 16] = std::array::from_fn(|i| {
            let mut p = std::array::from_fn(|a| if i & (1 << a) == 0 { -0.72 } else { 0.72 });
            if i >= 8 {
                p = p.map(|x| x * 0.01);
                p[0] += 1.;
            }
            p
        });
        let solid = cage.surface(&pins, &[], 0.).unwrap();
        let h = solid.voxel_size();
        assert!(h > 0.01 && solid.grid().distances.len() < 3_000_000);
        assert!(solid.distance([1., 0., 0.]) < 0.);
        assert!(solid.distance([0.85, 0., 0.]) > 0.);
        let hit = solid
            .grid()
            .raycast([1., 0., 1.], [0., 0., -1.], 1.)
            .unwrap();
        assert!(hit.position[2] > 0. && hit.position[2] < h);
        for density in [MeshDensity::Standard, MeshDensity::Fine] {
            let mesh = solid.mesh_with_density(density);
            assert!(mesh.positions.iter().any(|p| p[0] > 0.99));
            assert!(mesh.positions.iter().all(|p| p[0] < 0.7 || p[0] > 0.95));
        }
    }

    #[test]
    fn bounded_probes_match_exhaustive_search_at_edges_and_between_blocks() {
        for shift in [0., 32., -9.] {
            let mut skin = Vec::new();
            for patch in 0..17 {
                let x = shift + patch as f32 * 0.2;
                let h = 0.01 + patch as f32 * 0.001;
                skin.push(Triangle::new(&[0., x, 0., h, x + 0.2, 0., h, x, 0.25, h]));
            }
            for patch in 0..17 {
                let x = shift + patch as f32 * 0.2;
                skin.push(Triangle::new(&[
                    0.,
                    x,
                    0.,
                    0.,
                    x,
                    0.25,
                    0.,
                    x + 0.2,
                    0.,
                    0.,
                ]));
            }
            let bounded = Chords::new(&skin);
            for t in &skin {
                for p in [center(t), t.p[0], t.p[1], t.p[2]] {
                    for limit in [0.01, 0.022, 0.05] {
                        let expected = chord(p, t, &skin, limit);
                        let actual = bounded.probe(p, t, limit);
                        assert_eq!(
                            expected.map(|v| v.radius.to_bits()),
                            actual.map(|v| v.radius.to_bits())
                        );
                    }
                }
            }
        }
    }

    #[test]
    fn no_thickness_measurement_across_a_slit() {
        let rows = [
            [0., -1., -1., 0., 1., -1., 0., 0., 1., 0.],
            [0., -1., -1., 0.01, 0., 1., 0.01, 1., -1., 0.01],
        ];
        let mut skin = rows.map(|row| Triangle::new(&row));
        let inspect = |skin: &[Triangle]| Detail::inspect(skin, 0.02, &Default::default());
        let slit = inspect(&skin);
        assert_eq!(slit.cells, 0);
        assert_eq!(slit.spacing(0.02), 0.02);
        for (t, row) in skin.iter_mut().zip(rows) {
            let mut reversed = row;
            reversed[4..10].rotate_left(3);
            *t = Triangle::new(&reversed);
        }
        let foil = inspect(&skin);
        assert_eq!(foil.cells, 1);
        assert!(foil.spacing(0.02) < 0.02);
        assert!(!foil.into_report(0.02).risks.is_empty());
    }
}
