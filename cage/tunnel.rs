//! Open a continuous bore through the opposite faces of a hexahedral column.
use crate::{
    hexahedron::{cross, dot, sub},
    native_cage::boundary_faces,
    validate_cell, BoundaryFace, CageQuad, HexCage, SubdivisionPlan, HEX_FACES,
};
use std::{
    collections::{BTreeMap, BTreeSet},
    fmt,
};

type Point = [f64; 3];
type Cell = [u32; 8];
type Side = (usize, u8);
type Quad = [u32; 4];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u32)]
pub enum TunnelError {
    Selection = 1,
    Column,
    Limit,
    Opening,
    Geometry,
    Topology,
    AmbiguousInterface,
}
impl fmt::Display for TunnelError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::Selection => "Select two distinct exterior faces.",
            Self::Column => "These faces are not opposite ends of a straight cell column.",
            Self::Limit => "The tunnel exceeds the 64-cell or 512-vertex cage limit.",
            Self::Opening => "Use a tunnel opening strictly between zero and one.",
            Self::Geometry => "The tunnel would fold or flatten a cage cell.",
            Self::Topology => "The tunnel requires a closed, consistently oriented cage.",
            Self::AmbiguousInterface => {
                "Multiple faces meet along this tunnel path. Choose an unambiguous column."
            }
        })
    }
}
impl std::error::Error for TunnelError {}

/// The entire replacement cage and parent-chart coordinates for reattaching
/// authored detail. The inward-facing bore walls are the new selection.
pub struct Tunnel {
    pub positions: Vec<Point>,
    pub cells: Vec<Cell>,
    pub parents: Vec<usize>,
    pub parent_coordinates: Vec<[Point; 8]>,
    pub walls: Vec<BoundaryFace>,
}
impl HexCage {
    pub fn plan_tunnel(
        &self,
        positions: &[Point],
        endpoints: [Side; 2],
        opening: f64,
    ) -> Result<Tunnel, TunnelError> {
        if positions.len() != self.subdivision().control_vertex_count() {
            return Err(TunnelError::Topology);
        }
        plan(positions, self.cells(), endpoints, opening)
    }
}

fn face(cell: Cell, side: u8) -> Quad {
    HEX_FACES[side as usize].map(|s| cell[s])
}
fn key(mut ids: Quad) -> Quad {
    ids.sort_unstable();
    ids
}
fn unit_corner(slot: usize) -> Point {
    [1, 2, 4].map(|mask| f64::from(slot & mask != 0))
}
fn center(points: [Point; 4]) -> Point {
    let origin = points[0];
    std::array::from_fn(|a| {
        origin[a]
            + points
                .iter()
                .map(|p| (p[a] - origin[a]) * 0.25)
                .sum::<f64>()
    })
}

// The segment joining cap centers must pass through every intermediate
// section in order. A folded-back column leaves the open gap available for
// an ordinary outward bridge even though its two tips are topologically ends.
fn crossing(origin: Point, direction: Point, quad: [Point; 4]) -> Option<f64> {
    for [a, b, c] in [[quad[0], quad[1], quad[2]], [quad[0], quad[2], quad[3]]] {
        let (u, v) = (sub(b, a), sub(c, a));
        let p = cross(direction, v);
        let det = dot(u, p);
        if det == 0. {
            continue;
        }
        let s = sub(origin, a);
        let q = cross(s, u);
        let (x, y) = (dot(s, p) / det, dot(direction, q) / det);
        if x >= -1e-10 && y >= -1e-10 && x + y <= 1. + 1e-10 {
            return Some(dot(v, q) / det);
        }
    }
    None
}

pub(crate) struct Column {
    pub entries: Vec<Side>,
    pub sections: Vec<Quad>,
}
impl Column {
    pub(crate) fn from_face(
        positions: &[Point],
        cells: &[Cell],
        start: Side,
    ) -> Result<Self, TunnelError> {
        let mut owners: BTreeMap<Quad, Vec<Side>> = BTreeMap::new();
        for (i, &c) in cells.iter().enumerate() {
            for s in 0..6 {
                owners.entry(key(face(c, s))).or_default().push((i, s));
            }
        }
        let mut entries = Vec::new();
        let (mut ci, mut entry) = start;
        let mut sections = vec![face(cells[ci], entry)];
        let mut seen = BTreeSet::new();
        loop {
            if !seen.insert(ci) {
                return Err(TunnelError::Column);
            }
            entries.push((ci, entry));
            let exit = entry ^ 1;
            let section = face(cells[ci], exit);
            sections.push(section);
            let next = owners[&key(section)]
                .iter()
                .find(|&&(i, _)| i != ci)
                .copied();
            match next {
                Some(next) => (ci, entry) = next,
                None => break,
            }
        }
        let coords = |q: Quad| q.map(|i| positions[i as usize]);
        let origin = center(coords(sections[0]));
        let d = sub(center(coords(*sections.last().unwrap())), origin);
        let mut previous = 0.;
        for &q in &sections[1..sections.len() - 1] {
            let t = crossing(origin, d, coords(q)).ok_or(TunnelError::Column)?;
            if !(previous < t && t < 1.) {
                return Err(TunnelError::Column);
            }
            previous = t;
        }
        Ok(Self { entries, sections })
    }
}

// Both sides must agree that the other is their only geometrical peer.
#[cfg(any(feature = "project", target_arch = "wasm32"))]
fn flush_peer(
    positions: &[Point],
    cells: &[Cell],
    boundary: &[BoundaryFace],
    exit: Side,
) -> Result<Option<Side>, TunnelError> {
    let unique = |side: Side| {
        let q = face(cells[side.0], side.1);
        let mut candidates = boundary.iter().filter(|f| {
            f.quad.cell as usize != side.0
                && crate::bridge::flush_corners(positions, q, f.quad.vertices).is_some()
        });
        let first = candidates.next().map(|f| (f.quad.cell as usize, f.side));
        if candidates.next().is_some() {
            return Err(TunnelError::AmbiguousInterface);
        }
        Ok(first)
    };
    let peer = unique(exit)?;
    if let Some(other) = peer {
        if unique(other)? != Some(exit) {
            return Err(TunnelError::AmbiguousInterface);
        }
    }
    Ok(peer)
}

/// An inward cut supplies only its entrance. Follow the original cell IDs
/// past each flush interface until the path actually leaves the solid.
/// The caller validates the resulting straight column on the stitched cage.
#[cfg(feature = "project")]
pub(crate) fn flush_extension(
    positions: &[Point],
    cells: &[Cell],
    boundary: &[BoundaryFace],
    end: Quad,
) -> Result<Vec<[Side; 2]>, TunnelError> {
    let end_key = key(end);
    let Some(end) = boundary.iter().find(|f| key(f.quad.vertices) == end_key) else {
        return Ok(Vec::new());
    };
    let mut exit = (end.quad.cell as usize, end.side);
    let mut pairs = Vec::new();
    while let Some(peer) = flush_peer(positions, cells, boundary, exit)? {
        if pairs
            .iter()
            .any(|pair: &[Side; 2]| pair.contains(&exit) || pair.contains(&peer))
        {
            return Err(TunnelError::Column);
        }
        pairs.push([exit, peer]);
        let column = Column::from_face(positions, cells, peer)?;
        let &(owner, entry) = column.entries.last().unwrap();
        exit = (owner, entry ^ 1);
    }
    Ok(pairs)
}

/// Trace only the column between the selected mouths. An old weld may have
/// left coincident quads with independent IDs. Every such interface must
/// match uniquely in both directions and intersect the straight centerline.
#[cfg(any(feature = "project", target_arch = "wasm32"))]
pub(crate) fn flush_route(
    positions: &[Point],
    cells: &[Cell],
    boundary: &[BoundaryFace],
    mut ends: [Side; 2],
) -> Result<Option<Vec<[Side; 2]>>, TunnelError> {
    let address = |f: &BoundaryFace| (f.quad.cell as usize, f.side);
    if ends[0] == ends[1]
        || !ends
            .iter()
            .all(|s| boundary.iter().any(|f| address(f) == *s))
    {
        return Err(TunnelError::Selection);
    }
    ends.sort_unstable();
    let points = |q: Quad| q.map(|id| positions[id as usize]);
    let at = |s: Side| face(cells[s.0], s.1);
    let origin = center(points(at(ends[0])));
    let direction = sub(center(points(at(ends[1]))), origin);
    // Facing quads across open air travel in the other direction. Ordinary
    // spans can skip the owner map and the repair scan entirely.
    let first_exit = points(at((ends[0].0, ends[0].1 ^ 1)));
    if !crossing(origin, direction, first_exit).is_some_and(|t| 0. < t && t < 1.) {
        return Ok(None);
    }
    let mut owners = BTreeMap::<_, Vec<Side>>::new();
    for (ci, &cell) in cells.iter().enumerate() {
        for fi in 0..6 {
            owners
                .entry(key(face(cell, fi)))
                .or_default()
                .push((ci, fi));
        }
    }
    let mut next = ends[0];
    let mut seen = BTreeSet::new();
    let mut pairs = Vec::new();
    let mut last_t = 0.;
    while seen.insert(next.0) {
        let exit = (next.0, next.1 ^ 1);
        if exit == ends[1] {
            return Ok((!pairs.is_empty()).then_some(pairs));
        }
        let q = at(exit);
        let Some(t) = crossing(origin, direction, points(q)) else {
            return Ok(None);
        };
        if !(last_t < t && t < 1.) {
            return Ok(None);
        }
        last_t = t;
        if let Some(&neighbor) = owners[&key(q)].iter().find(|&&s| s != exit) {
            next = neighbor;
        } else if let Some(neighbor) = flush_peer(positions, cells, boundary, exit)? {
            pairs.push([exit, neighbor]);
            next = neighbor;
        } else {
            return Ok(None);
        }
    }
    Ok(None)
}

pub(crate) fn plan(
    positions: &[Point],
    cells: &[Cell],
    endpoints: [Side; 2],
    opening: f64,
) -> Result<Tunnel, TunnelError> {
    plan_for_pose(positions, cells, endpoints, opening, false)
}
pub(crate) fn plan_for_pose(
    positions: &[Point],
    cells: &[Cell],
    mut endpoints: [Side; 2],
    opening: f64,
    freeform: bool,
) -> Result<Tunnel, TunnelError> {
    let before = boundary_faces(positions.len(), cells).map_err(|_| TunnelError::Topology)?;
    if endpoints[0] == endpoints[1]
        || endpoints
            .iter()
            .any(|e| !before.iter().any(|f| (f.quad.cell as usize, f.side) == *e))
    {
        return Err(TunnelError::Selection);
    }
    endpoints.sort_unstable();
    let column = Column::from_face(positions, cells, endpoints[0])?;
    let &(last, entry) = column.entries.last().unwrap();
    if (last, entry ^ 1) != endpoints[1] {
        return Err(TunnelError::Column);
    }
    if !(opening > 0. && opening < 1.) {
        return Err(TunnelError::Opening);
    }
    if cells.len() + 3 * column.entries.len() > 64
        || positions.len() + 4 * column.sections.len() > 512
    {
        return Err(TunnelError::Limit);
    }
    if positions.iter().flatten().any(|v| !v.is_finite())
        || cells.iter().enumerate().any(|(ci, cell)| {
            let unchanged = freeform && !column.entries.iter().any(|&(owner, _)| owner == ci);
            crate::hexahedron::validate_pose_cell(&cell.map(|id| positions[id as usize]), unchanged)
                .is_err()
        })
    {
        return Err(TunnelError::Geometry);
    }
    SubdivisionPlan::validate_boundary(positions.len(), before.iter().map(|f| f.quad).collect())
        .map_err(|_| TunnelError::Topology)?;
    let low = (1. - opening) * 0.5;
    let high = 1. - low;
    let mut result = Tunnel {
        positions: positions.to_vec(),
        cells: cells.to_vec(),
        parents: (0..cells.len()).collect(),
        parent_coordinates: vec![std::array::from_fn(unit_corner); cells.len()],
        walls: Vec::new(),
    };
    // One inset ring per section. Its corners are bilinear samples of the
    // same original quad, including where local axes rotate between owners.
    let mut rings = Vec::new();
    for q in column.sections {
        let p = q.map(|id| positions[id as usize]);
        let mut ids = BTreeMap::new();
        for j in 0..4 {
            ids.insert(q[j], result.positions.len() as u32);
            let weights = [high * high, high * low, low * low, low * high];
            result.positions.push(std::array::from_fn(|a| {
                p[j][a]
                    + (1..4)
                        .map(|k| (p[(j + k) % 4][a] - p[j][a]) * weights[k])
                        .sum::<f64>()
            }));
        }
        rings.push(ids);
    }
    for (step, (owner, entry)) in column.entries.into_iter().enumerate() {
        let old = cells[owner];
        let axis = (entry / 2) as usize;
        for (j, side) in (0..6u8).filter(|s| (s / 2) as usize != axis).enumerate() {
            let radial_bit = 1 << (side / 2);
            let mut cell = old;
            let mut coordinates = std::array::from_fn(unit_corner);
            for slot in 0..8 {
                if (slot & radial_bit != 0) == (side & 1 != 0) {
                    continue;
                }
                let anchor = slot ^ radial_bit;
                let at_exit = ((anchor >> axis) & 1) != usize::from(entry & 1);
                cell[slot] = rings[step + usize::from(at_exit)][&old[anchor]];
                coordinates[slot] = std::array::from_fn(|a| {
                    let upper = anchor & (1 << a) != 0;
                    if a == axis {
                        f64::from(upper)
                    } else if upper {
                        high
                    } else {
                        low
                    }
                });
            }
            validate_cell(&cell.map(|id| result.positions[id as usize]))
                .map_err(|_| TunnelError::Geometry)?;
            let index = if j == 0 {
                result.cells[owner] = cell;
                result.parent_coordinates[owner] = coordinates;
                owner
            } else {
                let i = result.cells.len();
                result.cells.push(cell);
                result.parents.push(owner);
                result.parent_coordinates.push(coordinates);
                i
            };
            let wall = side ^ 1;
            result.walls.push(BoundaryFace {
                quad: CageQuad {
                    cell: index as u32,
                    vertices: face(cell, wall),
                },
                side: wall,
            });
        }
    }
    let after =
        boundary_faces(result.positions.len(), &result.cells).map_err(|_| TunnelError::Topology)?;
    if !result.walls.iter().all(|w| after.contains(w)) {
        return Err(TunnelError::Topology);
    }
    SubdivisionPlan::validate_boundary(
        result.positions.len(),
        after.into_iter().map(|f| f.quad).collect(),
    )
    .map_err(|_| TunnelError::Topology)?;
    Ok(result)
}

#[cfg(target_arch = "wasm32")]
mod wasm {
    use super::*;
    use std::cell::RefCell;
    thread_local! { static BUFFER:RefCell<Vec<f64>>=const { RefCell::new(Vec::new()) }; }
    #[no_mangle]
    pub extern "C" fn tunnel_input(len: usize) -> *mut f64 {
        BUFFER.with_borrow_mut(|buf| {
            buf.resize(len, 0.);
            buf.as_mut_ptr()
        })
    }
    #[no_mangle]
    pub extern "C" fn tunnel_result() -> *const f64 {
        BUFFER.with_borrow(|buf| buf.as_ptr())
    }
    #[no_mangle]
    pub extern "C" fn plan_tunnel(
        n: usize,
        c: usize,
        a: usize,
        sa: usize,
        b: usize,
        sb: usize,
        opening: f64,
        freeform: bool,
    ) -> u32 {
        if !(8..=512).contains(&n) || !(1..=64).contains(&c) {
            return TunnelError::Topology as u32;
        }
        if sa >= 6 || sb >= 6 {
            return TunnelError::Selection as u32;
        }
        BUFFER.with_borrow_mut(|buf| {
            if buf.len() != 3 * n + 8 * c {
                return TunnelError::Topology as u32;
            }
            let (points, ids) = buf.split_at(3 * n);
            if ids
                .iter()
                .any(|&id| id.fract() != 0. || !(0. ..n as f64).contains(&id))
            {
                return TunnelError::Topology as u32;
            }
            let cells: Vec<_> = ids
                .as_chunks::<8>()
                .0
                .iter()
                .map(|c| c.map(|i| i as u32))
                .collect();
            let result = match plan_for_pose(
                points.as_chunks::<3>().0,
                &cells,
                [(a, sa as u8), (b, sb as u8)],
                opening,
                freeform,
            ) {
                Ok(result) => result,
                Err(TunnelError::Column) => {
                    let Ok(boundary) = boundary_faces(n, &cells) else {
                        return TunnelError::Topology as u32;
                    };
                    match flush_route(
                        points.as_chunks::<3>().0,
                        &cells,
                        &boundary,
                        [(a, sa as u8), (b, sb as u8)],
                    ) {
                        Ok(Some(_)) => return 8, // use the project evaluator to weld the crossed interfaces
                        Ok(None) => return TunnelError::Column as u32,
                        Err(error) => return error as u32,
                    }
                }
                Err(e) => return e as u32,
            };
            buf.clear();
            buf.extend([
                result.positions.len() as f64,
                result.cells.len() as f64,
                result.walls.len() as f64,
            ]);
            buf.extend_from_slice(result.positions.as_flattened());
            buf.extend(result.cells.iter().flatten().map(|&i| f64::from(i)));
            buf.extend(result.parents.iter().map(|&i| i as f64));
            buf.extend_from_slice(result.parent_coordinates.as_flattened().as_flattened());
            for w in result.walls {
                buf.extend([f64::from(w.quad.cell), f64::from(w.side)]);
            }
            0
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn grid(nx: usize, ny: usize) -> (Vec<Point>, Vec<Cell>) {
        let id = |x, y, z| (x + (nx + 1) * (y + (ny + 1) * z)) as u32;
        let mut p = Vec::new();
        for z in 0..2 {
            for y in 0..=ny {
                for x in 0..=nx {
                    p.push([x as f64, y as f64, z as f64]);
                }
            }
        }
        let mut c = Vec::new();
        for y in 0..ny {
            for x in 0..nx {
                c.push(std::array::from_fn(|j| {
                    id(x + (j & 1), y + ((j >> 1) & 1), j >> 2)
                }));
            }
        }
        (p, c)
    }

    #[test]
    fn a_single_box_reopens_as_a_watertight_surface_with_one_hole() {
        let (p, c) = grid(1, 1);
        let initial = HexCage::new(p.len(), &c).unwrap();
        for side in [0, 2, 4] {
            let result = initial
                .plan_tunnel(&p, [(0, side), (0, side + 1)], 0.5)
                .unwrap();
            assert_eq!(result.positions.len(), 16);
            assert_eq!(result.cells.len(), 4);
            assert_eq!(result.walls.len(), 4);
            let cage = HexCage::new(result.positions.len(), &result.cells).unwrap();
            assert_eq!(cage.faces().len(), 16);
            for wall in &result.walls {
                assert!(cage.faces().contains(wall));
            }
            for face in initial.faces().iter().filter(|f| f.side / 2 != side / 2) {
                assert!(cage
                    .faces()
                    .iter()
                    .any(|f| key(f.quad.vertices) == key(face.quad.vertices)));
            }
            let surface = cage.surface(&result.positions, &[], 0.24).unwrap();
            assert!(surface.distance_world([0.5; 3]) > surface.voxel_size());
            let mesh = surface.mesh();
            let mut edges = BTreeMap::new();
            for q in mesh
                .quads
                .iter()
                .map(|q| q.as_slice())
                .chain(mesh.triangles.iter().map(|q| q.as_slice()))
            {
                for i in 0..q.len() {
                    let (a, b) = (q[i], q[(i + 1) % q.len()]);
                    *edges.entry((a.min(b), a.max(b))).or_insert(0) += 1;
                }
            }
            assert!(edges.values().all(|&v| v == 2));
            assert_eq!(
                mesh.positions.len() + mesh.quads.len() + mesh.triangles.len(),
                edges.len()
            );
        }
    }

    #[test]
    fn rotated_three_cell_column_matches_parent_coordinates_and_preserves_neighbors() {
        let (p, mut c) = grid(3, 2);
        // The middle cell's X rail becomes its local Z rail.
        let old = c[1];
        c[1] = std::array::from_fn(|i| old[(i >> 2) | ((i & 1) << 1) | ((i & 2) << 1)]);
        let result = plan(&p, &c, [(2, 1), (0, 0)], 0.48).unwrap();
        assert_eq!(result.cells.len(), 15);
        assert_eq!(result.positions.len(), p.len() + 16);
        assert_eq!(result.walls.len(), 12);
        assert_eq!(&result.cells[3..6], &c[3..6]);
        let alternate = plan(&p, &c, [(0, 0), (2, 1)], 0.48).unwrap();
        assert_eq!(alternate.cells, result.cells);
        assert_eq!(alternate.positions, result.positions);
        for (j, cell) in result.cells.iter().enumerate() {
            for (s, &id) in cell.iter().enumerate() {
                let uvw = result.parent_coordinates[j][s];
                let actual = result.positions[id as usize];
                let q = c[result.parents[j]].map(|i| p[i as usize]);
                let reference: Point = std::array::from_fn(|a| {
                    q.iter()
                        .enumerate()
                        .map(|(k, v)| {
                            (0..3)
                                .map(|axis| {
                                    if k & (1 << axis) == 0 {
                                        1. - uvw[axis]
                                    } else {
                                        uvw[axis]
                                    }
                                })
                                .product::<f64>()
                                * v[a]
                        })
                        .sum()
                });
                assert!((0..3).all(|k| (reference[k] - actual[k]).abs() < 1e-12));
            }
        }
        let mesh = HexCage::new(result.positions.len(), &result.cells).unwrap();
        let surface = mesh.surface(&result.positions, &[], 0.24).unwrap();
        for x in [0.04, 0.5, 1., 1.5, 2., 2.5, 2.96] {
            assert!(surface.distance_world([x, 0.5, 0.5]) > 0.);
        }
        assert!(surface.distance_world([1.5, 1.5, 0.5]) < 0.);
    }

    #[test]
    fn rejects_mismatched_columns_limits_and_collapsed_openings() {
        let (p, c) = grid(2, 2);
        for ends in [[(0, 0), (3, 1)], [(0, 0), (0, 2)]] {
            assert_eq!(plan(&p, &c, ends, 0.5).err(), Some(TunnelError::Column));
        }
        assert_eq!(
            plan(&p, &c, [(0, 1), (1, 1)], 0.5).err(),
            Some(TunnelError::Selection)
        );
        assert_eq!(
            plan(&p, &c, [(0, 0), (1, 1)], 1.).err(),
            Some(TunnelError::Opening)
        );
        assert_eq!(
            plan(&p, &c, [(0, 0), (1, 1)], 0.9999999).err(),
            Some(TunnelError::Geometry)
        );
        let (p, c) = grid(17, 1);
        assert_eq!(
            plan(&p, &c, [(0, 0), (16, 1)], 0.5).err(),
            Some(TunnelError::Limit)
        );
        // The middle cross-sections have moved completely off the line
        // joining the mouths. This is a bent strand with a gap to span.
        let (mut p, c) = grid(4, 1);
        for v in &mut p {
            v[1] += [0., 1.5, 2.5, 1.5, 0.][v[0] as usize];
        }
        assert_eq!(
            plan(&p, &c, [(0, 0), (3, 1)], 0.5).err(),
            Some(TunnelError::Column)
        );
    }
}
