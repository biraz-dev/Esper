//! Raymarch the blended implicit volume derived from the editable subdivision cage.
//!
//! Reuse the subdivision plan while moving control vertices or painting
//! creases. Rebuild it when the host changes the boundary's connectivity.
//!
//! ```
//! use esper_cage::{CageQuad, EdgeCrease, MeshDensity, SubdivisionPlan};
//!
//! let vertices = [
//!     [-1., -1., -1.], [1., -1., -1.], [1., 1., -1.], [-1., 1., -1.],
//!     [-1., -1.,  1.], [1., -1.,  1.], [1., 1.,  1.], [-1., 1.,  1.],
//! ];
//! let faces = [[3,2,1,0], [4,5,6,7], [0,1,5,4], [1,2,6,5], [2,3,7,6], [3,0,4,7]]
//!     .map(|vertices| CageQuad { vertices, cell: 0 });
//! let plan = SubdivisionPlan::new(vertices.len(), &faces)?;
//! let creases = [EdgeCrease { vertices: [4,5], weight: 0.65 }];
//! let surface = plan.surface_auto(&vertices, &creases, 0.24)?;
//! assert!(surface.distance([0.;3]) < 0.);
//! let mesh = surface.mesh_with_density(MeshDensity::Standard);
//! assert!(!mesh.quads.is_empty());
//! # Ok::<(), Box<dyn std::error::Error>>(())
//! ```
use std::cell::RefCell;
mod bridge;
pub use bridge::{AutoBridgePlan, AutoBridgeSearch, BridgeDrop, BridgeError};
mod component_frame;
mod crease;
mod edge_slide;
mod extrude_contact;
mod extrusion;
mod stroke_extrude;
pub use edge_slide::{EdgeSlide, EdgeSlideError};
pub use extrude_contact::ExtrusionContact;
pub use stroke_extrude::{StrokeError, StrokeProfile, StrokeSweep};
mod falloff;
#[cfg(any(target_arch = "wasm32", test))]
mod surface_grab;
pub use falloff::{ConnectedDistances, ProportionalMode};
mod glb;
mod grid;
mod guide_fans;
mod heat_map;
mod hexahedron;
mod light_cache;
mod loop_cut;
#[cfg(any(feature = "project", target_arch = "wasm32"))]
mod material_pins;
mod mesh;
#[cfg(any(target_arch = "wasm32", test))]
mod mesh_preview;
mod native_cage;
#[cfg(feature = "project")]
mod project;
#[cfg(all(feature = "project", target_arch = "wasm32"))]
mod project_operation;
#[cfg(feature = "project")]
pub use project::{
    CageProject, EvaluatedBoundary, ProjectError, ProjectExtrusionPlan, ProjectTopologyPlan,
    ProjectTopologyPreview,
};
#[cfg(target_arch = "wasm32")]
mod orbit;
mod preview;
mod projection;
mod ray;
mod relax;
pub use relax::{relax_offsets, RelaxDab, RelaxStroke};
mod region_extrude;
mod region_inset;
mod region_shoulder;
mod selection;
mod subdivision;
mod surface;
mod surface_frame;
pub use component_frame::{ComponentFrame, FrameSample};
pub use hexahedron::{validate_cell, CellError, HexInset, HEX_FACES};
pub use loop_cut::{LoopCut, LoopCutError, LoopPlacement};
pub use mesh::{Mesh as SurfaceMesh, MeshDensity};
pub use native_cage::{BoundaryFace, HexCage};
pub use ray::{SurfaceHit, WorldSurfaceHit};
pub use region_extrude::{ExtrusionCorner, RegionExtrusion, RegionExtrusionError};
pub use region_inset::{RegionInset, RegionInsetError};
pub use selection::{ComponentMode, SelectionTopology};
pub use subdivision::{CageQuad, EdgeCrease, SubdivisionError, SubdivisionPlan};
pub use surface::{CageSurface, Point3, SdfGrid, SurfaceError, SurfaceTriangle};
pub use surface_frame::SurfaceFrame;
mod contact;
mod inherited;
mod junction;
mod symmetry;
pub use symmetry::{CageSymmetry, SymmetryError};
mod transform;
pub use transform::{
    fit_bend_sections, slide_at_cell_limit, BendSection, ComponentTransform, TransformFault,
};
mod true_distance;
mod tunnel;
pub use tunnel::{Tunnel, TunnelError};
mod volume;
const FAR: f32 = f32::MAX;
const AMBIENT_PROBES: [(f32, f32); 2] = [(4., 0.22), (10., 0.40)];
type V = [f32; 3];
#[derive(Clone, Copy)]
enum FieldPass {
    Settled,
    Preview(f32),
    ExactEdit,
}
impl FieldPass {
    fn editing(self) -> bool {
        !matches!(self, Self::Settled)
    }
}
fn dot(a: V, b: V) -> f32 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
fn add(a: V, b: V, t: f32) -> V {
    [a[0] + b[0] * t, a[1] + b[1] * t, a[2] + b[2] * t]
}
fn norm(v: V) -> V {
    let l = dot(v, v).sqrt().max(f32::MIN_POSITIVE);
    [v[0] / l, v[1] / l, v[2] / l]
}

// Surface blocks bound the ray interval in each screen tile. The scalar field
// remains authoritative for both intersection and picking depth.
#[derive(Clone, Default, PartialEq)]
struct GuideTriangle {
    origin: V,
    du: V,
    dv: V,
    normals: [V; 3],
    sharp: V,
    folded: bool,
    planar: bool,
    component: usize,
    // The smooth surface the facet stands for (bent.rs), at each corner: its
    // normal, one to each smooth piece of the fan there; how far inside the
    // corner it runs; and how sharp an edge meets there, from 0 to 1. And half
    // the height of each corner's tangent plane (within) over each (outer).
    // Flat: the three normals are the facet's own.
    bend: [V; 3],
    inset: V,
    crisp: V,
    rise: [V; 3],
    flat: bool,
    // Which corners of the whole surface these are: one number wherever triangles of one part share
    // a place.
    corners: [u32; 3],
}
impl GuideTriangle {
    fn from_samples(data: &[f32]) -> Vec<Self> {
        guide_fans::GuideFans::fresh(data.as_chunks::<10>().0)
    }
    fn normal(&self, p: V) -> (V, f32) {
        self.normal_with_sharpness(p, self.sharp)
    }
    fn normal_with_sharpness(&self, p: V, sharp: V) -> (V, f32) {
        let d = add(p, self.origin, -1.);
        let u = dot(d, self.du);
        let v = dot(d, self.dv);
        // Adjacent triangles agree along shared edges. Clamp projected weights
        // for voxels whose closest point is an edge or corner of this triangle.
        let w = [(1. - u - v).max(0.), u.max(0.), v.max(0.)];
        let near_fold = (dot(w, sharp) / (w[0] + w[1] + w[2]) * 2.).clamp(0., 1.);
        (
            norm(std::array::from_fn(|a| {
                w[0] * self.normals[0][a] + w[1] * self.normals[1][a] + w[2] * self.normals[2][a]
            })),
            near_fold,
        )
    }
}
fn cross(a: V, b: V) -> V {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
fn pack_lighting(n: V, occlusion: f32, folded: bool) -> [i16; 4] {
    use std::arch::wasm32::*;
    let raw = f32x4(
        n[0] * 32767.,
        n[1] * 32767.,
        n[2] * 32767.,
        occlusion * 4095.,
    );
    // Wasm's nearest instruction rounds midpoint ties to even; Rust rounds
    // them away from zero. Correct the ties rounded toward the origin.
    let even = f32x4_nearest(raw);
    let tie = f32x4_eq(f32x4_sub(f32x4_abs(raw), f32x4_abs(even)), f32x4_splat(0.5));
    let sign = v128_bitselect(raw, f32x4_splat(1.), i32x4_splat(i32::MIN));
    let rounded = i32x4_trunc_sat_f32x4(f32x4_add(even, v128_and(tie, sign)));
    let packed = i16x8_narrow_i32x4(rounded, i32x4_splat(0));
    let bytes = i64x2_extract_lane::<0>(packed).to_le_bytes();
    let mut out = std::array::from_fn(|i| i16::from_le_bytes([bytes[2 * i], bytes[2 * i + 1]]));
    if folded {
        out[3] |= 4096;
    }
    out
}
#[cfg(not(all(target_arch = "wasm32", target_feature = "simd128")))]
fn pack_lighting(n: V, occlusion: f32, folded: bool) -> [i16; 4] {
    let code = (occlusion * 4095.).round() as i16;
    let v = n.map(|x| (x * 32767.).round() as i16);
    [v[0], v[1], v[2], if folded { code | 4096 } else { code }]
}
const STUDIO_SIZE: usize = 192;
const STRIPE_SAMPLES: usize = 1024;
struct Studio {
    lut: &'static [[f32; 3]],
    rotation: [f32; 2],
    reflection_lines: bool,
}
impl Studio {
    fn display_rgb(linear: V) -> V {
        linear.map(|v| {
            let v = if v > 0.75 {
                0.75 + (v - 0.75) / (1. + (v - 0.75) * 3.7)
            } else {
                v
            };
            255. * (1.055 * v.clamp(0., 1.).powf(1. / 2.4) - 0.055)
        })
    }
    fn new(material: u32) -> Self {
        // Lighting tables depend only on the material. Rotation belongs to the view.
        static TABLES: [std::sync::OnceLock<Vec<V>>; 4] = [const { std::sync::OnceLock::new() }; 4];
        let material = if material <= 3 { material } else { 0 };
        Self {
            lut: TABLES[material as usize].get_or_init(|| Self::build_table(material)),
            rotation: [1., 0.],
            reflection_lines: material == 3,
        }
    }

    fn build_table(material: u32) -> Vec<V> {
        if material == 3 {
            // Reflected parallel bars depend only on the component across
            // the bars. Sampling this direction directly preserves the
            // stripe shape even when a long surface has little curvature.
            return (0..STRIPE_SAMPLES)
                .map(|i| {
                    let x = 2. * i as f32 / (STRIPE_SAMPLES - 1) as f32 - 1.;
                    let t = (0.5 + 2.4 * (x * (3.5 * std::f32::consts::PI)).sin()).clamp(0., 1.);
                    let v = 0.043 + 0.71 * t * t * (3. - 2. * t);
                    Self::display_rgb([v * 0.975, v, v * 1.02])
                })
                .collect();
        }
        let color = match material {
            1 => [0.57, 0.272, 0.155],
            2 => [0.28, 0.33, 0.37],
            _ => [0.51, 0.54, 0.56],
        };
        let mut lut = Vec::with_capacity(STUDIO_SIZE * STUDIO_SIZE);
        for y in 0..STUDIO_SIZE {
            for x in 0..STUDIO_SIZE {
                // Equal-area hemisphere coordinates keep the lookup continuous
                // at grazing angles, where a projected normal disk is singular.
                let s = [x, y].map(|i| 2. * i as f32 / (STUDIO_SIZE - 1) as f32 - 1.);
                let r2 = dot([s[0], s[1], 0.], [s[0], s[1], 0.]);
                let k = (2. - r2.min(1.)).sqrt() / r2.max(1.).sqrt();
                let n = [s[0] * k, s[1] * k, (1. - r2).max(0.)];
                let refl = [2. * n[0] * n[2], 2. * n[1] * n[2], 2. * n[2] * n[2] - 1.];
                let metal = material == 2;
                // A broad front-left softbox describes convex form. The opposing
                // bounce is diffuse on matte finishes so it cannot draw a second
                // contour across an uninterrupted surface.
                let key = dot(n, [-0.42, 0.61, 0.67]);
                let wrap = |x: f32, width: f32| {
                    if x >= width {
                        x
                    } else {
                        (x + width).max(0.).powi(2) / (4. * width)
                    }
                };
                let fill = dot(n, [0.62, 0.15, 0.77]);
                let diffuse = 0.095
                    + 0.12 * (0.5 + 0.5 * n[1])
                    + 0.66 * wrap(key, 0.48)
                    + 0.16 * wrap(fill, 0.75);
                let linear: V = if metal {
                    let main = Self::panel(refl, [-0.48, 0.75, 0.45], 0.55, 0.77);
                    let strip = Self::panel(refl, [0.85, 0.16, -0.32], 0.21, 1.15);
                    let overhead = Self::panel(refl, [-0.15, 0.74, -0.65], 0.92, 0.27);
                    let sky = (0.5 + 0.5 * refl[1]).clamp(0., 1.);
                    let spec = 0.78 * main + 0.53 * strip + 0.63 * overhead;
                    std::array::from_fn(|a| {
                        color[a] * (0.17 + 0.25 * diffuse + 0.64 * sky * sky)
                            + spec * [0.94, 0.97, 1.0][a]
                            + (1. - n[2]).powi(5) * 0.055
                    })
                } else {
                    // A rough dielectric reflects the same extended source in a
                    // broad lobe. Its width and radiance are independent of albedo.
                    let softbox = dot(n, [-0.24, 0.35, 0.905]).max(0.).powi(10);
                    let spec = 0.088 * softbox;
                    std::array::from_fn(|a| color[a] * diffuse + spec * [1.0, 0.982, 0.957][a])
                };
                // A soft shoulder retains highlight shape at high reflectance.
                lut.push(Self::display_rgb(linear));
            }
        }
        lut
    }
    fn panel(r: V, direction: V, width: f32, height: f32) -> f32 {
        let dir = norm(direction);
        let u = norm(cross([0., 1., 0.], dir));
        let v = cross(dir, u);
        let front = dot(r, dir);
        if front <= 0. {
            return 0.;
        }
        let x = dot(r, u) / (front * width);
        let y = dot(r, v) / (front * height);
        let d = (x * x * x * x + y * y * y * y).sqrt().sqrt();
        let (inner, outer) = (0.39, 1.43);
        let t = ((outer - d) / (outer - inner)).clamp(0., 1.);
        t * t * (3. - 2. * t)
    }
    #[inline]
    fn lookup(&self, n: V) -> V {
        let [c, s] = self.rotation;
        if self.reflection_lines {
            let x = 2. * (n[0] * c + n[1] * s) * n[2].max(0.);
            let t = (x.clamp(-1., 1.) + 1.) * (0.5 * (STRIPE_SAMPLES - 1) as f32);
            let i = (t as usize).min(STRIPE_SAMPLES - 2);
            return std::array::from_fn(|a| {
                self.lut[i][a] + (self.lut[i + 1][a] - self.lut[i][a]) * (t - i as f32)
            });
        }
        let scale = 0.5 * (STUDIO_SIZE - 1) as f32;
        let inv = 1. / (1. + n[2].max(0.)).sqrt();
        let x = ((n[0] * c + n[1] * s) * inv + 1.) * scale;
        let y = ((n[1] * c - n[0] * s) * inv + 1.) * scale;
        let i = (x as usize).min(STUDIO_SIZE - 2);
        let j = (y as usize).min(STUDIO_SIZE - 2);
        let u = x - i as f32;
        let v = y - j as f32;
        let p = j * STUDIO_SIZE + i;
        std::array::from_fn(|a| {
            let lo = self.lut[p][a] + (self.lut[p + 1][a] - self.lut[p][a]) * u;
            let hi = self.lut[p + STUDIO_SIZE][a]
                + (self.lut[p + STUDIO_SIZE + 1][a] - self.lut[p + STUDIO_SIZE][a]) * u;
            lo + (hi - lo) * v
        })
    }
}
impl Default for Studio {
    fn default() -> Self {
        Self::new(0)
    }
}

// Ordered sub-LSB dithering avoids visible quantization bands.
const DITHER: [f32; 16] = [
    0., 0.5, 0.125, 0.625, 0.75, 0.25, 0.875, 0.375, 0.1875, 0.6875, 0.0625, 0.5625, 0.9375,
    0.4375, 0.8125, 0.3125,
];

use preview::HIT;
const SHARP: u16 = 1 << 9;
const CLOSE: u16 = 1 << 10;

const BLOCK: usize = 6;
const TILE: usize = 8;
struct Block {
    center: V,
    extent: V,
}
#[derive(Default)]
struct Scene {
    interactive: bool,
    edit_guides: guide_fans::GuideFans,
    lit_guides: Vec<GuideTriangle>,
    lit_patches: guide_fans::material::Patches,
    volume: volume::Volume,
    refinement: volume::Refinement,
    fold_winding: Vec<i16>,
    blocks: Vec<Block>,
    normals: Vec<[i16; 4]>,
    studio: Studio,
    ranges: Vec<[f32; 2]>,
    samples: Vec<u16>,
    preview_camera: Option<Camera>,
    guard_row: Option<(Camera, usize)>,
    pixels: Vec<u8>,
    depths: Vec<f32>,
}
#[derive(Clone, Copy, PartialEq)]
struct Camera {
    r: V,
    u: V,
    f: V,
    target: V,
    w: usize,
    h: usize,
    pixel: f32,
}
impl Camera {
    fn hit_tolerance(&self, spacing: f32) -> f32 {
        (self.pixel * 0.065).clamp(spacing * 0.0075, spacing * 0.125)
    }
    fn new(w: usize, h: usize, yaw: f32, pitch: f32, span: f32, target: V) -> Self {
        let (sy, cy) = yaw.sin_cos();
        let (sp, cp) = pitch.sin_cos();
        Self {
            r: [cy, 0., -sy],
            u: [-sy * sp, cp, -cy * sp],
            f: [sy * cp, sp, cy * cp],
            target,
            w,
            h,
            pixel: span / h as f32,
        }
    }
}
impl Scene {
    fn surface_normal(&self, p: V) -> V {
        let v = &self.volume;
        let n = self.normal(std::array::from_fn(|a| (p[a] - v.origin[a]) / v.h));
        if dot(n, n) > 0.5 {
            return n;
        }
        let gradient = std::array::from_fn(|axis| {
            let mut a = p;
            let mut b = p;
            a[axis] -= v.h * 0.5;
            b[axis] += v.h * 0.5;
            v.sample(b) - v.sample(a)
        });
        norm(gradient)
    }
    fn prepare_samples(
        &mut self,
        data: &[f32],
        count: usize,
        blend: f32,
        pass: FieldPass,
        tangents: &[f32],
    ) {
        let bindings = junction::take_bindings();
        let (samples, pairs) = data.split_at(count * 10);
        CONTACTS.with_borrow(|cache| {
            let seams = if pairs.is_empty() {
                None
            } else if cache.samples == samples && cache.pairs == pairs {
                Some(&cache.seams)
            } else {
                None
            };
            self.prepare_with_contacts(data, count, blend, pass, seams, (tangents, &bindings));
        });
    }
    fn prepare_with_contacts(
        &mut self,
        data: &[f32],
        count: usize,
        blend: f32,
        pass: FieldPass,
        seams: Option<&contact::Seams>,
        controls: (&[f32], &[junction::Binding]),
    ) {
        self.guard_row = None;
        self.preview_camera = None;
        let (tangents, bindings) = controls;
        let samples = &data[..count * 10];
        let editing = pass.editing();
        if !editing {
            self.volume = Default::default();
            self.lit_guides = Vec::new();
            self.lit_patches = Default::default();
        }
        let rows = samples.as_chunks::<10>().0;
        let (mut guides, patches) = if editing || self.interactive {
            self.edit_guides.for_field(rows, editing, tangents)
        } else {
            // Immutable native surfaces never need an edit layout.
            guide_fans::GuideFans::fresh_material(rows, tangents)
        };
        let (volume, fold_winding, refinement) =
            volume::build(data, count, blend, pass, seams, &guides, bindings);
        self.fold_winding = fold_winding;
        self.refinement = refinement;
        let old = std::mem::replace(&mut self.volume, volume);
        inherited::transport(
            &mut guides,
            samples.as_chunks::<10>().0,
            tangents.as_chunks::<3>().0,
        );
        // Compare guides after tangent transport, including edits that change only
        // a corner's inherited tangent plane.
        let mut changes = if editing {
            light_cache::LightingChanges::between(&old, &self.volume, &self.lit_guides, &guides)
        } else {
            None
        };
        if let Some(c) = &mut changes {
            c.update_material(&self.lit_patches, &patches);
        }
        if patches.is_empty() {
            self.prepare_lighting::<false>(&guides, &old, changes.as_ref(), &patches);
        } else {
            self.prepare_lighting::<true>(&guides, &old, changes.as_ref(), &patches);
        }
        if editing {
            self.lit_guides = guides;
            self.lit_patches = patches;
        } else {
            self.volume.guide = Vec::new();
        }
    }

    fn prepare_lighting<const LIMIT_PATCHES: bool>(
        &mut self,
        guides: &[GuideTriangle],
        old: &volume::Volume,
        changes: Option<&light_cache::LightingChanges>,
        patches: &guide_fans::material::Patches,
    ) {
        let v = &self.volume;
        let [nx, ny, nz] = v.dims;
        // A changed lattice can reuse this allocation. Far nodes must not carry
        // a previous surface normal into a grazing ray or an exported gradient.
        let reuse_band = old.dims == v.dims && self.normals.len() == v.dist.len();
        if !reuse_band {
            self.normals.clear();
            self.normals.resize(v.dist.len(), [0; 4]);
        }
        let counts = [nx.div_ceil(BLOCK), ny.div_ceil(BLOCK), nz.div_ceil(BLOCK)];
        let mut occupied = vec![false; counts.iter().product()];
        let strides = [1, nx, nx * ny];
        for z in 2..nz - 2 {
            for y in 2..ny - 2 {
                let row = (z * ny + y) * nx;
                let dirty = changes.map_or([0, nx], |c| c.dirty_row(z * ny + y));
                let block_row = (z / BLOCK * counts[1] + y / BLOCK) * counts[0];
                let indices = row + 2..row + nx - 2;
                let previous = reuse_band.then(|| (&old.dist[indices.clone()], 2.8 * old.h));
                for offset in light_cache::lighting_nodes(&v.dist[indices], previous, 2.8 * v.h) {
                    let x = offset + 2;
                    let j = row + x;
                    // Only nodes supporting a surface sample need a shading normal.
                    if v.dist[j].abs() > 2.8 * v.h {
                        self.normals[j] = [0; 4];
                        continue;
                    }
                    occupied[block_row + x / BLOCK] = true;
                    let code = v.guide[j];
                    if let Some(changes) = changes {
                        if old.guide[j] == code && !changes.guide_dirty(code) {
                            if x < dirty[0] || x >= dirty[1] {
                                continue;
                            }
                            // A smooth, unblended guide supplies its normal directly.
                            // Only the center distance and the two ambient probes
                            // can change the previous lighting at this node.
                            if code != 0
                                && code >> 24 == 0
                                && guides[code as usize - 1].sharp == [0.; 3]
                                && old.dist[j].to_bits() == v.dist[j].to_bits()
                                && changes.probes_clean([x, y, z], self.normals[j], v.dist[j] / v.h)
                            {
                                continue;
                            }
                        }
                    }
                    let mut change = (code >> 24) as f32 / 255.;
                    let guide_id = (code & 0x00ff_ffff) as usize;
                    let mut smooth = [0.; 3];
                    let mut near_fold = 0.;
                    let mut folded = false;
                    if guide_id != 0 && change < 1. {
                        let ijk = [x, y, z];
                        let p = std::array::from_fn(|a| v.origin[a] + ijk[a] as f32 * v.h);
                        let guide = &guides[guide_id - 1];
                        (smooth, near_fold) = if LIMIT_PATCHES && code >> 24 == 0 && !guide.folded {
                            guide.normal_with_sharpness(p, patches.sharp(guide_id - 1, guide.sharp))
                        } else {
                            guide.normal(p)
                        };
                        folded = guide.folded;
                        change = change.max(near_fold);
                    } else {
                        change = 1.;
                    }
                    let mut normal = smooth;
                    if change > 0. {
                        for a in 0..3 {
                            let s = strides[a];
                            let u = strides[(a + 1) % 3];
                            let w = strides[(a + 2) % 3];
                            // Filter in the two transverse directions, then take the
                            // symmetric derivative. This suppresses voxel/triangle ridges.
                            let d = |k: usize| {
                                4. * v.dist[k]
                                    + v.dist[k + u]
                                    + v.dist[k - u]
                                    + v.dist[k + w]
                                    + v.dist[k - w]
                            };
                            normal[a] = d(j + s) - d(j - s);
                            if folded && near_fold > 0. {
                                // A folded or nearly coincident guide can identify the
                                // wrong side of a crease. Use the outward level-set
                                // derivative over a slightly wider support at that seam.
                                normal[a] += 0.5 * near_fold * (d(j + 2 * s) - d(j - 2 * s));
                            }
                        }
                        normal = norm(normal);
                        if change < 1. {
                            normal = norm(add(smooth, add(normal, smooth, -1.), change));
                        }
                    }
                    if LIMIT_PATCHES && guide_id != 0 && code >> 24 == 0 && !folded {
                        let coord = [x, y, z];
                        let p = std::array::from_fn(|a| v.origin[a] + coord[a] as f32 * v.h);
                        let (shade, weight) =
                            patches.correct(&guides[guide_id - 1], guide_id - 1, p, normal);
                        normal = shade;
                        near_fold *= 1. - weight;
                    }
                    // Ambient visibility comes from the SDF beyond the surface,
                    // in world space. It stays fixed to the form during an orbit.
                    let q = [x as f32, y as f32, z as f32];
                    let offset = v.dist[j] / v.h;
                    let mut occlusion = 0.;
                    for (reach, weight) in AMBIENT_PROBES {
                        let sample = add(q, normal, reach - offset);
                        if (0..3).all(|a| sample[a] >= 0. && sample[a] < (v.dims[a] - 1) as f32) {
                            let [sx, sy, sz] = sample.map(|s| s as usize);
                            let t = [
                                sample[0] - sx as f32,
                                sample[1] - sy as f32,
                                sample[2] - sz as f32,
                            ];
                            let gap =
                                self.distance_in_cell((sz * ny + sy) * nx + sx, t) / (reach * v.h);
                            occlusion += weight * (1. - gap).clamp(0., 1.);
                        }
                    }
                    self.normals[j] = pack_lighting(normal, occlusion, near_fold > 0.08);
                }
            }
        }
        self.blocks.clear();
        for (i, &active) in occupied.iter().enumerate() {
            if !active {
                continue;
            }
            let start = [
                i % counts[0],
                i / counts[0] % counts[1],
                i / (counts[0] * counts[1]),
            ]
            .map(|n| n * BLOCK);
            let lo: V =
                std::array::from_fn(|a| v.origin[a] + (start[a].saturating_sub(1)) as f32 * v.h);
            let hi: V = std::array::from_fn(|a| {
                v.origin[a] + (start[a] + BLOCK).min(v.dims[a] - 1) as f32 * v.h
            });
            self.blocks.push(Block {
                center: std::array::from_fn(|a| (lo[a] + hi[a]) * 0.5),
                extent: std::array::from_fn(|a| (hi[a] - lo[a]) * 0.5),
            });
        }
    }
    fn begin_view(&mut self, c: Camera) {
        self.guard_row = None;
        self.preview_camera = None;
        let cols = c.w.div_ceil(TILE);
        let rows = c.h.div_ceil(TILE);
        self.ranges.clear();
        self.ranges.resize(cols * rows, [FAR, -FAR]);
        let r = c.r.map(f32::abs);
        let u = c.u.map(f32::abs);
        let f = c.f.map(f32::abs);
        for block in &self.blocks {
            let p = add(block.center, c.target, -1.);
            let x = c.w as f32 * 0.5 + dot(c.r, p) / c.pixel;
            let rx = dot(r, block.extent) / c.pixel + 1.;
            let y = c.h as f32 * 0.5 - dot(c.u, p) / c.pixel;
            let ry = dot(u, block.extent) / c.pixel + 1.;
            if x + rx < 0. || y + ry < 0. || x - rx >= c.w as f32 || y - ry >= c.h as f32 {
                continue;
            }
            let z = -dot(c.f, p);
            let rz = dot(f, block.extent);
            let x1 = ((x + rx) as usize / TILE).min(cols - 1);
            let y1 = ((y + ry) as usize / TILE).min(rows - 1);
            for j in (y - ry) as usize / TILE..=y1 {
                for tile in &mut self.ranges[j * cols + (x - rx) as usize / TILE..=j * cols + x1] {
                    tile[0] = tile[0].min(z - rz);
                    tile[1] = tile[1].max(z + rz);
                }
            }
        }
        // The same empty-space proof covers every ray in a tile. Advance
        // once against its circumradius before marching the individual rays.
        let inv = 1. / self.volume.h;
        let forward = c.f.map(|v| -v * inv);
        let center: V = std::array::from_fn(|a| (c.target[a] - self.volume.origin[a]) * inv);
        for j in 0..rows {
            for i in 0..cols {
                let range = self.ranges[j * cols + i];
                if range[0] > range[1] {
                    continue;
                }
                let w = (c.w - i * TILE).min(TILE) as f32;
                let h = (c.h - j * TILE).min(TILE) as f32;
                let x = (i * TILE) as f32 + 0.5 * (w - c.w as f32);
                let y = (j * TILE) as f32 + 0.5 * (h - c.h as f32);
                let o = add(add(center, c.r, x * c.pixel * inv), c.u, -y * c.pixel * inv);
                let radius = 0.5 * (w * w + h * h).sqrt() * c.pixel;
                let mut t = range[0];
                for _ in 0..24 {
                    let d = self.distance(add(o, forward, t));
                    let step = 0.56 * d - radius;
                    if step < c.pixel || t > range[1] {
                        break;
                    }
                    t += step;
                }
                self.ranges[j * cols + i][0] = t;
            }
        }
        self.samples.resize(c.w * c.h, 0);
        self.pixels.resize(c.w * c.h * 4, 0);
        self.depths.resize(c.w * c.h, f32::NEG_INFINITY);
    }
    // Sample a point expressed in voxel coordinates. Rays are restricted to
    // the projected surface blocks. The positive boundary extends beyond them.
    #[inline]
    fn lattice(&self, q: V) -> (usize, V) {
        let n = self.volume.dims;
        let base: [usize; 3] = std::array::from_fn(|a| (q[a] as usize).min(n[a] - 2));
        let t = std::array::from_fn(|a| (q[a] - base[a] as f32).clamp(0., 1.));
        ((base[2] * n[1] + base[1]) * n[0] + base[0], t)
    }
    #[inline]
    fn distance(&self, q: V) -> f32 {
        let (i, t) = self.lattice(q);
        self.distance_in_cell(i, t)
    }
    #[inline]
    fn distance_in_cell(&self, i: usize, t: V) -> f32 {
        let a = &self.volume.dist;
        let y = self.volume.dims[0];
        let z = y * self.volume.dims[1];
        let xline = |i: usize| a[i] + (a[i + 1] - a[i]) * t[0];
        let plane = |i: usize| {
            let a = xline(i);
            a + (xline(i + y) - a) * t[1]
        };
        let a = plane(i);
        a + (plane(i + z) - a) * t[2]
    }
    fn lighting(&self, q: V) -> (V, f32, bool) {
        let (i, t) = self.lattice(q);
        let y = self.volume.dims[0];
        let z = y * self.volume.dims[1];
        let mut out = [0.; 3];
        let mut occlusion = 0.;
        let mut crease = false;
        for iz in 0..2 {
            for iy in 0..2 {
                let k = i + iz * z + iy * y;
                let w = (if iz == 0 { 1. - t[2] } else { t[2] })
                    * (if iy == 0 { 1. - t[1] } else { t[1] });
                let a = self.normals[k];
                let b = self.normals[k + 1];
                for axis in 0..3 {
                    let x = a[axis] as f32;
                    out[axis] += w * (x + (b[axis] as f32 - x) * t[0]);
                }
                let lo = (a[3] & 4095) as f32;
                let hi = (b[3] & 4095) as f32;
                occlusion += w * (lo + (hi - lo) * t[0]);
                crease |= (a[3] | b[3]) & 4096 != 0;
            }
        }
        (norm(out), occlusion / 4095., crease)
    }
    fn normal(&self, q: V) -> V {
        self.lighting(q).0
    }
    // Negative winding comes from a sheet that folded back through itself.
    // Its distance can approach zero in empty space without crossing it.
    // Keep all cells touching real material, including razor-thin edges.
    #[inline(never)]
    fn empty_fold(&self, q: V) -> bool {
        let n = self.volume.dims;
        let (start, _) = self.lattice(q);
        for dz in [0, n[0] * n[1]] {
            for dy in [0, n[0]] {
                let row = start + dy + dz;
                if self.volume.dist[row] < 0. || self.volume.dist[row + 1] < 0. {
                    return false;
                }
            }
        }
        let [x, y, z] = std::array::from_fn(|a| ((q[a] + 0.5) as usize).clamp(1, n[a] - 2) - 1);
        for k in z..z + 3 {
            for j in y..y + 3 {
                let row = (k * n[1] + j) * n[0] + x;
                if self.fold_winding[row..row + 3].iter().any(|&w| w < 0) {
                    return true;
                }
            }
        }
        false
    }
    // Grazing rays retain their closest approach to select silhouette pixels
    // for subpixel coverage. Well inside the accurate Euclidean band use a
    // longer step than in the Manhattan extension outside it.
    #[inline]
    fn trace(&self, o: V, dir: V, range: [f32; 2], eps: f32) -> (f32, f32) {
        let mut t = range[0];
        let mut closest = FAR;
        for _ in 0..128 {
            if t > range[1] {
                break;
            }
            let d = self.distance(add(o, dir, t));
            if d < eps {
                if !self.fold_winding.is_empty() && d >= 0. && self.empty_fold(add(o, dir, t)) {
                    t += self.volume.h * 0.125;
                    continue;
                }
                return (t, closest);
            }
            closest = closest.min(d);
            t += d * (if d < self.volume.h * 1.5 { 0.88 } else { 0.565 });
        }
        (FAR, closest)
    }
    fn lit_pixel(&self, p: V, c: Camera, noise: f32) -> ([u8; 4], u16) {
        let (n, ao, crease) = self.lighting(p);
        let [r, g, b] = self.color(n, c, ao).map(|v| (v + noise) as u8);
        (
            [r, g, b, 255],
            HIT | u16::from(g) | if crease { SHARP } else { 0 },
        )
    }

    // Light changes preserve the previous preview's hits and silhouette.
    // Reconstruct the hit from its original ray and signed camera depth.
    fn relight_preview(&mut self) -> Option<*const u8> {
        let c = self.preview_camera?;
        let inv = 1. / self.volume.h;
        let dir = c.f.map(|v| -v * inv);
        let dx = c.r.map(|v| v * c.pixel * inv);
        let dy = c.u.map(|v| -v * c.pixel * inv);
        let center: V = std::array::from_fn(|a| (c.target[a] - self.volume.origin[a]) * inv);
        self.pixels.fill(0);
        for y in 0..c.h {
            let row = add(center, dy, y as f32 + 0.5 - c.h as f32 * 0.5);
            for x in 0..c.w {
                let i = y * c.w + x;
                if self.samples[i] & HIT == 0 {
                    continue;
                }
                let o = add(row, dx, x as f32 + 0.5 - c.w as f32 * 0.5);
                let noise = DITHER[(y % 4) * 4 + x % 4];
                let (rgba, sample) = self.lit_pixel(add(o, dir, -self.depths[i]), c, noise);
                self.pixels[4 * i..4 * i + 4].copy_from_slice(&rgba);
                self.samples[i] = sample;
            }
        }
        preview::resolve(&self.samples, &mut self.pixels, c.w, c.h);
        Some(self.pixels.as_ptr())
    }

    fn color(&self, n: V, c: Camera, ao: f32) -> V {
        let view = [dot(n, c.r), dot(n, c.u), dot(n, c.f)];
        self.studio.lookup(view).map(|v| v * (1. - 0.48 * ao))
    }
    fn clear_rays(&mut self, start: usize, end: usize) {
        self.samples[start..end].fill(0);
        self.pixels[start * 4..end * 4].fill(0);
        self.depths[start..end].fill(f32::NEG_INFINITY);
    }

    fn render_rows(&mut self, c: Camera, y0: usize, y1: usize, antialias: bool) {
        self.preview_camera = None;
        if y0 == 0 {
            self.begin_view(c);
        }
        let inv = 1. / self.volume.h;
        let dir = c.f.map(|v| -v * inv);
        let dx = c.r.map(|v| v * c.pixel * inv);
        let dy = c.u.map(|v| -v * c.pixel * inv);
        let center: V = std::array::from_fn(|a| (c.target[a] - self.volume.origin[a]) * inv);
        let eps = c.hit_tolerance(self.volume.h);
        let cols = c.w.div_ceil(TILE);
        // A guard row lets a progressive strip see the same neighboring
        // center samples as a full frame when resolving its silhouette.
        let first = if antialias && self.guard_row == Some((c, y0)) {
            // The preceding strip already traced this row for its silhouette.
            y0 + 1
        } else {
            y0
        };
        self.guard_row = (antialias && y1 < c.h).then_some((c, y1));
        for y in first..(y1 + antialias as usize).min(c.h) {
            let tiles = &self.ranges[y / TILE * cols..(y / TILE + 1) * cols];
            if tiles.iter().all(|r| r[0] > r[1]) {
                self.clear_rays(y * c.w, (y + 1) * c.w);
                continue;
            }
            let row = add(center, dy, y as f32 + 0.5 - c.h as f32 * 0.5);
            for tile in 0..cols {
                let range = self.ranges[y / TILE * cols + tile];
                let start = y * c.w + tile * TILE;
                let end = y * c.w + ((tile + 1) * TILE).min(c.w);
                if range[0] > range[1] {
                    self.clear_rays(start, end);
                    continue;
                }
                for i in start..end {
                    let x = i - y * c.w;
                    let o = add(row, dx, x as f32 + 0.5 - c.w as f32 * 0.5);
                    let (t, closest) = self.trace(o, dir, range, eps);
                    let mut depth = f32::NEG_INFINITY;
                    let mut rgba = [0; 4];
                    let noise = DITHER[(y % 4) * 4 + x % 4];
                    let mut sample = 0;
                    if t < FAR {
                        (rgba, sample) = self.lit_pixel(add(o, dir, t), c, noise);
                        depth = -t;
                    } else if !antialias && closest < c.pixel * 1.9 {
                        sample = preview::encode_miss((closest - eps) / c.pixel);
                    } else if closest < c.pixel * 0.3 {
                        sample = CLOSE;
                    }
                    self.samples[i] = sample;
                    self.pixels[i * 4..i * 4 + 4].copy_from_slice(&rgba);
                    self.depths[i] = depth;
                }
            }
        }
        if !antialias {
            self.preview_camera = Some(c);
            preview::resolve(&self.samples, &mut self.pixels, c.w, c.h);
            return;
        }
        for y in y0..y1 {
            let row = add(center, dy, y as f32 + 0.5 - c.h as f32 * 0.5);
            let tiles = &self.ranges[y / TILE * cols..(y / TILE + 1) * cols];
            // Tiles without a ray interval cannot contribute a subpixel hit.
            let visible = tiles.iter().enumerate().filter(|(_, r)| r[0] <= r[1]);
            for (x, range) in visible.flat_map(|(tile, &range)| {
                (tile * TILE..((tile + 1) * TILE).min(c.w)).map(move |x| (x, range))
            }) {
                let i = y * c.w + x;
                let sample = self.samples[i];
                let other = [
                    i - (x > 0) as usize,
                    i + (x + 1 < c.w) as usize,
                    i - (y > 0) as usize * c.w,
                    i + (y + 1 < c.h) as usize * c.w,
                ];
                let needs_samples = sample & CLOSE != 0
                    || other.iter().any(|&k| {
                        let adj = self.samples[k];
                        (adj ^ sample) & HIT != 0
                            || ((adj | sample) & SHARP != 0
                                && (adj as u8).abs_diff(sample as u8) > 7)
                            || (self.studio.reflection_lines
                                && (adj as u8).abs_diff(sample as u8) > 32)
                    });
                if !needs_samples {
                    continue;
                }
                let o = add(row, dx, x as f32 + 0.5 - c.w as f32 * 0.5);
                let noise = DITHER[(y % 4) * 4 + x % 4];
                let mut depth = self.depths[i];
                let rgba;
                const OFFSETS: [(f32, f32); 8] = [
                    (-0.4375, -0.0625),
                    (-0.3125, 0.3125),
                    (-0.1875, -0.4375),
                    (-0.0625, 0.0625),
                    (0.0625, 0.4375),
                    (0.1875, -0.1875),
                    (0.3125, 0.1875),
                    (0.4375, -0.3125),
                ];
                let mut total = [0.; 3];
                let mut covered = 0;
                for (u, v) in OFFSETS {
                    let so = add(add(o, dx, u), dy, v);
                    let (st, _) = self.trace(so, dir, range, eps);
                    if st < FAR {
                        let (n, ao, _) = self.lighting(add(so, dir, st));
                        total = add(total, self.color(n, c, ao), 1.);
                        if depth == f32::NEG_INFINITY {
                            depth = -st;
                        }
                        covered += 1;
                    }
                }
                if covered == 0 {
                    rgba = [0; 4];
                    depth = f32::NEG_INFINITY;
                } else {
                    let rgb = total.map(|v| (v / covered as f32 + noise) as u8);
                    rgba = [rgb[0], rgb[1], rgb[2], ((covered * 255 + 4) / 8) as u8];
                }
                self.pixels[i * 4..i * 4 + 4].copy_from_slice(&rgba);
                self.depths[i] = depth;
            }
        }
    }
}

#[derive(Default)]
struct EvaluatedContacts {
    index: contact::EditContacts,
    samples: Vec<f32>,
    pairs: Vec<f32>,
    seams: contact::Seams,
}
#[no_mangle]
pub extern "C" fn find_contacts() -> usize {
    INPUT.with_borrow(|data| {
        CONTACTS.with_borrow_mut(|cache| {
            cache.seams = cache.index.update(data);
            cache.pairs = cache
                .seams
                .keys()
                .flat_map(|&(a, b)| [a as f32, b as f32])
                .collect();
            cache.samples.clear();
            if !cache.pairs.is_empty() {
                cache.samples.extend_from_slice(data);
            }
            cache.pairs.len() / 2
        })
    })
}
#[no_mangle]
pub extern "C" fn contact_pairs_ptr() -> *const f32 {
    CONTACTS.with_borrow(|cache| cache.pairs.as_ptr())
}
thread_local! {
    static CONTACTS:RefCell<EvaluatedContacts>=RefCell::new(EvaluatedContacts::default());
    static INPUT:RefCell<Vec<f32>>=const {RefCell::new(Vec::new())};
    static SCENE: RefCell<Scene> = RefCell::new(Scene { interactive: true, ..Scene::default() });
    static CHARTS:RefCell<projection::Charts>=RefCell::new(projection::Charts::default());
    static EXPORTED:RefCell<(Vec<u8>,usize)>=const {RefCell::new((Vec::new(),0))};
}
#[no_mangle]
pub extern "C" fn set_material(material: u32) {
    SCENE.with_borrow_mut(|scene| {
        scene.guard_row = None;
        let rotation = scene.studio.rotation;
        scene.studio = Studio::new(material);
        scene.studio.rotation = rotation;
    });
}
#[no_mangle]
pub extern "C" fn set_light_angle(degrees: f32) {
    let (s, c) = degrees.to_radians().sin_cos();
    if s.is_finite() {
        SCENE.with_borrow_mut(|scene| {
            scene.guard_row = None;
            scene.studio.rotation = [c, s];
        });
    }
}
#[no_mangle]
pub extern "C" fn chart_vertices(count: usize) -> *mut f32 {
    CHARTS.with_borrow_mut(|c| {
        c.positions.resize(count, [0.; 3]);
        c.positions.as_mut_ptr().cast()
    })
}
#[no_mangle]
pub extern "C" fn chart_indices(count: usize) -> *mut u32 {
    CHARTS.with_borrow_mut(|c| {
        c.grids.resize(count, 0);
        c.grids.as_mut_ptr()
    })
}
#[no_mangle]
pub extern "C" fn project_charts(n: usize, blend: f32) -> *const f32 {
    SCENE
        .with_borrow(|s| CHARTS.with_borrow_mut(|c| c.project(&s.volume, n, blend).as_ptr().cast()))
}
#[no_mangle]
pub extern "C" fn project_contact_charts(n: usize, blend: f32) -> *const f32 {
    SCENE.with_borrow(|s| {
        CHARTS.with_borrow_mut(|c| {
            c.project_sources::<true>(&s.volume, n, blend)
                .as_ptr()
                .cast()
        })
    })
}
#[no_mangle]
pub extern "C" fn chart_source_weights() -> *const f32 {
    CHARTS.with_borrow(|c| c.source_weights.as_ptr())
}
/// Bake the current zero level of the field. The browser copies the OBJ bytes
/// before releasing them. Extraction never changes the editable cage.
#[no_mangle]
pub extern "C" fn export_obj() -> usize {
    export_obj_density(false)
}
#[no_mangle]
pub extern "C" fn export_obj_density(fine: bool) -> usize {
    obj_in_frame(fine, Default::default())
}
fn obj_in_frame(fine: bool, frame: SurfaceFrame) -> usize {
    SCENE.with_borrow(|s| {
        let mut mesh = mesh::extract_at_density(&s.volume, export_density(fine));
        mesh.frame = frame;
        let data = mesh.obj_with_normals(mesh.export_normals(s));
        let len = data.len();
        EXPORTED.with_borrow_mut(|output| {
            *output = (data.into_bytes(), mesh.quads.len() + mesh.triangles.len())
        });
        len
    })
}
fn export_density(fine: bool) -> MeshDensity {
    if fine {
        MeshDensity::Fine
    } else {
        MeshDensity::Standard
    }
}
#[no_mangle]
pub extern "C" fn export_glb(fine: bool) -> usize {
    glb_in_frame(fine, Default::default())
}
fn glb_in_frame(fine: bool, frame: SurfaceFrame) -> usize {
    SCENE.with_borrow(|scene| {
        EXPORTED.with_borrow_mut(|file| {
            let mut mesh = mesh::extract_at_density(&scene.volume, export_density(fine));
            mesh.frame = frame;
            file.0.clear();
            file.1 = 0;
            if mesh
                .write_glb_with_normals(&mut file.0, mesh.export_normals(scene))
                .is_ok()
            {
                file.1 = 2 * mesh.quads.len() + mesh.triangles.len();
            } else {
                file.0.clear();
            }
            file.0.len()
        })
    })
}
#[no_mangle]
pub extern "C" fn obj_ptr() -> *const u8 {
    export_buffer_ptr()
}
#[no_mangle]
pub extern "C" fn export_nrrd() -> usize {
    nrrd_in_frame(Default::default())
}
/// Export a local Wasm field with its authored world placement.
#[no_mangle]
pub extern "C" fn export_in_frame(format: u32, fine: bool, x: f64, y: f64, z: f64) -> usize {
    let frame = SurfaceFrame { origin: [x, y, z] };
    if frame.origin.iter().any(|x| !x.is_finite()) {
        return 0;
    }
    match format {
        0 => obj_in_frame(fine, frame),
        1 => glb_in_frame(fine, frame),
        2 => nrrd_in_frame(frame),
        _ => 0,
    }
}
fn nrrd_in_frame(frame: SurfaceFrame) -> usize {
    SCENE.with_borrow(|s| {
        EXPORTED.with_borrow_mut(|file| {
            file.0.clear();
            file.1 = 0;
            let grid = SdfGrid {
                frame,
                ..SdfGrid::from(&s.volume)
            };
            if grid.write_nrrd(&mut file.0).is_err() {
                file.0.clear();
            }
            file.0.len()
        })
    })
}
#[no_mangle]
pub extern "C" fn grid_size(axis: usize) -> usize {
    SCENE.with_borrow(|s| s.volume.dims.get(axis).copied().unwrap_or(0))
}
#[no_mangle]
pub extern "C" fn grid_spacing() -> f32 {
    SCENE.with_borrow(|s| s.volume.h)
}
#[no_mangle]
pub extern "C" fn grid_refined_cells() -> usize {
    SCENE.with_borrow(|s| s.refinement.cells)
}
#[no_mangle]
pub extern "C" fn grid_risk_count() -> usize {
    SCENE.with_borrow(|s| s.refinement.risks.len())
}
#[no_mangle]
pub extern "C" fn grid_risk_ptr() -> *const f32 {
    SCENE.with_borrow(|s| s.refinement.risks.as_ptr().cast())
}
#[no_mangle]
pub extern "C" fn export_buffer_ptr() -> *const u8 {
    EXPORTED.with_borrow(|x| x.0.as_ptr())
}
#[no_mangle]
pub extern "C" fn obj_faces() -> usize {
    EXPORTED.with_borrow(|x| x.1)
}
#[no_mangle]
pub extern "C" fn release_obj() {
    EXPORTED.with_borrow_mut(|x| *x = (Vec::new(), 0));
}
#[no_mangle]
pub extern "C" fn input_ptr(len: usize) -> *mut f32 {
    INPUT.with_borrow_mut(|buf| {
        buf.resize(len, 0.);
        buf.as_mut_ptr()
    })
}
#[no_mangle]
pub extern "C" fn transform_components(
    vertices: usize,
    cells: usize,
    kind: u32,
    amount: f32,
    ax: f32,
    ay: f32,
    az: f32,
    px: f32,
    py: f32,
    pz: f32,
) -> bool {
    INPUT.with_borrow_mut(|buf| {
        transform::apply(
            buf,
            vertices,
            cells,
            kind,
            amount,
            [ax, ay, az],
            [px, py, pz],
        )
    })
}
#[no_mangle]
pub extern "C" fn loop_cut_layout(n: usize, cells: usize, a: u32, b: u32) -> i32 {
    INPUT.with_borrow_mut(|buf| loop_cut::layout(buf, n, cells, a, b))
}
#[no_mangle]
pub extern "C" fn plan_loop_cut(cells: usize, a: u32, b: u32) -> i32 {
    INPUT.with_borrow_mut(|buf| loop_cut::plan(buf, cells, a, b))
}
#[no_mangle]
pub extern "C" fn extrusion_rim_scale() -> f32 {
    INPUT.with_borrow(|buf| extrusion::rim_scale(buf))
}
#[no_mangle]
pub extern "C" fn extrude_layer(corners: usize, cells: usize, distance: f32) -> bool {
    INPUT.with_borrow_mut(|buf| extrusion::solve(buf, corners, cells, distance))
}
/// How many times finer than the lab's own rule each later grid is made, before the finer spacing
/// for thin parts (a host's Detail setting: Esper's Cage). 1, the lab's rule, unless set; the
/// lab's own page never sets it.
#[no_mangle]
pub extern "C" fn set_detail(factor: f32) {
    volume::set_detail(factor);
}
/// The narrowest fillet laid where a cage's own parts meet, in steps of the grid, whatever width
/// is asked for (a host's choice: Esper's Cage). 0, none, unless set; the lab's own page never
/// sets it.
#[no_mangle]
pub extern "C" fn set_least_round(steps: f32) {
    volume::set_least_round(steps);
}
thread_local! {
    static LAYOUT: RefCell<[f32; 13]> = const { RefCell::new([0.; 13]) };
}
/// The grid `prepare` would make of the input (`count` samples and `pairs` contacts, as `prepare`
/// takes them) at Detail `factor`, worked out by the code that builds, without building anything:
/// thirteen numbers at the pointer returned, the nodes along x, y and z, the spacing, the first
/// node's place, and the least and greatest corners of the samples' box. The factor `set_detail`
/// set stays as it was.
#[no_mangle]
pub extern "C" fn grid_layout(count: usize, pairs: usize, factor: f32) -> *const f32 {
    let (layout, ext) = INPUT.with_borrow(|buf| {
        let data = &buf[..count * 10 + pairs * 2];
        let (samples, contacts) = data.split_at(count * 10);
        CONTACTS.with_borrow(|cache| {
            // The contacts found for these very samples, as `prepare` takes them.
            let known =
                (!contacts.is_empty() && cache.samples == samples && cache.pairs == contacts)
                    .then_some(&cache.seams);
            volume::settled_layout(data, count, known, factor)
        })
    });
    LAYOUT.with_borrow_mut(|out| {
        let [nx, ny, nz] = layout.dims.map(|n| n as f32);
        *out = [
            nx,
            ny,
            nz,
            layout.h,
            layout.origin[0],
            layout.origin[1],
            layout.origin[2],
            ext[0][0],
            ext[0][1],
            ext[0][2],
            ext[1][0],
            ext[1][1],
            ext[1][2],
        ];
        out.as_ptr()
    })
}
#[no_mangle]
pub extern "C" fn prepare(count: usize, pairs: usize, blend: f32) {
    prepare_input(count, pairs, blend, FieldPass::Settled);
}
#[no_mangle]
pub extern "C" fn prepare_for_view(count: usize, pairs: usize, blend: f32, display_pixel: f32) {
    let pass = if display_pixel > 0. {
        FieldPass::Preview(display_pixel)
    } else {
        FieldPass::Settled
    };
    prepare_input(count, pairs, blend, pass);
}
/// Reuse local edit work while sampling the settled lattice for hard features.
#[no_mangle]
pub extern "C" fn prepare_exact_edit(count: usize, pairs: usize, blend: f32) {
    prepare_input(count, pairs, blend, FieldPass::ExactEdit);
}
fn prepare_input(count: usize, pairs: usize, blend: f32, pass: FieldPass) {
    INPUT.with_borrow(|buf| {
        let (data, tangents) = buf.split_at(count * 10 + pairs * 2);
        assert!(tangents.is_empty() || tangents.len() == count * 3);
        SCENE.with_borrow_mut(|s| s.prepare_samples(data, count, blend, pass, tangents));
    });
}
#[no_mangle]
pub extern "C" fn field(x: f32, y: f32, z: f32) -> f32 {
    SCENE.with_borrow(|s| s.volume.sample([x, y, z]))
}
#[no_mangle]
pub extern "C" fn render(
    w: usize,
    h: usize,
    yaw: f32,
    pitch: f32,
    span: f32,
    x: f32,
    y: f32,
    z: f32,
) -> *const u8 {
    render_rows(w, h, yaw, pitch, span, x, y, z, 0, h)
}

fn supported_frame(w: usize, h: usize) -> bool {
    w > 0 && h > 0 && w <= 4096 && h <= 4096 && w * h <= 4 * 1024 * 1024
}
/// Start a pass with row zero, then continue with the same camera parameters.
#[no_mangle]
pub extern "C" fn render_rows(
    w: usize,
    h: usize,
    yaw: f32,
    pitch: f32,
    span: f32,
    x: f32,
    y: f32,
    z: f32,
    first_row: usize,
    end_row: usize,
) -> *const u8 {
    assert!(supported_frame(w, h) && first_row <= end_row && end_row <= h);
    SCENE.with_borrow_mut(|s| {
        s.render_rows(
            Camera::new(w, h, yaw, pitch, span, [x, y, z]),
            first_row,
            end_row,
            true,
        );
        s.pixels.as_ptr()
    })
}

#[no_mangle]
pub extern "C" fn render_preview(
    w: usize,
    h: usize,
    yaw: f32,
    pitch: f32,
    span: f32,
    x: f32,
    y: f32,
    z: f32,
) -> *const u8 {
    assert!(supported_frame(w, h));
    SCENE.with_borrow_mut(|s| {
        s.render_rows(Camera::new(w, h, yaw, pitch, span, [x, y, z]), 0, h, false);
        s.pixels.as_ptr()
    })
}

/// Recolor the last CPU preview if its field and rays are still available.
#[no_mangle]
pub extern "C" fn relight_preview() -> *const u8 {
    SCENE.with_borrow_mut(|s| s.relight_preview().unwrap_or(std::ptr::null()))
}

/// Row-major camera-space depths from the last render. Larger values are nearer.
#[no_mangle]
pub extern "C" fn depth_ptr() -> *const f32 {
    SCENE.with_borrow(|s| s.depths.as_ptr())
}

#[test]
fn grazing_fold_check_keeps_thin_and_unrelated_surfaces() {
    let mut scene = Scene {
        volume: volume::Volume {
            dims: [7; 3],
            h: 1.,
            dist: vec![0.01; 343],
            ..Default::default()
        },
        fold_winding: vec![0; 343],
        ..Default::default()
    };
    let ray = |s: &Scene, q| s.trace(q, [1., 0., 0.], [0., 0.5], 0.04).0;
    assert_eq!(ray(&scene, [3.; 3]), 0.);
    scene.fold_winding[171] = -1; // (3, 3, 3)
    assert_eq!(ray(&scene, [3.; 3]), FAR);
    assert_eq!(ray(&scene, [1.; 3]), 0.);
    scene.volume.dist[228] = -0.001; // one corner of the same cell
    assert_eq!(ray(&scene, [3.; 3]), 0.);
}
