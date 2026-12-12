//! Extrude a selected region of an authored surface, including inset detail.
//! All proposals are evaluated from the immutable source model.
use super::super::{crease_json, CageProject, EvaluatedBoundary, ProjectError};
use super::{add, cross, dot, key, mix, on_grid, sub, unit, Chart, Panel, D};
use crate::{
    native_cage::boundary_faces, BoundaryFace, EdgeCrease, HexCage, RegionExtrusion, HEX_FACES,
};
use std::{
    borrow::Cow,
    collections::{HashMap, HashSet},
    sync::OnceLock,
};

fn quad_normal(corners: [D; 4]) -> D {
    unit(cross(
        sub(corners[2], corners[0]),
        sub(corners[3], corners[1]),
    ))
}
fn extrusion_normal(chart: &Chart, points: &[D], face: usize, controls: &[D]) -> D {
    let q = chart.faces[face];
    let raw = quad_normal(q.vertices.map(|i| controls[i as usize]));
    let n = chart.plan.chart_resolution();
    let grid = chart.plan.face_chart(face).unwrap();
    let mut least = 1.0_f64;
    let mut sum = [0.; 3];
    for y in 0..n {
        for x in 0..n {
            let k = y * (n + 1) + x;
            let m = quad_normal([k, k + 1, k + n + 2, k + n + 1].map(|i| points[grid[i] as usize]));
            least = least.min(dot(m, raw));
            sum = add(sum, m, 1.);
        }
    }
    let t = ((0.45 - least) / 0.35).clamp(0., 1.);
    if t == 0. {
        return raw;
    }
    let aim = unit(sum);
    let alignment = dot(raw, aim);
    unit(add(
        raw,
        add(aim, raw, -alignment),
        t * t * (3. - 2. * t) / (1. + alignment).max(1.),
    ))
}

fn bilinear(points: [D; 4], u: f64, v: f64) -> D {
    mix(
        mix(points[0], points[1], u),
        mix(points[3], points[2], u),
        v,
    )
}

struct Skin {
    // Surface positions at zero distance and at the initial validated distance.
    origin: Vec<D>,
    target: Vec<D>,
    weights: Vec<f64>,
    first_new_cell: u32,
    roots: HashSet<u32>,
}
impl Skin {
    fn from_layer(
        project: &CageProject,
        old: &[D],
        sources: &[BoundaryFace],
        next: &Chart,
        faces: &[BoundaryFace],
        positions: &[D],
    ) -> Result<Self, ProjectError> {
        let first_new_cell = project.cells.len() as u32;
        let roots: HashSet<_> = sources.iter().flat_map(|f| f.quad.vertices).collect();
        let previous: HashMap<_, _> = project
            .live
            .faces
            .iter()
            .enumerate()
            .map(|(i, q)| (key(q.vertices), i))
            .collect();
        let old_n = project.live.plan.chart_resolution();
        let n = next.plan.chart_resolution();
        let count = next.plan.sample_count();
        let mut skin = Self {
            origin: vec![[0.; 3]; count],
            target: vec![[0.; 3]; count],
            weights: vec![0.; count],
            first_new_cell,
            roots,
        };
        for (f, face) in faces.iter().enumerate() {
            let indices = face.quad.vertices;
            let source = face
                .quad
                .cell
                .checked_sub(first_new_cell)
                .and_then(|i| sources.get(i as usize));
            let parent_vertices = source.map_or(indices, |s| s.quad.vertices);
            let parent = previous
                .get(&key(parent_vertices))
                .ok_or(ProjectError::Invalid("extrusion chart parent"))?;
            let previous_grid = project.live.plan.face_chart(*parent).unwrap();
            let uv_square = [[0., 0., 0.], [1., 0., 0.], [1., 1., 0.], [0., 1., 0.]];
            let mut uv = uv_square;
            let mut travel = [[0.; 3]; 4];
            if let Some(s) = source {
                let slots = HEX_FACES[s.side as usize];
                let bit = 1 << (s.side >> 1);
                for (j, slot) in HEX_FACES[face.side as usize].into_iter().enumerate() {
                    let root_slot = (slot & !bit) | (slots[0] & bit);
                    let corner = slots
                        .iter()
                        .position(|&k| k == root_slot)
                        .ok_or(ProjectError::Invalid("extrusion side"))?;
                    uv[j] = uv_square[corner];
                    travel[j] = sub(
                        positions[indices[j] as usize],
                        project.positions[parent_vertices[corner] as usize],
                    );
                }
            }
            let ring = indices.map(|i| f64::from(skin.roots.contains(&i)));
            for (j, &index) in next.plan.face_chart(f).unwrap().iter().enumerate() {
                let (u, v) = (
                    (j % (n + 1)) as f64 / n as f64,
                    (j / (n + 1)) as f64 / n as f64,
                );
                let xy = if source.is_some() {
                    bilinear(uv, u, v)
                } else {
                    [u, v, 0.]
                };
                let point = on_grid(old_n, xy[0], xy[1], |i| old[previous_grid[i] as usize]);
                let id = index as usize;
                skin.origin[id] = point;
                skin.target[id] = if source.is_some() {
                    add(point, bilinear(travel, u, v), 1.)
                } else {
                    point
                };
                let near = if source.is_some() {
                    1.
                } else {
                    (1. - v) * (ring[0] * (1. - u) + ring[1] * u)
                        + v * (ring[3] * (1. - u) + ring[2] * u)
                };
                skin.weights[id] = near * near * (3. - 2. * near);
            }
        }
        Ok(skin)
    }
    // Preserve at least one eighth of each old rim triangle's oriented area.
    // New walls are permitted to round across the old tangent plane unless
    // an actual chart intersection also occurs.
    fn rim_scale(&self, quads: &[crate::CageQuad], smooth: &[D], old_only: bool) -> f64 {
        let mut rows = Vec::new();
        for q in quads {
            if old_only && q.cell >= self.first_new_cell
                || q.vertices.iter().all(|&i| self.weights[i as usize] == 0.)
            {
                continue;
            }
            let [a, b, c, d] = q.vertices.map(|i| i as usize);
            for [b, c] in [[b, c], [c, d]] {
                let ab = sub(self.target[b], self.target[a]);
                let ac = sub(self.target[c], self.target[a]);
                let db = sub(sub(smooth[b], smooth[a]), ab);
                let dc = sub(sub(smooth[c], smooth[a]), ac);
                rows.extend([ab, ac, db, dc].into_iter().flatten().map(|x| x as f32));
            }
        }
        f64::from(crate::extrusion::rim_scale(&rows))
    }
    fn rounded(&self, chart: &Chart, creases: &[EdgeCrease]) -> Result<Vec<D>, ProjectError> {
        let first = chart.plan.first_refinement_count();
        let mut smooth = chart
            .plan
            .evaluate_from_first_refinement(&self.target[..first], creases)?;
        for (i, p) in smooth.iter_mut().enumerate() {
            *p = mix(self.target[i], *p, self.weights[i]);
        }
        let quads = chart.plan.quads();
        let mut scale = self.rim_scale(quads, &smooth, true);
        let blended = |t: f64| -> Vec<D> {
            if t == 1. {
                smooth.clone()
            } else {
                self.target
                    .iter()
                    .zip(&smooth)
                    .map(|(&p, &q)| mix(p, q, t))
                    .collect()
            }
        };
        let rim = chart
            .faces
            .iter()
            .enumerate()
            .filter(|(_, q)| {
                q.cell >= self.first_new_cell || q.vertices.iter().any(|i| self.roots.contains(i))
            })
            .map(|(i, _)| i)
            .collect::<Vec<_>>();
        let mut result = blended(scale);
        let folds = chart.folded(&result, &rim);
        if folds.is_empty() {
            return Ok(result);
        }
        let per_face = chart.plan.chart_resolution().pow(2);
        for i in folds {
            if chart.faces[i].cell >= self.first_new_cell {
                scale = scale.min(self.rim_scale(
                    &quads[i * per_face..(i + 1) * per_face],
                    &smooth,
                    false,
                ));
            }
        }
        loop {
            result = blended(scale);
            if chart.folded(&result, &rim).is_empty() {
                return Ok(result);
            }
            if scale == 0. {
                return Err(ProjectError::Fold);
            }
            scale = if scale > 0.03125 { scale * 0.5 } else { 0. };
        }
    }
}

// Every offset sample is affine on either side of the starting thickness.
// Binding the tangents and fitting the rounded rim belong to the plan. A
// distance drag reuses them until the host accepts one result.
struct FittedLayer {
    offsets: Vec<D>,
    start_rest: Vec<D>,
    panels: Vec<Panel>,
    residual: Vec<D>,
    short: Vec<D>,
    long: Vec<D>,
    affected: Vec<bool>,
}
impl FittedLayer {
    fn new(
        source: &CageProject,
        chart: &mut Chart,
        frame: &RegionExtrusion,
        creases: &[EdgeCrease],
        initial: &[D],
        old: &[D],
        skin: Skin,
    ) -> Result<Self, ProjectError> {
        let smooth = skin.rounded(chart, creases)?;
        let mut offsets = source.live.control_offsets.clone();
        offsets.resize(initial.len(), [0.; 3]);
        let mut displacement = vec![[0.; 3]; initial.len()];
        for corner in frame.corners() {
            let (root, tip) = (corner.source as usize, corner.cap as usize);
            offsets[tip] = offsets[root];
            displacement[tip] = sub(initial[tip], initial[root]);
        }
        let start_rest = initial
            .iter()
            .zip(&offsets)
            .map(|(&p, &d)| add(p, d, 1.))
            .collect::<Vec<_>>();
        let base = chart.plan.evaluate(&start_rest, creases)?;
        let base_change = chart.plan.evaluate(&displacement, creases)?;
        let source_guide = source
            .live
            .boundary_in_frame(old, crate::SurfaceFrame::for_positions(&source.positions))?;
        chart.tangents = chart.bind_words(&source_guide, &skin.origin)?;
        let panels = chart.inherited_panels(&source.live.panels, &smooth, initial);
        let residual = smooth.iter().zip(&base).map(|(&p, &b)| sub(p, b)).collect();
        let mut short = Vec::with_capacity(smooth.len());
        let mut long = Vec::with_capacity(smooth.len());
        for i in 0..smooth.len() {
            let from = add(skin.origin[i], base_change[i], 1.);
            short.push(sub(smooth[i], from));
            long.push(sub(skin.target[i], from));
        }
        let affected = (0..chart.faces.len())
            .map(|f| {
                chart.plan.face_chart(f).unwrap().iter().any(|&id| {
                    let i = id as usize;
                    short[i].iter().chain(&long[i]).any(|v| v.abs() > 1e-13)
                })
            })
            .collect();
        Ok(Self {
            offsets,
            start_rest,
            panels,
            residual,
            short,
            long,
            affected,
        })
    }
    fn rest_at(&self, positions: &[D], frame: &RegionExtrusion) -> Vec<D> {
        let mut rest = self.start_rest.clone();
        for corner in frame.corners() {
            let (root, tip) = (corner.source as usize, corner.cap as usize);
            rest[tip] = add(rest[root], sub(positions[tip], positions[root]), 1.);
        }
        rest
    }
    fn residual_at(&self, face: usize, sample: usize, ratio: f64) -> D {
        let start = self.residual[sample];
        if ratio == 1. || !self.affected[face] {
            return start;
        }
        let slope = if ratio < 1. {
            self.short[sample]
        } else {
            self.long[sample]
        };
        add(start, slope, ratio - 1.)
    }
    fn write(
        &self,
        chart: &Chart,
        creases: &[EdgeCrease],
        rest: &[D],
        ratio: f64,
    ) -> serde_json::Value {
        let mut detail = serde_json::json!({
            "controlOffsets":self.offsets, "restVertices":rest, "restCreases":crease_json(creases),
            "panels":self.panels, "tangents":chart.tangent_map()
        });
        for (f, face) in chart.faces.iter().enumerate() {
            let data = chart
                .plan
                .face_chart(f)
                .unwrap()
                .iter()
                .flat_map(|&id| self.residual_at(f, id as usize, ratio))
                .collect::<Vec<_>>();
            let [a, b, c, d] = key(face.vertices);
            detail[format!("{a}/{b}/{c}/{d}")] = serde_json::json!(data);
        }
        detail
    }
    fn boundary(
        &self,
        chart: &Chart,
        creases: &[EdgeCrease],
        rest: &[D],
        ratio: f64,
        positions: &[D],
    ) -> Result<EvaluatedBoundary, ProjectError> {
        let mut points = chart.plan.evaluate(rest, creases)?;
        // Accumulate seam contributions in the same face order as reopening
        // the authored file. A residual is shared by up to four charts.
        let mut sums = vec![([0.; 3], 0usize); points.len()];
        for f in 0..chart.faces.len() {
            for &id in chart.plan.face_chart(f).unwrap() {
                let i = id as usize;
                sums[i].0 = add(sums[i].0, self.residual_at(f, i, ratio), 1.);
                sums[i].1 += 1;
            }
        }
        for (p, (sum, n)) in points.iter_mut().zip(sums) {
            if n > 0 {
                *p = add(*p, sum.map(|x| x / n as f64), 1.);
            }
        }
        chart.unfold(&mut points, &chart.repair_faces(positions))?;
        let mut boundary =
            chart.boundary_in_frame(&points, crate::SurfaceFrame::for_positions(positions))?;
        if chart.freeform {
            chart.orient_shells(positions, &points, &mut boundary);
        }
        Ok(boundary)
    }
}

/// A reusable extrusion from an immutable project. The ordinary cap layer
/// can transition to a welded bridge, inward recess, or tunnel as the signed
/// distance changes. Request `cage_at` for its distance-dependent topology.
pub struct ProjectExtrusionPlan<'p> {
    source: &'p CageProject,
    frame: RegionExtrusion,
    active: usize,
    initial_distance: f64,
    cells: Vec<[u32; 8]>,
    creases: Vec<EdgeCrease>,
    chart: Chart,
    fit: Option<FittedLayer>,
    selection: Vec<(usize, u8)>,
    contact: Option<crate::ExtrusionContact>,
    contact_arrival: f64,
    welded: OnceLock<String>,
}
impl ProjectExtrusionPlan<'_> {
    fn contact_document(&self, distance: f64) -> Result<Option<Cow<'_, str>>, ProjectError> {
        if !distance.is_finite() {
            return Err(ProjectError::Invalid("extrusion distance"));
        }
        if distance == 0. {
            return Ok(Some(Cow::Borrowed(self.source.document())));
        }
        if distance < 0. {
            let &[source] = self.selection.as_slice() else {
                return Err(ProjectError::Invalid(
                    "inward extrusion requires one exterior face",
                ));
            };
            let (file, _, _) = self.source.inward_extrude_face(source, distance)?;
            return Ok(Some(Cow::Owned(file)));
        }
        let Some(hit) = self
            .contact
            .as_ref()
            .filter(|_| distance >= self.contact_arrival)
        else {
            return Ok(None);
        };
        if self.welded.get().is_none() {
            let ends = hit.pairs.as_flattened();
            let old = boundary_faces(self.source.positions.len(), &self.source.cells)?;
            let doc = self.source.bridge_span(&old, ends)?;
            // Concurrent hosts can evaluate the same immutable proposal.
            let _ = self.welded.set(doc);
        }
        Ok(Some(Cow::Borrowed(self.welded.get().unwrap())))
    }
    /// First positive proposal, shortened to the weld when it reaches a target.
    pub fn initial_distance(&self) -> f64 {
        self.contact.as_ref().map_or(self.initial_distance, |hit| {
            hit.distance.min(self.initial_distance)
        })
    }
    /// Positive distance and the paired endpoints of a possible weld.
    pub fn outward_contact(&self) -> Option<&crate::ExtrusionContact> {
        self.contact.as_ref()
    }
    /// Full editable cage and serialized selection at this signed distance.
    pub fn cage_at(&self, distance: f64) -> Result<CageProject, ProjectError> {
        CageProject::read(&self.write_at(distance)?)
    }
    /// Fixed connectivity of the positive, freely extruded layer before contact.
    pub fn cells(&self) -> &[[u32; 8]] {
        &self.cells
    }
    /// Active caps of the freely extruded layer before contact.
    pub fn caps(&self) -> &[BoundaryFace] {
        self.frame.caps()
    }
    pub fn creases(&self) -> &[EdgeCrease] {
        &self.creases
    }
    /// Full editable control positions, including the attached layer.
    pub fn positions_at(&self, distance: f64) -> Result<Vec<D>, ProjectError> {
        if let Some(doc) = self.contact_document(distance)? {
            return Ok(CageProject::read(&doc)?.positions);
        }
        self.layer_positions(distance)
    }
    fn layer_positions(&self, distance: f64) -> Result<Vec<D>, ProjectError> {
        let mut points = self.source.positions.clone();
        points.extend(
            self.frame
                .positions_at(distance)
                .map_err(ProjectError::Extrusion)?,
        );
        Ok(points)
    }
    /// Evaluate a candidate thickness in memory for rendering or SDF baking.
    pub fn boundary_at(&self, distance: f64) -> Result<EvaluatedBoundary, ProjectError> {
        if let Some(doc) = self.contact_document(distance)? {
            return CageProject::read(&doc)?.boundary();
        }
        let points = self.layer_positions(distance)?;
        if let Some(fit) = &self.fit {
            let rest = fit.rest_at(&points, &self.frame);
            fit.boundary(
                &self.chart,
                &self.creases,
                &rest,
                distance / self.initial_distance,
                &points,
            )
        } else {
            self.chart.evaluate(&points, &self.creases)
        }
    }
    /// Save a validated distance and make the new caps the active selection.
    pub fn write_at(&self, distance: f64) -> Result<String, ProjectError> {
        if let Some(doc) = self.contact_document(distance)? {
            return Ok(doc.into_owned());
        }
        let points = self.layer_positions(distance)?;
        let detail = if let Some(fit) = &self.fit {
            let rest = fit.rest_at(&points, &self.frame);
            let ratio = distance / self.initial_distance;
            fit.boundary(&self.chart, &self.creases, &rest, ratio, &points)?;
            Some(fit.write(&self.chart, &self.creases, &rest, ratio))
        } else {
            None
        };
        let selected = self
            .caps()
            .iter()
            .map(|f| f.quad.vertices.to_vec())
            .collect();
        self.source.serialize_topology(
            &points,
            &self.cells,
            &self.creases,
            detail,
            ("face", selected, self.active),
            false,
        )
    }
}

impl CageProject {
    /// Capture one source cage and fit the new walls and rim. The selection
    /// contains (cell, local side) pairs; active indexes that selection.
    pub fn plan_face_extrusion(
        &self,
        selection: &[(usize, u8)],
        active: usize,
    ) -> Result<ProjectExtrusionPlan<'_>, ProjectError> {
        if selection.is_empty() || active >= selection.len() {
            return Err(ProjectError::Invalid("active face"));
        }
        let cage = HexCage::new(self.positions.len(), &self.cells)?;
        let face_index: HashMap<_, _> = cage
            .faces()
            .iter()
            .enumerate()
            .map(|(i, f)| ((f.quad.cell as usize, f.side), i))
            .collect();
        let ids = selection
            .iter()
            .map(|s| {
                face_index
                    .get(s)
                    .copied()
                    .ok_or(ProjectError::Invalid("extrusion face"))
            })
            .collect::<Result<Vec<_>, _>>()?;
        let sources = ids.iter().map(|&i| cage.faces()[i]).collect::<Vec<_>>();
        let old = self
            .live
            .has_detail
            .then(|| self.live.points(&self.positions, &self.creases))
            .transpose()?;
        let normals = old.as_ref().map(|p| {
            ids.iter()
                .map(|&i| extrusion_normal(&self.live, p, i, &self.positions))
                .collect::<Vec<_>>()
        });
        let sides = selection
            .iter()
            .map(|&(ci, side)| (ci, usize::from(side)))
            .collect::<Vec<_>>();
        let frame = cage
            .plan_extrusion_for_pose(
                &self.positions,
                &sides,
                normals.as_deref(),
                &self.creases,
                self.live.freeform,
            )
            .map_err(ProjectError::Extrusion)?;
        let (initial_distance, initial_caps) =
            frame.initial_preview().map_err(ProjectError::Extrusion)?;
        let rays: HashMap<_, _> = frame
            .corners()
            .iter()
            .map(|c| (c.cap, c.direction))
            .collect();
        let directions: Vec<_> = frame
            .caps()
            .iter()
            .map(|f| f.quad.vertices.map(|id| rays[&id]))
            .collect();
        let contact = cage.extrusion_contact_for_pose(
            &self.positions,
            selection,
            &directions,
            self.live.freeform,
        );
        let contact_arrival = contact.as_ref().map_or(f64::INFINITY, |hit| {
            hit.arrival(&self.positions, &self.cells)
        });

        let mut initial = self.positions.clone();
        initial.extend(initial_caps);
        let mut creases = self.creases.clone();
        creases.extend_from_slice(frame.added_creases());
        let mut cells = self.cells.clone();
        cells.extend_from_slice(frame.added_cells());
        let faces = boundary_faces(initial.len(), &cells)?;
        let mut chart = Chart::from_document(
            initial.len(),
            faces.iter().map(|f| f.quad).collect(),
            None,
            self.live.freeform,
        )?;
        let fit = if let Some(old) = old {
            let skin = Skin::from_layer(self, &old, &sources, &chart, &faces, &initial)?;
            Some(FittedLayer::new(
                self, &mut chart, &frame, &creases, &initial, &old, skin,
            )?)
        } else {
            None
        };
        Ok(ProjectExtrusionPlan {
            source: self,
            frame,
            active,
            initial_distance,
            cells,
            creases,
            chart,
            fit,
            contact,
            contact_arrival,
            welded: OnceLock::new(),
            selection: selection.to_vec(),
        })
    }
    /// Extrude and save in one step. None uses the initial validated thickness.
    pub fn extrude_faces(
        &self,
        selection: &[(usize, u8)],
        active: usize,
        distance: Option<f64>,
    ) -> Result<String, ProjectError> {
        if let Some(d) = distance.filter(|&d| d < 0.) {
            if active != 0 || selection.len() != 1 {
                return Err(ProjectError::Invalid(
                    "inward extrusion requires one exterior face",
                ));
            }
            return self.inward_extrude_face(selection[0], d).map(|p| p.0);
        }
        let plan = self.plan_face_extrusion(selection, active)?;
        plan.write_at(distance.unwrap_or(plan.initial_distance()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn separated_boxes(gap: f64) -> CageProject {
        let p: Vec<D> = (0..16)
            .map(|i| {
                [
                    (i & 1) as f64 + (i / 8) as f64 * (1. + gap),
                    ((i >> 1) & 1) as f64,
                    ((i >> 2) & 1) as f64,
                ]
            })
            .collect();
        let cells = [0, 8].map(|base| std::array::from_fn(|i| base + i as u32));
        CageProject::from_cage(&p, &cells, &[], 0.24).unwrap()
    }
    #[test]
    fn typed_distance_welds_at_world_coordinate_precision_and_reopens_before_contact() {
        let gap = 0.1;
        let original = separated_boxes(gap);
        let positions: Vec<_> = original
            .positions()
            .iter()
            .map(|p| [p[0] + 65536., p[1], p[2]])
            .collect();
        let project = CageProject::from_cage(&positions, original.cells(), &[], 0.24).unwrap();
        let plan = project.plan_face_extrusion(&[(0, 1)], 0).unwrap();
        assert!(plan.outward_contact().unwrap().distance > gap);
        assert_eq!(plan.cage_at(gap - 1e-8).unwrap().positions().len(), 20);
        assert_eq!(plan.cage_at(gap).unwrap().positions().len(), 16);
        assert_eq!(plan.cage_at(gap - 1e-8).unwrap().positions().len(), 20);
    }
    #[test]
    fn signed_extrusion_welds_only_at_contact_and_reopens_with_coherent_topology() {
        let p = separated_boxes(2.);
        let plan = p.plan_face_extrusion(&[(0, 1)], 0).unwrap();
        let hit = plan.outward_contact().unwrap();
        assert_eq!(hit.distance, 2.);
        let ordinary = plan.cage_at(1.99).unwrap();
        assert_eq!(ordinary.positions().len(), 20);
        let at = plan.cage_at(2.).unwrap();
        assert_eq!(at.positions(), p.positions());
        assert_eq!(plan.positions_at(2.).unwrap(), at.positions());
        assert_eq!(at.cells().len(), 3);
        assert_eq!(at.document(), plan.write_at(20.).unwrap());
        assert!(at.surface().unwrap().distance_world([2., 0.5, 0.5]) < 0.);
        assert_eq!(
            plan.boundary_at(20.).unwrap().rows(),
            at.boundary().unwrap().rows()
        );
        let doc: serde_json::Value = serde_json::from_str(at.document()).unwrap();
        assert_eq!(doc["selected"].as_array().unwrap().len(), 4);
        assert_eq!(plan.write_at(0.).unwrap(), p.document());
        assert_eq!(plan.cage_at(0.7).unwrap().positions().len(), 20);
        let two = p.plan_face_extrusion(&[(1, 0), (0, 1)], 0).unwrap();
        assert_eq!(two.outward_contact().unwrap().distance, 1.);
        assert_eq!(two.cage_at(0.99).unwrap().cells().len(), 4);
        assert_eq!(two.write_at(1.).unwrap(), at.document());
    }
    #[test]
    fn automatic_extrusion_stops_at_a_target_inside_the_initial_step() {
        let p = separated_boxes(0.5);
        for (ends, expected) in [(vec![(0, 1)], 0.5), (vec![(0, 1), (1, 0)], 0.25)] {
            let plan = p.plan_face_extrusion(&ends, 0).unwrap();
            assert_eq!(plan.initial_distance(), expected);
            let doc = p.extrude_faces(&ends, 0, None).unwrap();
            assert_eq!(doc, p.extrude_faces(&ends, 0, Some(2.)).unwrap());
            assert_eq!(plan.cage_at(expected).unwrap().positions(), p.positions());
        }
    }

    #[test]
    fn planned_region_distances_reopen_with_the_same_field_guide() {
        let text = include_str!("review/concave-inset-after.esper");
        let doc: serde_json::Value = serde_json::from_str(text).unwrap();
        let project = CageProject::read(text).unwrap();
        let old = project.boundary().unwrap().rows();
        let faces = boundary_faces(project.positions.len(), project.cells()).unwrap();
        let chosen: Vec<[u32; 4]> = serde_json::from_value(doc["selected"].clone()).unwrap();
        let sides = chosen
            .into_iter()
            .map(|q| {
                let f = faces
                    .iter()
                    .find(|f| key(f.quad.vertices) == key(q))
                    .unwrap();
                (f.quad.cell as usize, f.side)
            })
            .collect::<Vec<_>>();
        let plan = project.plan_face_extrusion(&sides, 1).unwrap();
        assert_eq!(plan.caps().len(), sides.len());
        assert_eq!(plan.cells().len(), project.cells().len() + sides.len());
        for d in [plan.initial_distance(), 0.16, 0.83, 0.22] {
            let preview = plan.boundary_at(d).unwrap();
            let result = CageProject::read(&plan.write_at(d).unwrap()).unwrap();
            let saved = result.boundary().unwrap();
            assert_eq!(plan.positions_at(d).unwrap(), result.positions());
            assert_eq!(preview.rows(), saved.rows());
            assert_eq!(preview.tangents, saved.tangents);
            assert!(!result.has_frozen_guide());
        }
        assert!(plan.boundary_at(-1.).is_err());
        assert!(plan.write_at(f64::NAN).is_err());
        assert_eq!(project.boundary().unwrap().rows(), old);
        assert!(project.has_frozen_guide());
    }
}
