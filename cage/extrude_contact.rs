//! Conforming cap encounters along an outward extrusion. All four corner
//! trajectories must reach their partners at one common extrusion distance.
use crate::{
    bridge::plan_region,
    hexahedron::{cross, dot, sub},
    BoundaryFace, HexCage,
};
use std::collections::{BTreeMap, BTreeSet};

type Point = [f64; 3];
type Side = (usize, u8);
type Cell = [u32; 8];
type Quad = [u32; 4];
type Rays = [Point; 4];

#[derive(Clone, Debug, PartialEq)]
pub struct ExtrusionContact {
    /// Positive distance on the same scale as RegionExtrusion::positions_at.
    pub distance: f64,
    /// Endpoint faces for the conforming bridge layer. A pair of moving
    /// faces is listed once even though both belonged to the selection.
    pub pairs: Vec<[Side; 2]>,
}

// Subtracting two world coordinates can round an exact numeric gap up by a
// few ulps. Limit the allowance to the precision along the closing direction
// and to a millionth of the shorter cap edge or travel.
#[cfg(any(feature = "project", target_arch = "wasm32"))]
fn arrival_distance(travel: f64, projection: f64, edge: f64) -> f64 {
    let roundoff = 4. * f64::EPSILON * travel.max(projection);
    travel - roundoff.min(1e-6 * edge.min(travel))
}

#[cfg(any(feature = "project", target_arch = "wasm32"))]
impl ExtrusionContact {
    pub(crate) fn arrival(&self, positions: &[Point], cells: &[Cell]) -> f64 {
        let mut projection = 0_f64;
        let mut shortest = f64::INFINITY;
        for &(cell, side) in self.pairs.as_flattened() {
            let q = crate::HEX_FACES[side as usize].map(|s| positions[cells[cell][s] as usize]);
            let n = cross(sub(q[2], q[0]), sub(q[3], q[1]));
            let length = dot(n, n).sqrt();
            if length > 0. {
                let along = n.map(|v| v.abs() / length);
                for i in 0..4 {
                    projection = projection.max(dot(q[i].map(f64::abs), along));
                    let edge = sub(q[(i + 1) % 4], q[i]);
                    shortest = shortest.min(dot(edge, edge).sqrt());
                }
            }
        }
        arrival_distance(self.distance, projection, shortest)
    }
}

impl HexCage {
    /// Detect the first full-face encounter of an extrusion. Directions are
    /// the four cap-corner velocities in each selected source face's winding.
    pub fn extrusion_contact(
        &self,
        positions: &[Point],
        sources: &[Side],
        directions: &[Rays],
    ) -> Option<ExtrusionContact> {
        self.extrusion_contact_for_pose(positions, sources, directions, false)
    }
    pub(crate) fn extrusion_contact_for_pose(
        &self,
        positions: &[Point],
        sources: &[Side],
        directions: &[Rays],
        freeform: bool,
    ) -> Option<ExtrusionContact> {
        if positions.len() != self.subdivision().control_vertex_count() {
            return None;
        }
        find(
            positions,
            self.cells(),
            self.faces(),
            sources,
            directions,
            freeform,
        )
    }
}

#[derive(Clone)]
struct Face {
    side: Side,
    ids: Quad,
    points: Rays,
    normal: Point,
    tolerance: f64,
}
impl Face {
    fn new(positions: &[Point], face: &BoundaryFace) -> Option<Self> {
        let ids = face.quad.vertices;
        let points = ids.map(|v| positions[v as usize]);
        let n = cross(sub(points[2], points[0]), sub(points[3], points[1]));
        let length = dot(n, n).sqrt();
        if !(length.is_finite() && length > 0.) {
            return None;
        }
        // Limit the snap to two percent of the shortest cap edge, independent
        // of the gap length and the model's units or world-space origin.
        let shortest = (0..4)
            .map(|i| {
                let d = sub(points[i], points[(i + 1) % 4]);
                dot(d, d).sqrt()
            })
            .fold(f64::INFINITY, f64::min);
        Some(Self {
            side: (face.quad.cell as usize, face.side),
            ids,
            points,
            normal: n.map(|v| v / length),
            tolerance: shortest * 0.02,
        })
    }
}
#[derive(Clone)]
struct Match {
    sides: [Side; 2],
    rails: [[u32; 2]; 4],
    gap: Rays,
    relative: Rays,
    moment: f64,
    speed_squared: f64,
    tolerance: f64,
}
fn rail(a: u32, b: u32) -> [u32; 2] {
    [a.min(b), a.max(b)]
}
impl Match {
    fn distance(&self) -> f64 {
        self.moment / self.speed_squared
    }
    fn error_squared(&self, t: f64) -> f64 {
        self.gap
            .iter()
            .zip(self.relative)
            .map(|(&gap, velocity)| {
                let r = sub(gap, velocity.map(|v| v * t));
                dot(r, r)
            })
            .fold(0., f64::max)
    }
}
fn match_faces(a: &Face, b: &Face, velocity_a: &Rays, velocity_b: &Rays) -> Option<Match> {
    if a.side.0 == b.side.0
        || a.ids.iter().any(|v| b.ids.contains(v))
        || dot(a.normal, b.normal) > -0.85
    {
        return None;
    }
    let mut best: Option<Match> = None;
    for shift in 0..4 {
        let order: [usize; 4] = std::array::from_fn(|i| (shift + 4 - i) % 4);
        let gap = std::array::from_fn(|i| sub(b.points[order[i]], a.points[i]));
        let relative: Rays = std::array::from_fn(|i| sub(velocity_a[i], velocity_b[order[i]]));
        if relative.iter().any(|&v| {
            let minimum = 0.5 * dot(v, v).sqrt();
            dot(v, a.normal) <= minimum || dot(v, b.normal) >= -minimum
        }) {
            continue;
        }
        let mut contact = Match {
            sides: [a.side, b.side],
            rails: std::array::from_fn(|i| rail(a.ids[i], b.ids[order[i]])),
            gap,
            relative,
            moment: (0..4).map(|i| dot(gap[i], relative[i])).sum(),
            speed_squared: relative.iter().map(|&v| dot(v, v)).sum(),
            tolerance: a.tolerance.min(b.tolerance),
        };
        let t = contact.distance();
        if !(t.is_finite() && t > 0.) || contact.error_squared(t) > contact.tolerance.powi(2) {
            continue;
        }
        contact.rails.sort_unstable();
        if best.as_ref().is_none_or(|old| t < old.distance()) {
            best = Some(contact);
        }
    }
    best
}

fn checked_layer(
    positions: &[Point],
    cells: &[Cell],
    boundary: &[BoundaryFace],
    matches: &[Match],
    freeform: bool,
) -> bool {
    let ends = matches.iter().flat_map(|m| m.sides).collect::<Vec<_>>();
    let Ok(layer) = plan_region(positions, cells, boundary, &ends, freeform) else {
        return false;
    };
    // Verify the same cyclic correspondence; a lower-cost alternative bridge
    // that avoids a pinch by twisting the rails is not the swept extrusion.
    let mut expected = matches.iter().map(|m| m.rails).collect::<BTreeSet<_>>();
    for cell in &layer {
        let mut rails = std::array::from_fn(|i| rail(cell[i], cell[i + 4]));
        rails.sort_unstable();
        if !expected.remove(&rails) {
            return false;
        }
    }
    expected.is_empty()
}

fn find(
    positions: &[Point],
    cells: &[Cell],
    boundary: &[BoundaryFace],
    sources: &[Side],
    directions: &[Rays],
    freeform: bool,
) -> Option<ExtrusionContact> {
    if sources.is_empty() || sources.len() != directions.len() {
        return None;
    }
    // A remote collapsed face cannot receive a weld. Keep its cell in the
    // overlap test, without requiring a normal from that face for matching.
    let faces: Vec<_> = boundary
        .iter()
        .filter_map(|f| Face::new(positions, f))
        .collect();
    if !freeform && faces.len() != boundary.len() {
        return None;
    }
    let selected: BTreeMap<_, _> = sources.iter().copied().zip(directions).collect();
    if selected.len() != sources.len() {
        return None;
    }
    let mut nearest = BTreeMap::new();
    for (&side, &velocities) in &selected {
        let a = faces.iter().find(|f| f.side == side)?;
        if velocities
            .iter()
            .any(|&v| v.iter().any(|x| !x.is_finite()) || dot(v, a.normal) <= 0.)
        {
            return None;
        }
        let hit = faces
            .iter()
            .filter_map(|b| {
                match_faces(
                    a,
                    b,
                    velocities,
                    selected.get(&b.side).copied().unwrap_or(&[[0.; 3]; 4]),
                )
            })
            .min_by(|a, b| {
                a.distance()
                    .total_cmp(&b.distance())
                    .then(a.sides[1].cmp(&b.sides[1]))
            })?;
        nearest.insert(side, hit);
    }
    let mut ends = BTreeSet::new();
    let mut matches = Vec::new();
    for (&a, m) in &nearest {
        let b = m.sides[1];
        if let Some(back) = nearest.get(&b) {
            if back.sides[1] != a || back.rails != m.rails {
                return None;
            }
            if a > b {
                continue;
            }
        }
        if !ends.insert(a) || !ends.insert(b) {
            return None;
        }
        matches.push(m.clone());
    }
    let distance = matches.iter().map(|m| m.moment).sum::<f64>()
        / matches.iter().map(|m| m.speed_squared).sum::<f64>();
    if matches
        .iter()
        .any(|m| m.error_squared(distance) > m.tolerance.powi(2))
        || !checked_layer(positions, cells, boundary, &matches, freeform)
    {
        return None;
    }
    Some(ExtrusionContact {
        distance,
        pairs: matches.into_iter().map(|m| m.sides).collect(),
    })
}

#[cfg(target_arch = "wasm32")]
mod wasm {
    use super::*;
    use std::cell::RefCell;
    thread_local! {static BUFFER:RefCell<Vec<f64>>=const {RefCell::new(Vec::new())};}
    #[no_mangle]
    pub extern "C" fn extrude_contact_input(len: usize) -> *mut f64 {
        BUFFER.with_borrow_mut(|b| {
            b.resize(len, 0.);
            b.as_mut_ptr()
        })
    }
    #[no_mangle]
    pub extern "C" fn extrude_contact_result() -> *const f64 {
        BUFFER.with_borrow(|b| b.as_ptr())
    }
    #[no_mangle]
    pub extern "C" fn extrusion_arrival_distance(travel: f64, projection: f64, edge: f64) -> f64 {
        arrival_distance(travel, projection, edge)
    }
    fn proposal(
        data: &[f64],
        n: usize,
        c: usize,
        s: usize,
        freeform: bool,
    ) -> Option<(ExtrusionContact, f64)> {
        if !(8..=512).contains(&n)
            || !(1..=64).contains(&c)
            || !(1..=384).contains(&s)
            || data.len() != 3 * n + 8 * c + 14 * s
        {
            return None;
        }
        let (p, rest) = data.split_at(3 * n);
        let (ids, selected) = rest.split_at(8 * c);
        if ids
            .iter()
            .any(|&v| v.fract() != 0. || !(0. ..n as f64).contains(&v))
        {
            return None;
        }
        let cells = ids
            .as_chunks::<8>()
            .0
            .iter()
            .map(|c| c.map(|v| v as u32))
            .collect::<Vec<_>>();
        let mut sides = Vec::new();
        let mut dirs = Vec::new();
        for row in selected.as_chunks::<14>().0 {
            let (ci, fi) = (row[0], row[1]);
            if ci.fract() != 0.
                || fi.fract() != 0.
                || !(0. ..c as f64).contains(&ci)
                || !(0. ..6.).contains(&fi)
            {
                return None;
            }
            sides.push((ci as usize, fi as u8));
            dirs.push(std::array::from_fn(|i| {
                std::array::from_fn(|j| row[2 + 3 * i + j])
            }));
        }
        let faces = crate::native_cage::boundary_faces(n, &cells).ok()?;
        let points = p.as_chunks::<3>().0;
        let hit = find(points, &cells, &faces, &sides, &dirs, freeform)?;
        let arrival = hit.arrival(points, &cells);
        Some((hit, arrival))
    }
    #[no_mangle]
    pub extern "C" fn plan_extrude_contact(n: usize, c: usize, s: usize, freeform: bool) -> usize {
        BUFFER.with_borrow_mut(|b| {
            let Some((found, arrival)) = proposal(b, n, c, s, freeform) else {
                b.clear();
                return 0;
            };
            b.clear();
            b.push(found.distance);
            let count = found.pairs.len();
            for pair in found.pairs {
                for (ci, fi) in pair {
                    b.extend([ci as f64, fi as f64]);
                }
            }
            b.push(arrival);
            count
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn block(
        positions: &mut Vec<Point>,
        cells: &mut Vec<Cell>,
        origin: Point,
        size: Point,
        rows: usize,
    ) {
        let first = positions.len() as u32;
        let id = |x: usize, y: usize, z: usize| first + (x + 2 * (y + (rows + 1) * z)) as u32;
        for z in 0..2 {
            for y in 0..=rows {
                for x in 0..2 {
                    let t = [x as f64, y as f64 / rows as f64, z as f64];
                    positions.push(std::array::from_fn(|k| origin[k] + size[k] * t[k]));
                }
            }
        }
        for y in 0..rows {
            cells.push(std::array::from_fn(|i| {
                id(i & 1, y + ((i >> 1) & 1), i >> 2)
            }));
        }
    }
    fn boxes(offset: f64, rows: usize) -> (Vec<Point>, Vec<Cell>) {
        let mut p = Vec::new();
        let mut c = Vec::new();
        block(&mut p, &mut c, [0.; 3], [1.; 3], rows);
        block(&mut p, &mut c, [3., offset, 0.], [1.; 3], rows);
        (p, c)
    }
    const EAST: Rays = [[1., 0., 0.]; 4];
    const WEST: Rays = [[-1., 0., 0.]; 4];
    #[test]
    fn caps_approaching_each_other_meet_at_half_the_single_cap_distance() {
        let (p, c) = boxes(0., 1);
        let cage = HexCage::new(p.len(), &c).unwrap();
        let one = cage.extrusion_contact(&p, &[(0, 1)], &[EAST]).unwrap();
        assert_eq!(
            one,
            ExtrusionContact {
                distance: 2.,
                pairs: vec![[(0, 1), (1, 0)]]
            }
        );
        let two = cage
            .extrusion_contact(&p, &[(1, 0), (0, 1)], &[WEST, EAST])
            .unwrap();
        assert_eq!(two.distance, 1.);
        assert_eq!(two.pairs, one.pairs);
        assert!(cage.extrusion_contact(&p, &[(0, 0)], &[WEST]).is_none());
        assert!(cage.extrusion_contact(&p, &[(0, 1)], &[WEST]).is_none());
    }
    #[test]
    fn requires_every_corner_and_entire_selection_to_conform() {
        let (p, c) = boxes(0., 2);
        let cage = HexCage::new(p.len(), &c).unwrap();
        let hits = cage
            .extrusion_contact(&p, &[(1, 1), (0, 1)], &[EAST, EAST])
            .unwrap();
        assert_eq!(hits.distance, 2.);
        assert_eq!(hits.pairs, vec![[(0, 1), (2, 0)], [(1, 1), (3, 0)]]);
        let hits = cage
            .extrusion_contact(
                &p,
                &[(1, 1), (2, 0), (0, 1), (3, 0)],
                &[EAST, WEST, EAST, WEST],
            )
            .unwrap();
        assert_eq!(hits.distance, 1.);
        assert!(cage
            .extrusion_contact(
                &p,
                &[(1, 1), (0, 1), (2, 3)],
                &[EAST, EAST, [[0., 1., 0.]; 4]]
            )
            .is_none());
        let (mut p, c) = boxes(0., 1);
        p[8][2] += 0.12;
        assert!(HexCage::new(p.len(), &c)
            .unwrap()
            .extrusion_contact(&p, &[(0, 1)], &[EAST])
            .is_none());
    }
    #[test]
    fn scale_relative_snap_does_not_weld_side_swipes_or_through_intervening_solids() {
        for (offset, found) in [(0.015, true), (0.025, false), (0.65, false), (1., false)] {
            let (p, c) = boxes(offset, 1);
            let cage = HexCage::new(p.len(), &c).unwrap();
            for scale in [0.001, 1., 1000.] {
                let p: Vec<_> = p.iter().map(|v| v.map(|x| (x + 500.) * scale)).collect();
                assert_eq!(
                    cage.extrusion_contact(&p, &[(0, 1)], &[EAST]).is_some(),
                    found
                );
            }
        }
        let (mut p, mut c) = boxes(0., 1);
        block(&mut p, &mut c, [1.8, 0.72, 0.21], [0.2, 0.14, 0.1], 1);
        let cage = HexCage::new(p.len(), &c).unwrap();
        assert!(cage.extrusion_contact(&p, &[(0, 1)], &[EAST]).is_none());
        for point in &mut p[16..] {
            point[1] += 0.4;
        }
        assert!(cage.extrusion_contact(&p, &[(0, 1)], &[EAST]).is_some());
    }
}
