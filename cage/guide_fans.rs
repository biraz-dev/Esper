//! Evaluate corner-angle-weighted guide normals. Input corners with identical
//! sampled positions share a fan, including across cage owners.
use super::{add, cross, dot, norm, GuideTriangle, V};
use std::collections::HashMap;

#[path = "subd_material.rs"]
pub(crate) mod material;

type Row = [f32; 10];
type Key = [u32; 3];

fn position(row: &Row, corner: usize) -> V {
    row[1 + 3 * corner..4 + 3 * corner].try_into().unwrap()
}
fn key(p: V) -> Key {
    p.map(|x| if x == 0. { 0 } else { x.to_bits() })
}
fn root(parents: &mut [usize], mut id: usize) -> usize {
    while parents[id] != id {
        parents[id] = parents[parents[id]];
        id = parents[id];
    }
    id
}

struct Facet {
    fans: [usize; 3],
    normal: V,
    angles: V,
    // How far the smooth surface stands from the facet on average (bent.rs).
    swell: f32,
}
impl Facet {
    fn update(row: &Row, guide: &mut GuideTriangle, fans: [usize; 3]) -> Self {
        let p: [V; 3] = std::array::from_fn(|a| position(row, a));
        let ab = add(p[1], p[0], -1.);
        let ac = add(p[2], p[0], -1.);
        let area = cross(ab, ac);
        let length = dot(area, area).sqrt().max(f32::MIN_POSITIVE);
        let normal = area.map(|x| x / length);
        let angles = std::array::from_fn(|i| {
            let e = add(p[(i + 1) % 3], p[i], -1.);
            let f = add(p[(i + 2) % 3], p[i], -1.);
            // libm can round a single-precision atan2 differently across
            // targets. Round once from f64 before weighting the normal fan.
            f64::from(length).atan2(f64::from(dot(e, f))) as f32
        });
        guide.origin = p[0];
        guide.du = cross(ac, normal).map(|x| x / length);
        guide.dv = cross(normal, ab).map(|x| x / length);
        Self {
            fans,
            normal,
            angles,
            swell: 0.,
        }
    }
}

// An edge that turns by less than 40 degrees may be part of a smooth surface,
// one that turns by more than 50 is sharp. The tightest curls of a smooth cage
// turn by some 22 at an edge, and by 43 in a few places.
const SMOOTH_TURN: f32 = 0.766_044_4;
const SHARP_TURN: f32 = 0.642_787_6;
// A facet of a smooth surface leans from the normal at its corner by less than
// 25 degrees (by 22 at the tightest curls); one of a point, by more than 40.
const SMOOTH_LEAN: f32 = 0.906_307_8;
// From 0 at the cosine `smooth` to 1 at `sharp`.
fn fade(cosine: f32, smooth: f32, sharp: f32) -> f32 {
    let t = ((smooth - cosine) / (smooth - sharp)).clamp(0., 1.);
    t * t * (3. - 2. * t)
}

// A settled field releases the triangle and fan workspaces. Retain just a
// compiled material layout and its exact corner identities for the first drag.
struct SettledPlan {
    fans: Vec<[usize; 3]>,
    plan: material::Plan,
}
#[derive(Default)]
pub(super) struct GuideFans {
    rows: Vec<Row>,
    facets: Vec<Facet>,
    guides: Vec<GuideTriangle>,
    corners: Vec<Vec<usize>>,
    index: HashMap<Key, usize>,
    extraordinary: Vec<usize>,
    material_plan: std::sync::OnceLock<material::Plan>,
    settled_plan: Option<SettledPlan>,
}
impl GuideFans {
    fn build(rows: &[Row]) -> Self {
        let mut result = Self::default();
        let mut owners = HashMap::new();
        let mut parents = Vec::new();
        result.guides.reserve(rows.len());
        result.facets.reserve(rows.len());
        for (i, row) in rows.iter().enumerate() {
            let owner = *owners.entry(row[0] as usize).or_insert_with(|| {
                let id = parents.len();
                parents.push(id);
                id
            });
            let fans = std::array::from_fn(|j| {
                let fan = *result
                    .index
                    .entry(key(position(row, j)))
                    .or_insert_with(|| {
                        result.corners.push(Vec::new());
                        result.corners.len() - 1
                    });
                let corners = &mut result.corners[fan];
                if let Some(&first) = corners.first() {
                    let first_owner = rows[first / 3][0] as usize;
                    if first_owner != row[0] as usize {
                        let other = owners[&first_owner];
                        let a = root(&mut parents, owner);
                        let b = root(&mut parents, other);
                        parents[b] = a;
                    }
                }
                corners.push(i * 3 + j);
                fan
            });
            let mut guide = GuideTriangle {
                component: owner,
                ..Default::default()
            };
            result.facets.push(Facet::update(row, &mut guide, fans));
            result.guides.push(guide);
        }
        result.extraordinary = result
            .corners
            .iter()
            .enumerate()
            .filter_map(|(i, c)| (c.len() > 8).then_some(i))
            .collect();
        for i in 0..rows.len() {
            result.guides[i].component = root(&mut parents, result.guides[i].component);
            result.smooth(i);
        }
        for fan in 0..result.corners.len() {
            result.round(fan);
        }
        for (i, row) in rows.iter().enumerate() {
            result.swell(i, row);
        }
        for fan in 0..result.corners.len() {
            result.inset(fan);
        }
        result
    }
    // The smooth surface's normal at a corner: one to all the facets that
    // follow each other round it across smooth edges. (smooth() gathers a
    // facet's own neighbours, by their turn from it, so that at a tight curl
    // facets of one fan disagree, and bent by that they would part.)
    fn round(&mut self, fan: usize) {
        let corners = &self.corners[fan];
        let facet = |c: usize| &self.facets[c / 3];
        let gather = |n: V, c: usize| add(n, facet(c).normal, facet(c).angles[c % 3]);
        let axis = norm(corners.iter().fold([0.; 3], |n, &c| gather(n, c)));
        // All within 20 degrees of the middle: no two can turn by 40.
        let level = |c: usize| {
            let n = facet(c).normal;
            n == [0.; 3] || dot(n, axis) > 0.94
        };
        if corners.iter().all(|&c| level(c)) {
            for &c in corners {
                self.guides[c / 3].bend[c % 3] = axis;
                self.guides[c / 3].crisp[c % 3] = 0.;
            }
            return;
        }
        // Facets that share a spoke, a second corner, are neighbours round the
        // fan. A collapsed facet has no normal, and its neighbours share its spoke.
        let mut spokes: Vec<(usize, usize)> = corners
            .iter()
            .enumerate()
            .filter(|(_, &c)| facet(c).normal != [0.; 3])
            .flat_map(|(at, &c)| [1, 2].map(|k| (facet(c).fans[(c + k) % 3], at)))
            .collect();
        spokes.sort_unstable();
        let mut pieces: Vec<usize> = (0..corners.len()).collect();
        let mut crisp = 0f32;
        for pair in spokes.windows(2) {
            let [(spoke, a), (other, b)] = [pair[0], pair[1]];
            if spoke != other || a == b {
                continue;
            }
            let turn = dot(facet(corners[a]).normal, facet(corners[b]).normal);
            crisp = crisp.max(fade(turn, SMOOTH_TURN, SHARP_TURN));
            if turn > SHARP_TURN {
                let (a, b) = (root(&mut pieces, a), root(&mut pieces, b));
                pieces[a.max(b)] = a.min(b);
            }
        }
        let mut normals = vec![[0.; 3]; corners.len()];
        for (at, &c) in corners.iter().enumerate() {
            let piece = root(&mut pieces, at);
            normals[piece] = gather(normals[piece], c);
        }
        // A point, as a cone's, has no one normal, however little its facets
        // turn from each to the next.
        for (at, &c) in corners.iter().enumerate() {
            let normal = norm(normals[root(&mut pieces, at)]);
            if facet(c).normal != [0.; 3] {
                let lean = dot(facet(c).normal, normal);
                crisp = crisp.max(fade(lean, SMOOTH_LEAN, SMOOTH_TURN));
            }
        }
        for (at, &c) in corners.iter().enumerate() {
            let guide = &mut self.guides[c / 3];
            guide.bend[c % 3] = norm(normals[root(&mut pieces, at)]);
            guide.crisp[c % 3] = crisp;
        }
    }
    // How high the smooth surface rises over the facet, and on average.
    fn swell(&mut self, i: usize, row: &Row) {
        let guide = &mut self.guides[i];
        let corner: [V; 3] = std::array::from_fn(|c| position(row, c));
        guide.rise = corner.map(|over| {
            std::array::from_fn(|c| 0.5 * dot(add(corner[c], over, -1.), guide.bend[c]))
        });
        let sum: f32 = guide.rise.iter().flatten().sum();
        self.facets[i].swell = sum / 12.;
    }
    fn inset(&mut self, fan: usize) {
        let corners = &self.corners[fan];
        let sum: f32 = corners.iter().map(|c| self.facets[c / 3].swell).sum();
        let inset = sum / corners.len() as f32;
        for &c in corners {
            self.guides[c / 3].inset[c % 3] = inset;
        }
    }
    fn homogeneous_quads(rows: &[Row]) -> bool {
        let (quads, rest) = rows.as_chunks::<2>();
        rest.is_empty() && quads.iter().all(|[a, b]| a[0] == b[0])
    }
    fn rebuild_for_field(&mut self, rows: &[Row]) -> Self {
        let settled_plan = self.settled_plan.take();
        *self = Self::default();
        let mut fresh = Self::build(rows);
        if let Some(saved) = settled_plan {
            if saved.fans.len() == rows.len()
                && Self::homogeneous_quads(rows)
                && fresh.facets.iter().map(|f| f.fans).eq(saved.fans)
            {
                fresh.material_plan = std::sync::OnceLock::from(saved.plan);
            }
        }
        fresh
    }
    pub(super) fn fresh_material(
        rows: &[Row],
        tangents: &[f32],
    ) -> (Vec<GuideTriangle>, material::Patches) {
        let fresh = Self::build(rows);
        let material = material::Patches::build(&fresh, rows, tangents);
        (fresh.guides, material)
    }
    pub(super) fn for_field(
        &mut self,
        rows: &[Row],
        editing: bool,
        tangents: &[f32],
    ) -> (Vec<GuideTriangle>, material::Patches) {
        if editing {
            if !self.update(rows) {
                *self = self.rebuild_for_field(rows);
                self.rows.extend_from_slice(rows);
            }
        } else if !(self.rows.len() == rows.len()
            && self
                .rows
                .iter()
                .zip(rows)
                .all(|(a, b)| a.map(f32::to_bits) == b.map(f32::to_bits)))
        {
            let mut fresh = self.rebuild_for_field(rows);
            let material = material::Patches::build(&fresh, rows, tangents);
            if !material.is_empty() && Self::homogeneous_quads(rows) {
                self.settled_plan = fresh.material_plan.take().map(|plan| SettledPlan {
                    fans: fresh.facets.iter().map(|f| f.fans).collect(),
                    plan,
                });
            }
            return (fresh.guides, material);
        }
        (
            self.guides.clone(),
            material::Patches::build(self, rows, tangents),
        )
    }
    #[cfg(test)]
    pub(super) fn settled(&mut self, rows: &[Row]) -> Vec<GuideTriangle> {
        self.for_field(rows, false, &[]).0
    }
    pub(super) fn fresh(rows: &[Row]) -> Vec<GuideTriangle> {
        Self::build(rows).guides
    }
    fn smooth(&mut self, i: usize) {
        let f = &self.facets[i];
        let mut sharp = [0.; 3];
        let mut folded = false;
        let normals = std::array::from_fn(|j| {
            let mut sum = [0.; 3];
            for &corner in &self.corners[f.fans[j]] {
                let other = &self.facets[corner / 3];
                let cosine = dot(f.normal, other.normal);
                if cosine > 0.93 {
                    sum = add(sum, other.normal, other.angles[corner % 3]);
                } else {
                    sharp[j] = 1.;
                    folded |= cosine < -0.75;
                }
            }
            norm(sum)
        });
        let g = &mut self.guides[i];
        g.planar = normals.iter().all(|&v| dot(v, f.normal) > 0.99999);
        g.sharp = sharp;
        g.folded = folded;
        g.normals = normals;
    }
    fn update(&mut self, rows: &[Row]) -> bool {
        if rows.len() != self.rows.len() {
            return false;
        }
        let mut changed = Vec::new();
        for (i, (old, new)) in self.rows.iter().zip(rows).enumerate() {
            if old.map(f32::to_bits) != new.map(f32::to_bits) {
                if old[0] != new[0] {
                    return false;
                }
                changed.push(i);
            }
        }
        if changed.is_empty() {
            return true;
        }
        let mut touched = vec![false; self.corners.len()];
        let mut fans = Vec::new();
        for &i in &changed {
            for &fan in &self.facets[i].fans {
                if !std::mem::replace(&mut touched[fan], true) {
                    fans.push(fan);
                }
            }
        }
        // Check every occurrence, including stationary neighbors, before
        // reusing a weld. A split or merge rebuilds the owner components too.
        // A broad proportional transform often moves most keys. Clearing and
        // refilling the same table avoids growing it to accommodate tombstones.
        let reindex = fans.len() > self.corners.len() / 2;
        let mut moved = Vec::new();
        for &fan in &fans {
            let corners = &self.corners[fan];
            let first = corners[0];
            let new = key(position(&rows[first / 3], first % 3));
            if corners
                .iter()
                .skip(1)
                .any(|&c| key(position(&rows[c / 3], c % 3)) != new)
            {
                return false;
            }
            if !reindex {
                let old = key(position(&self.rows[first / 3], first % 3));
                if old != new {
                    self.index.remove(&old);
                    moved.push((fan, new));
                }
            }
        }
        if reindex {
            self.index.clear();
            for (fan, corners) in self.corners.iter().enumerate() {
                let first = corners[0];
                let new = key(position(&rows[first / 3], first % 3));
                if self.index.insert(new, fan).is_some() {
                    return false;
                }
            }
        }
        for (fan, new) in moved {
            if self.index.insert(new, fan).is_some() {
                return false;
            }
        }
        for &i in &changed {
            self.rows[i] = rows[i];
            self.facets[i] = Facet::update(&rows[i], &mut self.guides[i], self.facets[i].fans);
        }
        let mut dirty = vec![false; rows.len()];
        for fan in fans {
            for &corner in &self.corners[fan] {
                dirty[corner / 3] = true;
            }
            self.round(fan);
        }
        // A facet's swell follows all three of its corners' normals, and a
        // corner's inset the swell of every facet round it.
        for (i, row) in rows.iter().enumerate() {
            if dirty[i] {
                self.smooth(i);
                self.swell(i, row);
                for fan in self.facets[i].fans {
                    touched[fan] = true;
                }
            }
        }
        for (fan, touched) in touched.into_iter().enumerate() {
            if touched {
                self.inset(fan);
            }
        }
        true
    }
    #[cfg(test)]
    pub(super) fn evaluate(&mut self, rows: &[Row]) -> Vec<GuideTriangle> {
        self.for_field(rows, true, &[]).0
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn broad_deformations_reuse_the_fans_and_detect_an_accidental_weld() {
        let rows = [
            [0., 0., 0., 0., 1., 0., 0., 0., 1., 0.],
            [0., 1., 0., 0., 1., 1., 0., 0., 1., 0.],
            [1., 2., 0., 0., 3., 0., 0., 2., 1., 0.],
        ];
        let mut cache = GuideFans::default();
        cache.evaluate(&rows);
        let capacity = cache.index.capacity();
        // Every triangle moves, while shared corners continue to agree.
        let mut moved = rows;
        for row in &mut moved {
            for point in row[1..].as_chunks_mut::<3>().0 {
                point[2] += 0.2 * point[0] * point[1] + 0.1;
            }
        }
        assert!(cache.update(&moved));
        assert_eq!(cache.index.capacity(), capacity);
        assert!(cache.guides == GuideFans::fresh(&moved));
        let shared_corner: [f32; 3] = moved[1][1..4].try_into().unwrap();
        moved[2][1..4].copy_from_slice(&shared_corner);
        assert!(cache.evaluate(&moved) == GuideFans::fresh(&moved));
    }
    #[test]
    fn settlement_reuses_matching_guide_fans_and_releases_a_replaced_pose() {
        let mut rows = [[0., 0., 0., 0., 1., 0., 0., 0., 1., 0.]];
        let mut cache = GuideFans::default();
        let source = cache.evaluate(&rows);
        let mut settled = cache.settled(&rows);
        assert!(settled == source);
        settled[0].normals = [[1., 0., 0.]; 3];
        assert!(cache.guides == source);
        rows[0][3] = 0.125;
        assert!(cache.settled(&rows) == GuideFans::fresh(&rows));
        assert!(cache.rows.is_empty() && cache.guides.is_empty());
    }

    #[test]
    fn local_motion_can_split_and_merge_fans_across_owners() {
        let mut rows = [
            [0., 0., 0., 0., 1., 0., 0., 0., 1., 0.],
            [1., 0., 0., 0., 0., 0., 1., 1., 0., 1.],
            [2., 4., 0., 0., 5., 0., 0., 4., 1., 0.],
            [2., 5., 0., 0., 5., 1., 0., 4., 1., 0.],
        ];
        let mut cache = GuideFans::default();
        // First two owners share the origin, separate, then share a corner
        // with the third owner. Re-entering a former position must re-weld it.
        for x in [0., 0.25, 4., 4.25, 0.] {
            rows[1][1] = x;
            let guides = cache.evaluate(&rows);
            assert!(guides == GuideFans::fresh(&rows));
            assert_eq!(guides[0].component == guides[1].component, x == 0.);
            assert_eq!(guides[1].component == guides[2].component, x == 4.);
        }
    }
}
