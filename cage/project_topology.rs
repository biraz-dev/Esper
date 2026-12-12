//! Transfer freshly split charts back into their parent domains. A reentrant
//! cap can extend beyond a parent face edge into the next oriented chart.
use super::super::{crease_json, validate_pose, CageProject, ProjectError};
use super::{add, key, sub, Chart, Panel, D};
use crate::subdivision::chart_transfer::ChartSource;
use crate::{
    native_cage::boundary_faces, BoundaryFace, ComponentMode, EdgeCrease, HexCage, HexInset,
    LoopCut, RegionInset, SubdivisionPlan, HEX_FACES,
};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::Arc;

type Cell = [u32; 8];
type Side = (usize, u8);
fn unit_corners() -> [D; 8] {
    std::array::from_fn(|j| [1, 2, 4].map(|bit| f64::from(j & bit != 0)))
}
fn edge(a: u32, b: u32) -> [u32; 2] {
    [a.min(b), a.max(b)]
}
fn face_name(ids: [u32; 4]) -> String {
    let [a, b, c, d] = key(ids);
    format!("{a}/{b}/{c}/{d}")
}

struct ParentGuide {
    sampler: ChartSource,
    face_index: BTreeMap<(usize, u8), usize>,
}
impl ParentGuide {
    fn new(project: &CageProject) -> Result<Self, ProjectError> {
        let chart = &project.live;
        let points = chart.points(&project.positions, &project.creases)?;
        let sampler = ChartSource::new(&chart.plan, points)
            .ok_or(ProjectError::Invalid("parent surface charts"))?;
        let face_index = boundary_faces(project.positions.len(), &project.cells)?
            .into_iter()
            .enumerate()
            .map(|(i, f)| ((f.quad.cell as usize, f.side), i))
            .collect();
        Ok(Self {
            face_index,
            sampler,
        })
    }
}

struct Replacement {
    positions: Vec<D>,
    cells: Vec<Cell>,
    creases: Vec<EdgeCrease>,
    parents: Vec<usize>,
    coordinates: Vec<[D; 8]>,
    panels: Vec<Panel>,
    selection: Vec<Vec<u32>>,
}

struct Layout {
    cells: Vec<Cell>,
    faces: Vec<BoundaryFace>,
    chart: Chart,
}
impl Replacement {
    fn layout(&self, freeform: bool) -> Result<Layout, ProjectError> {
        let faces = boundary_faces(self.positions.len(), &self.cells)?;
        let chart = Chart::from_document(
            self.positions.len(),
            faces.iter().map(|f| f.quad).collect(),
            None,
            freeform,
        )?;
        Ok(Layout {
            chart,
            faces,
            cells: self.cells.clone(),
        })
    }
    fn sample(&self, source: &ParentGuide, layout: &Layout) -> Result<Vec<D>, ProjectError> {
        let next = &layout.chart;
        let n = next.plan.chart_resolution();
        let mut targets = vec![[0.; 3]; next.plan.sample_count()];
        // Interior control IDs occupy slots even though no boundary quad samples them.
        targets[..self.positions.len()].copy_from_slice(&self.positions);
        let mut changed = Vec::new();
        let resampled =
            (n != source.sampler.resolution()).then(|| next.repair_faces(&self.positions));
        let crosses = self
            .coordinates
            .iter()
            .flatten()
            .flatten()
            .any(|&x| !(0. ..=1.).contains(&x));
        let mut marked = crosses.then(|| vec![false; targets.len()]);
        for (f, face) in layout.faces.iter().enumerate() {
            let owner = face.quad.cell as usize;
            let parent = *source
                .face_index
                .get(&(self.parents[owner], face.side))
                .ok_or(ProjectError::Invalid("parent surface face"))?;
            let slots = HEX_FACES[face.side as usize];
            let axes =
                [slots[0] ^ slots[1], slots[0] ^ slots[3]].map(|bit| bit.trailing_zeros() as usize);
            let uv = slots.map(|s| {
                axes.map(|a| {
                    let x = self.coordinates[owner][s][a];
                    if slots[0] & (1 << a) != 0 {
                        1. - x
                    } else {
                        x
                    }
                })
            });
            if resampled
                .as_ref()
                .is_some_and(|faces| faces.binary_search(&f).is_ok())
                || uv != [[0., 0.], [1., 0.], [1., 1.], [0., 1.]]
            {
                changed.push(f);
            }
            let grid = next.plan.face_chart(f).unwrap();
            source
                .sampler
                .transfer_face(parent, uv, grid, n, &mut targets, marked.as_deref_mut())
                .ok_or(ProjectError::Invalid("incompatible surface fan"))?;
        }
        next.unfold(&mut targets, &changed)?;
        Ok(targets)
    }
    fn detail(
        &self,
        project: &CageProject,
        layout: &Layout,
        targets: &[D],
    ) -> Result<Value, ProjectError> {
        let next = &layout.chart;
        let base = next.plan.evaluate(&self.positions, &self.creases)?;
        let mut residual: Vec<_> = targets
            .iter()
            .zip(&base)
            .map(|(&a, &b)| sub(a, b))
            .collect();
        let displayed = match &project.frozen {
            Some(f) => std::borrow::Cow::Borrowed(f),
            None => std::borrow::Cow::Owned(project.boundary()?),
        };
        let mut detail = json!({"tangents":next.bound_tangents(&displayed,targets)?});
        if !self.panels.is_empty() || !project.live.rest_vertices.is_empty() {
            let mut offsets = vec![[0.; 3]; self.positions.len()];
            for face in &layout.faces {
                for id in face.quad.vertices.map(|i| i as usize) {
                    // Match the fitted-handle reconstruction used by the
                    // editor, including addition order at the chart corners.
                    offsets[id] = sub(add(base[id], residual[id], 1.), self.positions[id]);
                }
            }
            let fitted = next.plan.evaluate(&offsets, &self.creases)?;
            for (r, d) in residual.iter_mut().zip(fitted) {
                *r = sub(*r, d);
            }
            let rest: Vec<_> = self
                .positions
                .iter()
                .zip(&offsets)
                .map(|(&p, &d)| add(p, d, 1.))
                .collect();
            let panels: Vec<_> = project
                .live
                .panels
                .iter()
                .cloned()
                .chain(self.panels.iter().cloned())
                .collect();
            detail["controlOffsets"] = json!(offsets);
            detail["restVertices"] = json!(rest);
            detail["restCreases"] = crease_json(&self.creases);
            detail["panels"] = json!(next.inherited_panels(&panels, targets, &self.positions));
        }
        for (f, face) in layout.faces.iter().enumerate() {
            let flat: Vec<_> = next
                .plan
                .face_chart(f)
                .unwrap()
                .iter()
                .flat_map(|&id| residual[id as usize])
                .collect();
            detail[face_name(face.quad.vertices)] = json!(flat);
        }
        Ok(detail)
    }
}
fn inset_panels(sources: &[[u32; 4]], caps: &[[u32; 4]], fraction: f64) -> Vec<Panel> {
    let panel = |cap: Vec<u32>, border: Vec<u32>, faces| Panel {
        cap,
        border,
        faces,
        border_weight: (1. - fraction).powi(2),
        rest: [0.; 3],
        frame: None,
    };
    if sources.len() == 1 {
        return vec![panel(caps[0].to_vec(), sources[0].to_vec(), None)];
    }
    let mut owners: HashMap<_, Vec<usize>> = HashMap::new();
    let rims: Vec<_> = sources
        .iter()
        .enumerate()
        .map(|(i, ids)| {
            std::array::from_fn::<_, 4, _>(|j| {
                let e = edge(ids[j], ids[(j + 1) % 4]);
                owners.entry(e).or_default().push(i);
                e
            })
        })
        .collect();
    let mut used = vec![false; sources.len()];
    let mut result = Vec::new();
    for i in 0..caps.len() {
        if used[i] {
            continue;
        }
        used[i] = true;
        let mut group = vec![i];
        let mut border = Vec::new();
        let mut j = 0;
        while j < group.len() {
            for e in rims[group[j]] {
                let incident = &owners[&e];
                if incident.len() == 1 {
                    for id in e {
                        if !border.contains(&id) {
                            border.push(id);
                        }
                    }
                }
                for &k in incident {
                    if !used[k] {
                        used[k] = true;
                        group.push(k);
                    }
                }
            }
            j += 1;
        }
        let faces: Vec<_> = group.into_iter().map(|i| caps[i]).collect();
        let mut known = HashSet::new();
        let cap = faces
            .iter()
            .flatten()
            .filter(|&&id| known.insert(id))
            .copied()
            .collect();
        result.push(panel(cap, border, Some(faces)));
    }
    result
}
impl CageProject {
    /// Create a version-one document after insetting ordered boundary
    /// (cell, local side) pairs. `active` is an index into that selection.
    /// The resulting selected caps preserve the ordering and active member.
    pub fn inset_faces(
        &self,
        selection: &[Side],
        active: usize,
        fraction: f64,
    ) -> Result<String, ProjectError> {
        self.plan_inset(selection, active)?
            .preview(fraction)?
            .write()
    }
    /// Prepare one immutable source for a sequence of width proposals.
    pub fn plan_inset(
        &self,
        selection: &[Side],
        active: usize,
    ) -> Result<ProjectTopologyPlan<'_>, ProjectError> {
        if active >= selection.len() {
            return Err(ProjectError::Invalid("active inset face"));
        }
        let base = boundary_faces(self.positions.len(), &self.cells)?;
        let mut chosen = HashSet::new();
        if selection.iter().any(|side| !chosen.insert(side)) {
            return Err(ProjectError::Inset(crate::RegionInsetError::Duplicate));
        }
        let sources = selection
            .iter()
            .map(|&(owner, side)| {
                base.iter()
                    .find(|q| q.quad.cell as usize == owner && q.side == side)
                    .map(|q| q.quad.vertices)
                    .ok_or(ProjectError::Inset(crate::RegionInsetError::Select))
            })
            .collect::<Result<Vec<_>, _>>()?;
        let op = Operation::Inset {
            selection: selection.to_vec(),
            sources,
            active,
        };
        ProjectTopologyPlan::new(self, op)
    }
    fn place_inset(
        &self,
        selection: &[Side],
        sources: &[[u32; 4]],
        fraction: f64,
    ) -> Result<Replacement, ProjectError> {
        let mut positions = self.positions.clone();
        let mut creases = self.creases.clone();
        let (cells, parents, coordinates) = if let &[(i, side)] = selection {
            if self.cells.len() + 5 > 64 || positions.len() + 8 > 512 {
                return Err(ProjectError::Inset(crate::RegionInsetError::Limit));
            }
            let ids = self.cells[i];
            let split = HexInset::new(
                ids,
                &ids.map(|v| positions[v as usize]),
                positions.len() as u32,
                side as usize,
                fraction,
            )
            .map_err(|e| ProjectError::Inset(e.into()))?;
            positions.extend(split.positions);
            let mut cells = self.cells.clone();
            let mut parents: Vec<_> = (0..cells.len()).collect();
            let mut coords = vec![unit_corners(); cells.len()];
            cells[i] = split.cells[0];
            coords[i] = split.parent_coordinates[0];
            cells.extend_from_slice(&split.cells[1..]);
            coords.extend_from_slice(&split.parent_coordinates[1..]);
            parents.extend([i; 5]);
            (cells, parents, coords)
        } else {
            let selected: Vec<_> = selection.iter().map(|&(i, s)| (i, s as usize)).collect();
            let split = RegionInset::for_pose(
                &positions,
                &self.cells,
                &selected,
                fraction,
                self.live.freeform,
            )
            .map_err(ProjectError::Inset)?;
            positions.extend(split.added_vertices);
            (split.cells, split.parent_cells, split.parent_coordinates)
        };
        let caps: Vec<_> = selection
            .iter()
            .map(|&(i, side)| HEX_FACES[side as usize].map(|k| cells[i][k]))
            .collect();
        if selection.len() > 1 {
            let source_weights: BTreeMap<_, _> = creases
                .iter()
                .map(|e| (edge(e.vertices[0], e.vertices[1]), e.weight))
                .collect();
            let mut painted = HashSet::new();
            for (old, new) in sources.iter().zip(&caps) {
                for j in 0..4 {
                    let next = (j + 1) % 4;
                    if let Some(&w) = source_weights.get(&edge(old[j], old[next])) {
                        let pair = edge(new[j], new[next]);
                        if w > 0. && painted.insert(pair) {
                            creases.push(EdgeCrease {
                                vertices: pair,
                                weight: w,
                            });
                        }
                    }
                }
            }
        }
        let panels = inset_panels(sources, &caps, fraction);
        Ok(Replacement {
            panels,
            selection: caps.into_iter().map(|ids| ids.to_vec()).collect(),
            positions,
            cells,
            creases,
            parents,
            coordinates,
        })
    }
    /// Insert a sheet at a fraction measured from the first endpoint of a
    /// boundary edge. The new seed vertex becomes the active vertex.
    pub fn cut_loop(&self, seed: [u32; 2], fraction: f64) -> Result<String, ProjectError> {
        self.plan_cut_loop(seed)?.preview(fraction)?.write()
    }
    /// Prepare a loop slide, remembering the seed direction and parent charts.
    pub fn plan_cut_loop(&self, seed: [u32; 2]) -> Result<ProjectTopologyPlan<'_>, ProjectError> {
        let cage = HexCage::new(self.positions.len(), &self.cells)?;
        let outer = cage.faces().iter().any(|f| {
            let q = f.quad.vertices;
            (0..4).any(|j| edge(q[j], q[(j + 1) % 4]) == edge(seed[0], seed[1]))
        });
        if !outer {
            return Err(ProjectError::LoopCut(crate::LoopCutError::Edge));
        }
        let plan = cage.plan_loop_cut(seed).map_err(ProjectError::LoopCut)?;
        // A sheet can travel well beyond its seed. Check every parent it
        // actually cuts, even when the picked edge is far from a fold.
        if self.live.freeform {
            for owner in plan.cut_owners() {
                let parent = self.cells[owner];
                crate::validate_cell(&parent.map(|i| self.positions[i as usize]))
                    .map_err(|e| ProjectError::LoopCut(crate::LoopCutError::Cell(e)))?;
            }
        }
        ProjectTopologyPlan::new(self, Operation::Cut(plan))
    }
    fn place_cut(&self, plan: &LoopCut, fraction: f64) -> Result<Replacement, ProjectError> {
        let placed = plan
            .at_for_pose(&self.positions, fraction, self.live.freeform)
            .map_err(ProjectError::LoopCut)?;
        Ok(Replacement {
            panels: Vec::new(),
            selection: vec![vec![self.positions.len() as u32]],
            positions: placed.positions,
            cells: plan.cells().to_vec(),
            creases: plan
                .creases_after(&self.creases)
                .map_err(ProjectError::LoopCut)?,
            parents: plan.parent_cells().collect(),
            coordinates: placed.parent_coordinates,
        })
    }
}
enum Operation {
    Cut(LoopCut),
    Inset {
        selection: Vec<Side>,
        sources: Vec<[u32; 4]>,
        active: usize,
    },
}

/// Reusable source for an interactive inset-width or loop-slide gesture.
/// Each proposal starts at the original project, so a rejected edit can
/// be retried and an earlier valid preview can still be drawn or accepted.
pub struct ProjectTopologyPlan<'p> {
    project: &'p CageProject,
    source: ParentGuide,
    op: Operation,
    layout: Option<Arc<Layout>>,
}
impl<'p> ProjectTopologyPlan<'p> {
    fn new(project: &'p CageProject, op: Operation) -> Result<Self, ProjectError> {
        Ok(Self {
            project,
            source: ParentGuide::new(project)?,
            op,
            layout: None,
        })
    }
    /// Validate the cells and evaluate the on-surface cage for this fraction.
    /// The settled SDF is shared with the original project throughout the gesture.
    pub fn preview(&mut self, fraction: f64) -> Result<ProjectTopologyPreview<'p>, ProjectError> {
        let (edit, mode, active) = match &self.op {
            Operation::Cut(plan) => (
                self.project.place_cut(plan, fraction)?,
                ComponentMode::Vertex,
                0,
            ),
            Operation::Inset {
                selection,
                sources,
                active,
            } => (
                self.project.place_inset(selection, sources, fraction)?,
                ComponentMode::Face,
                *active,
            ),
        };
        // The placement routines checked every replacement at full strictness.
        // Recheck indices and numeric bounds over the whole assembled pose.
        validate_pose(&edit.positions, &edit.cells, self.project.live.freeform)?;
        let layout = if let Some(l) = self.layout.as_ref().filter(|l| l.cells == edit.cells) {
            l.clone()
        } else {
            Arc::new(edit.layout(self.project.live.freeform)?)
        };
        let samples = edit.sample(&self.source, &layout)?;
        self.layout = Some(layout.clone());
        Ok(ProjectTopologyPreview {
            project: self.project,
            edit,
            layout,
            samples,
            mode,
            active,
        })
    }
}

/// A validated proposal with both control and sampled surface coordinates.
/// Store it across subsequent proposals, or serialize it once the user accepts.
pub struct ProjectTopologyPreview<'p> {
    project: &'p CageProject,
    edit: Replacement,
    layout: Arc<Layout>,
    samples: Vec<D>,
    mode: ComponentMode,
    active: usize,
}
impl ProjectTopologyPreview<'_> {
    pub fn positions(&self) -> &[D] {
        &self.edit.positions
    }
    pub fn cells(&self) -> &[Cell] {
        &self.edit.cells
    }
    pub fn creases(&self) -> &[EdgeCrease] {
        &self.edit.creases
    }
    pub fn selected(&self) -> &[Vec<u32>] {
        &self.edit.selection
    }
    pub fn active(&self) -> usize {
        self.active
    }
    pub fn mode(&self) -> ComponentMode {
        self.mode
    }
    pub fn faces(&self) -> &[BoundaryFace] {
        &self.layout.faces
    }
    /// Row-major chart lookups through `face_chart` reference `samples()`.
    pub fn subdivision(&self) -> &SubdivisionPlan {
        &self.layout.chart.plan
    }
    pub fn samples(&self) -> &[D] {
        &self.samples
    }
    /// Local float32 positions of the overlay on the visible zero set.
    /// Reuse the source project's settled surface for every fraction.
    pub fn surface_points(
        &self,
        source_surface: &crate::CageSurface,
    ) -> Result<Vec<Option<crate::Point3>>, ProjectError> {
        Ok(source_surface.project_chart_samples(
            self.subdivision(),
            self.samples(),
            self.project.blend,
        )?)
    }
    /// World-space crossings for an editor with double-precision handles.
    pub fn surface_points_world(
        &self,
        source_surface: &crate::CageSurface,
    ) -> Result<Vec<Option<D>>, ProjectError> {
        Ok(self
            .surface_points(source_surface)?
            .into_iter()
            .map(|p| p.map(|v| source_surface.frame().to_world(v)))
            .collect())
    }
    /// Construct fitted charts and inherited tangent planes for this accepted
    /// proposal, preserve the frozen display and serialize the editable file.
    pub fn write(&self) -> Result<String, ProjectError> {
        let detail = self
            .edit
            .detail(self.project, &self.layout, &self.samples)?;
        let mode = match self.mode {
            ComponentMode::Face => "face",
            ComponentMode::Vertex => "vertex",
            ComponentMode::Edge => "edge",
        };
        let file = self.project.serialize_topology(
            self.positions(),
            self.cells(),
            self.creases(),
            Some(detail),
            (mode, self.edit.selection.clone(), self.active),
            true,
        )?;
        self.project.inherit_material_pins(
            file,
            self.cells(),
            &self.edit.parents,
            &self.edit.coordinates,
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn freeform_edits_preserve_a_remote_crossing_and_reject_an_affected_one() {
        let mut points = [[0., 3., 0.], [0., 0., 0.], [2., 0., 0.]]
            .into_iter()
            .flat_map(|offset| unit_corners().map(|p| add(p, offset, 1.)))
            .collect::<Vec<_>>();
        let cells: [Cell; 3] = [0, 8, 16].map(|base| std::array::from_fn(|i| base + i as u32));
        for id in [3, 7] {
            points[id][0] = -0.25;
        }
        let mut doc = json!({"format":"esper.cage","version":1,"model":{
            "verts":points, "cells":cells, "blend":0.18, "creases":{"0/2":0.6}, "pins":[0,2]
        }});
        assert!(CageProject::read(&doc.to_string()).is_err());
        doc["model"]["freeform"] = true.into();
        let p = CageProject::read(&doc.to_string()).unwrap();
        let before = p.boundary().unwrap().rows();
        let check = |file: String| {
            let next = CageProject::read(&file).unwrap();
            assert_eq!(&next.positions()[..8], &points[..8]);
            assert_eq!(next.cells()[0], cells[0]);
            assert_eq!(next.pinned_controls(), [0, 2]);
            assert_eq!(next.creases()[0].weight, 0.6);
            for c in &next.cells()[1..] {
                crate::validate_cell(&c.map(|i| next.positions()[i as usize])).unwrap();
            }
            let rows = next.boundary().unwrap().rows();
            if next.has_frozen_guide() {
                assert_eq!(rows, before);
            } else {
                let remote = |rows: &[[f32; 10]]| {
                    rows.iter()
                        .copied()
                        .filter(|r| r[0] == 0.)
                        .collect::<Vec<_>>()
                };
                assert_eq!(remote(&rows), remote(&before));
            }
            next
        };
        let split = check(p.cut_loop([8, 12], 0.4).unwrap());
        check(split.inset_faces(&[(1, 1), (2, 1)], 1, 0.25).unwrap());
        let inset = check(p.inset_faces(&[(1, 5)], 0, 0.25).unwrap());
        let plan = inset.plan_face_extrusion(&[(1, 5)], 0).unwrap();
        let preview = plan.boundary_at(0.3).unwrap();
        let grown = check(plan.write_at(0.3).unwrap());
        assert_eq!(preview.rows(), grown.boundary().unwrap().rows());
        let bridge = check(p.bridge_faces([(1, 1), (2, 0)]).unwrap());
        let weld = check(p.extrude_faces(&[(1, 1)], 0, Some(1.)).unwrap());
        assert_eq!(bridge.cells(), weld.cells());
        check(p.bridge_faces([(1, 4), (1, 5)]).unwrap());
        check(p.extrude_faces(&[(1, 5)], 0, Some(-0.3)).unwrap());
        check(p.extrude_faces(&[(1, 5)], 0, Some(-1.2)).unwrap());
        assert!(p.cut_loop([0, 4], 0.5).is_err());
        assert!(p.inset_faces(&[(0, 5)], 0, 0.25).is_err());
        assert!(p.extrude_faces(&[(0, 5)], 0, Some(0.3)).is_err());
        assert!(p.bridge_faces([(0, 4), (0, 5)]).is_err());
        assert!(p.extrude_faces(&[(1, 5)], 0, Some(1e-9)).is_err());
        assert_eq!(p.boundary().unwrap().rows(), before);
    }

    #[test]
    fn pinned_material_is_inherited_only_within_the_original_patch() {
        let cells = [std::array::from_fn(|i| i as u32)];
        let project = CageProject::from_cage(&unit_corners(), &cells, &[], 0.2).unwrap();
        let mut file: Value = serde_json::from_str(project.document()).unwrap();
        file["model"]["pins"] = serde_json::json!([0, 1, 2, 3]);
        let project = CageProject::read(&file.to_string()).unwrap();
        let mut moved = project.positions().to_vec();
        moved[1][0] += 0.05;
        assert!(project.evaluate_live(&moved, project.creases()).is_err());
        assert!(project
            .write_live(&moved, project.creases(), project.blend())
            .is_err());
        for edit in [
            project.cut_loop([0, 1], 0.4),
            project.inset_faces(&[(0, 4)], 0, 0.25),
        ] {
            let result = CageProject::read(&edit.unwrap()).unwrap();
            let expected: Vec<u32> = result
                .positions()
                .iter()
                .enumerate()
                .filter_map(|(i, p)| (p[2].abs() < 1e-10).then_some(i as u32))
                .collect();
            assert!(expected.len() > 4);
            assert_eq!(result.pinned_controls(), expected);
        }
        let grown = project.extrude_faces(&[(0, 4)], 0, Some(0.4)).unwrap();
        assert_eq!(
            CageProject::read(&grown).unwrap().pinned_controls(),
            [0, 1, 2, 3]
        );
    }
    #[test]
    fn native_lattice_can_be_authored_reopened_and_edited_without_an_editor_file() {
        let verts = unit_corners().map(|p| p.map(|x| 1.4 * x - 0.7));
        let cells = [std::array::from_fn(|i| i as u32)];
        let project = CageProject::from_cage(
            &verts,
            &cells,
            &[EdgeCrease {
                vertices: [1, 0],
                weight: 0.6,
            }],
            0.24,
        )
        .unwrap();
        let split = project.cut_loop([0, 1], 0.4).unwrap();
        let project = CageProject::read(&split).unwrap();
        assert_eq!(project.positions().len(), 12);
        assert_eq!(project.creases().len(), 2);
        let inset = project.inset_faces(&[(0, 5), (1, 5)], 1, 0.2).unwrap();
        let doc: Value = serde_json::from_str(&inset).unwrap();
        assert_eq!(doc["mode"], "face");
        assert_eq!(doc["active"], 1);
        assert_eq!(
            doc["model"]["frozen"]["vertices"].as_array().unwrap().len(),
            8
        );
        let p = CageProject::read(&inset).unwrap();
        let mut moved = p.positions().to_vec();
        for id in doc["selected"][1].as_array().unwrap() {
            moved[id.as_u64().unwrap() as usize][2] += 0.04;
        }
        let live = p.write_live(&moved, p.creases(), p.blend()).unwrap();
        assert!(!CageProject::read(&live).unwrap().has_frozen_guide());
    }
    #[test]
    fn preview_samples_match_saved_live_guide_and_survive_an_invalid_retry() {
        let p = CageProject::read(include_str!("review/concave-inset-before.esper")).unwrap();
        let mut plan = p.plan_inset(&[(0, 5), (1, 5), (2, 5)], 1).unwrap();
        let first = plan.preview(0.23).unwrap();
        let surface = p.surface().unwrap();
        let overlay = first.surface_points(&surface).unwrap();
        assert_eq!(overlay.len(), first.samples().len());
        assert!(overlay.iter().any(Option::is_none));
        assert!(overlay.iter().flatten().count() > 0);
        for &hit in overlay.iter().flatten() {
            assert!(surface.distance(hit).abs() < 0.002 * surface.voxel_size());
        }
        assert!(plan.preview(0.).is_err());
        let last = plan.preview(0.34).unwrap();
        for candidate in [first, last] {
            assert_eq!(candidate.mode(), ComponentMode::Face);
            assert_eq!(candidate.active(), 1);
            let text = candidate.write().unwrap();
            let accepted = CageProject::read(&text).unwrap();
            let points = accepted
                .live
                .points(accepted.positions(), accepted.creases())
                .unwrap();
            assert_eq!(points.len(), candidate.samples().len());
            for (actual, expected) in points.iter().zip(candidate.samples()) {
                assert!(actual
                    .iter()
                    .zip(expected)
                    .all(|(a, b)| (a - b).abs() < 1e-11));
            }
        }
        let mut slide = p.plan_cut_loop([0, 4]).unwrap();
        let first = slide.preview(0.3).unwrap();
        assert!(slide.preview(1.).is_err());
        let next = slide.preview(0.6).unwrap();
        assert_eq!(first.mode(), ComponentMode::Vertex);
        assert_eq!(next.cells(), first.cells());
        let vertex = first.selected()[0][0] as usize;
        assert_ne!(first.positions()[vertex], next.positions()[vertex]);
    }
    #[test]
    fn invalid_topology_proposals_leave_the_original_document_available() {
        let json = include_str!("review/orientation-oblique.esper");
        let p = CageProject::read(json).unwrap();
        assert!(p.inset_faces(&[(0, 5), (0, 5)], 1, 0.2).is_err());
        assert!(p.inset_faces(&[(0, 5)], 1, 0.2).is_err());
        assert!(p.inset_faces(&[(0, 5)], 0, 1.).is_err());
        assert!(p.cut_loop([1, 6], 0.5).is_err());
        assert!(p.cut_loop([0, 1], 0.).is_err());
        assert_eq!(p.document(), json);
    }
}
