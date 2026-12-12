//! Native bridge from a hexahedral lattice to its subdivided implicit surface.
use crate::{
    validate_cell, CageQuad, CageSurface, CellError, EdgeCrease, SubdivisionError, SubdivisionPlan,
    SurfaceError, HEX_FACES,
};
use std::collections::{HashMap, HashSet};

/// The original cell and local side remain addressable when rendering,
/// selecting boundary faces, or transferring a shape-preserving edit.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct BoundaryFace {
    pub quad: CageQuad,
    pub side: u8,
}

/// Reusable topology for an authored lattice. Keep this across vertex moves
/// or crease changes and recreate it after adding or splitting cells.
pub struct HexCage {
    cells: Vec<[u32; 8]>,
    faces: Vec<BoundaryFace>,
    plan: SubdivisionPlan,
}
pub(crate) fn boundary_faces(
    vertex_count: usize,
    cells: &[[u32; 8]],
) -> Result<Vec<BoundaryFace>, SurfaceError> {
    if cells.is_empty() {
        return Err(SurfaceError::Empty);
    }
    if cells.len() > 64 || !(8..=512).contains(&vertex_count) {
        return Err(SurfaceError::Subdivision(SubdivisionError::VertexCount));
    }
    let mut indices = HashMap::new();
    let mut owners = HashSet::with_capacity(cells.len());
    let mut all: Vec<(BoundaryFace, bool)> = Vec::new();
    for (i, cell) in cells.iter().enumerate() {
        if cell
            .iter()
            .enumerate()
            .any(|(j, &v)| v as usize >= vertex_count || cell[..j].contains(&v))
        {
            return Err(SurfaceError::Cell(i, CellError::Index));
        }
        let mut identity = *cell;
        identity.sort_unstable();
        if !owners.insert(identity) {
            return Err(SurfaceError::OpenBoundary);
        }
        for (side, slots) in HEX_FACES.iter().enumerate() {
            let vertices = slots.map(|k| cell[k]);
            let mut key = vertices;
            key.sort_unstable();
            if let Some(&prior) = indices.get(&key) {
                let (first, paired): &mut (BoundaryFace, bool) = &mut all[prior];
                let original = first.quad.vertices;
                let reverse = (0..4)
                    .any(|offset| (0..4).all(|k| original[k] == vertices[(offset + 4 - k) % 4]));
                if *paired || !reverse {
                    return Err(SurfaceError::OpenBoundary);
                }
                *paired = true;
            } else {
                indices.insert(key, all.len());
                all.push((
                    BoundaryFace {
                        quad: CageQuad {
                            vertices,
                            cell: i as u32,
                        },
                        side: side as u8,
                    },
                    false,
                ));
            }
        }
    }
    Ok(all
        .into_iter()
        .filter_map(|(f, paired)| (!paired).then_some(f))
        .collect())
}
impl HexCage {
    pub fn new(vertex_count: usize, cells: &[[u32; 8]]) -> Result<Self, SurfaceError> {
        let faces = boundary_faces(vertex_count, cells)?;
        let quads: Vec<_> = faces.iter().map(|f| f.quad).collect();
        let plan = SubdivisionPlan::new(vertex_count, &quads).map_err(SurfaceError::Subdivision)?;
        Ok(Self {
            cells: cells.to_vec(),
            faces,
            plan,
        })
    }
    pub fn faces(&self) -> &[BoundaryFace] {
        &self.faces
    }
    pub fn cells(&self) -> &[[u32; 8]] {
        &self.cells
    }
    pub fn subdivision(&self) -> &SubdivisionPlan {
        &self.plan
    }
    /// Evaluate the ordinary subdivided control cage and automatically find
    /// crossing branches. For inherited or custom evaluated charts, pass
    /// their triangles to `CageSurface::from_boundary_auto`.
    pub fn surface(
        &self,
        positions: &[[f64; 3]],
        creases: &[EdgeCrease],
        blend: f32,
    ) -> Result<CageSurface, SurfaceError> {
        for (index, cell) in self.cells.iter().enumerate() {
            let mut corners = [[0.; 3]; 8];
            for (p, &id) in corners.iter_mut().zip(cell) {
                *p = *positions
                    .get(id as usize)
                    .ok_or(SurfaceError::Cell(index, CellError::Index))?;
            }
            validate_cell(&corners).map_err(|error| SurfaceError::Cell(index, error))?;
        }
        self.plan.surface_auto(positions, creases, blend)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn opposite_shared_faces_disappear_and_owner_side_ids_survive() {
        let cells = [[0, 1, 2, 3, 4, 5, 6, 7], [1, 8, 3, 9, 5, 10, 7, 11]];
        let cage = HexCage::new(12, &cells).unwrap();
        assert_eq!(cage.faces().len(), 10);
        assert!(cage
            .faces()
            .iter()
            .all(|f| !(f.quad.cell == 0 && f.side == 1 || f.quad.cell == 1 && f.side == 0)));
        assert!(HexCage::new(8, &[cells[0], cells[0]]).is_err());
        let reversed = [1, 0, 3, 2, 5, 4, 7, 6];
        let other = cells[0].map(|v| v + 8);
        assert!(HexCage::new(16, &[cells[0], reversed, other]).is_err());
        assert!(HexCage::new(11, &cells).is_err());
    }
}
