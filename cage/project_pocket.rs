//! Sweep an exterior quad into a solid as an annular layer with an optional floor.
use super::super::{cross, dot, unit};
use super::tunnel::CutChart;
use super::{bilinear, key, mix, sub, CageProject, Chart, ProjectError, D, HEX_FACES, UV};
use crate::project::{PocketLayout, PocketMouth as Mouth, PocketRoute};
use crate::{native_cage::boundary_faces, validate_cell};
use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

type Cell = [u32; 8];
type Quad = [u32; 4];
type Side = (usize, u8);
type Ring = BTreeMap<u32, u32>;
fn face(cell: Cell, side: u8) -> Quad {
    HEX_FACES[side as usize].map(|s| cell[s])
}
fn average(q: [D; 4]) -> D {
    std::array::from_fn(|k| q[0][k] + q.iter().map(|p| (p[k] - q[0][k]) * 0.25).sum::<f64>())
}
fn rim_value(values: [D; 4], j: usize, width: f64) -> D {
    let lo = (1. - width) * 0.5;
    let hi = 1. - lo;
    let weights = [hi * hi, hi * lo, lo * lo, lo * hi];
    std::array::from_fn(|k| {
        values[j][k]
            + (1..4)
                .map(|t| (values[(j + t) % 4][k] - values[j][k]) * weights[t])
                .sum::<f64>()
    })
}

// Project the edited cap along its own extrusion direction onto the original
// face's bilinear chart. These UVs follow the column even across rotated cells.
fn footprint(outer: [D; 4], cap: [D; 4], direction: D) -> Result<[D; 4], ProjectError> {
    let bad =
        || ProjectError::BridgeDetail("The inset footprint falls outside its backing column.");
    let mut result = UV;
    for (i, point) in cap.into_iter().enumerate() {
        let [mut u, mut v, _] = result[i];
        for _ in 0..12 {
            let du = mix(sub(outer[1], outer[0]), sub(outer[2], outer[3]), v);
            let dv = mix(sub(outer[3], outer[0]), sub(outer[2], outer[1]), u);
            let det = dot(direction, cross(du, dv));
            if det == 0. || !det.is_finite() {
                return Err(bad());
            }
            let d = sub(point, bilinear(outer, u, v));
            let a = dot(direction, cross(d, dv)) / det;
            let b = dot(direction, cross(du, d)) / det;
            u += a;
            v += b;
            if a.abs().max(b.abs()) < 1e-12 {
                break;
            }
        }
        if !(0. < u && u < 1. && 0. < v && v < 1.) {
            return Err(bad());
        }
        result[i] = [u, v, 0.];
    }
    Ok(result)
}

// A single-face inset consists of a core plus four lateral collars and one
// backing cell. Match by shared face and vertex identities so translated and
// rotated control cages retain the actual authored mouth.
impl Mouth {
    fn new(p: &CageProject, source: Side) -> Result<Self, ProjectError> {
        let (owner, entry) = source;
        let core = p.cells[owner];
        let source_ids = face(core, entry);
        let mut mouth = Self {
            cells: p.cells.clone(),
            source,
            width: 0.5,
            front: Ring::new(),
            rear: Ring::new(),
        };
        let Some(panel) = p.live.panels.iter().find(|p| {
            p.faces.is_none() && p.cap.len() == 4 && source_ids.iter().all(|id| p.cap.contains(id))
        }) else {
            return Ok(mouth);
        };
        let bad = || {
            ProjectError::BridgeDetail(
                "The inset collars no longer form a single conforming cell around this cap.",
            )
        };
        let mut outer = [None; 8];
        let mut collars = BTreeSet::new();
        for side in (0..6u8).filter(|&s| s != entry) {
            let internal = key(face(core, side));
            let mut matches = p
                .cells
                .iter()
                .enumerate()
                .filter(|(i, _)| *i != owner)
                .flat_map(|(i, &cell)| (0..6u8).map(move |s| (i, cell, s)))
                .filter(|&(_, c, s)| key(face(c, s)) == internal);
            let (ci, cell, s) = matches.next().ok_or_else(bad)?;
            if matches.next().is_some() || !collars.insert(ci) {
                return Err(bad());
            }
            for slot in HEX_FACES[side as usize] {
                let other = cell
                    .iter()
                    .position(|&id| id == core[slot])
                    .ok_or_else(bad)?
                    ^ (1 << (s / 2));
                let next = cell[other];
                if outer[slot].replace(next).is_some_and(|v| v != next) {
                    return Err(bad());
                }
            }
        }
        let parent = outer.map(Option::unwrap);
        if !face(parent, entry).iter().all(|v| panel.border.contains(v))
            || !(0. ..1.).contains(&panel.border_weight)
            || panel.border_weight == 0.
        {
            return Err(bad());
        }
        validate_cell(&parent.map(|id| p.positions[id as usize])).map_err(|_| bad())?;
        if p.live.freeform {
            for &ci in &collars {
                validate_cell(&p.cells[ci].map(|id| p.positions[id as usize]))
                    .map_err(|_| bad())?;
            }
        }
        mouth.width = panel.border_weight.sqrt();
        let axis = 1 << (entry / 2);
        for s in HEX_FACES[entry as usize] {
            mouth.front.insert(parent[s], core[s]);
            mouth.rear.insert(parent[s ^ axis], core[s ^ axis]);
        }
        mouth.cells[owner] = parent;
        mouth.cells = mouth
            .cells
            .into_iter()
            .enumerate()
            .filter_map(|(i, c)| (!collars.contains(&i)).then_some(c))
            .collect();
        mouth.source.0 = owner - collars.range(..owner).count();
        Ok(mouth)
    }
}

struct Pocket {
    positions: Vec<D>,
    offsets: Vec<D>,
    cells: Vec<Cell>,
    charts: BTreeMap<Quad, CutChart>,
    selected: Vec<Quad>,
    distance: f64,
    through: bool,
}

impl PocketRoute {
    fn depths(&self, project: &CageProject) -> Result<(D, Vec<f64>), ProjectError> {
        let positions = |q: Quad| q.map(|id| project.positions[id as usize]);
        let cap = positions(self.boundary[self.original].quad.vertices);
        let normal = unit(cross(sub(cap[2], cap[0]), sub(cap[3], cap[1])));
        let origin = average(cap);
        let mut depths: Vec<_> = self
            .column
            .sections
            .iter()
            .map(|&q| dot(normal, sub(origin, average(positions(q)))))
            .collect();
        depths[0] = 0.;
        if !depths.windows(2).all(|d| d[1] > d[0]) {
            return Err(ProjectError::BridgeDetail(
                "The inward extrusion needs a continuous column behind the selected face.",
            ));
        }
        Ok((normal, depths))
    }
}

impl Pocket {
    fn new(p: &CageProject, route: &PocketRoute, depth: f64) -> Result<Self, ProjectError> {
        let old = &route.boundary;
        let original = route.original;
        let mouth = &route.mouth;
        let column = &route.column;
        let positions = |q: Quad| q.map(|id| p.positions[id as usize]);
        let (normal, depths) = route.depths(p)?;
        let total = *depths.last().unwrap();
        let through = depth >= total;
        let actual = depth.min(total);
        // At an existing sheet, retain the next cell's central plug and put
        // the floor on its entrance. This also avoids a thin backing cell
        // when the user scrubs a little to either side of the sheet.
        let plug = (!through)
            .then(|| {
                (1..depths.len() - 1).find(|&k| {
                    (actual - depths[k]).abs()
                        <= 0.075 * (depths[k] - depths[k - 1]).min(depths[k + 1] - depths[k])
                })
            })
            .flatten();
        let last = if let Some(interface) = plug {
            interface
        } else if through {
            depths.len() - 2
        } else {
            depths[1..].iter().position(|&d| d >= depth).unwrap()
        };
        let mut result = Self {
            positions: p.positions.clone(),
            offsets: p.live.control_offsets.clone(),
            cells: mouth.cells.clone(),
            charts: BTreeMap::new(),
            selected: Vec::new(),
            distance: -actual,
            through,
        };
        let mut near = mouth.front.clone();
        let inset = !near.is_empty();
        let start = column.sections[0];
        let aperture = if inset {
            footprint(
                positions(start),
                start.map(|id| p.positions[near[&id] as usize]),
                normal,
            )?
        } else {
            std::array::from_fn(|j| rim_value(UV, j, mouth.width))
        };
        let mut ordered = start;
        if !inset {
            near = result.ring(start, aperture, None);
        }
        let mut source_uv: BTreeMap<_, _> = start
            .into_iter()
            .enumerate()
            .map(|(j, id)| {
                let uv = if inset {
                    UV[old[original]
                        .quad
                        .vertices
                        .iter()
                        .position(|&v| v == near[&id])
                        .unwrap()]
                } else {
                    rim_value(UV, j, mouth.width)
                };
                (id, uv)
            })
            .collect();
        let outer_uv: BTreeMap<_, _> = start
            .into_iter()
            .enumerate()
            .map(|(j, id)| (id, UV[j]))
            .collect();
        for (i, &(ci, entry)) in column.entries[..=last].iter().enumerate() {
            let cell = mouth.cells[ci];
            if p.live.freeform {
                validate_cell(&cell.map(|id| p.positions[id as usize]))
                    .map_err(|_| ProjectError::Tunnel(crate::TunnelError::Geometry))?;
            }
            let mask = 1 << (entry / 2);
            let exit = entry ^ 1;
            let exit_quad = face(cell, exit);
            let next_order =
                ordered.map(|id| cell[cell.iter().position(|&x| x == id).unwrap() ^ mask]);
            let far = result.ring(
                next_order,
                aperture,
                (i == 0 && inset).then_some(&mouth.rear),
            );
            let partial = i == last && !through;
            let is_plug = plug == Some(i);
            let fraction = if is_plug {
                0.5
            } else if partial || plug == Some(i + 1) {
                (actual - depths[i]) / (depths[i + 1] - depths[i])
            } else {
                1.
            };
            let mut far_uv = BTreeMap::new();
            for slot in HEX_FACES[entry as usize] {
                let a = cell[slot];
                let b = cell[slot ^ mask];
                let target = far[&b] as usize;
                far_uv.insert(b, source_uv[&a]);
                if fraction != 1. {
                    let base = near[&a] as usize;
                    result.positions[target] =
                        mix(result.positions[base], result.positions[target], fraction);
                    if !result.offsets.is_empty() {
                        result.offsets[target] =
                            mix(result.offsets[base], result.offsets[target], fraction);
                    }
                }
            }
            let end_index = if i == last && through {
                old.iter()
                    .position(|q| key(q.quad.vertices) == key(exit_quad))
                    .ok_or(ProjectError::Invalid("opposite exterior face"))?
            } else {
                original
            };
            let end_source = old[end_index].quad.vertices;
            for (j, side) in (0..6u8).filter(|&s| s / 2 != entry / 2).enumerate() {
                let mut sector = cell;
                let radial = 1 << (side / 2);
                for (s, id) in sector.iter_mut().enumerate() {
                    if (s & radial != 0) == (side % 2 != 0) {
                        continue;
                    }
                    let root = s ^ radial;
                    *id = if ((root >> (entry / 2)) & 1) == usize::from(entry & 1) {
                        near[&cell[root]]
                    } else {
                        far[&cell[root]]
                    };
                }
                if j == 0 {
                    result.cells[ci] = sector;
                } else {
                    result.cells.push(sector);
                }
                let wall = face(sector, side ^ 1);
                let in_near = |id| near.values().any(|&v| v == id);
                result.charts.insert(
                    key(wall),
                    CutChart::Wall {
                        along_v: in_near(wall[0]) == in_near(wall[1]),
                    },
                );
                if through {
                    result.selected.push(wall);
                }
                if i == 0 && !inset {
                    let q = face(sector, entry);
                    let uv = q.map(|id| {
                        if let Some(&uv) = outer_uv.get(&id) {
                            uv
                        } else {
                            source_uv[near.iter().find(|&(_, v)| *v == id).unwrap().0]
                        }
                    });
                    result.charts.insert(key(q), CutChart::Source(original, uv));
                }
                if i == last && through {
                    let q = face(sector, exit);
                    let uv = q.map(|id| {
                        if let Some(j) = end_source.iter().position(|&v| v == id) {
                            UV[j]
                        } else {
                            let outer = far.iter().find(|&(_, v)| *v == id).unwrap().0;
                            let j = next_order.iter().position(|v| v == outer).unwrap();
                            let target = next_order
                                .map(|id| UV[end_source.iter().position(|&v| v == id).unwrap()]);
                            bilinear(target, aperture[j][0], aperture[j][1])
                        }
                    });
                    result
                        .charts
                        .insert(key(q), CutChart::Source(end_index, uv));
                }
            }
            if partial {
                let mut backing = cell;
                for slot in HEX_FACES[entry as usize] {
                    backing[slot] = far[&cell[slot ^ mask]];
                }
                let floor = if is_plug {
                    let mut core = cell;
                    for s in HEX_FACES[entry as usize] {
                        core[s] = near[&cell[s]];
                        core[s ^ mask] = far[&cell[s ^ mask]];
                    }
                    result.cells.push(core);
                    face(core, entry)
                } else {
                    face(backing, entry)
                };
                let uv = HEX_FACES[entry as usize].map(|s| source_uv[&cell[s]]);
                result
                    .charts
                    .insert(key(floor), CutChart::Source(original, uv));
                result.selected.push(floor);
                result.cells.push(backing);
            }
            ordered = next_order;
            near = far;
            source_uv = far_uv;
        }
        if result.cells.len() > 64 || result.positions.len() > 512 {
            return Err(ProjectError::Tunnel(crate::TunnelError::Limit));
        }
        for (i, c) in result.cells.iter().enumerate() {
            if p.live.freeform
                && mouth.cells.get(i) == Some(c)
                && c.iter()
                    .all(|&id| result.positions[id as usize] == p.positions[id as usize])
            {
                continue;
            }
            let points = c.map(|id| result.positions[id as usize]);
            if validate_cell(&points).is_err() {
                if !through && last + 1 == column.entries.len() && i + 1 == result.cells.len() {
                    // The validator requires every face to clear the center by
                    // 1/128 of this cell's longest edge. Allow the floor to
                    // snap to the exterior within 1/32 of that edge only
                    // after the last backing cell itself fails validation.
                    let mut longest = 0_f64;
                    for (s, &a) in points.iter().enumerate() {
                        for bit in [1, 2, 4] {
                            let edge = sub(a, points[s ^ bit]);
                            longest = longest.max(dot(edge, edge));
                        }
                    }
                    if total - actual <= longest.sqrt() / 32. {
                        return Self::new(p, route, total);
                    }
                }
                return Err(ProjectError::BridgeDetail(
                    "This depth would flatten a pocket wall or floor.",
                ));
            }
        }
        Ok(result)
    }

    fn ring(&mut self, outer: Quad, uvs: [D; 4], reuse: Option<&Ring>) -> Ring {
        let positions = outer.map(|id| self.positions[id as usize]);
        let offsets = (!self.offsets.is_empty()).then(|| outer.map(|id| self.offsets[id as usize]));
        outer
            .into_iter()
            .enumerate()
            .map(|(j, id)| {
                let [u, v, _] = uvs[j];
                let p = bilinear(positions, u, v);
                let d = offsets.map(|o| bilinear(o, u, v));
                let result = if let Some(old) = reuse {
                    let v = old[&id];
                    self.positions[v as usize] = p;
                    if let Some(d) = d {
                        self.offsets[v as usize] = d;
                    }
                    v
                } else {
                    let v = self.positions.len() as u32;
                    self.positions.push(p);
                    if let Some(d) = d {
                        self.offsets.push(d);
                    }
                    v
                };
                (id, result)
            })
            .collect()
    }
}

impl CageProject {
    /// Signed distance to the exit and its four controls in the blind pocket.
    /// Follows flush interfaces and inset backing cells just as the cut does.
    /// Evaluate `inward_extrude_face` at this distance to validate the completed bore.
    pub fn inward_exit(&self, source: (usize, u8)) -> Result<(f64, [u32; 4]), ProjectError> {
        let route = self.pocket_route(source)?;
        match &route.joined {
            Ok(Some(joined)) => return joined.inward_exit(source),
            Err(reason) => return Err(ProjectError::Tunnel(*reason)),
            Ok(None) => {}
        }
        let (_, depths) = route.depths(self)?;
        Ok((
            -*depths.last().unwrap(),
            *route.column.sections.last().unwrap(),
        ))
    }

    /// Cut from an exterior face along its opposite-face column. The signed
    /// return depth stops at the far surface. `true` indicates an open bore.
    pub fn inward_extrude_face(
        &self,
        source: Side,
        distance: f64,
    ) -> Result<(String, f64, bool), ProjectError> {
        if !distance.is_finite() || distance >= 0. {
            return Err(ProjectError::Invalid("negative inward extrusion distance"));
        }
        let route = self.pocket_route(source)?;
        let blocked = match &route.joined {
            Ok(Some(joined)) => match joined.inward_extrude_face(source, distance) {
                Err(ProjectError::Tunnel(reason)) => Some(reason),
                result => return result,
            },
            Ok(None) => None,
            Err(reason) => Some(*reason),
        };
        let old = &route.boundary;
        let cut = Pocket::new(self, &route, -distance)?;
        if self
            .pinned_controls()
            .iter()
            .any(|&i| cut.positions[i as usize] != self.positions[i as usize])
        {
            return Err(ProjectError::BridgeDetail(
                "Unpin the floor controls before cutting through them.",
            ));
        }
        // A deep ambiguous interface cannot stop a blind cut before it.
        // Only attempting to open the floor there needs a safe continuation.
        if let Some(reason) = blocked {
            if cut.through {
                return Err(ProjectError::Tunnel(reason));
            }
        }
        let layout = self.pocket_layout(&cut)?;
        let faces = &layout.faces;
        let next = &layout.chart;
        let detail = if self.live.has_detail {
            let previous: BTreeMap<_, _> = old
                .iter()
                .enumerate()
                .map(|(i, q)| (key(q.quad.vertices), i))
                .collect();
            let mut bindings = cut.charts;
            let charts = faces
                .iter()
                .map(|f| {
                    let q = f.quad.vertices;
                    let k = key(q);
                    if let Some(binding) = bindings.remove(&k) {
                        return Ok(binding);
                    }
                    let &source = previous
                        .get(&k)
                        .ok_or(ProjectError::Invalid("pocket exterior chart"))?;
                    let original = old[source].quad.vertices;
                    Ok(CutChart::Source(
                        source,
                        q.map(|id| UV[original.iter().position(|&v| v == id).unwrap()]),
                    ))
                })
                .collect::<Result<Vec<_>, ProjectError>>()?;
            Some(self.cut_detail(&cut.positions, cut.offsets, next, faces, &charts, true)?)
        } else if self.frozen.is_some() {
            return Err(ProjectError::BridgeDetail(
                "This frozen project has no editable charts for an inward extrusion.",
            ));
        } else {
            None
        };
        let selected = cut.selected.into_iter().map(|q| q.to_vec()).collect();
        let saved = self.write_bridge(
            &cut.positions,
            &cut.cells,
            next,
            &self.creases,
            detail,
            selected,
        )?;
        Ok((saved, cut.distance, cut.through))
    }
    fn pocket_route(&self, source: Side) -> Result<Arc<PocketRoute>, ProjectError> {
        let mut cached = self.pocket_route.lock().unwrap();
        if let Some(route) = &*cached {
            if route.source == source {
                return Ok(route.clone());
            }
        }
        let boundary = boundary_faces(self.positions.len(), &self.cells)?;
        let original = boundary
            .iter()
            .position(|f| (f.quad.cell as usize, f.side) == source)
            .ok_or(ProjectError::Invalid(
                "inward extrusion requires an exterior face",
            ))?;
        if self.live.freeform {
            validate_cell(&self.cells[source.0].map(|id| self.positions[id as usize]))
                .map_err(|_| ProjectError::Tunnel(crate::TunnelError::Geometry))?;
        }
        let mouth = Mouth::new(self, source)?;
        let column = crate::tunnel::Column::from_face(&self.positions, &mouth.cells, mouth.source)
            .map_err(ProjectError::Tunnel)?;
        let joined = match crate::tunnel::flush_extension(
            &self.positions,
            &self.cells,
            &boundary,
            *column.sections.last().unwrap(),
        ) {
            Ok(seams) if seams.is_empty() => Ok(None),
            Ok(seams) => Ok(Some(Self::read(&self.stitch_face_pairs(&seams, None)?)?)),
            Err(reason) => Err(reason),
        };
        let route = Arc::new(PocketRoute {
            source,
            original,
            mouth,
            boundary,
            column,
            joined,
        });
        *cached = Some(route.clone());
        Ok(route)
    }

    fn pocket_layout(&self, cut: &Pocket) -> Result<Arc<PocketLayout>, ProjectError> {
        let mut slot = self.pocket_layout.lock().unwrap();
        if let Some(layout) = &*slot {
            if layout.cells == cut.cells
                && layout.chart.plan.control_vertex_count() == cut.positions.len()
            {
                return Ok(layout.clone());
            }
        }
        let faces = boundary_faces(cut.positions.len(), &cut.cells)?;
        let chart = Chart::from_document(
            cut.positions.len(),
            faces.iter().map(|f| f.quad).collect(),
            None,
            self.live.freeform,
        )?;
        let layout = Arc::new(PocketLayout {
            cells: cut.cells.clone(),
            faces,
            chart,
        });
        *slot = Some(layout.clone());
        Ok(layout)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    fn block() -> CageProject {
        let positions: Vec<_> = (0..8)
            .map(|i| [1, 2, 4].map(|bit| if i & bit == 0 { -1. } else { 1. }))
            .collect();
        CageProject::from_cage(&positions, &[std::array::from_fn(|i| i as u32)], &[], 0.18).unwrap()
    }

    fn selection(project: &CageProject) -> Vec<Quad> {
        let doc: Value = serde_json::from_str(project.document()).unwrap();
        assert_eq!(doc["active"], 0);
        serde_json::from_value(doc["selected"].clone()).unwrap()
    }

    fn sheet(project: &CageProject, z: f64) -> Side {
        let q = boundary_faces(project.positions.len(), &project.cells)
            .unwrap()
            .into_iter()
            .find(|q| {
                q.quad
                    .vertices
                    .iter()
                    .all(|&id| project.positions[id as usize][2] == z)
            })
            .unwrap();
        (q.quad.cell as usize, q.side)
    }

    #[test]
    fn old_junction_cuts_across_its_flush_interface_from_either_mouth() {
        let saved = include_str!("test-fixtures/post-weld-interface.esper");
        let p = CageProject::read(saved).unwrap();
        for (source, from_top) in [((2, 3), true), ((3, 0), false)] {
            let (exit_distance, exit) = p.inward_exit(source).unwrap();
            assert_eq!(exit_distance, -2.);
            for depth in [0.5, 1.0, 1.4, 2.2, 1.1] {
                let (doc, actual, through) = p.inward_extrude_face(source, -depth).unwrap();
                let cut = CageProject::read(&doc).unwrap();
                let selected = selection(&cut);
                assert_eq!((actual, through), (-depth.min(2.), depth >= 2.));
                let surface = cut.surface().unwrap();
                let at =
                    |t: f64| surface.distance_world([0.5, if from_top { 2. - t } else { t }, 0.]);
                if through {
                    assert_eq!(selected.len(), 8);
                    for t in [0.1, 0.9, 1., 1.1, 1.9] {
                        assert!(at(t) > surface.voxel_size());
                    }
                } else {
                    assert_eq!(selected.len(), 1);
                    let boundary = boundary_faces(cut.positions.len(), &cut.cells).unwrap();
                    assert!(boundary.iter().any(|f| key(f.quad.vertices) == key(exit)));
                    assert!(exit.iter().all(|&id| {
                        (cut.positions[id as usize][1] - if from_top { 0. } else { 2. }).abs()
                            < 1e-12
                    }));
                    let floor = if from_top { 2. - depth } else { depth };
                    assert!(selected[0]
                        .iter()
                        .all(|&id| (cut.positions[id as usize][1] - floor).abs() < 1e-12));
                    assert!(at(depth * 0.5) > surface.voxel_size());
                    assert!(at((2. + depth) * 0.5) < -surface.voxel_size());
                }
            }
        }
        assert_eq!(p.document(), saved);
    }

    #[test]
    fn an_inset_on_a_legacy_junction_keeps_its_mouth_across_the_repair() {
        let old =
            CageProject::read(include_str!("test-fixtures/post-weld-interface.esper")).unwrap();
        let inset = old.inset_faces(&[(2, 3)], 0, 0.3).unwrap();
        let p = CageProject::read(&inset).unwrap();
        let cap = selection(&p)[0];
        let mouth = cap.map(|id| p.positions[id as usize]);
        let (file, d, through) = p.inward_extrude_face((2, 3), -2.2).unwrap();
        assert!(through && (d + 2.).abs() < 1e-12);
        let cut = CageProject::read(&file).unwrap();
        let walls = selection(&cut);
        assert_eq!(walls.len(), 8);
        for point in mouth {
            assert!(walls
                .iter()
                .flatten()
                .any(|&id| cut.positions[id as usize] == point));
        }
        let sdf = cut.surface().unwrap();
        for t in [0.1, 0.9, 1., 1.1, 1.9] {
            assert!(sdf.distance_world([0.5, t, 0.]) > sdf.voxel_size());
        }
    }

    #[test]
    fn inward_repair_rejects_ambiguous_and_crooked_interfaces() {
        let blocks = |xs: &[f64], crooked: bool| {
            let mut points = Vec::new();
            let mut cells = Vec::new();
            for &x in xs {
                let start = points.len();
                points.extend((0..8).map(|i| {
                    let px = x + (i & 1) as f64;
                    [
                        px,
                        ((i >> 1) & 1) as f64 + if crooked && px == 1. { 2. } else { 0. },
                        (i >> 2) as f64,
                    ]
                }));
                cells.push(std::array::from_fn(|i| (start + i) as u32));
            }
            CageProject::from_cage(&points, &cells, &[], 0.18).unwrap()
        };
        let ambiguous = blocks(&[0., 1., 1.], false);
        assert!(ambiguous.inward_exit((0, 0)).is_err());
        assert!(!ambiguous.inward_extrude_face((0, 0), -0.4).unwrap().2);
        assert!(matches!(
            ambiguous.inward_extrude_face((0, 0), -1.5),
            Err(ProjectError::Tunnel(crate::TunnelError::AmbiguousInterface))
        ));
        let bent = blocks(&[0., 1., 2.], true);
        assert!(!bent.inward_extrude_face((0, 0), -0.4).unwrap().2);
        assert!(matches!(
            bent.inward_extrude_face((0, 0), -2.5),
            Err(ProjectError::Tunnel(crate::TunnelError::Column))
        ));
    }

    #[test]
    fn cached_depths_match_fresh_edits_across_breakthrough_and_face_changes() {
        let block = block();
        let saved = block.inset_faces(&[(0, 5)], 0, 0.26).unwrap();
        let mut doc: Value = serde_json::from_str(&saved).unwrap();
        doc["toolSettings"] = serde_json::json!({"grid": 0.125});
        doc["model"]["material"] = serde_json::json!({"roughness": 0.4});
        let saved = doc.to_string();
        let source = CageProject::read(&saved).unwrap();
        let back = sheet(&source, -1.);
        for (face, depth) in [
            ((0, 5), -0.3),
            ((0, 5), -0.45),
            ((0, 5), -3.),
            (back, -0.25),
            ((0, 5), -0.3),
        ] {
            let warm = source
                .inward_extrude_face(face, depth)
                .map_err(|e| e.to_string());
            let fresh = CageProject::read(&saved)
                .unwrap()
                .inward_extrude_face(face, depth)
                .map_err(|e| e.to_string());
            if let Ok((file, _, _)) = &warm {
                let edited: Value = serde_json::from_str(file).unwrap();
                assert_eq!(edited["toolSettings"], doc["toolSettings"]);
                assert_eq!(edited["model"]["material"], doc["model"]["material"]);
                assert!(edited["model"].get("frozen").is_none());
            }
            assert_eq!(warm, fresh);
        }
    }

    #[test]
    fn blind_pocket_reopens_with_its_floor_selected_and_the_exit_still_solid() {
        let block = block();
        let (save, d, through) = block.inward_extrude_face((0, 5), -0.85).unwrap();
        assert!(!through && d == -0.85);
        let cut = CageProject::read(&save).unwrap();
        assert_eq!(cut.cells.len(), 5);
        let selected = selection(&cut);
        assert_eq!(selected.len(), 1);
        assert!(selected[0]
            .iter()
            .all(|&id| (cut.positions[id as usize][2] - 0.15).abs() < 1e-12));
        let face = boundary_faces(cut.positions.len(), &cut.cells)
            .unwrap()
            .into_iter()
            .find(|f| key(f.quad.vertices) == key(selected[0]))
            .unwrap();
        assert!(cut
            .plan_face_extrusion(&[(face.quad.cell as usize, face.side)], 0)
            .is_ok());
        let solid = cut.surface().unwrap();
        assert!(solid.distance_world([0., 0., 0.8]) > solid.voxel_size());
        assert!(solid.distance_world([0., 0., -0.45]) < -solid.voxel_size());
        for bad in [0., 1., f64::NAN, f64::NEG_INFINITY] {
            assert!(block.inward_extrude_face((0, 5), bad).is_err());
        }
    }

    #[test]
    fn inset_breakthrough_preserves_the_translated_scaled_cap_and_reuses_its_control_ids() {
        let base = block();
        let inset = CageProject::read(&base.inset_faces(&[(0, 5)], 0, 0.36).unwrap()).unwrap();
        let cap = selection(&inset)[0];
        let mut pos = inset.positions.clone();
        for &id in &cap {
            let p = &mut pos[id as usize];
            p[0] = 0.81 * p[0] + 0.07;
            p[1] = 0.87 * p[1] - 0.09;
            p[2] += 0.08;
        }
        let file = inset.write_live(&pos, &inset.creases, inset.blend).unwrap();
        let changed = CageProject::read(&file).unwrap();
        let (save, depth, through) = changed.inward_extrude_face((0, 5), -3.).unwrap();
        assert!(through && (depth + 2.08).abs() < 1e-12);
        let cut = CageProject::read(&save).unwrap();
        assert_eq!(
            (cut.positions.len(), cut.cells.len()),
            (changed.positions.len(), 4)
        );
        let walls = selection(&cut);
        assert_eq!(walls.len(), 4);
        for &id in &cap {
            let original = changed.positions[id as usize];
            assert_eq!(cut.positions[id as usize], original);
            assert!(walls.iter().flatten().any(|&v| {
                let p = cut.positions[v as usize];
                (p[0] - original[0]).abs().max((p[1] - original[1]).abs()) < 1e-12 && p[2] == -1.
            }));
        }
        let solid = cut.surface().unwrap();
        for z in [-1.1, -0.6, 0., 0.6, 1.1] {
            assert!(solid.distance_world([0.07, -0.09, z]) > solid.voxel_size());
        }
    }

    #[test]
    fn breakthrough_snaps_only_when_the_final_floor_cannot_be_represented_at_this_scale() {
        let base = block();
        for half in [0.24, 0.72, 1.8] {
            let points: Vec<_> = base.positions.iter().map(|v| v.map(|x| x * half)).collect();
            let scaled = CageProject::from_cage(&points, &base.cells, &[], base.blend).unwrap();
            let inset =
                CageProject::read(&scaled.inset_faces(&[(0, 5)], 0, 0.26).unwrap()).unwrap();
            let (_, actual, through) = inset.inward_extrude_face((0, 5), -1.96 * half).unwrap();
            assert!(!through && (actual + 1.96 * half).abs() < 1e-12);
            let (save, actual, through) = inset.inward_extrude_face((0, 5), -1.986 * half).unwrap();
            assert!(through && (actual + 2. * half).abs() < 1e-12);
            assert_eq!(selection(&CageProject::read(&save).unwrap()).len(), 4);
        }
    }

    #[test]
    fn exact_and_near_internal_sections_keep_the_floor_at_drag_depth_across_rotated_cells() {
        // The upper cell uses its local Y axis to traverse the global Z column.
        let positions: Vec<_> = (0..12)
            .map(|i| {
                [
                    if i & 1 == 0 { -1. } else { 1. },
                    if i & 2 == 0 { -1. } else { 1. },
                    (i / 4) as f64,
                ]
            })
            .collect();
        let upper =
            std::array::from_fn(|i| 4 + ((i & 1) | ((1 - (i >> 2)) << 1) | ((i & 2) << 1)) as u32);
        let block = CageProject::from_cage(
            &positions,
            &[std::array::from_fn(|i| i as u32), upper],
            &[],
            0.18,
        )
        .unwrap();
        let cap = sheet(&block, 2.);
        assert_eq!(cap, (1, 3));
        for depth in [0.55, 0.98, 1., 1.02, 1.55] {
            let (save, d, through) = block.inward_extrude_face(cap, -depth).unwrap();
            assert_eq!((d, through), (-depth, false));
            let cut = CageProject::read(&save).unwrap();
            let floor = selection(&cut);
            assert_eq!(floor.len(), 1);
            assert!(floor[0]
                .iter()
                .all(|&id| (cut.positions[id as usize][2] - (2. - depth)).abs() < 1e-12));
            let surface = cut.surface().unwrap();
            assert!(surface.distance_world([0., 0., 1.86]) > surface.voxel_size());
            assert!(surface.distance_world([0., 0., 0.22]) < -surface.voxel_size());
        }
        let (save, d, through) = block.inward_extrude_face(cap, -3.).unwrap();
        assert_eq!((d, through), (-2., true));
        let open = CageProject::read(&save).unwrap();
        assert_eq!(open.cells.len(), 8);
        assert_eq!(selection(&open).len(), 8);
        let surface = open.surface().unwrap();
        for z in [0., 0.4, 1., 1.6, 2.] {
            assert!(surface.distance_world([0., 0., z]) > surface.voxel_size());
        }
    }
}
