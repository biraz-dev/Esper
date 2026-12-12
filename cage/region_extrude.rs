//! Extrude an oriented boundary selection as a conforming layer of hexahedra.
use crate::hexahedron::{cross, dot, sub, validate_pose_cell};
use crate::{validate_cell, BoundaryFace, CageQuad, CellError, EdgeCrease, HexCage, HEX_FACES};
use std::collections::{BTreeMap, BTreeSet};
use std::fmt;

type Point = [f64; 3];
type Edge = [u32; 2];
type Side = (usize, usize);
fn edge(a: u32, b: u32) -> Edge {
    [a.min(b), a.max(b)]
}
fn length(p: Point) -> f64 {
    dot(p, p).sqrt()
}
fn unit(p: Point) -> Result<Point, RegionExtrusionError> {
    let len = length(p);
    if !len.is_finite() || len == 0. {
        return Err(RegionExtrusionError::Normal);
    }
    Ok(p.map(|x| x / len))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RegionExtrusionError {
    Cell(CellError),
    Select,
    Duplicate,
    Topology,
    Limit,
    Normal,
    Crease,
    Distance,
}
impl fmt::Display for RegionExtrusionError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Cell(e) => e.fmt(f),
            Self::Select => f.write_str("Select one or more outer cage faces to extrude."),
            Self::Duplicate => f.write_str("The selection contains the same face twice."),
            Self::Topology => f.write_str("The selected faces do not form a manifold region."),
            Self::Limit => f.write_str("This extrusion exceeds the 64-cell or 512-vertex limit."),
            Self::Normal => f.write_str("The selected faces need compatible outward normals."),
            Self::Crease => f.write_str("Invalid or duplicate crease edge or weight."),
            Self::Distance => f.write_str("This distance would fold or flatten the new layer."),
        }
    }
}
impl std::error::Error for RegionExtrusionError {}

/// One independently movable corner on the new layer. Separate fans can
/// share a source vertex. A miter direction can be longer than one so the
/// displacement projected onto each face normal gives its thickness.
#[derive(Clone, Copy, Debug)]
pub struct ExtrusionCorner {
    pub source: u32,
    pub cap: u32,
    pub origin: [f64; 3],
    pub direction: [f64; 3],
}

/// Immutable plan based on the source cage's topology and positions. New
/// controls follow the order in `corners()`; cells and caps follow selection
/// order. Append the returned controls, cells and creases together after a
/// successful preview. Original cell and vertex IDs stay stable.
pub struct RegionExtrusion {
    corners: Vec<ExtrusionCorner>,
    added_cells: Vec<[u32; 8]>,
    caps: Vec<BoundaryFace>,
    added_creases: Vec<EdgeCrease>,
    // Each slot addresses a source (2*i) or tip (2*i+1) within its own fan.
    frame: Vec<[usize; 8]>,
    preferred_distance: f64,
}
fn offset_layer(
    count: usize,
    ray: impl Fn(usize) -> (Point, Point),
    cells: &[[usize; 8]],
    distance: f64,
) -> Result<Vec<Point>, RegionExtrusionError> {
    if !distance.is_finite() || distance <= 0. {
        return Err(RegionExtrusionError::Distance);
    }
    let mut ends = Vec::with_capacity(count * 2);
    for i in 0..count {
        let (root, direction) = ray(i);
        ends.extend([
            root,
            std::array::from_fn(|a| root[a] + distance * direction[a]),
        ]);
    }
    for cell in cells {
        validate_cell(&cell.map(|slot| ends[slot])).map_err(RegionExtrusionError::Cell)?;
    }
    Ok(ends.into_iter().skip(1).step_by(2).collect())
}
impl HexCage {
    /// Plan an extrusion of (cell, local side) pairs. If supplied, chart
    /// normals are outward and in selection order. Use `None` for the
    /// geometric normals of the control quads.
    pub fn plan_extrusion(
        &self,
        positions: &[Point],
        selection: &[Side],
        chart_normals: Option<&[Point]>,
        creases: &[EdgeCrease],
    ) -> Result<RegionExtrusion, RegionExtrusionError> {
        self.plan_extrusion_for_pose(positions, selection, chart_normals, creases, false)
    }
    pub(crate) fn plan_extrusion_for_pose(
        &self,
        positions: &[Point],
        selection: &[Side],
        chart_normals: Option<&[Point]>,
        creases: &[EdgeCrease],
        freeform: bool,
    ) -> Result<RegionExtrusion, RegionExtrusionError> {
        if positions.len() != self.subdivision().control_vertex_count() {
            return Err(RegionExtrusionError::Cell(CellError::Index));
        }
        RegionExtrusion::build(
            positions,
            self.cells(),
            self.faces(),
            selection,
            chart_normals,
            creases,
            freeform,
        )
    }
}

impl RegionExtrusion {
    /// Bind the same shared corners and cell slots for a curved extrusion.
    pub fn stroke_profile(&self) -> Result<crate::StrokeProfile, crate::StrokeError> {
        let points: Vec<_> = self.corners.iter().map(|p| p.origin).collect();
        crate::StrokeProfile::new(&points, &self.frame)
    }
    pub fn corners(&self) -> &[ExtrusionCorner] {
        &self.corners
    }
    pub fn added_cells(&self) -> &[[u32; 8]] {
        &self.added_cells
    }
    pub fn caps(&self) -> &[BoundaryFace] {
        &self.caps
    }
    /// Append these to the original crease list, which retains its weights.
    pub fn added_creases(&self) -> &[EdgeCrease] {
        &self.added_creases
    }

    /// Evaluate all cap positions from the captured source and validate every
    /// added hexahedron, including the interior trilinear Jacobian.
    pub fn positions_at(&self, distance: f64) -> Result<Vec<Point>, RegionExtrusionError> {
        offset_layer(
            self.corners.len(),
            |i| (self.corners[i].origin, self.corners[i].direction),
            &self.frame,
            distance,
        )
    }
    /// Suggest one distance for all islands. Concave regions can need a
    /// shorter first step. Explicit distances are available via `positions_at`.
    pub fn initial_preview(&self) -> Result<(f64, Vec<Point>), RegionExtrusionError> {
        for fraction in [1., 0.5, 0.25, 0.125] {
            let distance = self.preferred_distance * fraction;
            if let Ok(caps) = self.positions_at(distance) {
                return Ok((distance, caps));
            }
        }
        Err(RegionExtrusionError::Distance)
    }

    fn build(
        positions: &[Point],
        cells: &[[u32; 8]],
        boundary: &[BoundaryFace],
        selection: &[Side],
        chart_normals: Option<&[Point]>,
        creases: &[EdgeCrease],
        freeform: bool,
    ) -> Result<Self, RegionExtrusionError> {
        use RegionExtrusionError as E;
        if selection.is_empty() {
            return Err(E::Select);
        }
        if selection.len() > 64 - cells.len() {
            return Err(E::Limit);
        }
        if chart_normals.is_some_and(|n| n.len() != selection.len()) {
            return Err(E::Normal);
        }
        for (ci, cell) in cells.iter().enumerate() {
            let unchanged = freeform && !selection.iter().any(|&(owner, _)| owner == ci);
            validate_pose_cell(&cell.map(|id| positions[id as usize]), unchanged)
                .map_err(E::Cell)?;
        }
        let outer: BTreeMap<_, _> = boundary
            .iter()
            .map(|face| {
                (
                    (face.quad.cell as usize, usize::from(face.side)),
                    face.quad.vertices,
                )
            })
            .collect();
        let mut seen = BTreeSet::new();
        let mut faces = Vec::with_capacity(selection.len());
        let mut normals = Vec::with_capacity(selection.len());
        let mut spans = Vec::with_capacity(selection.len());
        // Preserve first-edge encounter order when traversing islands, so the
        // host can persist stable control IDs even on rotated adjacent cells.
        let mut edge_indices = BTreeMap::new();
        let mut edges: Vec<(Edge, Vec<usize>)> = Vec::new();
        for (i, address) in selection.iter().enumerate() {
            let &ids = outer.get(address).ok_or(E::Select)?;
            if !seen.insert(address) {
                return Err(E::Duplicate);
            }
            let p = ids.map(|id| positions[id as usize]);
            let raw = unit(cross(sub(p[2], p[0]), sub(p[3], p[1])))?;
            let n = match chart_normals {
                Some(values) => unit(values[i])?,
                None => raw,
            };
            if dot(raw, n) <= 0. {
                return Err(E::Normal);
            }
            normals.push(n);
            spans.push([length(sub(p[1], p[0])), length(sub(p[2], p[1]))]);
            for j in 0..4 {
                let k = edge(ids[j], ids[(j + 1) % 4]);
                let index = *edge_indices.entry(k).or_insert_with(|| {
                    edges.push((k, Vec::with_capacity(2)));
                    edges.len() - 1
                });
                edges[index].1.push(i);
            }
            faces.push(ids);
        }
        let mut neighbors = vec![Vec::new(); faces.len()];
        for &(k, ref owners) in &edges {
            match owners[..] {
                [a, b] => {
                    neighbors[a].push((b, k));
                    neighbors[b].push((a, k));
                }
                [_] => (),
                _ => return Err(E::Topology),
            }
        }
        let mut corners = Vec::new();
        let mut cap_ids = vec![[u32::MAX; 4]; faces.len()];
        let mut visited = vec![false; faces.len()];
        let mut preferred_distance = f64::INFINITY;
        for start in 0..faces.len() {
            if visited[start] {
                continue;
            }
            let mut island = vec![start];
            visited[start] = true;
            let mut cursor = 0;
            while let Some(&i) = island.get(cursor) {
                cursor += 1;
                for &(j, _) in &neighbors[i] {
                    if !visited[j] {
                        visited[j] = true;
                        island.push(j);
                    }
                }
            }
            let mut sizes: Vec<_> = island
                .iter()
                .map(|&i| {
                    let [a, b] = spans[i];
                    if island.len() == 1 {
                        a
                    } else {
                        a.min(b)
                    }
                })
                .collect();
            sizes.sort_unstable_by(f64::total_cmp);
            preferred_distance = preferred_distance.min(0.85 * sizes[sizes.len() / 2]);

            for i in island {
                for (j, &source) in faces[i].iter().enumerate() {
                    if cap_ids[i][j] != u32::MAX {
                        continue;
                    }
                    let id = positions.len() + corners.len();
                    if id >= 512 {
                        return Err(E::Limit);
                    }
                    let cap = id as u32;
                    let mut fan = vec![i];
                    cap_ids[i][j] = cap;
                    let mut cursor = 0;
                    while let Some(&member) = fan.get(cursor) {
                        cursor += 1;
                        for &(next, shared) in &neighbors[member] {
                            if !shared.contains(&source) {
                                continue;
                            }
                            let slot = faces[next]
                                .iter()
                                .position(|&v| v == source)
                                .ok_or(E::Topology)?;
                            if cap_ids[next][slot] == u32::MAX {
                                cap_ids[next][slot] = cap;
                                fan.push(next);
                            }
                        }
                    }
                    let avg: Point = std::array::from_fn(|a| {
                        fan.iter().map(|&f| normals[f][a] / fan.len() as f64).sum()
                    });
                    let dir = unit(avg)?;
                    if fan.iter().any(|&f| dot(dir, normals[f]) <= 0.01) {
                        return Err(E::Normal);
                    }
                    let magnitude = length(avg).max(0.5);
                    corners.push(ExtrusionCorner {
                        source,
                        cap,
                        origin: positions[source as usize],
                        direction: dir.map(|v| v / magnitude),
                    });
                }
            }
        }
        let mut added_cells = Vec::with_capacity(faces.len());
        let mut caps = Vec::with_capacity(faces.len());
        let mut frame = Vec::with_capacity(faces.len());
        for (i, &(_, side)) in selection.iter().enumerate() {
            let mask = 1 << (side / 2);
            let mut cell = [0; 8];
            let mut slots = [0; 8];
            for (j, cap_slot) in HEX_FACES[side].into_iter().enumerate() {
                let cap = cap_ids[i][j];
                let root_slot = cap_slot ^ mask;
                cell[root_slot] = faces[i][j];
                cell[cap_slot] = cap;
                slots[root_slot] = 2 * (cap as usize - positions.len());
                slots[cap_slot] = slots[root_slot] + 1;
            }
            added_cells.push(cell);
            frame.push(slots);
            caps.push(BoundaryFace {
                quad: CageQuad {
                    cell: (cells.len() + i) as u32,
                    vertices: cap_ids[i],
                },
                side: side as u8,
            });
        }
        let mut added_creases = Vec::new();
        let mut seen = BTreeSet::new();
        for crease in creases {
            let [a, b] = crease.vertices;
            let k = edge(a, b);
            if a == b
                || k[1] as usize >= positions.len()
                || !(0.0..=1.).contains(&crease.weight)
                || !seen.insert(k)
            {
                return Err(E::Crease);
            }
            if crease.weight == 0. {
                continue;
            }
            if let Some(&index) = edge_indices.get(&k) {
                let f = edges[index].1[0];
                let j = (0..4)
                    .find(|&j| edge(faces[f][j], faces[f][(j + 1) % 4]) == k)
                    .ok_or(E::Topology)?;
                added_creases.push(EdgeCrease {
                    vertices: edge(cap_ids[f][j], cap_ids[f][(j + 1) % 4]),
                    weight: crease.weight,
                });
            }
        }
        Ok(Self {
            corners,
            added_cells,
            caps,
            added_creases,
            frame,
            preferred_distance,
        })
    }
}

// The browser owns the editable document. Exchange only the source data and
// the new layer, so undo snapshots never need a lasting WebAssembly handle.
#[cfg(target_arch = "wasm32")]
mod wasm {
    use super::*;
    use std::cell::RefCell;

    thread_local! { static BUFFER: RefCell<Vec<f64>> = const {RefCell::new(Vec::new())}; }
    #[no_mangle]
    pub extern "C" fn region_extrude_input(length: usize) -> *mut f64 {
        BUFFER.with_borrow_mut(|data| {
            data.resize(length, 0.);
            data.as_mut_ptr()
        })
    }
    #[no_mangle]
    pub extern "C" fn region_extrude_result() -> *const f64 {
        BUFFER.with_borrow(|data| data.as_ptr())
    }
    #[no_mangle]
    pub extern "C" fn region_extrude_at(n: usize, cells: usize, distance: f64) -> bool {
        BUFFER.with_borrow_mut(|data| {
            if !(1..=512).contains(&n)
                || !(1..=64).contains(&cells)
                || data.len() != n * 6 + cells * 8
            {
                return false;
            }
            let (rays, slots) = data.split_at_mut(n * 6);
            let mut frame = Vec::with_capacity(cells);
            for row in slots.as_chunks::<8>().0 {
                let mut cell = [0; 8];
                for (s, v) in cell.iter_mut().zip(row) {
                    let Ok(i) = index(*v, n * 2) else {
                        return false;
                    };
                    *s = i;
                }
                frame.push(cell);
            }
            let rays = rays.as_chunks_mut::<6>().0;
            let Ok(caps) = offset_layer(
                n,
                |i| {
                    let [x, y, z, dx, dy, dz] = rays[i];
                    ([x, y, z], [dx, dy, dz])
                },
                &frame,
                distance,
            ) else {
                return false;
            };
            for (ray, cap) in rays.iter_mut().zip(caps) {
                ray[..3].copy_from_slice(&cap);
            }
            true
        })
    }

    fn index(value: f64, upper: usize) -> Result<usize, RegionExtrusionError> {
        if value.fract() != 0. || value < 0. || value >= upper as f64 {
            return Err(RegionExtrusionError::Cell(CellError::Index));
        }
        Ok(value as usize)
    }

    fn decode(
        data: &[f64],
        n: usize,
        c: usize,
        s: usize,
        with_normals: bool,
        freeform: bool,
    ) -> Result<RegionExtrusion, RegionExtrusionError> {
        use RegionExtrusionError as E;
        if !(8..=512).contains(&n) || !(1..=64).contains(&c) || s > 64 - c {
            return Err(E::Limit);
        }
        let minimum = n * 3 + c * 8 + 2 * s + if with_normals { 3 * s } else { 0 };
        if data.len() < minimum || !(data.len() - minimum).is_multiple_of(3) {
            return Err(E::Topology);
        }
        let (points, rest) = data.split_at(3 * n);
        let points = points.as_chunks::<3>().0;
        let (indices, rest) = rest.split_at(8 * c);
        let mut cells = Vec::with_capacity(c);
        for row in indices.as_chunks::<8>().0 {
            let mut cell = [0; 8];
            for (target, &id) in cell.iter_mut().zip(row) {
                *target = index(id, n)? as u32;
            }
            cells.push(cell);
        }
        let boundary = crate::native_cage::boundary_faces(n, &cells).map_err(|_| E::Topology)?;
        let (sides, rest) = rest.split_at(2 * s);
        let selected = sides
            .as_chunks::<2>()
            .0
            .iter()
            .map(|&[ci, fi]| Ok((index(ci, c)?, index(fi, 6)?)))
            .collect::<Result<Vec<_>, E>>()?;
        let (normals, weights) = rest.split_at(if with_normals { 3 * s } else { 0 });
        let creases = weights
            .as_chunks::<3>()
            .0
            .iter()
            .map(|&[a, b, weight]| {
                Ok(EdgeCrease {
                    vertices: [index(a, n)? as u32, index(b, n)? as u32],
                    weight,
                })
            })
            .collect::<Result<Vec<_>, E>>()?;
        RegionExtrusion::build(
            points,
            &cells,
            &boundary,
            &selected,
            with_normals.then_some(normals.as_chunks::<3>().0),
            &creases,
            freeform,
        )
    }

    #[no_mangle]
    pub extern "C" fn plan_region_extrude(
        n: usize,
        c: usize,
        s: usize,
        with_normals: bool,
        freeform: bool,
    ) -> u32 {
        use RegionExtrusionError as E;
        BUFFER.with_borrow_mut(|data| {
            let plan = match decode(data, n, c, s, with_normals, freeform) {
                Ok(plan) => plan,
                Err(e) => {
                    return match e {
                        E::Cell(e) => e as u32,
                        E::Select => 9,
                        E::Duplicate => 10,
                        E::Topology => 11,
                        E::Limit => 12,
                        E::Normal => 13,
                        E::Crease => 14,
                        E::Distance => 15,
                    }
                }
            };
            data.clear();
            data.extend([
                plan.corners.len() as f64,
                plan.added_creases.len() as f64,
                plan.preferred_distance,
            ]);
            for corner in plan.corners {
                data.push(f64::from(corner.source));
                data.extend(corner.direction);
            }
            for (cell, frame) in plan.added_cells.into_iter().zip(plan.frame) {
                data.extend(cell.map(f64::from));
                data.extend(frame.map(|slot| slot as f64));
            }
            for crease in plan.added_creases {
                data.extend(crease.vertices.map(f64::from));
                data.push(crease.weight);
            }
            0
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // Two adjacent parents use different local axes and opposite local Y
    // directions. Their selected world-space top sides are 5 and 3.
    #[test]
    fn rotated_layer_retains_selection_and_accepts_repeated_distance_previews() {
        let lattice = |x, y, z| (x + 3 * y + 6 * z) as u32;
        let points: Vec<_> = (0..12)
            .map(|i| [(i % 3) as f64, (i / 3 % 2) as f64, (i / 6) as f64])
            .collect();
        let left = std::array::from_fn(|i| lattice(i & 1, i >> 1 & 1, i >> 2));
        let right = std::array::from_fn(|i| lattice(1 + (i & 1), 1 - (i >> 2), i >> 1 & 1));
        let cage = HexCage::new(12, &[left, right]).unwrap();
        let crease = EdgeCrease {
            vertices: [7, 10],
            weight: 0.625,
        };
        let plan = cage
            .plan_extrusion(&points, &[(1, 3), (0, 5)], None, &[crease])
            .unwrap();
        assert_eq!(plan.caps()[0].side, 3);
        assert_eq!(plan.caps()[0].quad.cell, 2);
        assert_eq!(plan.caps()[1].side, 5);
        assert_eq!(plan.corners().len(), 6);
        let mut common: Vec<_> = plan.caps()[0]
            .quad
            .vertices
            .into_iter()
            .filter(|id| plan.caps()[1].quad.vertices.contains(id))
            .collect();
        common.sort_unstable();
        assert_eq!(plan.added_creases()[0].vertices.as_slice(), common);
        assert_eq!(plan.added_creases()[0].weight, crease.weight);
        let (d, first) = plan.initial_preview().unwrap();
        assert_eq!(d, 0.85);
        for bad in [-0.2, 0., 0.0001, f64::NAN, f64::INFINITY] {
            assert!(plan.positions_at(bad).is_err());
        }
        assert_eq!(plan.positions_at(d).unwrap(), first);
        for (p, c) in plan.positions_at(1.375).unwrap().iter().zip(plan.corners()) {
            assert_eq!(*p, [c.origin[0], c.origin[1], 2.375]);
        }
        let mut after = cage.cells().to_vec();
        after.extend_from_slice(plan.added_cells());
        let after = HexCage::new(18, &after).unwrap();
        assert_eq!(after.faces().len(), cage.faces().len() + 6);
        assert!(plan.caps().iter().all(|cap| after.faces().contains(cap)));
        assert_eq!(cage.cells(), &[left, right]);
        assert!(matches!(
            cage.plan_extrusion(&points, &[(0, 1)], None, &[]),
            Err(RegionExtrusionError::Select)
        ));
        assert!(matches!(
            cage.plan_extrusion(&points, &[(0, 5), (0, 5)], None, &[]),
            Err(RegionExtrusionError::Duplicate)
        ));
    }

    #[test]
    fn evaluated_normals_guide_a_disconnected_selection_and_invalid_input_is_atomic() {
        let cube = std::array::from_fn(|i| i as u32);
        let points: Vec<_> = (0..8)
            .map(|i| [1, 2, 4].map(|bit| f64::from(i & bit != 0)))
            .collect();
        let cage = HexCage::new(8, &[cube]).unwrap();
        let selection = [(0, 0), (0, 1)];
        let normals = [[-1., 0., 0.], [0.8, 0.6, 0.]];
        let plan = cage
            .plan_extrusion(&points, &selection, Some(&normals), &[])
            .unwrap();
        let p = plan.positions_at(0.5).unwrap();
        for (i, corner) in plan.corners().iter().enumerate() {
            let n = normals[usize::from(corner.source & 1 != 0)];
            assert_eq!(corner.direction, n);
            assert_eq!(p[i], std::array::from_fn(|a| corner.origin[a] + 0.5 * n[a]));
        }
        for n in [
            vec![],
            vec![[0.; 3]; 2],
            vec![[f64::NAN; 3]; 2],
            vec![[1., 0., 0.]; 2],
        ] {
            assert!(matches!(
                cage.plan_extrusion(&points, &selection, Some(&n), &[]),
                Err(RegionExtrusionError::Normal)
            ));
        }
        assert!(cage
            .plan_extrusion(&points[..7], &selection, None, &[])
            .is_err());
        let invalid = EdgeCrease {
            vertices: [0, 8],
            weight: 0.5,
        };
        assert!(matches!(
            cage.plan_extrusion(&points, &selection, None, &[invalid]),
            Err(RegionExtrusionError::Crease)
        ));
    }
}
