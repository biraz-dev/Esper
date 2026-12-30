//! Conforming region inset for a hexahedral lattice. Core faces inherit their
//! parent charts, including across bends. Only the perimeter gets a collar.
use crate::{hexahedron::validate_pose_cell, validate_cell, CellError, HexCage, HEX_FACES};
use std::cell::RefCell;
use std::collections::{BTreeMap, BTreeSet};
use std::fmt;

type Point = [f64; 3];
type Cell = [u32; 8];
type Side = (usize, usize);
fn unit_corner(i: usize) -> Point {
    [1, 2, 4].map(|bit| f64::from(i & bit != 0))
}
fn face_key(cell: Cell, side: usize) -> [u32; 4] {
    let mut ids = HEX_FACES[side].map(|i| cell[i]);
    ids.sort_unstable();
    ids
}

#[derive(Debug, PartialEq)]
pub enum RegionInsetError {
    Cell(CellError),
    Select,
    Duplicate,
    Closed,
    Shape,
    Limit,
}
impl fmt::Display for RegionInsetError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Cell(e) => e.fmt(f),
            Self::Select => f.write_str("Select one or more outer cage faces."),
            Self::Duplicate => f.write_str("The selection contains the same face twice."),
            Self::Closed => f.write_str("This region has no perimeter to inset."),
            Self::Shape => f.write_str(
                "This region cannot form a conforming inset. Select a smaller face region.",
            ),
            Self::Limit => {
                f.write_str("This inset exceeds the cage size limit (64 cells, 512 vertices).")
            }
        }
    }
}
impl std::error::Error for RegionInsetError {}
impl From<CellError> for RegionInsetError {
    fn from(e: CellError) -> Self {
        Self::Cell(e)
    }
}
impl RegionInsetError {
    fn code(&self) -> u32 {
        match self {
            Self::Cell(e) => *e as u32,
            Self::Select => 9,
            Self::Duplicate => 10,
            Self::Closed => 11,
            Self::Shape => 12,
            Self::Limit => 13,
        }
    }
}

/// Cells and chart addresses after an inset. Input owner indices remain stable,
/// so the selected (cell, side) pairs identify the new caps in input order.
/// A reentrant miter can have a tangential coordinate outside [0,1]; follow
/// the shared face into the adjacent chart when sampling inherited detail.
pub struct RegionInset {
    pub added_vertices: Vec<Point>,
    pub cells: Vec<Cell>,
    pub parent_cells: Vec<usize>,
    pub parent_coordinates: Vec<[Point; 8]>,
}

// A shared core corner must have the same trilinear address on every parent,
// even on a curved lattice. Comparing source weights also handles rotated
// cell charts and avoids accidentally welding coincident disconnected faces.
fn weights(cell: Cell, uvw: Point) -> Vec<(u32, f64)> {
    let mut row: Vec<_> = cell
        .into_iter()
        .enumerate()
        .filter_map(|(i, id)| {
            let w: f64 = unit_corner(i)
                .iter()
                .zip(uvw)
                .map(|(&b, t)| if b == 1. { t } else { 1. - t })
                .product();
            (w > 0.).then_some((id, w))
        })
        .collect();
    row.sort_unstable_by_key(|p| p.0);
    row
}
fn same_weights(a: &[(u32, f64)], b: &[(u32, f64)]) -> bool {
    a.len() == b.len()
        && a.iter()
            .zip(b)
            .all(|(x, y)| x.0 == y.0 && (x.1 - y.1).abs() < 1e-12)
}
// Extend the two meeting inset lines across the opposite edges of their
// common quad. Adjacent caps can slide tangentially along such an internal
// seam. Keeping these handles aligned keeps the wide miter's diagonal quad
// convex, without changing the perimeter offset or adding surface faces.
fn miter_slides(
    cells: &[Cell],
    fan: &[(usize, usize)],
    charts: &BTreeMap<usize, [Point; 8]>,
    counts: &BTreeMap<[u32; 4], usize>,
    slides: &mut BTreeMap<u32, BTreeSet<u32>>,
) {
    let mut trim = BTreeMap::<u32, usize>::new();
    for &(ci, s) in fan {
        for (a, b) in unit_corner(s).into_iter().enumerate() {
            if charts[&ci][s][a] != b {
                *trim.entry(cells[ci][s ^ (1 << a)]).or_default() += 1;
            }
        }
    }
    let turns: Vec<_> = trim
        .iter()
        .filter(|(_, n)| **n < fan.len())
        .map(|(&id, _)| id)
        .collect();
    let [first, second] = turns.as_slice() else {
        return;
    };
    for &(ci, s) in fan {
        let cell = cells[ci];
        let edge = [1, 2, 4].map(|bit| cell[s ^ bit]);
        if !trim.keys().all(|id| edge.contains(id)) {
            continue;
        }
        for (along, across) in [(first, second), (second, first)] {
            let a = edge.iter().position(|id| id == along).unwrap();
            let b = edge.iter().position(|id| id == across).unwrap();
            let end = s ^ (1 << a);
            let side = 2 * b + ((end >> b) & 1);
            if counts[&face_key(cell, side)] == 2 && charts[&ci][end][b] == unit_corner(end)[b] {
                slides
                    .entry(cell[end])
                    .or_default()
                    .insert(cell[end ^ (1 << b)]);
            }
        }
        return;
    }
}
// At a reentrant corner no one-parent trim can agree across the fan. The
// adjacent shell faces specify the lattice edges along which the shared
// corner moves. Find the incident hex containing all of those directions,
// then express the same point in every incident chart (possibly outside
// its unit cube). Matching shared faces transports axes through rotations.
fn miter_corner(
    cells: &[Cell],
    fan: &[(usize, usize)],
    charts: &mut BTreeMap<usize, [Point; 8]>,
    width: f64,
    slide: Option<u32>,
) -> Result<Vec<(u32, f64)>, RegionInsetError> {
    let rays: Vec<_> = fan
        .iter()
        .map(|&(ci, s)| [1, 2, 4].map(|k| cells[ci][s ^ k]))
        .collect();
    let mut inward: BTreeSet<_> = slide.into_iter().collect();
    for (&(ci, s), edges) in fan.iter().zip(&rays) {
        for (a, &edge) in edges.iter().enumerate() {
            if charts[&ci][s][a] != unit_corner(s)[a] {
                inward.insert(edge);
            }
        }
    }
    let center = rays
        .iter()
        .position(|edges| inward.iter().all(|id| edges.contains(id)))
        .ok_or(RegionInsetError::Shape)?;
    let mut directions: BTreeMap<_, i8> = rays[center]
        .iter()
        .map(|&id| (id, i8::from(inward.contains(&id))))
        .collect();
    let mut through = Vec::new();
    for (i, &(ci, s)) in fan.iter().enumerate() {
        for (j, &(cj, t)) in fan[..i].iter().enumerate() {
            let a = (0..3).find(|&k| !rays[j].contains(&rays[i][k]));
            let b = (0..3).find(|&k| !rays[i].contains(&rays[j][k]));
            if let (Some(a), Some(b)) = (a, b) {
                if face_key(cells[ci], 2 * a + ((s >> a) & 1))
                    == face_key(cells[cj], 2 * b + ((t >> b) & 1))
                {
                    through.push((rays[i][a], rays[j][b]));
                }
            }
        }
    }
    loop {
        let known = directions.len();
        for &(a, b) in &through {
            match (directions.get(&a).copied(), directions.get(&b).copied()) {
                (Some(u), Some(v)) if u != -v => return Err(RegionInsetError::Shape),
                (Some(u), None) => {
                    directions.insert(b, -u);
                }
                (None, Some(v)) => {
                    directions.insert(a, -v);
                }
                _ => {}
            }
        }
        if directions.len() == known {
            break;
        }
    }
    if !rays
        .iter()
        .flatten()
        .all(|edge| directions.contains_key(edge))
    {
        return Err(RegionInsetError::Shape);
    }
    for (&(ci, s), edges) in fan.iter().zip(&rays) {
        let uv = &mut charts.get_mut(&ci).unwrap()[s];
        for (a, &edge) in edges.iter().enumerate() {
            let t = directions[&edge] as f64 * width / 2.;
            let b = unit_corner(s)[a];
            uv[a] = b + (1. - 2. * b) * t;
        }
    }
    let (ci, s) = fan[center];
    Ok(weights(cells[ci], charts[&ci][s]))
}
impl RegionInset {
    /// Inset one or more surface patches by a fraction of their surrounding
    /// cell widths. Reentrant miters can cross an adjoining parent chart.
    /// Closed patches or incompatible lattice fans fail without an edit.
    pub fn new(
        points: &[Point],
        cells: &[Cell],
        selection: &[Side],
        width: f64,
    ) -> Result<Self, RegionInsetError> {
        Self::for_pose(points, cells, selection, width, false)
    }
    pub(crate) fn for_pose(
        points: &[Point],
        cells: &[Cell],
        selection: &[Side],
        width: f64,
        freeform: bool,
    ) -> Result<Self, RegionInsetError> {
        use RegionInsetError as E;
        if !(0. < width && width < 1.) {
            return Err(CellError::InsetWidth.into());
        }
        if cells.len() > 64 || points.len() > 512 {
            return Err(E::Limit);
        }
        let original = HexCage::new(points.len(), cells).map_err(|_| E::Shape)?;
        let outer: BTreeSet<_> = original
            .faces()
            .iter()
            .map(|f| (f.quad.cell as usize, f.side as usize))
            .collect();
        let selected: BTreeSet<_> = selection.iter().copied().collect();
        if selected.len() != selection.len() {
            return Err(E::Duplicate);
        }
        if selected.is_empty() || !selected.is_subset(&outer) {
            return Err(E::Select);
        }
        let mut edges = BTreeMap::<[u32; 2], Vec<Side>>::new();
        for &(ci, fi) in &selected {
            let q = HEX_FACES[fi].map(|s| cells[ci][s]);
            for j in 0..4 {
                let mut edge = [q[j], q[(j + 1) % 4]];
                edge.sort_unstable();
                edges.entry(edge).or_default().push((ci, fi));
            }
        }
        // Join selected faces by shared surface edges. Include the full fan of
        // volume cells behind an interior edge at a concave turn.
        let mut remaining = selected.clone();
        let mut groups: Vec<BTreeSet<usize>> = Vec::new();
        while let Some(start) = remaining.pop_first() {
            let mut todo = vec![start];
            let mut owners = BTreeSet::new();
            let mut perimeter = false;
            while let Some((ci, fi)) = todo.pop() {
                owners.insert(ci);
                let q = HEX_FACES[fi].map(|s| cells[ci][s]);
                for j in 0..4 {
                    let mut e = [q[j], q[(j + 1) % 4]];
                    e.sort_unstable();
                    let incident = &edges[&e];
                    if incident.len() == 1 {
                        perimeter = true;
                        continue;
                    }
                    for side in incident {
                        if remaining.remove(side) {
                            todo.push(*side);
                        }
                    }
                    for (k, cell) in cells.iter().enumerate() {
                        if cell.contains(&e[0]) && cell.contains(&e[1]) {
                            owners.insert(k);
                        }
                    }
                }
            }
            if !perimeter {
                return Err(E::Closed);
            }
            // Disjoint surface islands can occupy the same volume, for example
            // the two opposing faces of a box. Partition that volume only once.
            let mut i = 0;
            while i < groups.len() {
                if owners.is_disjoint(&groups[i]) {
                    i += 1;
                } else {
                    owners.append(&mut groups.swap_remove(i));
                }
            }
            groups.push(owners);
        }
        // A concave selection can replace extra cells around its inside edge.
        // Validate this complete fan, not just the selected surface owners.
        for (ci, cell) in cells.iter().enumerate() {
            let unchanged = freeform && !groups.iter().any(|owners| owners.contains(&ci));
            validate_pose_cell(&cell.map(|id| points[id as usize]), unchanged)?;
        }
        let grid = std::array::from_fn(unit_corner);
        let mut result = Self {
            added_vertices: vec![],
            cells: cells.to_vec(),
            parent_cells: (0..cells.len()).collect(),
            parent_coordinates: vec![grid; cells.len()],
        };
        for owners in groups {
            let mut count = BTreeMap::new();
            for &ci in &owners {
                for fi in 0..6 {
                    *count.entry(face_key(cells[ci], fi)).or_insert(0) += 1;
                }
            }
            let mut shells = BTreeMap::new();
            let mut charts = BTreeMap::new();
            let mut fans = BTreeMap::<u32, Vec<(usize, usize)>>::new();
            for &ci in &owners {
                let cell = cells[ci];
                let shell: [bool; 6] = std::array::from_fn(|fi| {
                    count[&face_key(cell, fi)] == 1 && !selected.contains(&(ci, fi))
                });
                let uv = grid.map(|p| {
                    std::array::from_fn(|a| {
                        if shell[2 * a + p[a] as usize] {
                            let t = if selection.len() == 1 && a == selection[0].1 / 2 {
                                0.5
                            } else {
                                width / 2.
                            };
                            p[a] + (1. - 2. * p[a]) * t
                        } else {
                            p[a]
                        }
                    })
                });
                for (s, &id) in cell.iter().enumerate() {
                    fans.entry(id).or_default().push((ci, s));
                }
                charts.insert(ci, uv);
                shells.insert(ci, shell);
            }
            let added: usize = shells
                .values()
                .map(|s| s.iter().filter(|&&b| b).count())
                .sum();
            if result.cells.len() + added > 64 {
                return Err(E::Limit);
            }
            let mut slides = BTreeMap::new();
            for fan in fans.values() {
                miter_slides(cells, fan, &charts, &count, &mut slides);
            }
            let mut targets = BTreeMap::new();
            for (id, fan) in fans {
                let (ci, s) = fan[0];
                let row = weights(cells[ci], charts[&ci][s]);
                let agrees = fan[1..]
                    .iter()
                    .all(|&(i, j)| same_weights(&row, &weights(cells[i], charts[&i][j])));
                let slide = slides
                    .get(&id)
                    .filter(|r| r.len() == 1)
                    .and_then(|r| r.first().copied());
                let target = if agrees {
                    if slide.is_some() {
                        miter_corner(cells, &fan, &mut charts, width, slide).unwrap_or(row)
                    } else {
                        row
                    }
                } else {
                    miter_corner(cells, &fan, &mut charts, width, None)?
                };
                targets.insert(id, target);
            }
            let mut corners = BTreeMap::new();
            for ci in owners {
                let cell = cells[ci];
                let shell = shells[&ci];
                let uv = charts[&ci];
                let mut core = cell;
                for (s, &source) in cell.iter().enumerate() {
                    if let Some(&id) = corners.get(&source) {
                        core[s] = id;
                    } else {
                        if uv[s] != grid[s] {
                            let id = points.len() + result.added_vertices.len();
                            if id >= 512 {
                                return Err(E::Limit);
                            }
                            core[s] = id as u32;
                            result.added_vertices.push(std::array::from_fn(|a| {
                                targets[&source]
                                    .iter()
                                    .map(|&(id, w)| points[id as usize][a] * w)
                                    .sum()
                            }));
                        }
                        corners.insert(source, core[s]);
                    }
                }
                result.cells[ci] = core;
                result.parent_coordinates[ci] = uv;
                for (fi, &needed) in shell.iter().enumerate() {
                    if !needed {
                        continue;
                    }
                    let mut child = cell;
                    let mut coords = grid;
                    for &s in &HEX_FACES[fi] {
                        let other = s ^ (1 << (fi / 2));
                        child[other] = core[s];
                        coords[other] = uv[s];
                    }
                    result.cells.push(child);
                    result.parent_cells.push(ci);
                    result.parent_coordinates.push(coords);
                }
            }
        }
        for (ci, cell) in result.cells.iter().enumerate() {
            // Original indices are stable. All untouched cells were checked above.
            if cells.get(ci) == Some(cell) {
                continue;
            }
            validate_cell(&cell.map(|id| {
                if (id as usize) < points.len() {
                    points[id as usize]
                } else {
                    result.added_vertices[id as usize - points.len()]
                }
            }))?;
        }
        let cage = HexCage::new(points.len() + result.added_vertices.len(), &result.cells)
            .map_err(|_| E::Shape)?;
        for face in cage.faces() {
            let index = face.quad.cell as usize;
            let side = face.side as usize;
            if !outer.contains(&(result.parent_cells[index], side))
                || HEX_FACES[side]
                    .iter()
                    .any(|&s| result.parent_coordinates[index][s][side / 2] != (side % 2) as f64)
            {
                return Err(E::Shape);
            }
        }
        let boundary_edges = edges.values().filter(|v| v.len() == 1).count();
        if cage.faces().len() != original.faces().len() + boundary_edges {
            return Err(E::Shape);
        }
        Ok(result)
    }
}

thread_local! {static BUFFER: RefCell<Vec<f64>>=const{RefCell::new(Vec::new())};}
#[no_mangle]
pub extern "C" fn region_inset_input(len: usize) -> *mut f64 {
    BUFFER.with_borrow_mut(|b| {
        b.resize(len, 0.);
        b.as_mut_ptr()
    })
}
#[no_mangle]
pub extern "C" fn region_inset_result() -> *const f64 {
    BUFFER.with_borrow(|b| b.as_ptr())
}
#[no_mangle]
pub extern "C" fn plan_region_inset(
    n: usize,
    c: usize,
    s: usize,
    width: f64,
    freeform: bool,
) -> u32 {
    BUFFER.with_borrow_mut(|b| {
        if n > 512 || c > 64 || s > 384 || b.len() != 3 * n + 8 * c + 2 * s {
            return RegionInsetError::Select.code();
        }
        let points = b[..3 * n].as_chunks::<3>().0;
        let cells: Vec<_> = b[3 * n..3 * n + 8 * c]
            .as_chunks::<8>()
            .0
            .iter()
            .map(|r| r.map(|v| v as u32))
            .collect();
        let selected: Vec<_> = b[3 * n + 8 * c..]
            .as_chunks::<2>()
            .0
            .iter()
            .map(|r| (r[0] as usize, r[1] as usize))
            .collect();
        let result = match RegionInset::for_pose(points, &cells, &selected, width, freeform) {
            Ok(r) => r,
            Err(e) => return e.code(),
        };
        b.clear();
        b.extend([
            result.added_vertices.len() as f64,
            result.cells.len() as f64,
        ]);
        for p in result.added_vertices {
            b.extend(p);
        }
        for ((cell, owner), coords) in result
            .cells
            .into_iter()
            .zip(result.parent_cells)
            .zip(result.parent_coordinates)
        {
            b.push(owner as f64);
            b.extend(cell.map(f64::from));
            b.extend(coords.into_iter().flatten());
        }
        0
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reentrant_miter_preserves_volume_in_rotated_unequal_charts() {
        let index = |x, y, z| (x + 3 * y + 9 * z) as u32;
        let points: Vec<_> = (0..18)
            .map(|i| {
                let x = [0., 0.8, 2.][i % 3];
                let y = [0., 1.1, 2.][i / 3 % 3];
                [x + 0.07 * y, y + 0.09 * (i / 9) as f64, (i / 9) as f64]
            })
            .collect();
        let cells: Vec<_> = (0..4)
            .map(|c| {
                std::array::from_fn(|s| {
                    let [x, y, z] = [s & 1, (s >> 1) & 1, s >> 2];
                    let [u, v, w] = match c {
                        0 => [x, y, z],
                        1 => [1 - z, y, x],
                        2 => [y, z, x],
                        _ => [1 - x, y, 1 - z],
                    };
                    index(c % 2 + u, c / 2 + v, w)
                })
            })
            .collect();
        let sides = [5, 1, 1, 4];
        // Two-point Gauss integration is exact for a trilinear cell's
        // triquadratic Jacobian determinant.
        let volume = |verts: &[Point], hex: &Cell| {
            let r = 1. / 3_f64.sqrt();
            let mut sum = 0.;
            for s in 0..8 {
                let uv = unit_corner(s).map(|b| (1. + (2. * b - 1.) * r) / 2.);
                let columns: [Point; 3] = std::array::from_fn(|axis| {
                    std::array::from_fn(|k| {
                        hex.iter()
                            .enumerate()
                            .map(|(j, &id)| {
                                let b = unit_corner(j);
                                let weight = (0..3)
                                    .map(|a| {
                                        if a == axis {
                                            2. * b[a] - 1.
                                        } else if b[a] == 1. {
                                            uv[a]
                                        } else {
                                            1. - uv[a]
                                        }
                                    })
                                    .product::<f64>();
                                weight * verts[id as usize][k]
                            })
                            .sum()
                    })
                });
                sum += crate::hexahedron::dot(
                    columns[0],
                    crate::hexahedron::cross(columns[1], columns[2]),
                ) / 8.;
            }
            sum
        };
        for omitted in 0..4 {
            let selected: Vec<_> = sides
                .iter()
                .copied()
                .enumerate()
                .filter(|(c, _)| *c != omitted)
                .collect();
            for width in [0.15, 0.25, 0.75] {
                let result = RegionInset::new(&points, &cells, &selected, width).unwrap();
                assert_eq!(result.cells.len(), 15);
                assert!(result
                    .parent_coordinates
                    .iter()
                    .flatten()
                    .flatten()
                    .any(|t| !(0.0..=1.0).contains(t)));
                let mut vertices = points.clone();
                vertices.extend(&result.added_vertices);
                let actual: f64 = result.cells.iter().map(|hex| volume(&vertices, hex)).sum();
                assert!((actual - 4.).abs() < 1e-12);
            }
        }
    }

    #[test]
    fn folded_cells_are_inset_as_sound_ones_while_folds_are_allowed() {
        let lattice = |x, y, z| (x + 3 * y + 6 * z) as u32;
        let sound: Vec<_> = (0..12)
            .map(|i| [(i % 3) as f64, (i / 3 % 2) as f64, (i / 6) as f64])
            .collect();
        // One top corner between the two cells is pushed down through both.
        let mut folded = sound.clone();
        folded[lattice(1, 0, 1) as usize] = [1.4, 1.6, -0.7];
        let cells =
            [0, 1].map(|c| std::array::from_fn(|i| lattice(c + (i & 1), i >> 1 & 1, i >> 2)));
        let tops = [(0, 5), (1, 5)];
        let ask = |points: &[Point]| RegionInset::for_pose(points, &cells, &tops, 0.35, true);
        assert!(matches!(ask(&folded), Err(RegionInsetError::Cell(_))));
        crate::hexahedron::set_folds_allowed(true);
        let made = ask(&folded).unwrap();
        crate::hexahedron::set_folds_allowed(false);
        assert!(ask(&folded).is_err());
        let plain = ask(&sound).unwrap();
        assert_eq!(made.cells, plain.cells);
        assert_eq!(made.parent_cells, plain.parent_cells);
        assert_eq!(made.parent_coordinates, plain.parent_coordinates);
        let mut all = folded.clone();
        all.extend(&made.added_vertices);
        for (i, cell) in made.cells.iter().enumerate() {
            for (&v, uvw) in cell.iter().zip(made.parent_coordinates[i]) {
                let row = weights(cells[made.parent_cells[i]], uvw);
                for a in 0..3 {
                    let expected: f64 = row.iter().map(|&(id, w)| folded[id as usize][a] * w).sum();
                    assert!((all[v as usize][a] - expected).abs() < 1e-12);
                }
            }
        }
    }

    #[test]
    fn shared_cap_on_rotated_parent_charts() {
        let lattice = |x, y, z| (x + 3 * y + 6 * z) as u32;
        let points: Vec<_> = (0..12)
            .map(|i| {
                let x = (i % 3) as f64;
                let y = (i / 3 % 2) as f64;
                let z = (i / 6) as f64;
                [x, y + 0.07 * x * z, z + 0.12 * x * y]
            })
            .collect();
        let left = std::array::from_fn(|i| lattice(i & 1, i >> 1 & 1, i >> 2));
        let right = std::array::from_fn(|i| lattice(1 + (i & 1), 1 - (i >> 2), i >> 1 & 1));
        let source = [left, right];
        let result = RegionInset::new(&points, &source, &[(0, 5), (1, 3)], 0.35).unwrap();
        assert_eq!(result.cells.len(), 10);
        let left_cap = HEX_FACES[5].map(|i| result.cells[0][i]);
        let right_cap = HEX_FACES[3].map(|i| result.cells[1][i]);
        assert_eq!(left_cap.iter().filter(|v| right_cap.contains(v)).count(), 2);
        let mut all = points.clone();
        all.extend(result.added_vertices);
        for (i, c) in result.cells.iter().enumerate() {
            let source_cell = source[result.parent_cells[i]];
            for (&v, uvw) in c.iter().zip(result.parent_coordinates[i]) {
                assert!(uvw.iter().all(|&t| (0.0..=1.0).contains(&t)));
                let row = weights(source_cell, uvw);
                for a in 0..3 {
                    let expected: f64 = row.iter().map(|&(id, w)| points[id as usize][a] * w).sum();
                    assert!((all[v as usize][a] - expected).abs() < 1e-13);
                }
            }
        }
    }
}
