//! A proximity test for two explicitly selected patches during a face move.
use super::{Address, BoundaryFace, BridgeError, HexCage, Patches};
use crate::hexahedron::{cross, dot, sub};
use std::collections::BTreeMap;

type Point = [f64; 3];
const DOCK_FRACTION: f64 = 0.02;
#[path = "auto_bridge_targets.rs"]
mod targets;
pub use targets::{AutoBridgeSearch, BridgeDrop};

struct FaceMatch {
    pairs: Vec<[usize; 2]>,
    corner_maps: Vec<Vec<[u32; 2]>>,
}

/// The active face determines which of the two islands to move. All valid
/// face correspondences are cached so a drag can test just these two patches.
/// A positive proximity result still requires a validated span or weld.
pub struct AutoBridgePlan {
    vertex_count: usize,
    cells: Vec<[u32; 8]>,
    islands: [Vec<Address>; 2],
    faces: Vec<[u32; 4]>,
    matches: Vec<FaceMatch>,
}

impl HexCage {
    /// A single connected selection has no destination and moves normally.
    pub fn auto_bridge_plan(
        &self,
        selected: &[Address],
    ) -> Result<Option<AutoBridgePlan>, BridgeError> {
        AutoBridgePlan::new(
            self.subdivision().control_vertex_count(),
            self.cells(),
            self.faces(),
            selected,
        )
    }
}

impl AutoBridgePlan {
    fn new(
        vertex_count: usize,
        cells: &[[u32; 8]],
        boundary: &[BoundaryFace],
        selected: &[Address],
    ) -> Result<Option<Self>, BridgeError> {
        if selected.len() < 2 {
            return Ok(None);
        }
        let Some(patches) = Patches::two_islands(boundary, selected)? else {
            return Ok(None);
        };
        let mut matches = BTreeMap::<_, Vec<_>>::new();
        for &target in &patches.islands[1] {
            for shift in 0..4 {
                if let Some(map) = patches.correspondence(target, shift) {
                    // Several corner rotations can lead to the same pairing
                    // of face centers. Only test those faces once per pose.
                    let pairs = patches.islands[0]
                        .iter()
                        .map(|&i| [i, map.faces[i].expect("complete patch correspondence").0])
                        .collect();
                    let corners = map.vertices.into_iter().map(|(a, b)| [a, b]).collect();
                    matches.entry(pairs).or_default().push(corners);
                }
            }
        }
        if matches.is_empty() {
            return Err(BridgeError::Layout);
        }
        let islands = patches.islands.map(|island| {
            island
                .into_iter()
                .map(|i| {
                    let f = &patches.faces[i];
                    (f.quad.cell as usize, f.side)
                })
                .collect()
        });
        Ok(Some(Self {
            vertex_count,
            cells: cells.to_vec(),
            islands,
            faces: patches.faces.iter().map(|f| f.quad.vertices).collect(),
            matches: matches
                .into_iter()
                .map(|(pairs, corner_maps)| FaceMatch { pairs, corner_maps })
                .collect(),
        }))
    }

    /// Moving and fixed face addresses for the given active face.
    pub fn islands(&self, active: Address) -> Option<(&[Address], &[Address])> {
        let i = self.islands.iter().position(|ids| ids.contains(&active))?;
        Some((&self.islands[i], &self.islands[1 - i]))
    }

    fn frames(&self, points: &[Point]) -> Option<Vec<FaceFrame>> {
        if points.len() != self.vertex_count {
            return None;
        }
        // Subtract one common origin before averaging each quad. The height
        // and lateral offset can be much smaller than the world coordinates.
        let origin = points[self.faces[0][0] as usize];
        Some(
            self.faces
                .iter()
                .map(|q| FaceFrame::new(q.map(|v| sub(points[v as usize], origin))))
                .collect(),
        )
    }

    /// Are all matching faces near each other, facing into the gap and
    /// centered within a fraction of their shorter edge? A wider release
    /// band keeps a preview stable under small pointer movements.
    pub fn near(&self, points: &[Point], latched: bool) -> bool {
        self.frames(points).is_some_and(|frames| {
            self.matches.iter().any(|m| {
                m.pairs
                    .iter()
                    .all(|&[i, j]| frames[i].near(&frames[j], latched))
            })
        })
    }

    /// Return unique [moving, stationary] controls when every matched corner
    /// can seat on its partner within two percent of each incident face's
    /// shortest edge. The caller validates the seated pose before welding.
    pub fn dock(
        &self,
        points: &[Point],
        active: Address,
    ) -> Result<Option<Vec<[u32; 2]>>, BridgeError> {
        self.dock_after(points, active, [0.; 3])
    }

    fn dock_after(
        &self,
        points: &[Point],
        active: Address,
        approach: Point,
    ) -> Result<Option<Vec<[u32; 2]>>, BridgeError> {
        let reverse = self
            .islands
            .iter()
            .position(|s| s.contains(&active))
            .ok_or(BridgeError::Selection)?
            == 1;
        let frames = self.frames(points).ok_or(BridgeError::Source)?;
        let mut tolerance2 = vec![f64::INFINITY; self.vertex_count];
        for (q, f) in self.faces.iter().zip(&frames) {
            if !f.edge.is_finite() || f.edge <= 0. {
                return Err(BridgeError::Source);
            }
            for &v in q {
                let limit = &mut tolerance2[v as usize];
                *limit = limit.min((DOCK_FRACTION * f.edge).powi(2));
            }
        }
        let mut found = None;
        for m in &self.matches {
            if !m.pairs.iter().all(|&[i, j]| frames[i].opposes(&frames[j])) {
                continue;
            }
            for corners in &m.corner_maps {
                let aligned = corners.iter().all(|&[a, b]| {
                    let (i, j) = (a as usize, b as usize);
                    let d = sub(points[i], points[j]);
                    dot(d, d) <= tolerance2[i].min(tolerance2[j])
                });
                if aligned {
                    if found.is_some() {
                        return Ok(None);
                    }
                    found = Some((m, corners));
                }
            }
        }
        let Some((faces, corners)) = found else {
            return Ok(None);
        };
        let mut image = vec![0; self.vertex_count];
        for &[a, b] in corners {
            image[a as usize] = b;
        }
        let sweep = faces
            .pairs
            .iter()
            .map(|&[i, _]| {
                let [a, b, c, d] = self.faces[i];
                let cap = [a, b, d, c];
                let other = cap.map(|v| image[v as usize]);
                [a, b, d, c, other[0], other[1], other[2], other[3]]
            })
            .collect::<Vec<_>>();
        if !super::super::overlap::clear_dock(points, &self.cells, &sweep) {
            return Err(BridgeError::Occupied);
        }
        // The rounded skin can first become pickable just after a crossing.
        // Even a completely seated endpoint must have had a clear approach.
        if approach != [0.; 3] {
            let mut earlier = points.to_vec();
            for &[a, b] in corners {
                let v = if reverse { b } else { a } as usize;
                earlier[v] = sub(earlier[v], approach);
            }
            if !super::super::overlap::clear_dock(&earlier, &self.cells, &sweep) {
                return Err(BridgeError::Occupied);
            }
        }
        Ok(Some(
            corners
                .iter()
                .map(|&[a, b]| if reverse { [b, a] } else { [a, b] })
                .collect(),
        ))
    }
}

#[derive(Clone, Copy)]
struct FaceFrame {
    center: Point,
    normal: Point,
    edge: f64,
}

impl FaceFrame {
    fn new(q: [Point; 4]) -> Self {
        let edge = (0..4)
            .map(|i| {
                let d = sub(q[i], q[(i + 1) % 4]);
                dot(d, d)
            })
            .fold(f64::INFINITY, f64::min)
            .sqrt();
        let center = std::array::from_fn(|j| q.iter().map(|p| p[j] * 0.25).sum());
        let a = sub(q[2], q[0]).map(|d| d / edge);
        let b = sub(q[3], q[1]).map(|d| d / edge);
        let n = cross(a, b);
        let length = dot(n, n).sqrt();
        Self {
            center,
            normal: n.map(|v| v / length),
            edge,
        }
    }

    fn opposes(&self, other: &Self) -> bool {
        let opposed = -dot(self.normal, other.normal);
        opposed.is_finite() && opposed >= 0.75
    }
    fn near(&self, other: &Self, latched: bool) -> bool {
        let edge = self.edge.min(other.edge);
        if !edge.is_finite() || edge <= 0. || !self.opposes(other) {
            return false;
        }
        let gap = sub(other.center, self.center).map(|d| d / edge);
        let (depth, lateral): (f64, f64) = if latched { (0.42, 0.32) } else { (0.36, 0.24) };
        let length2 = dot(gap, gap);
        // A slight overrun may still seat exactly on a stationary patch.
        [dot(gap, self.normal), -dot(gap, other.normal)]
            .into_iter()
            .all(|h| (-DOCK_FRACTION..=depth).contains(&h) && length2 - h * h <= lateral * lateral)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::HEX_FACES;

    // Two disconnected banks of unit cells. Their facing sides are a
    // distance apart along X, while cells within either bank share edges.
    fn banks(rows: usize, levels: usize, gap: f64) -> (Vec<Point>, Vec<[u32; 8]>) {
        let mut points = Vec::new();
        let mut cells = Vec::new();
        let id = |x: usize, y: usize, z: usize| (x + 4 * (y + (rows + 1) * z)) as u32;
        for z in 0..=levels {
            for y in 0..=rows {
                for x in [0., 1., 1. + gap, 2. + gap] {
                    points.push([x, y as f64, z as f64]);
                }
                if z < levels && y < rows {
                    for bank in 0..2 {
                        cells.push(std::array::from_fn(|i| {
                            id(2 * bank + (i & 1), y + (i >> 1 & 1), z + (i >> 2))
                        }));
                    }
                }
            }
        }
        (points, cells)
    }

    #[test]
    fn proximity_requires_facing_centered_quads_and_releases_without_flicker() {
        let (points, cells) = banks(1, 1, 0.);
        let cage = HexCage::new(points.len(), &cells).unwrap();
        let ends = [(0, 1), (1, 0)];
        let plan = cage.auto_bridge_plan(&ends).unwrap().unwrap();
        assert_eq!(plan.islands(ends[1]), Some((&ends[1..], &ends[..1])));
        assert!(plan.islands((0, 2)).is_none());
        let translated = |dx: f64, dy: f64| -> Vec<_> {
            points
                .iter()
                .enumerate()
                .map(|(i, &[x, y, z])| {
                    if i % 4 >= 2 {
                        [x + dx, y + dy, z]
                    } else {
                        [x, y, z]
                    }
                })
                .collect()
        };
        assert!(plan.near(&points, false)); // exact stitch
        let close = translated(0.13, 0.08);
        assert!(plan.near(&close, false));
        assert!(cage.plan_region_bridge(&close, &ends).is_ok());
        assert!(plan.near(&translated(0.355, 0.), false));
        assert!(!plan.near(&translated(0.38, 0.), false));
        assert!(plan.near(&translated(0.38, 0.), true));
        assert!(!plan.near(&translated(0.48, 0.), true));
        assert!(!plan.near(&translated(0.1, 0.26), false));
        assert!(plan.near(&translated(0.1, 0.26), true));
        assert!(!plan.near(&translated(0.02, 0.43), true));
        assert!(!plan.near(&translated(-0.05, 0.), true));
        let same_direction = cage.auto_bridge_plan(&[(0, 1), (1, 1)]).unwrap().unwrap();
        assert!(!same_direction.near(&translated(-0.93, 0.), true));
    }

    #[test]
    fn local_units_are_invariant_under_scale_rotation_and_world_offset() {
        let (points, cells) = banks(1, 1, 0.13);
        let cage = HexCage::new(points.len(), &cells).unwrap();
        let plan = cage.auto_bridge_plan(&[(0, 1), (1, 0)]).unwrap().unwrap();
        for (scale, origin) in [(1e-8, 0.), (1., 1e12), (1e5, -1e13)] {
            let mapped = |gap: f64| -> Vec<_> {
                points
                    .iter()
                    .enumerate()
                    .map(|(i, &[mut x, y, z])| {
                        if i % 4 >= 2 {
                            x += gap;
                        }
                        // Rotate the banks out of the camera plane and translate.
                        [0.6 * x - 0.8 * z, y, 0.8 * x + 0.6 * z].map(|v| origin + scale * v)
                    })
                    .collect()
            };
            assert!(plan.near(&mapped(0.), false));
            assert!(!plan.near(&mapped(0.8), true));
        }
        let mut larger = points;
        for (i, p) in larger.iter_mut().enumerate() {
            if i % 4 >= 2 {
                for coord in &mut p[1..] {
                    *coord = 0.5 + (*coord - 0.5) * 1.8;
                }
            }
        }
        assert!(plan.near(&larger, false));
        larger[1][0] = f64::NAN;
        assert!(!plan.near(&larger, false));
        assert!(!plan.near(&larger[..8], false));
    }

    #[test]
    fn every_face_in_one_compatible_correspondence_must_be_close() {
        let (mut points, mut cells) = banks(3, 2, 0.13);
        for (i, cell) in cells.iter_mut().enumerate() {
            if i % 3 == 0 {
                let old = *cell;
                *cell = std::array::from_fn(|k| old[((k & 3) << 1) | (k >> 2)]);
            }
        }
        let cage = HexCage::new(points.len(), &cells).unwrap();
        let mut selected: Vec<_> = cage
            .faces()
            .iter()
            .filter(|f| {
                let xs = f.quad.vertices.map(|v| points[v as usize][0]);
                xs == [1.; 4] || xs == [1.13; 4]
            })
            .map(|f| (f.quad.cell as usize, f.side))
            .collect();
        assert_eq!(selected.len(), 12);
        selected.rotate_left(5);
        selected.reverse();
        let plan = cage.auto_bridge_plan(&selected).unwrap().unwrap();
        for &active in &selected {
            let (moving, fixed) = plan.islands(active).unwrap();
            assert_eq!((moving.len(), fixed.len()), (6, 6));
            assert!(moving.contains(&active));
            assert!(fixed.iter().all(|&(ci, fi)| {
                let v = cells[ci][HEX_FACES[fi as usize][0]];
                let a = cells[active.0][HEX_FACES[active.1 as usize][0]];
                points[v as usize][0] != points[a as usize][0]
            }));
        }
        assert!(plan.near(&points, false));
        for p in &mut points {
            if p[0] > 1. && p[1] == 3. {
                p[0] += 0.8;
            }
        }
        assert!(!plan.near(&points, true));
    }

    #[test]
    fn ordinary_single_island_moves_and_specific_multiple_island_errors() {
        let (points, cells) = banks(4, 2, 0.13);
        let cage = HexCage::new(points.len(), &cells).unwrap();
        for selection in [vec![], vec![(0, 1)], vec![(0, 1), (2, 1)]] {
            assert!(cage.auto_bridge_plan(&selection).unwrap().is_none());
        }
        for (selection, error) in [
            (vec![(0, 1), (0, 1)], BridgeError::Selection),
            (vec![(0, 0), (0, 1)], BridgeError::Touching),
            (vec![(0, 1), (1, 0), (7, 0)], BridgeError::Islands),
            (vec![(0, 1), (1, 0), (2, 1)], BridgeError::FaceCount),
            (
                vec![(0, 1), (2, 1), (4, 1), (1, 0), (3, 0), (11, 0)],
                BridgeError::Layout,
            ),
        ] {
            assert_eq!(cage.auto_bridge_plan(&selection).err(), Some(error));
        }
    }

    #[test]
    fn dock_seats_shallow_approach_or_overrun_only_if_every_corner_fits() {
        let (points, cells) = banks(1, 1, 0.);
        let cage = HexCage::new(points.len(), &cells).unwrap();
        let selected = [(0, 1), (1, 0)];
        let plan = cage.auto_bridge_plan(&selected).unwrap().unwrap();
        let posed = |x: f64, y: f64| -> Vec<_> {
            points
                .iter()
                .enumerate()
                .map(|(i, p)| {
                    if i % 4 < 2 {
                        *p
                    } else {
                        [p[0] + x, p[1] + y, p[2]]
                    }
                })
                .collect()
        };
        for (x, y) in [(0., 0.), (0.013, 0.006), (-0.016, 0.006)] {
            let p = posed(x, y);
            assert!(plan.near(&p, false));
            let rails = plan.dock(&p, selected[0]).unwrap().unwrap();
            assert_eq!(rails, [[1, 2], [5, 6], [9, 10], [13, 14]]);
            let reverse = plan.dock(&p, selected[1]).unwrap().unwrap();
            assert_eq!(
                reverse,
                rails.iter().map(|&[a, b]| [b, a]).collect::<Vec<_>>()
            );
        }
        assert!(plan.dock(&posed(0.021, 0.), selected[0]).unwrap().is_none());
        assert!(plan
            .dock(&posed(0.015, 0.016), selected[0])
            .unwrap()
            .is_none());
        let mut larger = points.clone();
        for (i, p) in larger.iter_mut().enumerate() {
            if i % 4 >= 2 {
                p[1] = 0.5 + 1.15 * (p[1] - 0.5);
            }
        }
        assert!(plan.near(&larger, false));
        assert!(plan.dock(&larger, selected[0]).unwrap().is_none());
    }

    #[test]
    fn docking_a_patch_pins_shared_controls_once_in_a_consistent_winding() {
        let (mut points, cells) = banks(2, 1, 0.013);
        let cage = HexCage::new(points.len(), &cells).unwrap();
        let selected = [(0, 1), (3, 0), (1, 0), (2, 1)];
        let plan = cage.auto_bridge_plan(&selected).unwrap().unwrap();
        let pairs = plan.dock(&points, (3, 0)).unwrap().unwrap();
        assert_eq!(pairs.len(), 6);
        let mut moved = std::collections::BTreeSet::new();
        let mut fixed = std::collections::BTreeSet::new();
        for [a, b] in pairs {
            assert!(moved.insert(a) && fixed.insert(b));
            let (from, to) = (points[a as usize], points[b as usize]);
            assert!(from[0] > to[0]);
            assert_eq!(from[1..], to[1..]);
        }
        points[10][2] += 0.023;
        assert!(plan.near(&points, false));
        assert!(plan.dock(&points, (3, 0)).unwrap().is_none());
    }

    #[test]
    fn even_a_thin_unselected_cell_blocks_seating_across_the_gap() {
        let (mut points, mut cells) = banks(1, 1, 0.013);
        let first = points.len();
        cells.push(std::array::from_fn(|i| (first + i) as u32));
        for i in 0..8 {
            points.push([
                1.0035 + 0.006 * (i & 1) as f64,
                0.4 + 0.2 * (i >> 1 & 1) as f64,
                0.4 + 0.2 * (i >> 2) as f64,
            ]);
        }
        let selected = [(0, 1), (1, 0)];
        let cage = HexCage::new(points.len(), &cells).unwrap();
        let plan = cage.auto_bridge_plan(&selected).unwrap().unwrap();
        assert!(plan.near(&points, false));
        assert_eq!(plan.dock(&points, selected[0]), Err(BridgeError::Occupied));
        // A blocker nearly flush with both caps must not be absorbed even
        // when its footprint matches the entire selected face.
        for (i, p) in points[first..].iter_mut().enumerate() {
            p[1] = (i >> 1 & 1) as f64;
            p[2] = (i >> 2) as f64;
        }
        assert_eq!(plan.dock(&points, selected[0]), Err(BridgeError::Occupied));
        for p in &mut points[first..] {
            p[1] += 1.;
        }
        assert!(plan.dock(&points, selected[0]).unwrap().is_some());
    }

    #[test]
    fn a_surface_drop_uses_only_near_opposed_faces_at_the_cursor() {
        let (mut p, cells) = banks(2, 1, 0.13);
        let cage = HexCage::new(p.len(), &cells).unwrap();
        let search = cage.auto_bridge_search(&[(0, 1)]).unwrap();
        assert_eq!(search.target(&p, &[(1, 0)]), Some(vec![(1, 0)]));
        assert_eq!(
            search.target(&p, &[(0, 1), (0, 3), (1, 0), (1, 0)]),
            Some(vec![(1, 0)])
        );
        assert!(search
            .target(&p, &[(0, 1), (0, 3), (1, 1), (1, 2), (3, 0)])
            .is_none());
        assert!(search.target(&p, &[]).is_none());
        // Preserve the candidate in the release band for an existing preview.
        for (i, q) in p.iter_mut().enumerate() {
            if i % 4 >= 2 {
                q[0] += 0.25;
            }
        }
        assert!(search.target(&p, &[(1, 0)]).is_some());
        for (i, q) in p.iter_mut().enumerate() {
            if i % 4 >= 2 {
                q[0] += 0.10;
            }
        }
        assert!(search.target(&p, &[(1, 0)]).is_none());
    }

    #[test]
    fn any_hovered_face_of_a_rotated_l_patch_recovers_the_whole_patch() {
        let (p, mut cells) = banks(4, 2, 0.13);
        for (i, cell) in cells.iter_mut().enumerate() {
            if i % 3 == 1 {
                let old = *cell;
                *cell = std::array::from_fn(|k| old[((k & 3) << 1) | (k >> 2)]);
            }
        }
        let cage = HexCage::new(p.len(), &cells).unwrap();
        let face = |ci: usize| {
            cage.faces()
                .iter()
                .find(|f| {
                    f.quad.cell as usize == ci
                        && f.quad.vertices.iter().all(|&v| {
                            p[v as usize][0] == if ci.is_multiple_of(2) { 1. } else { 1.13 }
                        })
                })
                .map(|f| (ci, f.side))
                .unwrap()
        };
        let source = [face(10), face(0), face(2)];
        let receivers = [face(11), face(1), face(3)];
        let search = cage.auto_bridge_search(&source).unwrap();
        for seed in receivers {
            assert_eq!(search.target(&p, &[seed]), Some(receivers.to_vec()));
        }
        assert_eq!(
            search.target(&p, &[receivers[1], receivers[2]]),
            Some(receivers.to_vec())
        );
        assert!(search.target(&p, &[face(5)]).is_none());
        let mut ends = source.to_vec();
        ends.extend(receivers);
        assert!(cage
            .auto_bridge_plan(&ends)
            .unwrap()
            .unwrap()
            .near(&p, false));
        assert_eq!(cage.plan_region_bridge(&p, &ends).unwrap().len(), 3);
    }

    #[test]
    fn a_surface_drop_never_consumes_a_partial_or_disconnected_selection() {
        let (mut p, mut cells) = banks(3, 1, 0.13);
        // The first two receiving quads meet in space but have independent
        // lattice edges. A connected two-face source cannot map across them.
        let old = cells[1];
        cells[1] = old.map(|id| {
            p.push(p[id as usize]);
            (p.len() - 1) as u32
        });
        let cage = HexCage::new(p.len(), &cells).unwrap();
        let search = cage.auto_bridge_search(&[(0, 1), (2, 1)]).unwrap();
        assert!(search.target(&p, &[(1, 0), (3, 0)]).is_none());
        assert_eq!(
            cage.auto_bridge_search(&[(0, 1), (4, 1)]).err(),
            Some(BridgeError::Islands)
        );
        assert_eq!(
            cage.auto_bridge_search(&[(0, 1), (0, 1)]).err(),
            Some(BridgeError::Selection)
        );
    }

    #[test]
    fn competing_receivers_under_the_same_cursor_decline_the_drop() {
        let (mut p, mut cells) = banks(1, 1, 0.13);
        let duplicate = cells[1].map(|id| {
            let [x, y, z] = p[id as usize];
            p.push([x + 0.03, y, z]);
            (p.len() - 1) as u32
        });
        cells.push(duplicate);
        let cage = HexCage::new(p.len(), &cells).unwrap();
        let mut search = cage.auto_bridge_search(&[(0, 1)]).unwrap();
        assert_eq!(search.target(&p, &[(1, 0)]), Some(vec![(1, 0)]));
        assert_eq!(search.target(&p, &[(2, 0)]), Some(vec![(2, 0)]));
        assert!(search.target(&p, &[(1, 0), (2, 0)]).is_none());
        assert!(search.target(&p, &[(2, 0), (1, 0)]).is_none());
        assert!(search
            .drop_target(&p, &[(1, 0), (2, 0)], [0.52, 0., 0.], None, None)
            .unwrap()
            .is_none());
    }

    #[test]
    fn a_delayed_surface_hit_recovers_a_pose_on_the_actual_drag() {
        let (p, cells) = banks(1, 1, 1.);
        let cage = HexCage::new(p.len(), &cells).unwrap();
        let mut search = cage.auto_bridge_search(&[(0, 1)]).unwrap();
        let hit = [(1, 0)];
        let resolved = |result: Result<Option<BridgeDrop>, BridgeError>| {
            let drop = result.unwrap().unwrap();
            assert_eq!(drop.target, hit);
            drop.fraction
        };
        let end = resolved(search.drop_target(&p, &hit, [0.85, 0., 0.], None, None));
        assert_eq!(end, 1.);
        let square = resolved(search.drop_target(&p, &hit, [1.39, 0., 0.], None, None));
        assert!((square * 1.39 - 1.).abs() < 1e-10);
        // First real receiver pixel on the smooth C handle. At plane
        // crossing, its cap is laterally offset and needs a short span.
        let delta = [1.39, 0., -0.196];
        let f = resolved(search.drop_target(&p, &hit, delta, None, None));
        assert!((f * delta[0] - 0.88).abs() < 1e-10);
        let world: Vec<_> = p.iter().map(|v| v.map(|x| 1e12 + 1024. * x)).collect();
        let scaled =
            resolved(search.drop_target(&world, &hit, delta.map(|x| 1024. * x), None, None));
        assert!((scaled - f).abs() < 1e-8);
        let mut posed = p.clone();
        for id in HEX_FACES[1].map(|i| cells[0][i] as usize) {
            for (i, d) in delta.into_iter().enumerate() {
                posed[id][i] += f * d;
            }
        }
        assert!(cage.plan_bridge(&posed, [(0, 1), (1, 0)]).is_ok());
        assert!(search
            .drop_target(&p, &[(1, 3)], delta, None, None)
            .unwrap()
            .is_none());
        assert!(search
            .drop_target(&p, &hit, delta, Some(&[(0, 0)]), None)
            .unwrap()
            .is_none());
        assert!(search
            .drop_target(&p, &hit, [2., 0., 0.], None, None)
            .unwrap()
            .is_none());
        assert!(search
            .drop_target(&p, &hit, [1.4, 0.7, 0.], None, None)
            .unwrap()
            .is_none());
        let (near, _) = banks(1, 1, 0.13);
        assert!(search
            .drop_target(&near, &hit, [-0.05, 0., 0.], None, None)
            .unwrap()
            .is_none());
        assert!(search
            .drop_target(&p, &hit, [0.62, 0., 0.], None, None)
            .unwrap()
            .is_none());
        let latched =
            resolved(search.drop_target(&p, &hit, [0.62, 0., 0.], Some(&hit), Some(&hit)));
        assert_eq!(latched, 1.);
    }

    #[test]
    fn a_diagonal_span_stays_available_just_before_plane_crossing() {
        let (p, cells) = banks(1, 1, 1.);
        let cage = HexCage::new(p.len(), &cells).unwrap();
        let mut search = cage.auto_bridge_search(&[(0, 1)]).unwrap();
        let hit = [(1, 0)];
        // A free grab viewed at a slight angle should not offer a weld for
        // just one event between two valid connector previews.
        for x in [0.965, 0.98, 0.995, 1., 1.02] {
            let shift = [x, -0.039 * x, -0.249 * x];
            let drop = search
                .drop_target(&p, &hit, shift, None, None)
                .unwrap()
                .unwrap();
            assert!((drop.fraction * x - 0.88).abs() < 1e-10);
        }
        assert!(search
            .drop_target(&p, &hit, [0.98, 0., -0.38], None, None)
            .unwrap()
            .is_none());
    }

    #[test]
    fn swept_unequal_caps_span_the_approach_side_and_the_whole_patch() {
        let (mut p, cells) = banks(2, 1, 1.);
        for (i, q) in p.iter_mut().enumerate() {
            if i % 4 >= 2 {
                q[2] = 0.5 + 1.25 * (q[2] - 0.5);
            }
        }
        let cage = HexCage::new(p.len(), &cells).unwrap();
        let mut search = cage.auto_bridge_search(&[(2, 1), (0, 1)]).unwrap();
        for seed in [(1, 0), (3, 0)] {
            for x in [1.4, 0.99] {
                let d = search
                    .drop_target(&p, &[seed], [x, 0., 0.], None, None)
                    .unwrap()
                    .unwrap();
                assert_eq!(d.target, [(3, 0), (1, 0)]);
                assert!((d.fraction * x - 0.88).abs() < 1e-10);
            }
        }
    }

    #[test]
    fn oblique_drop_recovers_a_valid_span_on_the_same_approach() {
        let (p, cells) = banks(1, 1, 1.);
        let cage = HexCage::new(p.len(), &cells).unwrap();
        let hit = [(1, 0)];
        let mut search = cage.auto_bridge_search(&[(0, 1)]).unwrap();
        // At a gap of .12 the offset is .261. Earlier on the same drag
        // the patch still fits within the .24 lateral capture band.
        let shift = [1.35, 0.40, 0.];
        let drop = search
            .drop_target(&p, &hit, shift, None, None)
            .unwrap()
            .unwrap();
        assert_eq!(drop.target, hit);
        let travel = shift.map(|x| x * drop.fraction);
        assert!((0.80..0.81).contains(&travel[0]));
        assert!(travel[1] <= 0.24);
        let direct = search
            .drop_target(&p, &hit, travel, None, None)
            .unwrap()
            .unwrap();
        assert_eq!(direct.fraction, 1.);
        assert_eq!(
            search
                .drop_target(&p, &hit, shift, Some(&hit), Some(&hit))
                .unwrap(),
            Some(drop)
        );
        // This path never enters the capture band, even though the
        // receiver plane is crossed close enough to trigger the search.
        assert!(search
            .drop_target(&p, &hit, [1.35, 0.50, 0.], None, None)
            .unwrap()
            .is_none());
    }

    #[test]
    fn oblique_drop_declines_occupied_and_competing_receivers() {
        let (mut p, mut cells) = banks(1, 1, 1.);
        let first = p.len();
        cells.push(std::array::from_fn(|i| (first + i) as u32));
        for i in 0..8 {
            p.push([
                1.90 + 0.03 * (i & 1) as f64,
                0.4 + 0.1 * (i >> 1 & 1) as f64,
                0.4 + 0.1 * (i >> 2) as f64,
            ]);
        }
        let cage = HexCage::new(p.len(), &cells).unwrap();
        let mut search = cage.auto_bridge_search(&[(0, 1)]).unwrap();
        let shift = [1.35, 0.40, 0.];
        assert!(search
            .drop_target(&p, &[(1, 0)], shift, None, None)
            .unwrap()
            .is_none());
        for (i, id) in cells[1].iter().enumerate() {
            p[first + i] = p[*id as usize];
            p[first + i][0] += 0.01;
        }
        assert!(search
            .drop_target(&p, &[(1, 0), (2, 0)], shift, None, None)
            .unwrap()
            .is_none());
    }

    #[test]
    fn a_swept_seat_requires_clear_space_on_its_final_approach() {
        for (gap, block_start, shift) in [(1., 1.94, 1.4), (0.013, 1.0035, 0.014)] {
            let (mut p, mut cells) = banks(1, 1, gap);
            let first = p.len();
            cells.push(std::array::from_fn(|i| (first + i) as u32));
            for i in 0..8 {
                p.push([
                    block_start + 0.006 * (i & 1) as f64,
                    0.4 + 0.2 * (i >> 1 & 1) as f64,
                    0.4 + 0.2 * (i >> 2) as f64,
                ]);
            }
            let cage = HexCage::new(p.len(), &cells).unwrap();
            let mut search = cage.auto_bridge_search(&[(0, 1)]).unwrap();
            assert!(search
                .drop_target(&p, &[(1, 0)], [shift, 0., 0.], None, None)
                .unwrap()
                .is_none());
            for q in &mut p[first..] {
                q[2] += 2.;
            }
            assert!(search
                .drop_target(&p, &[(1, 0)], [shift, 0., 0.], None, None)
                .unwrap()
                .is_some());
        }
    }
}

#[cfg(target_arch = "wasm32")]
mod wasm {
    use super::super::Cell;
    use super::*;
    use crate::native_cage::boundary_faces;
    use std::cell::RefCell;

    thread_local! {
        static PLAN: RefCell<Option<AutoBridgePlan>> = const { RefCell::new(None) };
        static SEARCH: RefCell<Option<AutoBridgeSearch>> = const { RefCell::new(None) };
        static BUFFER: RefCell<Vec<f64>> = const { RefCell::new(Vec::new()) };
    }

    #[no_mangle]
    pub extern "C" fn auto_bridge_input(len: usize) -> *mut f64 {
        if len > 3 * 512 + 6 * 384 {
            return std::ptr::null_mut();
        }
        BUFFER.with_borrow_mut(|b| {
            b.resize(len, 0.);
            b.as_mut_ptr()
        })
    }

    fn topology_input(
        data: &[f64],
        n: usize,
        c: usize,
        s: usize,
    ) -> Result<(Vec<Cell>, Vec<Address>), BridgeError> {
        if !(8..=512).contains(&n)
            || !(1..=64).contains(&c)
            || !(1..=384).contains(&s)
            || data.len() != 8 * c + 2 * s
        {
            return Err(BridgeError::Selection);
        }
        let (ids, selected) = data.split_at(8 * c);
        if ids
            .iter()
            .any(|&v| v.fract() != 0. || !(0. ..n as f64).contains(&v))
        {
            return Err(BridgeError::Source);
        }
        let cells: Vec<_> = ids
            .as_chunks::<8>()
            .0
            .iter()
            .map(|c| c.map(|v| v as u32))
            .collect();
        let mut addresses = Vec::with_capacity(s);
        for &[cell, side] in selected.as_chunks::<2>().0 {
            if cell.fract() != 0.
                || side.fract() != 0.
                || !(0. ..c as f64).contains(&cell)
                || !(0. ..6.).contains(&side)
            {
                return Err(BridgeError::Selection);
            }
            addresses.push((cell as usize, side as u8));
        }
        Ok((cells, addresses))
    }
    fn prepare(
        data: &mut [f64],
        n: usize,
        c: usize,
        s: usize,
        active: usize,
    ) -> Result<Option<AutoBridgePlan>, BridgeError> {
        if active >= s || s < 2 {
            return Err(BridgeError::Selection);
        }
        let (cells, addresses) = topology_input(data, n, c, s)?;
        let faces = boundary_faces(n, &cells).map_err(|_| BridgeError::Source)?;
        let plan = AutoBridgePlan::new(n, &cells, &faces, &addresses)?;
        if let Some(ref plan) = plan {
            let (moving, _) = plan
                .islands(addresses[active])
                .ok_or(BridgeError::Selection)?;
            for (out, face) in data.iter_mut().zip(addresses) {
                *out = f64::from(moving.contains(&face));
            }
        }
        Ok(plan)
    }

    /// For a paired selection, the first s entries return its moving island
    /// mask in UI order. Negative indicates an ordinary, single-island move.
    #[no_mangle]
    pub extern "C" fn auto_bridge_begin(n: usize, c: usize, s: usize, active: usize) -> i32 {
        PLAN.with_borrow_mut(|slot| {
            *slot = None;
            match BUFFER.with_borrow_mut(|d| prepare(d, n, c, s, active)) {
                Ok(Some(plan)) => {
                    *slot = Some(plan);
                    0
                }
                Ok(None) => -1,
                Err(e) => e as i32,
            }
        })
    }

    #[no_mangle]
    pub extern "C" fn auto_bridge_search_begin(n: usize, c: usize, s: usize) -> u32 {
        SEARCH.with_borrow_mut(|slot| {
            let result = BUFFER.with_borrow(|data| {
                let (cells, addresses) = topology_input(data, n, c, s)?;
                let faces = boundary_faces(n, &cells).map_err(|_| BridgeError::Source)?;
                AutoBridgeSearch::new(n, &cells, &faces, &addresses)
            });
            match result {
                Ok(search) => {
                    *slot = Some(search);
                    0
                }
                Err(e) => {
                    *slot = None;
                    e as u32
                }
            }
        })
    }

    fn read_sides(rows: &[f64]) -> Option<Vec<Address>> {
        rows.as_chunks::<2>()
            .0
            .iter()
            .map(|&[ci, fi]| {
                (ci.fract() == 0.
                    && (0. ..64.).contains(&ci)
                    && fi.fract() == 0.
                    && (0. ..6.).contains(&fi))
                .then_some((ci as usize, fi as u8))
            })
            .collect()
    }
    fn resolve_target(
        n: usize,
        k: usize,
        m: usize,
        l: usize,
        shift: Option<Point>,
        freeform: bool,
    ) -> i32 {
        if !(8..=512).contains(&n) || !(1..=384).contains(&k) || m > 384 || l > 384 {
            return 0;
        }
        SEARCH.with_borrow_mut(|slot| {
            let Some(search) = slot else {
                return 0;
            };
            BUFFER.with_borrow_mut(|data| {
                if data.len() != 3 * n + 2 * (k + m + l) {
                    return 0;
                }
                let (p, rows) = data.split_at(3 * n);
                let (seeds, tail) = rows.split_at(2 * k);
                let (expected, latched) = tail.split_at(2 * m);
                let (Some(seeds), Some(expected), Some(latched)) =
                    (read_sides(seeds), read_sides(expected), read_sides(latched))
                else {
                    return 0;
                };
                let p = p.as_chunks::<3>().0;
                let found = if let Some(delta) = shift {
                    search.drop_target_for_pose(
                        p,
                        &seeds,
                        delta,
                        (!expected.is_empty()).then_some(expected.as_slice()),
                        (!latched.is_empty()).then_some(latched.as_slice()),
                        freeform,
                    )
                } else {
                    Ok(search.target(p, &seeds).map(|target| BridgeDrop {
                        target,
                        fraction: 1.,
                    }))
                };
                let drop = match found {
                    Ok(Some(drop)) => drop,
                    Ok(None) => return 0,
                    Err(e) => return -(e as i32),
                };
                let offset = usize::from(shift.is_some());
                if drop.target.len() + offset > data.len() {
                    return 0;
                }
                if offset > 0 {
                    data[0] = drop.fraction;
                }
                for (out, &(ci, fi)) in data[offset..].iter_mut().zip(&drop.target) {
                    *out = (6 * ci + usize::from(fi)) as f64;
                }
                drop.target.len() as i32
            })
        })
    }
    #[no_mangle]
    pub extern "C" fn auto_bridge_targets(n: usize, k: usize) -> usize {
        resolve_target(n, k, 0, 0, None, false).max(0) as usize
    }
    #[no_mangle]
    pub extern "C" fn auto_bridge_drop(
        n: usize,
        k: usize,
        m: usize,
        l: usize,
        dx: f64,
        dy: f64,
        dz: f64,
        freeform: bool,
    ) -> i32 {
        resolve_target(n, k, m, l, Some([dx, dy, dz]), freeform)
    }

    #[no_mangle]
    pub extern "C" fn auto_bridge_near(latched: bool) -> bool {
        PLAN.with_borrow(|plan| {
            plan.as_ref().is_some_and(|p| {
                BUFFER.with_borrow(|b| {
                    b.len() == 3 * p.vertex_count && p.near(b.as_chunks::<3>().0, latched)
                })
            })
        })
    }

    #[no_mangle]
    pub extern "C" fn auto_bridge_dock(active_cell: usize, active_side: u32) -> i32 {
        if active_side >= 6 {
            return 0;
        }
        PLAN.with_borrow(|slot| {
            let Some(plan) = slot else {
                return 0;
            };
            BUFFER.with_borrow_mut(|b| {
                if b.len() != 3 * plan.vertex_count {
                    return 0;
                }
                let pairs = match plan.dock(b.as_chunks::<3>().0, (active_cell, active_side as u8))
                {
                    Ok(Some(pairs)) => pairs,
                    Ok(None) => return 0,
                    Err(e) => return -(e as i32),
                };
                for (row, pair) in b.as_chunks_mut::<2>().0.iter_mut().zip(&pairs) {
                    *row = pair.map(f64::from);
                }
                pairs.len() as i32
            })
        })
    }
}
