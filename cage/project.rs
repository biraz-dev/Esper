//! Evaluate the geometry in a version-one .esper document.
use crate::{
    hexahedron::validate_pose_cell, native_cage::boundary_faces, CageQuad, CageSurface, EdgeCrease,
    SubdivisionError, SurfaceError, SurfaceTriangle,
};
use serde::Deserialize;
use std::{
    collections::{BTreeMap, HashSet},
    fmt,
    sync::{Arc, Mutex, OnceLock},
};
#[path = "project_chart.rs"]
mod chart;
#[path = "project_junction.rs"]
pub(crate) mod junction_settings;
use chart::{Chart, Detail};
pub use chart::{ProjectExtrusionPlan, ProjectTopologyPlan, ProjectTopologyPreview};
use junction_settings::LocalJunctions;
type D = [f64; 3];

#[derive(Debug)]
pub enum ProjectError {
    Json(serde_json::Error),
    Invalid(&'static str),
    Fold,
    LoopCut(crate::LoopCutError),
    Inset(crate::RegionInsetError),
    Extrusion(crate::RegionExtrusionError),
    Bridge(crate::BridgeError),
    Tunnel(crate::TunnelError),
    BridgeDetail(&'static str),
    Subdivision(SubdivisionError),
    Surface(SurfaceError),
}
impl fmt::Display for ProjectError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Json(error) => write!(f, "invalid project JSON: {error}"),
            Self::Invalid(part) => write!(f, "invalid cage project {part}"),
            Self::Fold => write!(f, "the proposed edit would fold the surface"),
            Self::LoopCut(e) => e.fmt(f),
            Self::Inset(e) => e.fmt(f),
            Self::Extrusion(e) => e.fmt(f),
            Self::Bridge(e) => e.fmt(f),
            Self::Tunnel(e) => e.fmt(f),
            Self::BridgeDetail(message) => f.write_str(message),
            Self::Subdivision(e) => e.fmt(f),
            Self::Surface(e) => e.fmt(f),
        }
    }
}
impl std::error::Error for ProjectError {}
impl From<SurfaceError> for ProjectError {
    fn from(e: SurfaceError) -> Self {
        Self::Surface(e)
    }
}
impl From<SubdivisionError> for ProjectError {
    fn from(e: SubdivisionError) -> Self {
        Self::Subdivision(e)
    }
}

#[derive(Deserialize)]
struct Document {
    format: String,
    version: u32,
    model: Model,
}
#[derive(Deserialize)]
struct Model {
    #[serde(default)]
    freeform: bool,
    #[serde(default)]
    junctions: LocalJunctions,
    #[serde(default)]
    pins: Vec<u32>,
    verts: Vec<D>,
    cells: Vec<[u32; 8]>,
    creases: BTreeMap<String, f64>,
    blend: f32,
    detail: Option<Detail>,
    frozen: Option<Frozen>,
}
#[derive(Deserialize)]
struct Frozen {
    #[serde(default)]
    freeform: bool,
    vertices: Vec<D>,
    quads: Vec<FrozenFace>,
    creases: BTreeMap<String, f64>,
    detail: Option<Detail>,
}
#[derive(Deserialize)]
struct FrozenFace {
    owner: u32,
    face: u8,
    ids: [u32; 4],
}

pub(super) fn valid_positions(points: &[D], count: usize) -> bool {
    points.len() == count && points.iter().flatten().all(|&v| (v as f32).is_finite())
}
pub(super) fn distinct(ids: &[u32], count: usize) -> bool {
    ids.iter()
        .enumerate()
        .all(|(i, &v)| (v as usize) < count && !ids[..i].contains(&v))
}
pub(super) fn parse_key<const N: usize>(
    text: &str,
    count: usize,
) -> Result<[u32; N], ProjectError> {
    let mut it = text.split('/');
    let mut ids = [0; N];
    for val in &mut ids {
        let s = it.next().ok_or(ProjectError::Invalid("component key"))?;
        *val = s
            .parse()
            .map_err(|_| ProjectError::Invalid("component key"))?;
        if val.to_string() != s {
            return Err(ProjectError::Invalid("component key"));
        }
    }
    if it.next().is_some() || ids.windows(2).any(|w| w[0] >= w[1]) || !distinct(&ids, count) {
        return Err(ProjectError::Invalid("component key"));
    }
    Ok(ids)
}
fn read_creases(
    input: BTreeMap<String, f64>,
    count: usize,
) -> Result<Vec<EdgeCrease>, ProjectError> {
    input
        .into_iter()
        .map(|(k, weight)| {
            if !(0. ..=1.).contains(&weight) {
                return Err(ProjectError::Invalid("crease weight"));
            }
            Ok(EdgeCrease {
                vertices: parse_key(&k, count)?,
                weight,
            })
        })
        .collect()
}
fn crease_json(creases: &[EdgeCrease]) -> serde_json::Value {
    let mut edges = serde_json::Map::new();
    for e in creases {
        let mut ids = e.vertices;
        ids.sort_unstable();
        edges.insert(format!("{}/{}", ids[0], ids[1]), e.weight.into());
    }
    edges.into()
}
fn finish_file(doc: &serde_json::Value) -> Result<String, ProjectError> {
    let result = serde_json::to_string(doc).map_err(ProjectError::Json)?;
    if result.len() > 24 * 1024 * 1024 {
        return Err(ProjectError::Invalid("size (24 MiB maximum)"));
    }
    Ok(result)
}
fn validate_creases(creases: &[EdgeCrease], count: usize) -> Result<(), ProjectError> {
    let mut keys = HashSet::new();
    if creases.iter().any(|e| {
        let mut ids = e.vertices;
        ids.sort_unstable();
        !distinct(&ids, count) || !keys.insert(ids) || !(0. ..=1.).contains(&e.weight)
    }) {
        return Err(ProjectError::Invalid("control creases"));
    }
    Ok(())
}
fn validate_pose(points: &[D], cells: &[[u32; 8]], freeform: bool) -> Result<(), ProjectError> {
    for (i, cell) in cells.iter().enumerate() {
        if !distinct(cell, points.len()) {
            return Err(ProjectError::Invalid("cell control index"));
        }
        let corners = cell.map(|id| points[id as usize]);
        validate_pose_cell(&corners, freeform).map_err(|e| SurfaceError::Cell(i, e))?;
    }
    Ok(())
}

/// Evaluated outward triangles, owner IDs, and their per-corner tangent words.
/// An empty tangent array requests the ordinary crease-aware guide normals.
#[derive(Clone)]
pub struct EvaluatedBoundary {
    junctions: Vec<crate::junction::Binding>,
    /// World placement of the local float32 triangles.
    pub frame: crate::SurfaceFrame,
    pub triangles: Vec<SurfaceTriangle>,
    pub tangents: Vec<[u32; 3]>,
}
impl EvaluatedBoundary {
    /// Build the same volumetric field as the editor after a settled edit.
    pub fn surface(&self, blend: f32) -> Result<CageSurface, SurfaceError> {
        let surface = if !self.junctions.is_empty() {
            let tangents: Vec<_> = self.tangents.iter().flatten().map(|&v| v as f32).collect();
            CageSurface::build(&self.triangles, None, blend, &tangents, &self.junctions)
        } else if self.tangents.is_empty() {
            CageSurface::from_boundary_auto(&self.triangles, blend)
        } else {
            CageSurface::from_boundary_with_tangents(&self.triangles, &self.tangents, blend)
        }?;
        Ok(surface.with_frame(self.frame))
    }
    fn rows(&self) -> Vec<[f32; 10]> {
        self.triangles
            .iter()
            .map(|t| {
                let mut row = [0.; 10];
                row[0] = t.cell as f32;
                row[1..].copy_from_slice(t.points.as_flattened());
                row
            })
            .collect()
    }
}

fn cached<T>(
    slot: &OnceLock<T>,
    build: impl FnOnce() -> Result<T, ProjectError>,
) -> Result<&T, ProjectError> {
    if let Some(value) = slot.get() {
        return Ok(value);
    }
    let value = build()?;
    Ok(slot.get_or_init(|| value))
}

// Consecutive depth samples usually change the floor position while preserving
// exactly the same directed cell connectivity. Keep one layout per source.
struct PocketLayout {
    cells: Vec<[u32; 8]>,
    faces: Vec<crate::BoundaryFace>,
    chart: Chart,
}

struct PocketMouth {
    cells: Vec<[u32; 8]>,
    source: (usize, u8),
    width: f64,
    front: BTreeMap<u32, u32>,
    rear: BTreeMap<u32, u32>,
}

// Every distance in an edit shares the same entrance, source boundary and
// opposite-face route. A legacy interface is repaired once for that route.
struct PocketRoute {
    source: (usize, u8),
    mouth: PocketMouth,
    original: usize,
    boundary: Vec<crate::BoundaryFace>,
    column: crate::tunnel::Column,
    joined: Result<Option<CageProject>, crate::TunnelError>,
}

struct CutReference {
    guide: Vec<D>,
    delta: Vec<D>,
    authored: serde_json::Value,
    transfer: OnceLock<(crate::SurfaceFrame, crate::inherited::TangentTransfer)>,
}

/// Geometry and reusable evaluation plans for an editor project.
/// The optional frozen snapshot is the visible skin until the first cage edit.
pub struct CageProject {
    junctions: LocalJunctions,
    pins: Vec<u32>,
    source: Box<str>,
    live_topology_template: OnceLock<serde_json::Value>,
    pocket_layout: Mutex<Option<Arc<PocketLayout>>>,
    pocket_route: Mutex<Option<Arc<PocketRoute>>>,
    cut_reference: OnceLock<CutReference>,
    rebound_tangents: bool,
    positions: Vec<D>,
    cells: Vec<[u32; 8]>,
    creases: Vec<EdgeCrease>,
    blend: f32,
    live: Chart,
    frozen: Option<EvaluatedBoundary>,
}
impl CageProject {
    /// Start a version-one project directly from a valid hex lattice.
    /// The initial workspace opens in face mode, fits the cage bounds and
    /// leaves all components deselected.
    pub fn from_cage(
        positions: &[D],
        cells: &[[u32; 8]],
        creases: &[EdgeCrease],
        blend: f32,
    ) -> Result<Self, ProjectError> {
        if !(8..=512).contains(&positions.len())
            || !valid_positions(positions, positions.len())
            || !(1..=64).contains(&cells.len())
        {
            return Err(ProjectError::Invalid("control cage"));
        }
        if !(0. ..=0.65).contains(&blend) {
            return Err(ProjectError::Invalid("blend"));
        }
        validate_creases(creases, positions.len())?;
        let bounds =
            positions
                .iter()
                .fold([[f64::INFINITY; 3], [f64::NEG_INFINITY; 3]], |mut b, p| {
                    for k in 0..3 {
                        b[0][k] = b[0][k].min(p[k]);
                        b[1][k] = b[1][k].max(p[k]);
                    }
                    b
                });
        let target: D = std::array::from_fn(|k| 0.5 * (bounds[0][k] + bounds[1][k]));
        let span = (0..3)
            .map(|k| (bounds[1][k] - bounds[0][k]).powi(2))
            .sum::<f64>()
            .sqrt()
            * 1.25;
        let json = serde_json::json!({
            "format":"esper.cage","version":1,"mode":"face","selected":[],"active":-1,
            "workspace":{"preset":"box","show":true,"onSurface":true,"material":0,
            "camera":{"target":target,"yaw":0.55,"pitch":0.32,"span":span}},
            "model":{"verts":positions,"cells":cells,"creases":crease_json(creases),"blend":blend}
        });
        Self::read(&finish_file(&json)?)
    }
    /// Serialized project in its original or newly initialized pose. To
    /// commit a proposed edit, use the document returned by that operation.
    pub fn document(&self) -> &str {
        &self.source
    }

    /// Read model geometry from the version-one JSON envelope. Workspace,
    /// camera, selection, and history belong to the host.
    pub fn read(json: &str) -> Result<Self, ProjectError> {
        if json.len() > 24 * 1024 * 1024 {
            return Err(ProjectError::Invalid("size (24 MiB maximum)"));
        }
        let doc: Document = serde_json::from_str(json).map_err(ProjectError::Json)?;
        if doc.format != "esper.cage" || doc.version != 1 {
            return Err(ProjectError::Invalid("format or version"));
        }
        let Model {
            freeform,
            junctions,
            verts: positions,
            pins,
            cells,
            creases,
            blend,
            detail,
            frozen,
        } = doc.model;
        if !(0. ..=0.65).contains(&blend) {
            return Err(ProjectError::Invalid("blend"));
        }
        let count = positions.len();
        if pins.len() > count || !distinct(&pins, count) {
            return Err(ProjectError::Invalid("pinned controls"));
        }
        let faces = boundary_faces(count, &cells)?
            .iter()
            .map(|f| f.quad)
            .collect();
        validate_pose(&positions, &cells, freeform)?;
        junctions.validate(&positions, &cells)?;
        let creases = read_creases(creases, count)?;
        let missing_tangents = detail.as_ref().is_some_and(|d| d.tangents.is_none());
        let mut rebound_tangents = false;
        let mut live = Chart::from_document(count, faces, detail, freeform)?;
        let frozen = if let Some(f) = frozen {
            let n = f.vertices.len();
            if !(8..=512).contains(&n)
                || !(6..=384).contains(&f.quads.len())
                || !valid_positions(&f.vertices, n)
                || f.quads.iter().any(|q| q.owner >= 64 || q.face >= 6)
            {
                return Err(ProjectError::Invalid("frozen guide"));
            }
            let check_saved = !live.tangents.is_empty() && {
                let mut valence = [0u16; 512];
                f.quads.iter().flat_map(|q| q.ids).any(|id| {
                    valence.get_mut(id as usize).is_some_and(|count| {
                        *count += 1;
                        *count > 4
                    })
                })
            };
            let faces = f
                .quads
                .into_iter()
                .map(|q| CageQuad {
                    cell: q.owner,
                    vertices: q.ids,
                })
                .collect();
            let source = Chart::from_document(n, faces, f.detail, f.freeform)?
                .evaluate(&f.vertices, &read_creases(f.creases, n)?)?;
            if missing_tangents || check_saved {
                // Restore only a missing binding or an exact historical one.
                let target =
                    live.boundary_in_frame(&live.points(&positions, &creases)?, source.frame)?;
                let normal_words = source
                    .tangents
                    .iter()
                    .map(|r| r.map(|v| v as f32))
                    .collect::<Vec<_>>();
                let saved: Vec<_> = live.tangents.iter().map(|r| r.map(|v| v as f32)).collect();
                if let Some(words) = crate::inherited::restore_rows(
                    &source.rows(),
                    &normal_words,
                    &target.rows(),
                    &saved,
                ) {
                    live.tangents = words.into_iter().map(|r| r.map(|v| v as u32)).collect();
                    rebound_tangents = true;
                }
            }
            Some(source)
        } else {
            None
        };
        Ok(Self {
            junctions,
            source: json.into(),
            pins,
            live_topology_template: OnceLock::new(),
            pocket_layout: Mutex::new(None),
            pocket_route: Mutex::new(None),
            cut_reference: OnceLock::new(),
            rebound_tangents,
            positions,
            cells,
            creases,
            blend,
            live,
            frozen,
        })
    }
    pub fn positions(&self) -> &[D] {
        &self.positions
    }
    pub fn pinned_controls(&self) -> &[u32] {
        &self.pins
    }
    fn inherit_material_pins(
        &self,
        file: String,
        cells: &[[u32; 8]],
        owners: &[usize],
        coordinates: &[[D; 8]],
    ) -> Result<String, ProjectError> {
        if self.pins.is_empty() {
            return Ok(file);
        }
        let pins = crate::material_pins::inherited(
            &self.pins,
            self.positions.len(),
            &self.cells,
            cells,
            owners,
            coordinates,
        )
        .ok_or(ProjectError::Invalid("parent cage controls"))?;
        let mut doc: serde_json::Value = serde_json::from_str(&file).map_err(ProjectError::Json)?;
        doc["model"]["pins"] = serde_json::json!(pins);
        finish_file(&doc)
    }
    pub fn cells(&self) -> &[[u32; 8]] {
        &self.cells
    }
    pub fn creases(&self) -> &[EdgeCrease] {
        &self.creases
    }
    pub fn blend(&self) -> f32 {
        self.blend
    }
    pub fn has_frozen_guide(&self) -> bool {
        self.frozen.is_some()
    }
    /// Evaluate the visible boundary exactly as reopened, including a
    /// shape-preserving frozen snapshot when present.
    pub fn boundary(&self) -> Result<EvaluatedBoundary, ProjectError> {
        let mut boundary = if let Some(frozen) = &self.frozen {
            frozen.clone()
        } else {
            self.live.evaluate(&self.positions, &self.creases)?
        };
        boundary.junctions = self.junctions.resolved(
            &self.positions,
            &self.cells,
            boundary.frame,
            self.frozen.is_some(),
        );
        Ok(boundary)
    }
    pub fn surface(&self) -> Result<CageSurface, ProjectError> {
        Ok(self.boundary()?.surface(self.blend)?)
    }
    /// Save an accepted control/crease/blend edit with unchanged topology.
    /// This writes a live document, releasing the frozen snapshot and keeping
    /// its recovered tangent planes, selection, workspace and extension fields.
    /// Use the original document to preserve a still-frozen unedited model.
    pub fn write_live(
        &self,
        positions: &[D],
        creases: &[EdgeCrease],
        blend: f32,
    ) -> Result<String, ProjectError> {
        if !(0. ..=0.65).contains(&blend) {
            return Err(ProjectError::Invalid("blend"));
        }
        self.evaluate_live(positions, creases)?;
        let mut doc: serde_json::Value =
            serde_json::from_str(&self.source).map_err(ProjectError::Json)?;
        let model = doc["model"]
            .as_object_mut()
            .ok_or(ProjectError::Invalid("model"))?;
        model.remove("frozen");
        model.insert("verts".into(), serde_json::json!(positions));
        model.insert("creases".into(), crease_json(creases));
        if blend != self.blend {
            model.insert("blend".into(), blend.into());
        }
        if self.rebound_tangents {
            model
                .get_mut("detail")
                .and_then(|d| d.as_object_mut())
                .ok_or(ProjectError::Invalid("inherited charts"))?
                .insert("tangents".into(), self.live.tangent_map());
        }
        finish_file(&doc)
    }
    fn serialize_topology(
        &self,
        positions: &[D],
        cells: &[[u32; 8]],
        creases: &[EdgeCrease],
        detail: Option<serde_json::Value>,
        selection: (&str, Vec<Vec<u32>>, usize),
        freeze: bool,
    ) -> Result<String, ProjectError> {
        if !selection.1.is_empty() && selection.2 >= selection.1.len() {
            return Err(ProjectError::Invalid("active component"));
        }
        let mut doc = if freeze {
            serde_json::from_str(&self.source).map_err(ProjectError::Json)?
        } else {
            // Keep extension fields, blend and workspace. Every live topology
            // edit replaces the cage and fitted samples, which can fill most
            // of an authored document. Parse and discard those fields once.
            cached(&self.live_topology_template, || {
                let mut template: serde_json::Value =
                    serde_json::from_str(&self.source).map_err(ProjectError::Json)?;
                let model = template["model"]
                    .as_object_mut()
                    .ok_or(ProjectError::Invalid("model"))?;
                for field in ["verts", "cells", "creases", "detail", "frozen"] {
                    model.remove(field);
                }
                Ok(template)
            })?
            .clone()
        };
        let model = doc["model"]
            .as_object_mut()
            .ok_or(ProjectError::Invalid("model"))?;
        if freeze && !model.contains_key("frozen") {
            let faces = crate::native_cage::boundary_faces(self.positions.len(), &self.cells)?;
            let faces:Vec<_>=faces.into_iter().map(|f|serde_json::json!({"ids":f.quad.vertices,"owner":f.quad.cell,"face":f.side})).collect();
            let mut guide = serde_json::json!({"vertices":model["verts"], "quads":faces, "creases":model["creases"]});
            if self.live.freeform {
                guide["freeform"] = true.into();
            }
            let source = self.boundary()?;
            let pairs: Vec<_> = crate::contact::find(source.rows().as_flattened(), None)
                .into_keys()
                .collect();
            guide["contacts"] = serde_json::json!(pairs);
            if let Some(detail) = model.get("detail") {
                guide["detail"] = detail.clone();
            }
            model.insert("frozen".into(), guide);
        }
        model.insert("verts".into(), serde_json::json!(positions));
        model.insert("cells".into(), serde_json::json!(cells));
        if !self.junctions.empty() {
            let next = self
                .junctions
                .transferred(&self.positions, &self.cells, positions, cells);
            if next.empty() {
                model.remove("junctions");
            } else {
                model.insert("junctions".into(), serde_json::json!(next));
            }
        }
        model.insert("creases".into(), crease_json(creases));
        if let Some(detail) = detail {
            model.insert("detail".into(), detail);
        } else {
            model.remove("detail");
        }
        doc["mode"] = selection.0.into();
        doc["selected"] = serde_json::json!(selection.1);
        doc["active"] = if selection.1.is_empty() {
            (-1).into()
        } else {
            selection.2.into()
        };
        finish_file(&doc)
    }
    /// Evaluate a live vertex/crease edit against the original authored
    /// topology and rest charts. The frozen snapshot remains available for undo.
    pub fn evaluate_live(
        &self,
        positions: &[D],
        creases: &[EdgeCrease],
    ) -> Result<EvaluatedBoundary, ProjectError> {
        if !valid_positions(positions, self.positions.len()) {
            return Err(ProjectError::Invalid("control positions"));
        }
        if self
            .pins
            .iter()
            .any(|&id| positions[id as usize] != self.positions[id as usize])
        {
            return Err(ProjectError::Invalid("a pinned control would move"));
        }
        validate_creases(creases, positions.len())?;
        validate_pose(positions, &self.cells, self.live.freeform)?;
        let mut boundary = self.live.evaluate(positions, creases)?;
        boundary.junctions = self
            .junctions
            .resolved(positions, &self.cells, boundary.frame, false);
        Ok(boundary)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const LEGACY: &str = include_str!("review/concave-inset-after.esper");

    #[test]
    fn freeform_reopens_crossings_without_weakening_control_or_mesh_validation() {
        let mut cube: [D; 8] =
            std::array::from_fn(|i| [1, 2, 4].map(|b| if i & b == 0 { -0.72 } else { 0.72 }));
        for id in [3, 7] {
            cube[id][0] = -1.35;
        }
        let mut doc = serde_json::json!({
            "format":"esper.cage","version":1,
            "workspace":{"dragLimits":false, "symmetry":{"axis":2,"offset":0}},
            "model":{"verts":cube,"cells":[[0,1,2,3,4,5,6,7]],"blend":0.24,
            "pins":[0,4],"junctions":{"welds":[[[0,4]]]},"creases":{"2/6":0.75,"3/7":0.75}}
        });
        assert!(CageProject::read(&doc.to_string()).is_err());
        doc["model"]["freeform"] = true.into();
        doc["workspace"]["dragLimits"] = true.into();
        let project = CageProject::read(&doc.to_string()).unwrap();
        let saved = project.write_live(&cube, project.creases(), 0.24).unwrap();
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&saved).unwrap(),
            doc
        );
        let reopened = CageProject::read(&saved).unwrap();
        assert_eq!(reopened.positions(), cube);
        assert_eq!(reopened.pinned_controls(), [0, 4]);
        assert!(reopened.boundary().is_ok());

        let mut bad = cube;
        bad[0][0] += 0.1;
        assert!(project.write_live(&bad, &[], 0.).is_err());
        bad = cube;
        bad[3][0] = 1e30;
        assert!(project.write_live(&bad, &[], 0.).is_err());
        doc["model"]["cells"][0][0] = 1.into();
        assert!(CageProject::read(&doc.to_string()).is_err());

        // Zero thickness is a valid editable pose but cannot form a solid.
        let flat = cube.map(|[x, _, z]| [x, -0.72, z]);
        let saved = project.write_live(&flat, &[], 0.).unwrap();
        let reopened = CageProject::read(&saved).unwrap();
        assert_eq!(reopened.positions(), flat);
        assert!(matches!(reopened.surface(), Err(ProjectError::Surface(_))));
    }

    #[test]
    fn saved_live_edit_keeps_state_and_matches_its_reopened_guide() {
        let original: serde_json::Value = serde_json::from_str(LEGACY).unwrap();
        let p = CageProject::read(LEGACY).unwrap();
        assert!(p.has_frozen_guide());
        let mut points = p.positions().to_vec();
        for id in original["selected"]
            .as_array()
            .unwrap()
            .iter()
            .flat_map(|face| face.as_array().unwrap())
            .map(|id| id.as_u64().unwrap() as usize)
            .collect::<HashSet<_>>()
        {
            points[id][2] += 0.037;
        }
        let proposal = p.evaluate_live(&points, p.creases()).unwrap();
        assert!(proposal.tangents.iter().flatten().any(|&v| v != 0));
        let saved = p.write_live(&points, p.creases(), 0.3).unwrap();
        let doc: serde_json::Value = serde_json::from_str(&saved).unwrap();
        for field in ["mode", "workspace", "active", "selected"] {
            assert_eq!(doc[field], original[field]);
        }
        assert!(doc["model"].get("frozen").is_none());
        let reopened = CageProject::read(&saved).unwrap();
        assert!(!reopened.has_frozen_guide());
        assert_eq!(reopened.blend(), 0.3);
        let b = reopened.boundary().unwrap();
        assert_eq!(b.tangents, proposal.tangents);
        assert_eq!(b.triangles.len(), proposal.triangles.len());
        for (a, b) in b.triangles.iter().zip(proposal.triangles) {
            assert_eq!(a.points, b.points);
            assert_eq!(a.cell, b.cell);
        }
        assert!(p.has_frozen_guide());
    }

    #[test]
    fn distant_controls_queries_topology_and_frozen_guides_share_world_placement() {
        let cube: [D; 8] =
            std::array::from_fn(|i| [1, 2, 4].map(|b| if i & b == 0 { -0.75 } else { 0.75 }));
        let cell = [0, 1, 2, 3, 4, 5, 6, 7];
        let base = CageProject::from_cage(&cube, &[cell], &[], 0.)
            .unwrap()
            .surface()
            .unwrap();
        let ray = [0., 0., -1.];
        let reference = base.grid().raycast_world([0., 0., 2.], ray, 4.).unwrap();
        for offset in [[2e6, -1e6, 5e5], [-5e8, 2.5e8, -1.25e8], [4e9, -2e9, 1e9]] {
            let world = |p: D| std::array::from_fn(|i| p[i] + offset[i]);
            let positions = cube.map(world);
            let project = CageProject::from_cage(&positions, &[cell], &[], 0.).unwrap();
            assert_eq!(project.positions(), &positions);
            let surface = project.surface().unwrap();
            let direct = crate::HexCage::new(8, &[cell])
                .unwrap()
                .surface(&positions, &[], 0.)
                .unwrap();
            assert_eq!(surface.grid().distances, direct.grid().distances);
            assert_eq!(surface.frame().origin, offset);
            assert_eq!(surface.grid().dimensions, base.grid().dimensions);
            for p in [[0.; 3], [0.15, 0.25, -0.4], [-0.35, 0.35, 0.35]] {
                assert!((surface.distance_world(world(p)) - base.distance_world(p)).abs() < 1e-5);
            }
            let hit = surface
                .grid()
                .raycast_world(world([0., 0., 2.]), ray, 4.)
                .unwrap();
            assert!((reference.distance - hit.distance).abs() < 1e-5);
            assert!(surface.distance_world(hit.position).abs() < 1e-5);
            assert!(surface.normal_world(hit.position).unwrap()[2] > 0.99);
            let insert = project.inset_faces(&[(0, 5)], 0, 0.25).unwrap();
            let frozen = CageProject::read(&insert).unwrap();
            assert_eq!(&frozen.positions()[..8], &positions);
            let shown = frozen.boundary().unwrap();
            assert_eq!(shown.frame, surface.frame());
            assert_eq!(
                shown.triangles[0].points,
                project.boundary().unwrap().triangles[0].points
            );
            let mut controls = frozen.positions().to_vec();
            controls[8][2] += 0.00625;
            let edited =
                CageProject::read(&frozen.write_live(&controls, frozen.creases(), 0.).unwrap())
                    .unwrap();
            assert_eq!(edited.positions(), controls);
            assert!(!edited.has_frozen_guide());
            assert_eq!(edited.boundary().unwrap().frame.origin, offset);
        }
    }

    #[test]
    fn invalid_edits_and_damaged_projects_fail_without_modifying_the_source() {
        let text = include_str!("review/orientation-oblique.esper");
        let p = CageProject::read(text).unwrap();
        let mut damaged = p.positions().to_vec();
        damaged[0] = damaged[1];
        assert!(p.write_live(&damaged, p.creases(), p.blend()).is_err());
        let beyond = EdgeCrease {
            vertices: [0, 512],
            weight: 0.3,
        };
        assert!(p.evaluate_live(p.positions(), &[beyond]).is_err());
        let mut d: serde_json::Value = serde_json::from_str(text).unwrap();
        d["model"]["detail"] = serde_json::json!({"0/1/2/3":[0.]});
        assert!(CageProject::read(&d.to_string()).is_err());
        d["model"]["detail"] = serde_json::json!({"controlOffsets":[]});
        assert!(CageProject::read(&d.to_string()).is_err());
        assert!(p
            .surface()
            .unwrap()
            .grid()
            .distances
            .iter()
            .any(|&d| d < 0.));
    }
}
