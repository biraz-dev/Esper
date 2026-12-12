//! Match two connected oriented quad patches as a single hexahedral layer.
use super::*;
use std::collections::{BTreeMap, BTreeSet};

type Across = Option<(usize, usize)>;
type Cell = [u32; 8];
type Address = (usize, u8);

#[path = "auto_bridge.rs"]
mod auto;
pub use auto::{AutoBridgePlan, AutoBridgeSearch, BridgeDrop};

struct PatchMatch {
    vertices: BTreeMap<u32, u32>,
    faces: Vec<Across>,
}
struct Patches {
    faces: Vec<BoundaryFace>,
    adjacent: Vec<[Across; 4]>,
    islands: [Vec<usize>; 2],
}

fn face_adjacency(faces: &[BoundaryFace]) -> Vec<[Across; 4]> {
    let mut adjacent = vec![[None; 4]; faces.len()];
    let mut edges = BTreeMap::new();
    for (f, face) in faces.iter().enumerate() {
        let q = face.quad.vertices;
        for j in 0..4 {
            let (a, b) = (q[j], q[(j + 1) % 4]);
            if let Some((g, k)) = edges.insert([a.min(b), a.max(b)], (f, j)) {
                adjacent[g][k] = Some((f, j));
                adjacent[f][j] = Some((g, k));
            }
        }
    }
    adjacent
}

fn island_from(
    start: usize,
    adjacent: &[[Across; 4]],
    seen: &mut [bool],
    include: impl Fn(usize) -> bool,
) -> Vec<usize> {
    let mut island = vec![start];
    seen[start] = true;
    let mut i = 0;
    while let Some(&f) = island.get(i) {
        i += 1;
        for &(g, _) in adjacent[f].iter().flatten() {
            if !seen[g] && include(g) {
                seen[g] = true;
                island.push(g);
            }
        }
    }
    island.sort_unstable();
    island
}

impl Patches {
    fn new(boundary: &[BoundaryFace], selection: &[Address]) -> Result<Self, BridgeError> {
        Self::two_islands(boundary, selection)?.ok_or(BridgeError::Islands)
    }

    /// A connected selection can still move normally with Auto Bridge on.
    fn two_islands(
        boundary: &[BoundaryFace],
        selection: &[Address],
    ) -> Result<Option<Self>, BridgeError> {
        let mut selected: BTreeSet<_> = selection.iter().copied().collect();
        if selected.len() != selection.len() {
            return Err(BridgeError::Selection);
        }
        // Boundary iteration order is (cell, side) order and independent of
        // the order in which the user selected the component faces.
        let faces: Vec<_> = boundary
            .iter()
            .filter(|f| selected.remove(&(f.quad.cell as usize, f.side)))
            .copied()
            .collect();
        if !selected.is_empty() {
            return Err(BridgeError::Selection);
        }
        let adjacent = face_adjacency(&faces);
        let mut seen = vec![false; faces.len()];
        let mut islands = Vec::new();
        for start in 0..faces.len() {
            if seen[start] {
                continue;
            }
            islands.push(island_from(start, &adjacent, &mut seen, |_| true));
        }
        if islands.len() == 1 {
            return Ok(None);
        }
        let islands: [Vec<usize>; 2] = islands.try_into().map_err(|_| BridgeError::Islands)?;
        if islands[0].len() != islands[1].len() {
            return Err(BridgeError::FaceCount);
        }
        let corners: BTreeSet<_> = islands[0]
            .iter()
            .flat_map(|&f| faces[f].quad.vertices)
            .collect();
        let owners: BTreeSet<_> = islands[0].iter().map(|&f| faces[f].quad.cell).collect();
        if islands[1].iter().any(|&f| {
            owners.contains(&faces[f].quad.cell)
                || faces[f].quad.vertices.iter().any(|v| corners.contains(v))
        }) {
            return Err(BridgeError::Touching);
        }
        Ok(Some(Self {
            faces,
            adjacent,
            islands,
        }))
    }

    /// In an edge-connected oriented patch, the image of one face and
    /// its starting corner uniquely determines every other correspondence.
    fn correspondence(&self, target: usize, shift: usize) -> Option<PatchMatch> {
        PatchSurface {
            faces: &self.faces,
            adjacent: &self.adjacent,
            source: None,
        }
        .correspondence(self.islands[0][0], target, shift, |_, _| true)
    }

    fn match_from(
        &self,
        positions: &[[f64; 3]],
        target: usize,
        shift: usize,
    ) -> Option<(f64, Vec<Cell>)> {
        let matched = self.correspondence(target, shift)?;
        let cost = matched
            .vertices
            .iter()
            .map(|(&v, &w)| {
                let d = sub(positions[w as usize], positions[v as usize]);
                dot(d, d)
            })
            .sum();
        let cells = self.islands[0]
            .iter()
            .map(|&f| {
                let a = self.faces[f].quad.vertices;
                let b = a.map(|v| matched.vertices[&v]);
                [a[0], a[1], a[3], a[2], b[0], b[1], b[3], b[2]]
            })
            .collect();
        Some((cost, cells))
    }
}

struct PatchSurface<'a> {
    faces: &'a [BoundaryFace],
    adjacent: &'a [[Across; 4]],
    // The moving patch, when finding its image within a larger boundary.
    source: Option<&'a [bool]>,
}

impl PatchSurface<'_> {
    fn correspondence(
        &self,
        start: usize,
        target: usize,
        shift: usize,
        mut accepts: impl FnMut(usize, usize) -> bool,
    ) -> Option<PatchMatch> {
        let mut mapping = vec![None; self.faces.len()];
        let mut used_face = vec![false; self.faces.len()];
        let mut vertices = BTreeMap::new();
        let mut reverse = BTreeMap::new();
        let mut pending = vec![start];
        let mut perimeter = Vec::new();
        mapping[start] = Some((target, shift));
        used_face[target] = true;
        while let Some(f) = pending.pop() {
            let (g, s) = mapping[f]?;
            if !accepts(f, g) {
                return None;
            }
            let a = self.faces[f].quad.vertices;
            let b = self.faces[g].quad.vertices;
            for (j, &v) in a.iter().enumerate() {
                let other = (s + 4 - j) % 4;
                let w = b[other];
                if vertices.insert(v, w).is_some_and(|old| old != w)
                    || reverse.insert(w, v).is_some_and(|old| old != v)
                {
                    return None;
                }
                // Source edge j follows the target edge in reverse order.
                let next = self.adjacent[f][j]
                    .filter(|&(next, _)| self.source.is_none_or(|mask| mask[next]));
                match (next, self.adjacent[g][(other + 3) % 4]) {
                    (None, None) => (),
                    // During a surface drop, faces past the chosen patch's
                    // perimeter may belong to the rest of the receiver.
                    (None, Some((outer, _))) if self.source.is_some() => perimeter.push(outer),
                    (Some((next, i)), Some((image, k))) => {
                        let pair = (image, (i + k + 1) % 4);
                        if let Some(assigned) = mapping[next] {
                            if assigned != pair {
                                return None;
                            }
                        } else {
                            if used_face[image] {
                                return None;
                            }
                            used_face[image] = true;
                            mapping[next] = Some(pair);
                            pending.push(next);
                        }
                    }
                    _ => return None,
                }
            }
        }
        if perimeter.into_iter().any(|f| used_face[f]) {
            return None;
        }
        Some(PatchMatch {
            vertices,
            faces: mapping,
        })
    }
}

pub(crate) fn plan_region(
    positions: &[[f64; 3]],
    cells: &[Cell],
    faces: &[BoundaryFace],
    selection: &[Address],
    freeform: bool,
) -> Result<Vec<Cell>, BridgeError> {
    Ok(plan_span(positions, cells, faces, selection, freeform)?.layer)
}

pub(crate) struct Span {
    pub layer: Vec<Cell>,
    #[cfg(any(feature = "project", target_arch = "wasm32"))]
    pub boundary: Vec<BoundaryFace>,
}

// Only inspect sides introduced by this edit. An unrelated pair of close
// surfaces elsewhere in the model must remain independently editable.
#[cfg(any(feature = "project", target_arch = "wasm32"))]
pub(crate) fn side_contacts(
    positions: &[[f64; 3]],
    boundary: &[BoundaryFace],
    first_added: usize,
) -> Vec<[Address; 2]> {
    let split = boundary.partition_point(|f| (f.quad.cell as usize) < first_added);
    let mut pairs = Vec::new();
    for added in &boundary[split..] {
        for old in &boundary[..split] {
            if super::flush_corners(positions, added.quad.vertices, old.quad.vertices).is_some() {
                pairs.push([
                    (added.quad.cell as usize, added.side),
                    (old.quad.cell as usize, old.side),
                ]);
            }
        }
    }
    pairs
}

pub(crate) fn plan_span(
    positions: &[[f64; 3]],
    cells: &[Cell],
    faces: &[BoundaryFace],
    selection: &[Address],
    freeform: bool,
) -> Result<Span, BridgeError> {
    let patches = Patches::new(faces, selection)?;
    if cells.len() + patches.islands[0].len() > 64 {
        return Err(BridgeError::Limit);
    }
    if positions.iter().flatten().any(|v| !v.is_finite())
        || cells.iter().enumerate().any(|(ci, cell)| {
            let unchanged = freeform && !selection.iter().any(|&(owner, _)| owner == ci);
            crate::hexahedron::validate_pose_cell(&cell.map(|id| positions[id as usize]), unchanged)
                .is_err()
        })
    {
        return Err(BridgeError::Source);
    }
    let mut choices = Vec::new();
    for &target in &patches.islands[1] {
        for shift in 0..4 {
            if let Some(candidate) = patches.match_from(positions, target, shift) {
                choices.push(candidate);
            }
        }
    }
    if choices.is_empty() {
        return Err(BridgeError::Layout);
    }
    // Stable sorting keeps target face and corner order for symmetric ties.
    choices.sort_by(|a, b| a.0.total_cmp(&b.0));
    let mut result = cells.to_vec();
    let mut error = BridgeError::Geometry;
    let mut obstructed = false;
    for (_, layer) in choices {
        if layer
            .iter()
            .any(|c| validate_cell(&c.map(|i| positions[i as usize])).is_err())
        {
            continue;
        }
        result.truncate(cells.len());
        result.extend_from_slice(&layer);
        error = BridgeError::Topology;
        if let Ok(boundary) = boundary_faces(positions.len(), &result) {
            let quads = boundary.iter().map(|f| f.quad).collect();
            if SubdivisionPlan::validate_boundary(positions.len(), quads).is_ok() {
                if !super::overlap::clear(positions, cells, &layer) {
                    obstructed = true;
                    continue;
                }
                return Ok(Span {
                    layer,
                    #[cfg(any(feature = "project", target_arch = "wasm32"))]
                    boundary,
                });
            }
        }
    }
    Err(if obstructed {
        BridgeError::Occupied
    } else {
        error
    })
}

#[cfg(feature = "project")]
pub(crate) fn stitch_islands(
    points: &[[f64; 3]],
    boundary: &[BoundaryFace],
    selection: &[Address],
) -> Result<Vec<[Address; 2]>, BridgeError> {
    if let &[a, b] = selection {
        if a.0 == b.0 || a == b {
            return Err(BridgeError::Selection);
        }
        return Ok(vec![[a, b]]);
    }
    let patches = Patches::new(boundary, selection)?;
    let mut others: BTreeSet<_> = patches.islands[1].iter().copied().collect();
    let mut matches = Vec::new();
    let address = |f: BoundaryFace| (f.quad.cell as usize, f.side);
    for &i in &patches.islands[0] {
        let a = patches.faces[i];
        let mut fits = others.iter().copied().filter(|&j| {
            flush_corners(points, a.quad.vertices, patches.faces[j].quad.vertices).is_some()
        });
        let j = fits.next().ok_or(BridgeError::Geometry)?;
        if fits.next().is_some() {
            return Err(BridgeError::Layout);
        }
        others.remove(&j);
        matches.push([address(a), address(patches.faces[j])]);
    }
    Ok(matches)
}
