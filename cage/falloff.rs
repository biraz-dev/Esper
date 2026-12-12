//! Rest-pose distances for proportional edits on the cage or through 3D space.
use crate::hexahedron::{cross, dot, sub};
use crate::native_cage::BoundaryFace;
use crate::{CellError, HexCage};
use std::collections::BTreeSet;

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum ProportionalMode {
    Surface,
    Volume,
}

pub struct ConnectedDistances {
    distances: Vec<f64>,
    suggested_radius: f64,
}
impl ConnectedDistances {
    pub fn distances(&self) -> &[f64] {
        &self.distances
    }
    /// Defaults to two local edge lengths and can extend to a picked bend pivot.
    pub fn suggested_radius(&self) -> f64 {
        self.suggested_radius
    }
    pub fn weights(&self, radius: f64) -> Result<Vec<f64>, CellError> {
        if !radius.is_finite() || radius <= 0. {
            return Err(CellError::Coordinates);
        }
        Ok(self.distances.iter().map(|&d| weight(d, radius)).collect())
    }
}
fn weight(distance: f64, radius: f64) -> f64 {
    let t = (1. - distance / radius).clamp(0., 1.);
    t * t * (3. - 2. * t)
}
impl HexCage {
    /// Measure shortest paths from the selected controls on the original
    /// lattice. Disconnected controls retain infinite distance and zero weight.
    pub fn connected_distances(
        &self,
        positions: &[[f64; 3]],
        selected: &[u32],
    ) -> Result<ConnectedDistances, CellError> {
        if positions.len() != self.subdivision().control_vertex_count() {
            return Err(CellError::Index);
        }
        measure(positions, self.cells(), selected, None, None, false)
    }

    /// Surface follows the boundary of the editable cage. Volume measures the
    /// straight-line distance to the nearest selected control, including across
    /// islands. Both use the same smooth weight curve and model-space radius.
    pub fn proportional_distances(
        &self,
        positions: &[[f64; 3]],
        selected: &[u32],
        mode: ProportionalMode,
    ) -> Result<ConnectedDistances, CellError> {
        if positions.len() != self.subdivision().control_vertex_count() {
            return Err(CellError::Index);
        }
        measure(positions, self.cells(), selected, Some(mode), None, false)
    }

    /// Size an automatic radius to a fixed bend pivot in the same metric as
    /// the weights. A manually chosen radius still uses the original distances.
    pub fn bend_distances(
        &self,
        positions: &[[f64; 3]],
        selected: &[u32],
        mode: ProportionalMode,
        pivot: [f64; 3],
    ) -> Result<ConnectedDistances, CellError> {
        if positions.len() != self.subdivision().control_vertex_count() {
            return Err(CellError::Index);
        }
        measure(
            positions,
            self.cells(),
            selected,
            Some(mode),
            Some(pivot),
            false,
        )
    }
}
fn distance(a: [f64; 3], b: [f64; 3]) -> f64 {
    let d = sub(a, b);
    dot(d, d).sqrt()
}

// For a pivot picked on the fitted skin, transfer the rest-pose distance
// field from the nearest exterior quad. Coordinates here are pivot-relative.
pub(crate) fn nearest_triangle(p: [[f64; 3]; 3]) -> (f64, [f64; 3]) {
    let a = sub(p[1], p[0]);
    let b = sub(p[2], p[0]);
    let n = cross(a, b);
    let area2 = dot(n, n);
    if area2 > 0. {
        let d = p[0].map(|x| -x);
        let u = dot(cross(d, b), n) / area2;
        let v = dot(cross(a, d), n) / area2;
        if u >= 0. && v >= 0. && u + v <= 1. {
            return (dot(d, n).powi(2) / area2, [1. - u - v, u, v]);
        }
    }
    let mut best = (f64::INFINITY, [0.; 3]);
    for i in 0..3 {
        let j = (i + 1) % 3;
        let edge = sub(p[j], p[i]);
        let length2 = dot(edge, edge);
        let t = if length2 > 0. {
            (-dot(p[i], edge) / length2).clamp(0., 1.)
        } else {
            0.
        };
        let q = std::array::from_fn(|k| p[i][k] + t * edge[k]);
        let d2 = dot(q, q);
        if d2 < best.0 {
            best = (d2, [0.; 3]);
            best.1[i] = 1. - t;
            best.1[j] = t;
        }
    }
    best
}

fn surface_pivot_distance(
    pivot: [f64; 3],
    positions: &[[f64; 3]],
    distances: &[f64],
    exterior: &[BoundaryFace],
) -> f64 {
    let mut best = (f64::INFINITY, 0.);
    for face in exterior {
        let ids = face.quad.vertices.map(|i| i as usize);
        let points = ids.map(|i| sub(positions[i], pivot));
        let center = std::array::from_fn(|k| points.iter().map(|p| p[k] * 0.25).sum());
        let values = ids.map(|i| distances[i]);
        let mid = values.iter().map(|v| v * 0.25).sum::<f64>();
        for i in 0..4 {
            let j = (i + 1) % 4;
            let (d2, w) = nearest_triangle([points[i], points[j], center]);
            if d2 < best.0 {
                // A pivot on a disconnected component keeps the local radius.
                let reach = if mid.is_finite() {
                    w[0] * values[i] + w[1] * values[j] + w[2] * mid
                } else {
                    0.
                };
                best = (d2, reach);
            }
        }
    }
    best.1
}

fn measure(
    positions: &[[f64; 3]],
    cells: &[[u32; 8]],
    selected: &[u32],
    mode: Option<ProportionalMode>,
    pivot: Option<[f64; 3]>,
    freeform: bool,
) -> Result<ConnectedDistances, CellError> {
    let n = positions.len();
    if selected.is_empty() || !(1..=512).contains(&n) || !(1..=64).contains(&cells.len()) {
        return Err(CellError::Index);
    }
    if !positions
        .iter()
        .flatten()
        .chain(pivot.iter().flatten())
        .all(|x| x.is_finite())
    {
        return Err(CellError::Coordinates);
    }
    let mut distances = vec![f64::INFINITY; n];
    for &i in selected {
        *distances.get_mut(i as usize).ok_or(CellError::Index)? = 0.;
    }
    let mut edges = BTreeSet::new();
    let mut diagonals = Vec::new();
    let exterior = if mode.is_some() {
        crate::native_cage::boundary_faces(n, cells).map_err(|_| CellError::Index)?
    } else {
        Vec::new()
    };
    if mode.is_some() {
        for face in &exterior {
            let ids = face.quad.vertices.map(|id| id as usize);
            for k in 0..4 {
                let (a, b) = (ids[k], ids[(k + 1) % 4]);
                edges.insert((a.min(b), a.max(b)));
            }
            if mode == Some(ProportionalMode::Surface) {
                // Connect opposite corners via the bilinear face center. Either
                // diagonal is available and a warped quad keeps its own length.
                let points = ids.map(|id| positions[id]);
                let offsets = points.map(|p| crate::hexahedron::sub(p, points[0]));
                let center =
                    std::array::from_fn(|axis| offsets.iter().map(|d| d[axis] * 0.25).sum());
                for k in 0..2 {
                    let step = distance(offsets[k], center) + distance(center, offsets[k + 2]);
                    diagonals.push((ids[k], ids[k + 2], step));
                }
            }
        }
    } else {
        // The original native API measures distances along all lattice edges.
        for cell in cells {
            if cell.iter().any(|&id| id as usize >= n) {
                return Err(CellError::Index);
            }
            for mask in [1, 2, 4] {
                for slot in (0..8).filter(|s| s & mask == 0) {
                    let (a, b) = (cell[slot] as usize, cell[slot | mask] as usize);
                    edges.insert((a.min(b), a.max(b)));
                }
            }
        }
    }
    if edges.is_empty() {
        return Err(CellError::Index);
    }
    let mut neighbors = vec![Vec::new(); n];
    let mut local_steps = Vec::new();
    let mut all_steps = Vec::with_capacity(edges.len());
    for (a, b) in edges {
        let step = distance(positions[a], positions[b]);
        if !step.is_finite() || (!freeform && step == 0.) {
            return Err(CellError::Coordinates);
        }
        neighbors[a].push((b, step));
        neighbors[b].push((a, step));
        // A pinched edge still carries influence across the same lattice.
        // Its zero cost provides no useful scale for the automatic radius.
        if step == 0. {
            continue;
        }
        if (distances[a] == 0.) != (distances[b] == 0.) {
            local_steps.push(step);
        }
        all_steps.push(step);
    }
    let steps = if local_steps.is_empty() {
        &mut all_steps
    } else {
        &mut local_steps
    };
    let radius = if steps.is_empty() {
        // With no remaining edge lengths, one model unit keeps the radius
        // adjustable. Every connected, coincident control has full weight.
        1.
    } else {
        let mid = steps.len() / 2;
        let median = *steps.select_nth_unstable_by(mid, f64::total_cmp).1;
        2. * median
    };
    if mode == Some(ProportionalMode::Volume) {
        for (i, p) in positions.iter().enumerate() {
            distances[i] = selected
                .iter()
                .map(|&seed| distance(*p, positions[seed as usize]))
                .fold(f64::INFINITY, f64::min);
        }
    } else {
        for (a, b, cost) in diagonals {
            neighbors[a].push((b, cost));
            neighbors[b].push((a, cost));
        }
        let mut reached = vec![false; n];
        // With at most 512 controls a linear minimum keeps the queue allocation-free.
        for _ in 0..n {
            let best = (0..n)
                .filter(|&i| !reached[i])
                .min_by(|&a, &b| distances[a].total_cmp(&distances[b]));
            let Some(i) = best.filter(|&i| distances[i].is_finite()) else {
                break;
            };
            reached[i] = true;
            for &(j, cost) in &neighbors[i] {
                distances[j] = distances[j].min(distances[i] + cost);
            }
        }
    }
    let reach = match (pivot, mode) {
        (Some(p), Some(ProportionalMode::Surface)) => {
            surface_pivot_distance(p, positions, &distances, &exterior)
        }
        (Some(p), Some(ProportionalMode::Volume)) => selected
            .iter()
            .map(|&i| distance(positions[i as usize], p))
            .fold(f64::INFINITY, f64::min),
        _ => 0.,
    };
    Ok(ConnectedDistances {
        distances,
        suggested_radius: radius.max(reach),
    })
}

#[cfg(target_arch = "wasm32")]
mod wasm {
    use super::*;
    use std::cell::RefCell;
    thread_local! {static BUFFER:RefCell<Vec<f64>>=const{RefCell::new(Vec::new())};}
    #[no_mangle]
    pub extern "C" fn falloff_input(len: usize) -> *mut f64 {
        if len > 4 * 512 + 8 * 64 {
            return std::ptr::null_mut();
        }
        BUFFER.with_borrow_mut(|buf| {
            buf.resize(len, 0.);
            buf.as_mut_ptr()
        })
    }
    #[no_mangle]
    pub extern "C" fn measure_falloff(n: usize, c: usize) -> bool {
        run(n, c, None, None, false)
    }
    #[no_mangle]
    pub extern "C" fn measure_proportional(n: usize, c: usize, mode: u32, freeform: u32) -> bool {
        proportional(n, c, mode, None, freeform == 1)
    }
    #[no_mangle]
    pub extern "C" fn measure_bend_radius(
        n: usize,
        c: usize,
        mode: u32,
        x: f64,
        y: f64,
        z: f64,
        freeform: u32,
    ) -> bool {
        proportional(n, c, mode, Some([x, y, z]), freeform == 1)
    }
    fn proportional(
        n: usize,
        c: usize,
        mode: u32,
        pivot: Option<[f64; 3]>,
        freeform: bool,
    ) -> bool {
        let mode = match mode {
            0 => ProportionalMode::Surface,
            1 => ProportionalMode::Volume,
            _ => return false,
        };
        run(n, c, Some(mode), pivot, freeform)
    }
    fn run(
        n: usize,
        c: usize,
        mode: Option<ProportionalMode>,
        pivot: Option<[f64; 3]>,
        freeform: bool,
    ) -> bool {
        if !(1..=512).contains(&n) || !(1..=64).contains(&c) {
            return false;
        }
        BUFFER.with_borrow_mut(|buf| {
            if buf.len() != 4 * n + 8 * c {
                return false;
            }
            let mut points = Vec::with_capacity(n);
            let mut selected = Vec::new();
            for (i, &[x, y, z, pin]) in buf[..4 * n].as_chunks::<4>().0.iter().enumerate() {
                points.push([x, y, z]);
                if pin != 0. {
                    selected.push(i as u32);
                }
            }
            let mut cells = Vec::with_capacity(c);
            for row in buf[4 * n..].as_chunks::<8>().0 {
                if row
                    .iter()
                    .any(|&v| v < 0. || v >= n as f64 || v.fract() != 0.)
                {
                    return false;
                }
                cells.push(row.map(|v| v as u32));
            }
            let Ok(result) = measure(&points, &cells, &selected, mode, pivot, freeform) else {
                return false;
            };
            buf[0] = result.suggested_radius;
            buf[1..n + 1].copy_from_slice(&result.distances);
            true
        })
    }
    #[no_mangle]
    pub extern "C" fn falloff_weights(radius: f64) -> bool {
        if !radius.is_finite() || radius <= 0. {
            return false;
        }
        BUFFER.with_borrow_mut(|buf| {
            for d in buf {
                *d = weight(*d, radius);
            }
            true
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn freeform_pinches_transmit_influence_without_shrinking_auto_radius() {
        let cells = [[0, 1, 2, 3, 4, 5, 6, 7]];
        // Two local edges have zero length. Only the third sets the scale.
        let mut points: [[f64; 3]; 8] = std::array::from_fn(|i| [3. * (i & 1) as f64, 0., 0.]);
        for mode in [ProportionalMode::Surface, ProportionalMode::Volume] {
            assert!(matches!(
                measure(&points, &cells, &[0], Some(mode), None, false),
                Err(CellError::Coordinates)
            ));
            let plan = measure(&points, &cells, &[0], Some(mode), None, true).unwrap();
            assert_eq!(plan.suggested_radius(), 6.);
            assert_eq!(
                plan.weights(6.).unwrap(),
                [1., 0.5, 1., 0.5, 1., 0.5, 1., 0.5]
            );
            let flat =
                measure(&[[0.; 3]; 8], &cells, &[0], Some(mode), Some([0.; 3]), true).unwrap();
            assert_eq!(flat.suggested_radius(), 1.);
            assert_eq!(flat.weights(flat.suggested_radius()).unwrap(), [1.; 8]);
        }
        points[0][0] = f64::NAN;
        assert!(matches!(
            measure(
                &points,
                &cells,
                &[0],
                Some(ProportionalMode::Volume),
                None,
                true
            ),
            Err(CellError::Coordinates)
        ));
    }

    #[test]
    fn remote_collapsed_island_does_not_block_or_join_surface_influence() {
        let cells = [[0, 1, 2, 3, 4, 5, 6, 7], [8, 9, 10, 11, 12, 13, 14, 15]];
        let mut points: Vec<_> = (0..8)
            .map(|i| [1, 2, 4].map(|mask| f64::from(i & mask != 0)))
            .collect();
        points.extend([[0.; 3]; 8]);
        let plan = |mode| measure(&points, &cells, &[0], Some(mode), None, true).unwrap();
        let surface = plan(ProportionalMode::Surface);
        assert_eq!(surface.suggested_radius(), 2.);
        assert_eq!(surface.weights(2.).unwrap()[1], 0.5);
        assert!(surface.distances()[8..].iter().all(|d| d.is_infinite()));
        assert_eq!(
            &plan(ProportionalMode::Volume).weights(2.).unwrap()[8..],
            &[1.; 8]
        );
    }
    // Identical coordinates and radius for both metrics. The path between the
    // two tips of this U must descend to the base to reach the opposite arm.
    #[test]
    fn surface_follows_the_fold_while_volume_spans_the_gap() {
        let id = |x: u32, y: u32, z: u32| x + 4 * y + 16 * z;
        let positions = (0..32)
            .map(|i| [(i % 4) as f64, ((i / 4) % 4) as f64, (i / 16) as f64])
            .collect::<Vec<_>>();
        let mut cells = Vec::new();
        for y in 0..3 {
            for x in 0..3 {
                if y == 0 || x != 1 {
                    cells.push(std::array::from_fn(|i| {
                        let j = i as u32;
                        id(x + (j & 1), y + (j >> 1 & 1), j >> 2)
                    }));
                }
            }
        }
        let cage = HexCage::new(positions.len(), &cells).unwrap();
        let seeds = [id(1, 3, 1)];
        let tip = id(2, 3, 1) as usize;
        let surface = cage
            .proportional_distances(&positions, &seeds, ProportionalMode::Surface)
            .unwrap();
        let volume = cage
            .proportional_distances(&positions, &seeds, ProportionalMode::Volume)
            .unwrap();
        assert!(surface.distances()[tip] >= 5.);
        assert_eq!(volume.distances()[tip], 1.);
        assert_eq!(surface.weights(2.).unwrap()[tip], 0.);
        assert_eq!(volume.weights(2.).unwrap()[tip], 0.5);

        // A hinge on the opposite lip lies across an empty slot. Use the
        // surface distance at the picked point, including fractional faces.
        let hinge = [2.25, 3., 0.5];
        let bend = cage
            .bend_distances(&positions, &seeds, ProportionalMode::Surface, hinge)
            .unwrap();
        assert!(bend.suggested_radius() > surface.distances()[tip]);
        assert!(bend.suggested_radius() < surface.distances()[id(3, 3, 0) as usize]);
        assert_eq!(bend.weights(2.).unwrap(), surface.weights(2.).unwrap());
        let sphere = cage
            .bend_distances(&positions, &seeds, ProportionalMode::Volume, hinge)
            .unwrap();
        assert_eq!(sphere.suggested_radius(), volume.suggested_radius());
        let far = [4., 5., 2.];
        let sphere = cage
            .bend_distances(&positions, &seeds, ProportionalMode::Volume, far)
            .unwrap();
        assert_eq!(
            sphere.suggested_radius(),
            distance(positions[seeds[0] as usize], far)
        );
        assert!(cage
            .bend_distances(&positions, &seeds, ProportionalMode::Surface, [f64::NAN; 3])
            .is_err());
    }

    #[test]
    fn surface_excludes_internal_edges_and_volume_reaches_internal_controls() {
        let id = |x: u32, y: u32, z: u32| x + 3 * y + 9 * z;
        let positions = (0..27)
            .map(|i| [(i % 3) as f64, ((i / 3) % 3) as f64, (i / 9) as f64 * 0.1])
            .collect::<Vec<_>>();
        let cells = (0..8u32)
            .map(|c| {
                std::array::from_fn(|i| {
                    let v = i as u32;
                    id(
                        (c & 1) + (v & 1),
                        (c >> 1 & 1) + (v >> 1 & 1),
                        (c >> 2) + (v >> 2),
                    )
                })
            })
            .collect::<Vec<_>>();
        let cage = HexCage::new(27, &cells).unwrap();
        let seeds = [id(1, 1, 2), id(0, 0, 2)];
        let center = id(1, 1, 1) as usize;
        let other = id(1, 1, 0) as usize;
        let surface = cage
            .proportional_distances(&positions, &seeds, ProportionalMode::Surface)
            .unwrap();
        let volume = cage
            .proportional_distances(&positions, &seeds, ProportionalMode::Volume)
            .unwrap();
        assert!(surface.distances()[center].is_infinite());
        assert!(surface.distances()[other] > 1.);
        assert_eq!(volume.distances()[center], 0.1);
        assert_eq!(volume.distances()[other], 0.2);
        for i in seeds {
            assert_eq!(volume.distances()[i as usize], 0.);
        }
    }

    #[test]
    fn touching_geometry_does_not_connect_distinct_lattice_islands() {
        let cells = [[0, 1, 2, 3, 4, 5, 6, 7], [8, 9, 10, 11, 12, 13, 14, 15]];
        let positions: Vec<_> = (0..16)
            .map(|i| [1, 2, 4].map(|mask| f64::from(i & mask != 0)))
            .collect();
        let cage = HexCage::new(16, &cells).unwrap();
        let d = cage.connected_distances(&positions, &[0]).unwrap();
        assert_eq!(d.suggested_radius(), 2.);
        assert_eq!(&d.distances()[..8], &[0., 1., 1., 2., 1., 2., 2., 3.]);
        assert!(d.distances()[8..].iter().all(|d| d.is_infinite()));
        assert_eq!(
            &d.weights(2.).unwrap()[..8],
            &[1., 0.5, 0.5, 0., 0.5, 0., 0., 0.]
        );
        assert!(d.weights(0.).is_err());
        assert!(cage.connected_distances(&positions, &[]).is_err());

        let mut apart = positions.clone();
        for p in &mut apart[8..] {
            p[0] += 8.;
        }
        let across = cage
            .bend_distances(&apart, &[0], ProportionalMode::Surface, [8., 0.5, 0.5])
            .unwrap();
        assert_eq!(across.suggested_radius(), 2.);
        assert!(across.weights(across.suggested_radius()).unwrap()[8..]
            .iter()
            .all(|&w| w == 0.));
    }
}
