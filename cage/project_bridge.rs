//! Carry the live displacement on surviving charts through a joined topology.
use super::super::{crease_json, CageProject, ProjectError};
use super::{add, key, mix, on_grid, sub, Chart, D};
use crate::{native_cage::boundary_faces, BoundaryFace, HEX_FACES};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashSet};
#[path = "project_pocket.rs"]
mod pocket;
#[path = "project_stitch.rs"]
mod stitch;
#[path = "project_tunnel.rs"]
mod tunnel;

const UV: [D; 4] = [[0., 0., 0.], [1., 0., 0.], [1., 1., 0.], [0., 1., 0.]];

fn bilinear(p: [D; 4], u: f64, v: f64) -> D {
    mix(mix(p[0], p[1], u), mix(p[3], p[2], u), v)
}

impl CageProject {
    /// Join two exterior (cell, local side) addresses and serialize the new
    /// live pose. The source document stays available for undo. The new
    /// cell's exterior wall faces become the selection in local side order.
    pub fn bridge_faces(&self, selection: [(usize, u8); 2]) -> Result<String, ProjectError> {
        self.bridge_face_islands(&selection)
    }

    /// Join two equally sized, compatibly arranged face islands. The whole
    /// layer is validated before any topology or chart data is serialized.
    pub fn bridge_face_islands(&self, selection: &[(usize, u8)]) -> Result<String, ProjectError> {
        let old = boundary_faces(self.positions.len(), &self.cells)?;
        if let &[first, second] = selection {
            match crate::tunnel::plan_for_pose(
                &self.positions,
                &self.cells,
                [first, second],
                0.5,
                self.live.freeform,
            ) {
                Ok(tunnel) => return self.write_tunnel(&old, &tunnel),
                Err(crate::TunnelError::Column) => {
                    if let Some(pairs) = crate::tunnel::flush_route(
                        &self.positions,
                        &self.cells,
                        &old,
                        [first, second],
                    )
                    .map_err(ProjectError::Tunnel)?
                    {
                        return self.tunnel_across_flush_interfaces([first, second], &pairs);
                    }
                }
                Err(e) => return Err(ProjectError::Tunnel(e)),
            }
        }
        match self.bridge_span(&old, selection) {
            Err(original @ ProjectError::Bridge(_)) => match self.stitch_faces(selection) {
                Err(ProjectError::Bridge(_)) => Err(original),
                result => result,
            },
            result => result,
        }
    }

    pub(super) fn bridge_span(
        &self,
        old: &[BoundaryFace],
        selection: &[(usize, u8)],
    ) -> Result<String, ProjectError> {
        let span = crate::bridge::plan_span(
            &self.positions,
            &self.cells,
            old,
            selection,
            self.live.freeform,
        )
        .map_err(ProjectError::Bridge)?;
        let mut cells = self.cells.clone();
        let owner = cells.len() as u32;
        let layer = span.layer;
        cells.extend_from_slice(&layer);
        let faces = span.boundary;
        let adjacent = crate::bridge::side_contacts(&self.positions, &faces, self.cells.len());
        let chart = Chart::from_document(
            self.positions.len(),
            faces.iter().map(|f| f.quad).collect(),
            None,
            self.live.freeform,
        )?;
        let detail = if self.live.has_detail {
            Some(self.bridge_detail(&chart, &faces, &layer)?)
        } else if self.frozen.is_some() {
            return Err(ProjectError::BridgeDetail(
                "This frozen project has no editable surface charts to carry across a bridge.",
            ));
        } else {
            None
        };
        let selected = faces
            .iter()
            .filter(|f| f.quad.cell >= owner)
            .map(|f| f.quad.vertices.to_vec())
            .collect();
        let fitted = self.write_bridge(
            &self.positions,
            &cells,
            &chart,
            &self.creases,
            detail,
            selected,
        )?;
        let attachments: Vec<_> = selection
            .iter()
            .map(|&(owner, side)| crate::HEX_FACES[side as usize].map(|i| self.cells[owner][i]))
            .collect();
        let fitted = crate::project::junction_settings::mark_attachments(
            &fitted,
            &attachments,
            self.positions.len(),
            &cells,
        )?;
        if adjacent.is_empty() {
            return Ok(fitted);
        }
        Self::read(&fitted)?.stitch_face_pairs(&adjacent, Some(self.cells.len()))
    }

    fn write_bridge(
        &self,
        positions: &[D],
        cells: &[[u32; 8]],
        chart: &Chart,
        creases: &[crate::EdgeCrease],
        detail: Option<Value>,
        selected: Vec<Vec<u32>>,
    ) -> Result<String, ProjectError> {
        // Reconstruct the fitted chart just as the file reader will. Averaging
        // the serialized residuals along shared edges and packing float32
        // samples can collapse a triangle even when every hex is valid.
        let fitted;
        let output = if let Some(data) = &detail {
            use serde::Deserialize;
            fitted = Chart::build(
                chart.plan.clone(),
                chart.faces.clone(),
                Some(super::Detail::deserialize(data).map_err(ProjectError::Json)?),
                self.live.freeform,
            )?;
            &fitted
        } else {
            chart
        };
        let boundary = output.evaluate(positions, creases)?;
        crate::surface::guide::validate_bridge_guide(&boundary.triangles).map_err(|error| {
            ProjectError::BridgeDetail(match error {
                crate::SurfaceError::EmptyInterior => {
                    "The fitted bridge would leave no positive enclosed volume."
                }
                _ => "This bridge would produce a degenerate or nonfinite surface triangle.",
            })
        })?;
        self.serialize_topology(
            positions,
            cells,
            creases,
            detail,
            ("face", selected, 0),
            false,
        )
    }

    fn check_bridge_panels(&self, next: &Chart) -> Result<HashSet<[u32; 4]>, ProjectError> {
        let remaining: HashSet<_> = next.faces.iter().map(|q| key(q.vertices)).collect();
        // A multi-face inset stores one shared border and motion frame.
        // Splitting that panel silently would change its deformation behavior.
        for panel in &self.live.panels {
            if let Some(caps) = &panel.faces {
                let survivors = caps
                    .iter()
                    .filter(|q| remaining.contains(&key(**q)))
                    .count();
                if survivors != 0 && survivors != caps.len() {
                    return Err(ProjectError::BridgeDetail("The bridge would consume part of a connected inset panel. Choose faces outside that panel or a single-face inset."));
                }
            }
        }
        Ok(remaining)
    }

    fn bridge_detail(
        &self,
        next: &Chart,
        faces: &[BoundaryFace],
        layer: &[[u32; 8]],
    ) -> Result<Value, ProjectError> {
        let remaining = self.check_bridge_panels(next)?;
        let previous: BTreeMap<_, _> = self
            .live
            .faces
            .iter()
            .enumerate()
            .map(|(i, q)| (key(q.vertices), i))
            .collect();
        let rest = if self.live.control_offsets.is_empty() {
            self.positions.clone()
        } else {
            self.positions
                .iter()
                .zip(&self.live.control_offsets)
                .map(|(&p, &d)| add(p, d, 1.))
                .collect()
        };
        let old_points = self.live.points(&self.positions, &self.creases)?;
        let old_base = self.live.plan.evaluate(&rest, &self.creases)?;
        let displacement: Vec<_> = old_points
            .iter()
            .zip(&old_base)
            .map(|(&p, &b)| sub(p, b))
            .collect();
        let old_n = self.live.plan.chart_resolution();
        let n = next.plan.chart_resolution();
        let authored: HashSet<_> = self
            .live
            .faces
            .iter()
            .zip(self.live.tangents.chunks_exact(2 * old_n * old_n))
            .filter(|(face, words)| {
                remaining.contains(&key(face.vertices))
                    && words.iter().flatten().any(|&word| word != 0)
            })
            .map(|(face, _)| name(face.vertices))
            .collect();
        let base = next.plan.evaluate(&rest, &self.creases)?;
        let mut guide = base.clone();
        let mut reference = (n != old_n && !authored.is_empty()).then(|| base.clone());
        let mut retained = vec![false; guide.len()];
        let rim = layer.iter().flatten().copied().collect::<HashSet<_>>();
        let mut weights = vec![0.; guide.len()];
        let sample = |f: usize, uv: D, source: &[D]| {
            let grid = self.live.plan.face_chart(f).unwrap();
            on_grid(old_n, uv[0], uv[1], |k| source[grid[k] as usize])
        };
        for (f, face) in faces.iter().enumerate() {
            let old = previous.get(&key(face.quad.vertices));
            let corners = face
                .quad
                .vertices
                .map(|id| [f64::from(rim.contains(&id)), 0., 0.]);
            // Each new wall connects an edge from each consumed cap. Sample
            // the two curves in the source charts' own winding and blend
            // their authored displacement along each connecting rail.
            let wall = old.is_none().then(|| {
                let bridge = layer[face.quad.cell as usize - self.cells.len()];
                let end_faces =
                    [4, 5].map(|side| previous[&key(HEX_FACES[side].map(|s| bridge[s]))]);
                let slots = HEX_FACES[face.side as usize];
                let cap_uv = [0, 1].map(|end| {
                    slots.map(|slot| {
                        let id = bridge[(slot & 3) + 4 * end];
                        let corner = self.live.faces[end_faces[end]]
                            .vertices
                            .iter()
                            .position(|&v| v == id)
                            .unwrap();
                        UV[corner]
                    })
                });
                (end_faces, cap_uv, slots.map(|s| [(s >> 2) as f64, 0., 0.]))
            });
            for (j, &id) in next.plan.face_chart(f).unwrap().iter().enumerate() {
                let u = (j % (n + 1)) as f64 / n as f64;
                let v = (j / (n + 1)) as f64 / n as f64;
                let id = id as usize;
                let t = bilinear(corners, u, v)[0];
                weights[id] = t * t * (3. - 2. * t);
                let delta = if let Some(&source) = old {
                    retained[id] = true;
                    if let Some(reference) = &mut reference {
                        reference[id] = sample(source, [u, v, 0.], &old_points);
                    }
                    sample(source, [u, v, 0.], &displacement)
                } else {
                    // Existing faces precede the appended cell's walls. A
                    // notch can already have an authored longitudinal rail.
                    if retained[id] {
                        continue;
                    }
                    let (end_faces, ends, travel) = wall.as_ref().unwrap();
                    let [a, b] = [0, 1]
                        .map(|i| sample(end_faces[i], bilinear(ends[i], u, v), &displacement));
                    mix(a, b, bilinear(*travel, u, v)[0])
                };
                guide[id] = add(base[id], delta, 1.);
            }
        }
        // The transported relief was fitted to two separate lips. Subdivide
        // that relief across their new shared stencil to remove the cusp,
        // preserving the joined cage's base shape and distant authored work.
        if weights.iter().any(|&w| w > 0.) && displacement.iter().any(|&d| d != [0.; 3]) {
            let first = next.plan.first_refinement_count();
            let coarse: Vec<D> = (0..first).map(|i| sub(guide[i], base[i])).collect();
            let smooth = next
                .plan
                .evaluate_from_first_refinement(&coarse, &self.creases)?;
            for (i, point) in guide.iter_mut().enumerate() {
                if weights[i] > 0. {
                    *point = mix(*point, add(base[i], smooth[i], 1.), weights[i]);
                }
            }
        }
        next.unfold(&mut guide, &next.repair_faces(&self.positions))?;
        let mut tangents = if let Some(reference) = reference {
            // Rebind the surviving authored faces at their old material
            // coordinates when the chart resolution changes.
            next.bound_tangents(&self.boundary()?, &reference)?
        } else if authored.is_empty() {
            json!({})
        } else {
            self.live.tangent_map()
        };
        let mut detail = json!({});
        tangents
            .as_object_mut()
            .unwrap()
            .retain(|k, _| authored.contains(k));
        // Corner normals close to a consumed face belonged to the old skin.
        // Fade their tangent-plane corrections to the new angle-weighted fan.
        for (f, face) in faces.iter().enumerate() {
            let Some(words) = tangents
                .get_mut(name(face.quad.vertices))
                .and_then(Value::as_array_mut)
            else {
                continue;
            };
            let block = &next.plan.quads()[f * n * n..(f + 1) * n * n];
            for (quad, codes) in block.iter().zip(words.as_chunks_mut::<6>().0.iter_mut()) {
                let [a, b, c, d] = quad.vertices;
                for (id, code) in [a, b, c, a, c, d].into_iter().zip(codes) {
                    let w = weights[id as usize];
                    if w > 0. {
                        let old = code.as_u64().unwrap() as u32;
                        *code = json!(scale_tangent_word(old, 1. - w));
                    }
                }
            }
        }
        tangents
            .as_object_mut()
            .unwrap()
            .retain(|_, a| a.as_array().unwrap().iter().any(|x| x.as_u64() != Some(0)));
        detail["tangents"] = tangents;
        if !self.live.rest_vertices.is_empty() {
            detail["controlOffsets"] = json!(self.live.control_offsets);
            detail["restVertices"] = json!(rest);
            detail["restCreases"] = crease_json(&self.creases);
            detail["panels"] =
                json!(next.inherited_panels(&self.live.panels, &guide, &self.positions));
        }
        for (f, face) in faces.iter().enumerate() {
            let values: Vec<_> = next
                .plan
                .face_chart(f)
                .unwrap()
                .iter()
                .flat_map(|&id| sub(guide[id as usize], base[id as usize]))
                .collect();
            detail[name(face.quad.vertices)] = json!(values);
        }
        Ok(detail)
    }
}

fn scale_tangent_word(word: u32, weight: f64) -> u32 {
    let scaled = |bits: u32| {
        let component = (bits & 2047) as i32 - (bits & 2048) as i32;
        (f64::from(component) * weight).round() as i32 as u32 & 4095
    };
    scaled(word) | scaled(word >> 12) << 12
}

fn name(ids: [u32; 4]) -> String {
    let [a, b, c, d] = key(ids);
    format!("{a}/{b}/{c}/{d}")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::EdgeCrease;

    fn separate_boxes() -> CageProject {
        let controls: Vec<D> = (0..16)
            .map(|i| {
                [
                    (i & 1) as f64 + 2.5 * (i / 8) as f64,
                    ((i >> 1) & 1) as f64,
                    ((i >> 2) & 1) as f64,
                ]
            })
            .collect();
        let cells = [0, 8].map(|start| std::array::from_fn(|i| start + i as u32));
        CageProject::from_cage(
            &controls,
            &cells,
            &[EdgeCrease {
                vertices: [8, 10],
                weight: 0.8,
            }],
            0.18,
        )
        .unwrap()
    }
    fn address(project: &CageProject, ids: [u32; 4]) -> (usize, u8) {
        let face = boundary_faces(project.positions.len(), &project.cells)
            .unwrap()
            .into_iter()
            .find(|q| key(q.quad.vertices) == key(ids))
            .unwrap();
        (face.quad.cell as usize, face.side)
    }
    #[test]
    fn sealing_an_authored_bore_removes_the_shading_rim() {
        let controls = std::array::from_fn::<_, 8, _>(|i| {
            [1, 2, 4].map(|bit| if i & bit == 0 { -0.72 } else { 0.72 })
        });
        let block =
            CageProject::from_cage(&controls, &[std::array::from_fn(|i| i as u32)], &[], 0.24)
                .unwrap();
        let inset = CageProject::read(&block.inset_faces(&[(0, 5)], 0, 0.26).unwrap()).unwrap();
        let bore = CageProject::read(&inset.inward_extrude_face((0, 5), -2.).unwrap().0).unwrap();
        let welded =
            CageProject::read(&bore.extrude_faces(&[(0, 1), (1, 0)], 0, Some(2.)).unwrap())
                .unwrap();
        assert_eq!(welded.cells.len(), 5);
        let boundary = welded.boundary().unwrap();
        let mut edges = BTreeMap::new();
        let surface_points = welded
            .live
            .points(&welded.positions, &welded.creases)
            .unwrap();
        let faces = welded.live.plan.quads();
        for face in faces {
            let [a, b, c, d] = face.vertices;
            for triangle in [[a, b, c], [a, c, d]] {
                let [p, q, r] = triangle.map(|id| surface_points[id as usize]);
                let n = super::super::unit(super::super::cross(sub(q, p), sub(r, p)));
                for i in 0..3 {
                    let (x, y) = (triangle[i], triangle[(i + 1) % 3]);
                    let normals = edges.entry((x.min(y), x.max(y))).or_insert_with(Vec::new);
                    normals.push(n);
                }
            }
        }
        for normals in edges.values() {
            let [a, b] = normals.as_slice() else {
                panic!("unpaired surface edge")
            };
            let cosine = super::super::dot(*a, *b);
            assert!(
                cosine > 23_f64.to_radians().cos(),
                "kink of {} degrees at welded rim",
                cosine.acos().to_degrees()
            );
        }
        let n = welded.live.plan.chart_resolution();
        let rows = boundary.tangents.chunks_exact(2 * n * n);
        let mut distant_tangents = 0;
        let rim: HashSet<_> = welded.cells.last().unwrap().iter().copied().collect();
        for (face_id, (face, words)) in welded.live.faces.iter().zip(rows).enumerate() {
            let grid = welded.live.plan.face_chart(face_id).unwrap();
            let corners = [0, n, n * (n + 2), n * (n + 1)];
            let weights = face.vertices.map(|v| rim.contains(&v));
            for (j, q) in faces[face_id * n * n..(face_id + 1) * n * n]
                .iter()
                .enumerate()
            {
                let [a, b, c, d] = q.vertices;
                for (ids, codes) in [[a, b, c], [a, c, d]]
                    .into_iter()
                    .zip(&words[2 * j..2 * j + 2])
                {
                    for (id, &code) in ids.into_iter().zip(codes) {
                        if corners
                            .into_iter()
                            .zip(weights)
                            .any(|(k, on_rim)| on_rim && grid[k] == id)
                        {
                            assert_eq!(code, 0, "a consumed lip still affects the shared normal");
                        } else if code != 0 {
                            distant_tangents += 1;
                        }
                    }
                }
            }
        }
        assert!(distant_tangents > 0);
        assert!(welded.surface().unwrap().distance_world([0.; 3]) < 0.);
    }

    #[test]
    fn bridge_transfers_a_deformed_inset_and_its_editable_panel() {
        let original = separate_boxes();
        let inset = original.inset_faces(&[(0, 0)], 0, 0.3).unwrap();
        let p = CageProject::read(&inset).unwrap();
        let cap: [u32; 4] = p.live.panels[0].cap.clone().try_into().unwrap();
        let mut positions = p.positions.clone();
        for id in cap {
            positions[id as usize][0] -= 0.09;
        }
        let p = CageProject::read(&p.write_live(&positions, &p.creases, p.blend).unwrap()).unwrap();
        let old_points = p.live.points(&p.positions, &p.creases).unwrap();
        let cap_index = |project: &CageProject| {
            project
                .live
                .faces
                .iter()
                .position(|q| key(q.vertices) == key(cap))
                .unwrap()
        };
        let before = cap_index(&p);
        let ends = [address(&p, [1, 3, 7, 5]), address(&p, [8, 12, 14, 10])];
        let saved = p.bridge_faces(ends).unwrap();
        let next = CageProject::read(&saved).unwrap();
        assert_eq!(next.live.panels.len(), 1);
        assert_eq!(next.live.panels[0].cap.as_slice(), cap);
        assert_eq!(next.positions, positions);
        assert_eq!(next.creases[0].weight, 0.8);
        assert!(!next.has_frozen_guide());
        let guide = next.live.points(&next.positions, &next.creases).unwrap();
        let after = cap_index(&next);
        // The far cap is outside the bridge's subdivision stencil.
        let old_center = p.live.plan.face_chart(before).unwrap();
        let new_center = next.live.plan.face_chart(after).unwrap();
        let e = sub(
            old_points[old_center[old_center.len() / 2] as usize],
            guide[new_center[new_center.len() / 2] as usize],
        );
        assert!(super::super::length(e) < 1e-10, "{e:?}");
        for id in cap {
            positions[id as usize][0] -= 0.04;
        }
        let moved = next.live.points(&positions, &next.creases).unwrap();
        let i = new_center[new_center.len() / 2] as usize;
        assert!(moved[i][0] < guide[i][0] - 0.015);
    }
    #[test]
    fn bridge_resamples_a_surviving_chart_when_the_boundary_passes_twelve_faces() {
        let original = separate_boxes();
        let mut doc: Value = serde_json::from_str(original.document()).unwrap();
        let mut data = vec![0.; 3 * 17 * 17];
        for j in 0..17 {
            for i in 0..17 {
                let (u, v) = (i as f64 / 16., j as f64 / 16.);
                data[3 * (j * 17 + i)] = -0.1 * (4. * u * (1. - u)) * (4. * v * (1. - v));
            }
        }
        doc["model"]["detail"] = json!({"0/2/4/6": data, "tangents": {}});
        let p = CageProject::read(&doc.to_string()).unwrap();
        let next = CageProject::read(&p.bridge_faces([(0, 1), (1, 0)]).unwrap()).unwrap();
        assert_eq!(p.live.plan.chart_resolution(), 16);
        assert_eq!(next.live.plan.chart_resolution(), 8);
        let guide = next.live.points(&next.positions, &next.creases).unwrap();
        let base = next
            .live
            .plan
            .evaluate(&next.positions, &next.creases)
            .unwrap();
        let i = next.live.plan.face_chart(0).unwrap()[40] as usize;
        assert!((guide[i][0] - base[i][0] + 0.1).abs() < 1e-10);
        let saved: Value = serde_json::from_str(next.document()).unwrap();
        assert_eq!(
            saved["model"]["detail"]["0/2/4/6"]
                .as_array()
                .unwrap()
                .len(),
            243
        );
        assert_eq!(saved["model"]["detail"]["tangents"], json!({}));
    }

    #[test]
    fn rebinding_across_resolutions_preserves_only_authored_surviving_tangent_faces() {
        let original = separate_boxes();
        let mut doc: Value = serde_json::from_str(original.document()).unwrap();
        let flat = vec![0u32; 6 * 16 * 16];
        let tilted = vec![500u32; 6 * 16 * 16];
        // The right face of the first box is consumed. The opposite face
        // has authored normals; another retained face has all-zero words.
        doc["model"]["detail"] = json!({"tangents": {
            "1/3/5/7": tilted, "0/2/4/6": tilted, "0/1/4/5": flat
        }});
        let p = CageProject::read(&doc.to_string()).unwrap();
        let saved = p.bridge_faces([(0, 1), (1, 0)]).unwrap();
        let result: Value = serde_json::from_str(&saved).unwrap();
        let normals = result["model"]["detail"]["tangents"].as_object().unwrap();
        assert_eq!(normals.len(), 1);
        let words = normals["0/2/4/6"].as_array().unwrap();
        assert_eq!(words.len(), 6 * 8 * 8);
        assert!(words.iter().any(|w| w.as_u64().unwrap() != 0));
    }
    #[test]
    fn bridge_transfers_both_wall_charts_from_an_entire_connected_inset() {
        let p = separate_boxes();
        let p = CageProject::read(&p.cut_loop([0, 2], 0.5).unwrap()).unwrap();
        let p = CageProject::read(&p.cut_loop([8, 10], 0.5).unwrap()).unwrap();
        let at_x = |p: &CageProject, x: f64| {
            boundary_faces(p.positions.len(), &p.cells)
                .unwrap()
                .into_iter()
                .filter(|f| {
                    f.quad
                        .vertices
                        .iter()
                        .all(|&i| (p.positions[i as usize][0] - x).abs() < 1e-10)
                })
                .map(|f| (f.quad.cell as usize, f.side))
                .collect::<Vec<_>>()
        };
        let near = at_x(&p, 1.);
        assert_eq!(near.len(), 2);
        let inset = p.inset_faces(&near, 0, 0.28).unwrap();
        let p = CageProject::read(&inset).unwrap();
        let mut ends = at_x(&p, 2.5);
        for cap in p.live.panels[0].faces.as_ref().unwrap() {
            ends.push(address(&p, *cap));
        }
        assert_eq!(ends.len(), 4);
        let doc = p.bridge_face_islands(&ends).unwrap();
        let result = CageProject::read(&doc).unwrap();
        assert_eq!(result.cells.len(), p.cells.len() + 2);
        assert!(result.live.panels.is_empty());
        assert!(result.live.has_detail && !result.has_frozen_guide());
        let surface = result.surface().unwrap();
        for y in [0.35, 0.5, 0.65] {
            assert!(surface.distance_world([1.75, y, 0.5]) < -surface.voxel_size());
        }
    }
    #[test]
    fn bridge_rejects_consuming_only_one_cap_of_a_shared_inset_panel() {
        let original = separate_boxes();
        let saved = original.inset_faces(&[(0, 1), (0, 3)], 0, 0.24).unwrap();
        let p = CageProject::read(&saved).unwrap();
        let doc: Value = serde_json::from_str(&saved).unwrap();
        let cap: [u32; 4] = serde_json::from_value(doc["selected"][0].clone()).unwrap();
        let ends = [address(&p, cap), address(&p, [8, 12, 14, 10])];
        let error = p.bridge_faces(ends).unwrap_err();
        assert!(matches!(error, ProjectError::BridgeDetail(_)), "{error}");
        assert!(error
            .to_string()
            .contains("part of a connected inset panel"));
        assert_eq!(p.document(), saved);
    }
    #[test]
    fn bridge_consumes_an_inset_cap_and_rejects_a_frozen_skin_without_charts() {
        let original = separate_boxes();
        let inset = original.inset_faces(&[(0, 1)], 0, 0.27).unwrap();
        let p = CageProject::read(&inset).unwrap();
        let cap: [u32; 4] = p.live.panels[0].cap.clone().try_into().unwrap();
        let ends = [address(&p, cap), address(&p, [8, 12, 14, 10])];
        let saved = p.bridge_faces(ends).unwrap();
        let next = CageProject::read(&saved).unwrap();
        assert!(next.live.panels.is_empty());
        assert!(next.live.has_detail && !next.has_frozen_guide());
        let doc: Value = serde_json::from_str(&saved).unwrap();
        assert!(doc["model"]["detail"].get(name(cap)).is_none());
        assert!(next.surface().unwrap().distance_world([1.75, 0.5, 0.5]) < 0.);
        let mut legacy: Value = serde_json::from_str(&inset).unwrap();
        legacy["model"].as_object_mut().unwrap().remove("detail");
        let legacy = CageProject::read(&legacy.to_string()).unwrap();
        assert!(matches!(
            legacy.bridge_faces(ends),
            Err(ProjectError::BridgeDetail(_))
        ));
    }
}
