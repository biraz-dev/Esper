//! Transport the direction of a seed edge across a hexahedral sheet. Across a
//! rotated cell the same edge can run in the opposite local chart direction.
use crate::{hexahedron::validate_pose_cell, CellError, EdgeCrease, HexCage};
use std::collections::BTreeMap;
use std::fmt;

const NO_EDGE: i32 = -1;
const SELF_CROSSING: i32 = -2;
const CELL_LIMIT: i32 = -3;

type Edge = (u32, u32);
fn key((a, b): Edge) -> Edge {
    (a.min(b), a.max(b))
}

struct Sheet {
    axes: Vec<i8>,
    rails: Vec<Edge>,
    twisted: bool,
}

fn trace(cells: &[[u32; 8]], seed: Edge) -> Result<Sheet, i32> {
    let mut axes = vec![0i8; cells.len()];
    let mut rails = vec![seed];
    let mut visited = BTreeMap::from([(key(seed), seed)]);
    let mut twisted = false;
    let mut cut_cells = 0;
    loop {
        let mut changed = false;
        for (ci, cell) in cells.iter().enumerate() {
            for mask in [1, 2, 4] {
                for s in (0..8).filter(|s| s & mask == 0) {
                    let edge = (cell[s], cell[s | mask]);
                    let Some(&directed) = visited.get(&key(edge)) else {
                        continue;
                    };
                    let sign = if directed == edge { 1 } else { -1 };
                    let signed_axis = sign * mask as i8;
                    if axes[ci] != 0 {
                        if axes[ci].abs() != mask as i8 {
                            return Err(SELF_CROSSING);
                        }
                        twisted |= axes[ci] != signed_axis;
                        continue;
                    }
                    axes[ci] = signed_axis;
                    cut_cells += 1;
                    changed = true;
                    for low in (0..8).filter(|s| s & mask == 0) {
                        let high = low | mask;
                        let rail = if sign > 0 {
                            (cell[low], cell[high])
                        } else {
                            (cell[high], cell[low])
                        };
                        match visited.entry(key(rail)) {
                            std::collections::btree_map::Entry::Occupied(old) => {
                                twisted |= *old.get() != rail;
                            }
                            std::collections::btree_map::Entry::Vacant(new) => {
                                new.insert(rail);
                                rails.push(rail);
                            }
                        }
                    }
                }
            }
        }
        if !changed {
            break;
        }
    }
    if cut_cells == 0 {
        return Err(NO_EDGE);
    }
    if cells.len() + cut_cells > 64 {
        return Err(CELL_LIMIT);
    }
    Ok(Sheet {
        axes,
        rails,
        twisted,
    })
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LoopCutError {
    Edge,
    SelfCrossing,
    Limit,
    Fraction,
    Twisted,
    Crease,
    Cell(CellError),
}
impl fmt::Display for LoopCutError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Edge => f.write_str("Select a cage edge."),
            Self::SelfCrossing => f.write_str("This loop crosses itself."),
            Self::Limit => f.write_str("This cut exceeds the 64-cell or 512-vertex limit."),
            Self::Fraction => f.write_str("Enter a loop position strictly between zero and one."),
            Self::Twisted => {
                f.write_str("This loop reverses direction. Its position is fixed at the midpoint.")
            }
            Self::Crease => f.write_str("Invalid or duplicate source crease."),
            Self::Cell(e) => e.fmt(f),
        }
    }
}
impl std::error::Error for LoopCutError {}

/// Immutable topology for a cut. Control IDs on the original cage stay stable.
/// Each new control splits one oriented rail at the same fraction from its
/// first endpoint. A twisted sheet admits a midpoint cut only.
pub struct LoopCut {
    original_count: usize,
    sheet: Sheet,
    cells: Vec<[u32; 8]>,
    // Parent cell and whether this is its upper half in local coordinates.
    parents: Vec<(usize, bool)>,
    inserted: BTreeMap<Edge, u32>,
}
impl HexCage {
    pub fn plan_loop_cut(&self, seed: [u32; 2]) -> Result<LoopCut, LoopCutError> {
        LoopCut::build(
            self.subdivision().control_vertex_count(),
            self.cells(),
            seed,
        )
    }
}
/// Evaluated controls and parent coordinates for all cells of a proposed cut.
/// Pair them with the plan's cells only after a successful evaluation.
pub struct LoopPlacement {
    pub positions: Vec<[f64; 3]>,
    pub parent_coordinates: Vec<[[f64; 3]; 8]>,
}
impl LoopCut {
    fn build(count: usize, source: &[[u32; 8]], seed: [u32; 2]) -> Result<Self, LoopCutError> {
        let sheet = trace(source, (seed[0], seed[1])).map_err(|e| match e {
            SELF_CROSSING => LoopCutError::SelfCrossing,
            CELL_LIMIT => LoopCutError::Limit,
            _ => LoopCutError::Edge,
        })?;
        if count + sheet.rails.len() > 512 {
            return Err(LoopCutError::Limit);
        }
        let inserted: BTreeMap<_, _> = sheet
            .rails
            .iter()
            .enumerate()
            .map(|(i, &rail)| (key(rail), (count + i) as u32))
            .collect();
        let mut cells = Vec::new();
        let mut parents = Vec::new();
        for (owner, (&cell, &axis)) in source.iter().zip(&sheet.axes).enumerate() {
            parents.push((owner, false));
            if axis == 0 {
                cells.push(cell);
                continue;
            }
            let mask = axis.unsigned_abs() as usize;
            let mut low = cell;
            let mut high = cell;
            for slot in (0..8).filter(|s| s & mask == 0) {
                let id = inserted[&key((cell[slot], cell[slot | mask]))];
                low[slot | mask] = id;
                high[slot] = id;
            }
            cells.extend([low, high]);
            parents.push((owner, true));
        }
        Ok(Self {
            original_count: count,
            sheet,
            cells,
            parents,
            inserted,
        })
    }
    pub fn cells(&self) -> &[[u32; 8]] {
        &self.cells
    }
    /// The first rail is the seed in its original direction.
    pub fn rails(&self) -> &[(u32, u32)] {
        &self.sheet.rails
    }
    pub fn twisted(&self) -> bool {
        self.sheet.twisted
    }
    /// One parent index per output cell, in the same order as cells().
    pub fn parent_cells(&self) -> impl ExactSizeIterator<Item = usize> + '_ {
        self.parents.iter().map(|&(parent, _)| parent)
    }
    #[cfg(feature = "project")]
    pub(crate) fn cut_owners(&self) -> impl Iterator<Item = usize> + '_ {
        self.sheet
            .axes
            .iter()
            .enumerate()
            .filter_map(|(i, &axis)| (axis != 0).then_some(i))
    }
    pub fn creases_after(&self, source: &[EdgeCrease]) -> Result<Vec<EdgeCrease>, LoopCutError> {
        let mut result = Vec::with_capacity(source.len());
        let mut seen = std::collections::BTreeSet::new();
        for &crease in source {
            let [a, b] = crease.vertices;
            let k = key((a, b));
            if a == b
                || k.1 as usize >= self.original_count
                || !(0.0..=1.0).contains(&crease.weight)
                || !seen.insert(k)
            {
                return Err(LoopCutError::Crease);
            }
            if let Some(&id) = self.inserted.get(&k) {
                for end in [a, b] {
                    result.push(EdgeCrease {
                        vertices: [end, id],
                        ..crease
                    });
                }
            } else {
                result.push(crease);
            }
        }
        Ok(result)
    }
    pub fn at(&self, source: &[[f64; 3]], fraction: f64) -> Result<LoopPlacement, LoopCutError> {
        self.at_for_pose(source, fraction, false)
    }
    pub(crate) fn at_for_pose(
        &self,
        source: &[[f64; 3]],
        fraction: f64,
        freeform: bool,
    ) -> Result<LoopPlacement, LoopCutError> {
        if source.len() != self.original_count {
            return Err(LoopCutError::Cell(CellError::Index));
        }
        if !fraction.is_finite() || fraction <= 0. || fraction >= 1. {
            return Err(LoopCutError::Fraction);
        }
        if self.twisted() && fraction != 0.5 {
            return Err(LoopCutError::Twisted);
        }
        let mut positions = source.to_vec();
        for &(a, b) in &self.sheet.rails {
            let (a, b) = (source[a as usize], source[b as usize]);
            positions.push(std::array::from_fn(|k| a[k] + (b[k] - a[k]) * fraction));
        }
        let mut parent_coordinates = Vec::with_capacity(self.cells.len());
        for (cell, &(owner, high)) in self.cells.iter().zip(&self.parents) {
            let signed = self.sheet.axes[owner];
            validate_pose_cell(
                &cell.map(|id| positions[id as usize]),
                freeform && signed == 0,
            )
            .map_err(LoopCutError::Cell)?;
            let mask = signed.unsigned_abs() as usize;
            let boundary = if signed > 0 { fraction } else { 1. - fraction };
            parent_coordinates.push(std::array::from_fn(|slot| {
                std::array::from_fn(|axis| {
                    let bit = 1 << axis;
                    let upper = slot & bit != 0;
                    if bit == mask && upper != high {
                        boundary
                    } else {
                        f64::from(upper)
                    }
                })
            }));
        }
        Ok(LoopPlacement {
            positions,
            parent_coordinates,
        })
    }
}

fn read_cells(buf: &[f32], count: usize, n: usize) -> Option<Vec<[u32; 8]>> {
    if !(1..=64).contains(&count) || !(8..=512).contains(&n) {
        return None;
    }
    let input = buf.get(..count * 8)?;
    let mut cells = Vec::with_capacity(count);
    for row in input.as_chunks::<8>().0 {
        if row.iter().enumerate().any(|(i, &id)| {
            !id.is_finite()
                || id < 0.
                || id >= n as f32
                || id.fract() != 0.
                || row[..i].contains(&id)
        }) {
            return None;
        }
        cells.push(row.map(|x| x as u32));
    }
    Some(cells)
}

// Compatibility ABI returning just the direction and rails.
pub(super) fn plan(buf: &mut [f32], count: usize, a: u32, b: u32) -> i32 {
    if a == b || count > 64 || buf.len() < 3 + 9 * count {
        return NO_EDGE;
    }
    let Some(cells) = read_cells(buf, count, 512) else {
        return NO_EDGE;
    };
    let sheet = match trace(&cells, (a, b)) {
        Ok(sheet) => sheet,
        Err(error) => return error,
    };
    buf[0] = i32::from(sheet.twisted) as f32;
    for (i, axis) in sheet.axes.iter().enumerate() {
        buf[1 + i] = *axis as f32;
    }
    for (i, (a, b)) in sheet.rails.iter().enumerate() {
        buf[1 + count + 2 * i] = *a as f32;
        buf[2 + count + 2 * i] = *b as f32;
    }
    sheet.rails.len() as i32
}

/// Controls and topology are small integers exactly representable by f32.
/// Copy the full layout out once; a later undo can reuse it without keeping
/// a native object alive across intervening cuts in another document.
pub(super) fn layout(buf: &mut [f32], n: usize, count: usize, a: u32, b: u32) -> i32 {
    let Some(cells) = read_cells(buf, count, n) else {
        return NO_EDGE;
    };
    let cut = match LoopCut::build(n, &cells, [a, b]) {
        Ok(plan) => plan,
        Err(LoopCutError::SelfCrossing) => return SELF_CROSSING,
        Err(LoopCutError::Limit) => return CELL_LIMIT,
        Err(_) => return NO_EDGE,
    };
    if buf.len() < 3 + count + 2 * cut.rails().len() + 10 * cut.cells.len() {
        return NO_EDGE;
    }
    buf[..3].copy_from_slice(&[
        f32::from(cut.twisted()),
        cut.rails().len() as f32,
        cut.cells.len() as f32,
    ]);
    let mut at = 3;
    for &axis in &cut.sheet.axes {
        buf[at] = f32::from(axis);
        at += 1;
    }
    for &(a, b) in cut.rails() {
        buf[at..at + 2].copy_from_slice(&[a as f32, b as f32]);
        at += 2;
    }
    for (cell, &(owner, high)) in cut.cells.iter().zip(&cut.parents) {
        buf[at] = owner as f32;
        buf[at + 1] = f32::from(high);
        buf[at + 2..at + 10].copy_from_slice(&cell.map(|v| v as f32));
        at += 10;
    }
    0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rotated_cell_transports_seed_direction() {
        let cells = [[0, 1, 2, 3, 4, 5, 6, 7], [7, 6, 5, 4, 11, 10, 9, 8]];
        for (seed, axes) in [((0, 1), [1, -1]), ((1, 0), [-1, 1])] {
            let sheet = trace(&cells, seed).unwrap();
            assert_eq!(sheet.axes, axes);
            assert_eq!(sheet.rails.len(), 6);
            assert!(!sheet.twisted);
        }
    }

    #[test]
    fn reusable_layout_preserves_parent_coordinates_and_creases() {
        let cells = [[0, 1, 2, 3, 4, 5, 6, 7], [7, 6, 5, 4, 11, 10, 9, 8]];
        let mut pos = Vec::new();
        for layer in 0..3 {
            for s in 0..4 {
                let u = (s & 1) as f64;
                let v = ((s >> 1) & 1) as f64;
                let w = layer as f64;
                pos.push([u + 0.14 * v * w, v + 0.08 * u * w, w + 0.12 * u * v]);
            }
        }
        let cage = HexCage::new(12, &cells).unwrap();
        let cut = cage.plan_loop_cut([0, 1]).unwrap();
        assert_eq!(cut.parent_cells().collect::<Vec<_>>(), vec![0, 0, 1, 1]);
        let weights = cut
            .creases_after(&[
                EdgeCrease {
                    vertices: [1, 0],
                    weight: 0.67,
                },
                EdgeCrease {
                    vertices: [0, 4],
                    weight: 0.2,
                },
            ])
            .unwrap();
        assert_eq!(weights.len(), 3);
        assert_eq!(
            weights.iter().map(|c| c.vertices).collect::<Vec<_>>(),
            vec![[1, 12], [0, 12], [0, 4]]
        );
        for t in [0.21, 0.5, 0.73] {
            let edit = cut.at(&pos, t).unwrap();
            for (i, parent) in cut.parent_cells().enumerate() {
                for (k, &[u, v, w]) in edit.parent_coordinates[i].iter().enumerate() {
                    let p = edit.positions[cut.cells()[i][k] as usize];
                    let mut interp = [0.; 3];
                    for s in 0..8 {
                        let weight = [u, v, w]
                            .iter()
                            .enumerate()
                            .map(|(j, &a)| if s & (1 << j) == 0 { 1. - a } else { a })
                            .product::<f64>();
                        for (d, old) in interp.iter_mut().zip(pos[cells[parent][s] as usize]) {
                            *d += weight * old;
                        }
                    }
                    assert!(interp.iter().zip(p).all(|(a, b)| (a - b).abs() < 1e-12));
                }
            }
            assert!(HexCage::new(edit.positions.len(), cut.cells()).is_ok());
        }
        assert!(matches!(cut.at(&pos, 1e-9), Err(LoopCutError::Cell(_))));
        assert!(matches!(
            cut.at(&pos, f64::NAN),
            Err(LoopCutError::Fraction)
        ));
        assert!(matches!(
            cage.plan_loop_cut([1, 7]),
            Err(LoopCutError::Edge)
        ));
    }

    #[test]
    fn distinguishes_twisted_closure_from_crossed_sheet() {
        let first = [0, 1, 2, 3, 4, 5, 6, 7];
        let twisted = trace(&[first, [4, 5, 6, 7, 3, 2, 1, 0]], (0, 1)).unwrap();
        assert!(twisted.twisted);
        assert!(matches!(
            trace(&[first, [4, 5, 6, 7, 2, 0, 3, 1]], (0, 1)),
            Err(SELF_CROSSING)
        ));
    }
}
