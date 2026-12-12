//! Safe native entry point for the same SDF and mesh used in the browser.
use crate::{dot, mesh::Mesh, Scene, V};
use std::collections::{HashMap, HashSet};
use std::fmt;
#[path = "bridge_guide.rs"]
pub(crate) mod guide;

/// Right-handed, Y-up model coordinates.
pub type Point3 = [f32; 3];

/// An outward-oriented triangle of the evaluated cage. The parent cell ID
/// distinguishes two distant parts of a cage that have come into contact.
#[derive(Clone, Copy, Debug)]
pub struct SurfaceTriangle {
    pub points: [Point3; 3],
    pub cell: u32,
}

#[derive(Debug, PartialEq, Eq)]
pub enum SurfaceError {
    Cell(usize, crate::CellError),
    Empty,
    InvalidBlend,
    InvalidTriangle(usize),
    InvalidTangents,
    OpenBoundary,
    EmptyInterior,
    Subdivision(crate::SubdivisionError),
    InvalidContact(usize),
}
impl fmt::Display for SurfaceError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Cell(index, error) => write!(f, "cell {index}: {error}"),
            Self::Subdivision(error) => write!(f, "{error}"),
            Self::Empty => write!(f, "the boundary needs at least one triangle"),
            Self::InvalidBlend => write!(f, "blend distance must be finite and nonnegative"),
            Self::InvalidTangents => write!(f, "invalid inherited tangent planes"),
            Self::InvalidTriangle(i) => write!(f, "invalid boundary triangle {i}"),
            Self::OpenBoundary => {
                write!(f, "boundary triangles do not form closed, oriented sheets")
            }
            Self::EmptyInterior => write!(
                f,
                "the boundary encloses no resolvable outward-oriented volume"
            ),
            Self::InvalidContact(i) => write!(f, "invalid contact pair {i}"),
        }
    }
}
impl std::error::Error for SurfaceError {}

/// The settled, blended zero surface of an authored cage. Pass its subdivided
/// boundary and the pairs of non-neighbor cells that may overlap. Surface
/// winding certifies actual contact before applying a blend.
pub struct CageSurface {
    scene: Scene,
    frame: crate::SurfaceFrame,
}

/// Immutable lattice backing the final, blended surface. The first sample
/// is at `origin`. Coordinates and distances are in model units. Samples
/// are ordered X first, then Y, then Z; negative distances are inside.
#[derive(Clone, Copy)]
pub struct SdfGrid<'a> {
    /// Local coordinates of the first lattice sample.
    pub origin: Point3,
    pub frame: crate::SurfaceFrame,
    pub spacing: f32,
    pub dimensions: [usize; 3],
    pub distances: &'a [f32],
}

impl CageSurface {
    pub fn from_boundary(
        triangles: &[SurfaceTriangle],
        candidate_pairs: &[[u32; 2]],
        blend: f32,
    ) -> Result<Self, SurfaceError> {
        Self::build(triangles, Some(candidate_pairs), blend, &[], &[])
    }
    /// Detect intersecting evaluated charts and soften their actual overlap.
    /// Use this entry point when the host has no contact broad phase of its own.
    pub fn from_boundary_auto(
        triangles: &[SurfaceTriangle],
        blend: f32,
    ) -> Result<Self, SurfaceError> {
        Self::build(triangles, None, blend, &[], &[])
    }
    /// Use the chart's saved tangent planes when rendering or exporting an
    /// edited boundary. Each triangle carries three corner words from the
    /// project's tangent arrays. Bits 0..12 and 12..24 are signed direction
    /// cosines scaled by 2047 in the triangle's moving tangent frame.
    pub fn from_boundary_with_tangents(
        triangles: &[SurfaceTriangle],
        tangents: &[[u32; 3]],
        blend: f32,
    ) -> Result<Self, SurfaceError> {
        if tangents.len() != triangles.len()
            || tangents.iter().flatten().any(|&word| word > 0x00ff_ffff)
        {
            return Err(SurfaceError::InvalidTangents);
        }
        let codes: Vec<_> = tangents.iter().flatten().map(|&word| word as f32).collect();
        Self::build(triangles, None, blend, &codes, &[])
    }
    pub(crate) fn build(
        triangles: &[SurfaceTriangle],
        candidates: Option<&[[u32; 2]]>,
        blend: f32,
        tangents: &[f32],
        bindings: &[crate::junction::Binding],
    ) -> Result<Self, SurfaceError> {
        if triangles.is_empty() {
            return Err(SurfaceError::Empty);
        }
        if !blend.is_finite() || blend < 0. {
            return Err(SurfaceError::InvalidBlend);
        }
        let mut data =
            Vec::with_capacity(triangles.len() * 10 + candidates.map_or(0, |p| p.len() * 2));
        let mut edge_balance = HashMap::new();
        let mut owners = HashSet::new();
        let key = |p: V| p.map(|x| if x == 0. { 0 } else { x.to_bits() });
        // Use a local origin and f64 for signed volume so a small cage far
        // from the world origin gets the same orientation check.
        let origin = triangles[0].points[0].map(f64::from);
        let mut volume_six = 0.0;
        for (i, triangle) in triangles.iter().enumerate() {
            let [a, b, c] = triangle.points;
            if !guide::valid_triangle(triangle) {
                return Err(SurfaceError::InvalidTriangle(i));
            }
            volume_six += guide::volume_term(triangle, origin);
            for (a, b) in [(a, b), (b, c), (c, a)] {
                let (a, b) = (key(a), key(b));
                let (edge, sign) = if a < b { ((a, b), 1) } else { ((b, a), -1) };
                *edge_balance.entry(edge).or_insert(0i32) += sign;
            }
            owners.insert(triangle.cell);
            data.push(triangle.cell as f32);
            for p in triangle.points {
                data.extend_from_slice(&p);
            }
        }
        if edge_balance.values().any(|&count| count != 0) {
            return Err(SurfaceError::OpenBoundary);
        }
        if volume_six <= 0. {
            return Err(SurfaceError::EmptyInterior);
        }
        let mut detected = None;
        if let Some(given) = candidates {
            let mut pairs = HashSet::new();
            for (i, &[a, b]) in given.iter().enumerate() {
                if a == b || !owners.contains(&a) || !owners.contains(&b) {
                    return Err(SurfaceError::InvalidContact(i));
                }
                if pairs.insert((a.min(b), a.max(b))) {
                    data.extend([a as f32, b as f32]);
                }
            }
        } else if owners.len() > 1 {
            let seams = crate::contact::find(&data, None);
            for &(a, b) in seams.keys() {
                data.extend([a as f32, b as f32]);
            }
            detected = Some(seams);
        }
        let mut scene = Scene::default();
        scene.prepare_with_contacts(
            &data,
            triangles.len(),
            blend,
            crate::FieldPass::Settled,
            detected.as_ref(),
            (tangents, bindings),
        );
        if !scene.volume.dist.iter().any(|&v| v < 0.) {
            return Err(SurfaceError::EmptyInterior);
        }
        Ok(Self {
            scene,
            frame: Default::default(),
        })
    }

    /// Place a local boundary or SDF in an authored world frame.
    pub fn with_frame(mut self, frame: crate::SurfaceFrame) -> Self {
        self.frame = frame;
        self
    }
    pub fn frame(&self) -> crate::SurfaceFrame {
        self.frame
    }
    pub fn distance_world(&self, position: [f64; 3]) -> f32 {
        self.distance(self.frame.to_local(position))
    }
    pub fn normal_world(&self, position: [f64; 3]) -> Option<Point3> {
        self.normal(self.frame.to_local(position))
    }
    /// Project world-space chart points, returning local float32 crossings.
    /// Convert a crossing back to world using `frame().to_world(point)`.
    /// The sample order and shared grid indices come from the subdivision plan.
    /// Interior and buried samples without an exterior crossing yield `None`.
    pub fn project_chart_samples(
        &self,
        plan: &crate::SubdivisionPlan,
        positions: &[[f64; 3]],
        blend: f32,
    ) -> Result<Vec<Option<Point3>>, SurfaceError> {
        if !blend.is_finite() || blend < 0. {
            return Err(SurfaceError::InvalidBlend);
        }
        let mut charts = crate::projection::Charts::default();
        if positions.len() != plan.sample_count() {
            return Err(SurfaceError::Subdivision(crate::SubdivisionError::Position));
        }
        charts
            .positions
            .extend(positions.iter().map(|&p| self.frame.to_local(p)));
        if charts.positions.iter().flatten().any(|v| !v.is_finite()) {
            return Err(SurfaceError::Subdivision(crate::SubdivisionError::Position));
        }
        let n = plan.chart_resolution();
        for f in 0..plan.quads().len() / (n * n) {
            charts.grids.extend_from_slice(plan.face_chart(f).unwrap());
        }
        Ok(charts
            .project(&self.scene.volume, n, blend)
            .iter()
            .map(|&p| p[0].is_finite().then_some(p))
            .collect())
    }

    /// Sample at a local float32 position.
    /// Negative inside the material, positive outside, zero on its boundary.
    pub fn distance(&self, p: Point3) -> f32 {
        self.scene.volume.sample(p)
    }
    pub fn voxel_size(&self) -> f32 {
        self.scene.volume.h
    }
    pub fn grid(&self) -> SdfGrid<'_> {
        SdfGrid {
            frame: self.frame,
            ..SdfGrid::from(&self.scene.volume)
        }
    }
    /// Shading direction at a local float32 position.
    pub fn normal(&self, p: Point3) -> Option<Point3> {
        let n = self.scene.surface_normal(p);
        (dot(n, n) > 0.5).then_some(n)
    }
    /// Extract indexed faces from the final implicit volume, including fused
    /// junctions and holes. Neighbors share vertex indices.
    pub fn mesh(&self) -> Mesh {
        self.mesh_with_density(crate::MeshDensity::Standard)
    }
    pub fn mesh_with_density(&self, density: crate::MeshDensity) -> Mesh {
        let mut mesh = crate::mesh::extract_at_density(&self.scene.volume, density);
        mesh.frame = self.frame;
        mesh
    }
    /// Stream a binary glTF scene with smooth, outward-facing mesh normals.
    pub fn write_glb(
        &self,
        density: crate::MeshDensity,
        output: impl std::io::Write,
    ) -> std::io::Result<()> {
        let mesh = self.mesh_with_density(density);
        mesh.write_glb_with_normals(output, mesh.export_normals(&self.scene))
    }
    /// Wavefront OBJ with smooth, outward-facing mesh normals.
    pub fn to_obj(&self) -> String {
        self.to_obj_with_density(crate::MeshDensity::Standard)
    }
    pub fn to_obj_with_density(&self, density: crate::MeshDensity) -> String {
        let mesh = self.mesh_with_density(density);
        mesh.obj_with_normals(mesh.export_normals(&self.scene))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{add, cross};
    fn tetra() -> Vec<SurfaceTriangle> {
        let points = [[0., 0., 0.], [1., 0., 0.], [0., 1., 0.], [0., 0., 1.]];
        [[0, 2, 1], [0, 1, 3], [0, 3, 2], [1, 2, 3]]
            .map(|ids| SurfaceTriangle {
                points: ids.map(|i| points[i]),
                cell: 0,
            })
            .to_vec()
    }
    #[test]
    fn native_guide_and_mesh_share_the_same_zero_set() {
        let surface = CageSurface::from_boundary(&tetra(), &[], 0.2).unwrap();
        assert!(surface.distance([0.15, 0.15, 0.15]) < 0.);
        assert!(surface.distance([1., 1., 1.]) > 0.);
        let mesh = surface.mesh();
        assert!(!mesh.quads.is_empty());
        for p in mesh.positions {
            assert!(surface.distance(p).abs() < 0.00001);
            assert!(surface.normal(p).is_some());
        }
    }
    #[test]
    fn oblique_flat_face_keeps_its_shading_direction() {
        let mut t = tetra();
        let (s, c) = 0.37_f32.sin_cos();
        let (sy, cy) = 0.71_f32.sin_cos();
        for triangle in &mut t {
            triangle.points = triangle.points.map(|[x, y, z]| {
                let x1 = cy * x + sy * z;
                [c * x1 - s * y, s * x1 + c * y, cy * z - sy * x]
            });
        }
        let [a, b, c] = t[0].points;
        let center = std::array::from_fn(|i| (a[i] + b[i] + c[i]) / 3.);
        let direction = crate::norm(cross(add(b, a, -1.), add(c, a, -1.)));
        let surface = CageSurface::from_boundary(&t, &[], 0.).unwrap();
        let difference = add(surface.normal(center).unwrap(), direction, -1.);
        assert!(dot(difference, difference).sqrt() < 0.00015);
    }
    #[test]
    fn automatic_and_explicit_contacts_make_the_same_junction() {
        let mut triangles = tetra();
        triangles.extend(tetra().into_iter().map(|mut t| {
            t.cell = 1;
            t.points = t.points.map(|p| add(p, [0.24, 0.12, -0.09], 1.));
            t
        }));
        let auto = CageSurface::from_boundary_auto(&triangles, 0.15).unwrap();
        let manual = CageSurface::from_boundary(&triangles, &[[0, 1]], 0.15).unwrap();
        let hard = CageSurface::from_boundary(&triangles, &[], 0.15).unwrap();
        assert_eq!(auto.scene.volume.dist, manual.scene.volume.dist);
        assert!(auto
            .scene
            .volume
            .dist
            .iter()
            .zip(&hard.scene.volume.dist)
            .any(|(a, b)| b - a > 0.005));
    }
    #[test]
    fn native_import_rejects_incomplete_boundaries_and_bad_parameters() {
        let mut t = tetra();
        assert!(matches!(
            CageSurface::from_boundary(&t, &[[0, 1]], 0.),
            Err(SurfaceError::InvalidContact(0))
        ));
        assert!(matches!(
            CageSurface::from_boundary(&t, &[], f32::NAN),
            Err(SurfaceError::InvalidBlend)
        ));
        let mut reversed = t.clone();
        for face in &mut reversed {
            face.points.swap(1, 2);
        }
        assert!(matches!(
            CageSurface::from_boundary(&reversed, &[], 0.),
            Err(SurfaceError::EmptyInterior)
        ));
        t.pop();
        assert!(matches!(
            CageSurface::from_boundary(&t, &[], 0.),
            Err(SurfaceError::OpenBoundary)
        ));
        t[0].points[0][0] = f32::INFINITY;
        assert!(matches!(
            CageSurface::from_boundary(&t, &[], 0.),
            Err(SurfaceError::InvalidTriangle(0))
        ));
    }
}
