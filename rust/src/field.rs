//! The signed distance field of one connected component on the world
//! lattice, ported from the TypeScript volume pipeline with the same
//! arithmetic: smooth Booleans of volumes and analytic primitives, certified
//! far-field caps, Lipschitz block skipping, the operand cache kept between
//! poses, and exact recomputation of every sample the mesher reads.
// Negated comparisons deliberately treat NaN as a failed check, as in JavaScript.
#![allow(clippy::neg_cmp_op_on_partial_ord)]
use crate::jsmath;
use crate::volume::{Bvh, Error, Grid};
use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::hash::{Hash, Hasher};

const MIB: f64 = 1024. * 1024.;
const MAX_NATIVE_VOLUME_MB: f64 = 2048.;
const OPERAND_CACHE_LIMIT: usize = 64 * 1024 * 1024;

fn error(code: i32, message: &'static str) -> Error {
    Error { code, message }
}

// --------------------------------------------------------------------------
// Volumes kept between calls

/// A grid and the closed triangles it came from; the BVH is built on first use.
pub struct Volume {
    grid: Grid<'static>,
    grid_bytes: usize,
    triangles: Vec<f32>,
    /// A source mesh: distances leave out its internal triangles.
    external: bool,
    /// Its grid's values are its shape's own distances (a Cage's,
    /// volume/samples.rs): read as they are near its surface, where a
    /// converted mesh's are measured again from its triangles. Its
    /// triangles give its distances beyond its band only.
    kept: bool,
    bvh: Option<Bvh>,
    /// Every triangle, for exact signs (`inside`) where `bvh` leaves some
    /// out; built for a refined export only.
    scan: Option<Bvh>,
}

/// How near a volume's surface, in lattice steps, samples are exact (see
/// `Plan::exact_near`). Beyond it the trilinear estimate decides nothing the
/// mesher sees: surface crossings lie between samples within one step.
const EXACT_NEAR_STEPS: f64 = 1.5;
/// The numbers a chunk job takes (`nv_field_mesh_job`, `nv_mesh_chunk`;
/// src/volume-kernel.ts CHUNK_PARAMS).
const CHUNK_PARAMS: usize = 17;

thread_local! {
    static VOLUMES: RefCell<HashMap<u32, Volume>> = RefCell::new(HashMap::new());
    static NEXT_VOLUME: Cell<u32> = const { Cell::new(1) };
    static CACHE: RefCell<OperandCache> = RefCell::new(OperandCache::default());
    static DYNAMIC: RefCell<Option<Dynamic>> = const { RefCell::new(None) };
    /// While set, a volume's exact distance near its surface takes its sign
    /// from its triangles, not from its grid (`volume_at`): a refined export
    /// samples between the grid's own points, where a grid's sign can be
    /// wrong beside a crease.
    static EXACT_SIGNS: Cell<bool> = const { Cell::new(false) };
    /// What the last refined meshing did (see adaptive.rs).
    static REFINED: Cell<crate::adaptive::Report> = Cell::new(crate::adaptive::Report::default());
}

fn read_volume(grid: &[u8], triangles: &[f32], external: bool) -> Result<Volume, Error> {
    let read = Grid::read(grid)?;
    let kept = read.kept();
    Ok(Volume {
        grid: read.into_owned(),
        grid_bytes: grid.len(),
        triangles: triangles.to_vec(),
        external,
        kept,
        bvh: None,
        scan: None,
    })
}

pub fn add_volume(grid: &[u8], triangles: &[f32], external: bool) -> Result<u32, Error> {
    let volume = read_volume(grid, triangles, external)?;
    let id = NEXT_VOLUME.with(|next| {
        let id = next.get();
        next.set(id.wrapping_add(1).max(1));
        id
    });
    VOLUMES.with(|volumes| volumes.borrow_mut().insert(id, volume));
    Ok(id)
}

pub fn drop_volume(id: u32) {
    VOLUMES.with(|volumes| volumes.borrow_mut().remove(&id));
    // Its sampled regions can never be read again.
    CACHE.with(|cache| {
        cache
            .borrow_mut()
            .regions
            .retain(|(_, region)| region.volume != id)
    });
}

/// Forget every operand result kept between jobs.
pub fn clear_caches() {
    crate::volume::release_last_bvh();
    crate::volume::release_shells();
    CACHE.with(|cache| *cache.borrow_mut() = OperandCache::default());
    CHUNKS.with(|chunks| *chunks.borrow_mut() = ChunkCache::default());
}

// --------------------------------------------------------------------------
// Plans

#[derive(Clone, Copy, PartialEq)]
enum Operation {
    Union,
    Subtract,
    Intersect,
}

#[derive(Clone, Copy, PartialEq)]
enum Kind {
    Volume(u32),
    Sphere,
    Cube,
    Cone,
    Torus,
    Polygon,
}

struct Operand {
    kind: Kind,
    inverse: [f64; 16],
    scale: f64,
    blend: f64,
    operation: Operation,
    /// A hard cut (read on a subtraction) and a Hard edge (read on an
    /// intersection): either cuts with no blend, after the soft cuts.
    hard_cut: bool,
    hard_edge: bool,
    /// Local-unit extension threshold and world-unit band of a volume.
    threshold: f64,
    band: f64,
    key: String,
    // Normalized primitive parameters.
    radius: f64,
    width: f64,
    height: f64,
    depth: f64,
    bottom: f64,
    top: f64,
    major: f64,
    tube: f64,
    bevel: f64,
    sweep: f64,
    contour: Vec<[f64; 2]>,
    /// Which groups it cuts or belongs to (see scope.rs); 0 for none.
    scope: u32,
}

impl Operand {
    /// Whether it cuts with no blend, after the soft cuts: a subtraction with
    /// a hard cut, or an intersection with a Hard edge (src/sdf.ts, operations
    /// 3 and 4 there). Each mark counts only on its own operation.
    fn hard(&self) -> bool {
        match self.operation {
            Operation::Subtract => self.hard_cut,
            Operation::Intersect => self.hard_edge,
            Operation::Union => false,
        }
    }
    fn is_volume(&self) -> bool {
        matches!(self.kind, Kind::Volume(_))
    }
    fn extends_beyond_band(&self, blend: f64) -> bool {
        self.is_volume() && blend > self.band + 1e-8
    }

    /// The TypeScript primitiveEvaluator, term for term.
    fn evaluate(&self, x: f64, y: f64, z: f64) -> f64 {
        use jsmath::{hypot, max, min};
        let half = self.height / 2.;
        let bevel = self.bevel;
        match self.kind {
            // (An ellipsoid: a ball scaled unevenly, as sdf.rs takes it.)
            Kind::Sphere if bevel >= 0.5 => {
                crate::ellipsoid::distance_double([x, y, z], [self.width, self.height, self.depth])
            }
            Kind::Sphere => hypot(&[x, y, z]) - self.radius,
            Kind::Cube => {
                let qx = x.abs() - self.width / 2. + bevel;
                let qy = y.abs() - half + bevel;
                let qz = z.abs() - self.depth / 2. + bevel;
                hypot(&[max(qx, 0.), max(qy, 0.), max(qz, 0.)]) + min(max(max(qx, qy), qz), 0.)
                    - bevel
            }
            Kind::Torus => {
                let sweep = self.sweep * std::f64::consts::PI / 180.;
                let angle = min(jsmath::atan2(z, x).abs(), sweep / 2.);
                hypot(&[
                    x - self.major * jsmath::cos(angle),
                    y,
                    z.abs() - self.major * jsmath::sin(angle),
                ]) - self.tube
            }
            Kind::Polygon => {
                let q = polygon_distance(x, z, &self.contour) + bevel;
                let h = y.abs() - half + bevel;
                hypot(&[max(q, 0.), max(h, 0.)]) + min(max(q, h), 0.) - bevel
            }
            Kind::Cone => {
                let sweep = self.sweep * std::f64::consts::PI / 180.;
                let mut distance = cone_distance(
                    x,
                    y,
                    z,
                    max(0., self.bottom - bevel),
                    max(0., self.top - bevel),
                    half - bevel,
                ) - bevel;
                if self.sweep < 360. {
                    distance = max(
                        distance,
                        -jsmath::sin(sweep / 2.) * x + jsmath::cos(sweep / 2.) * z.abs(),
                    );
                }
                distance
            }
            Kind::Volume(_) => unreachable!("volumes are sampled from their grid"),
        }
    }
}

fn cone_distance(x: f64, y: f64, z: f64, bottom: f64, top: f64, half: f64) -> f64 {
    use jsmath::{clamp, hypot, min};
    let r = hypot(&[x, z]);
    let a = r - min(r, if y < 0. { bottom } else { top });
    let b = y.abs() - half;
    let kx = top - bottom;
    let ky = 2. * half;
    let t = clamp(
        ((top - r) * kx + (half - y) * ky) / (kx * kx + ky * ky),
        0.,
        1.,
    );
    let c = r - top + kx * t;
    let d = y - half + ky * t;
    (if c < 0. && b < 0. { -1. } else { 1. }) * min(a * a + b * b, c * c + d * d).sqrt()
}

fn polygon_distance(x: f64, z: f64, points: &[[f64; 2]]) -> f64 {
    let mut square = f64::INFINITY;
    let mut inside = false;
    let mut j = points.len() - 1;
    for i in 0..points.len() {
        let (a, b) = (points[j], points[i]);
        let (dx, dz, px, pz) = (b[0] - a[0], b[1] - a[1], x - a[0], z - a[1]);
        let t = jsmath::clamp((px * dx + pz * dz) / (dx * dx + dz * dz), 0., 1.);
        let (u, v) = (px - t * dx, pz - t * dz);
        square = jsmath::min(square, u * u + v * v);
        if (a[1] > z) != (b[1] > z) && x < a[0] + dx * pz / dz {
            inside = !inside;
        }
        j = i;
    }
    square.sqrt() * if inside { -1. } else { 1. }
}

/// The sampling lattice: global index of the first sample, sample counts,
/// fixed sub-voxel offset and step, as in the TypeScript Grid.
struct Lattice {
    index: [i64; 3],
    dims: [usize; 3],
    offset: [f64; 3],
    step: [f64; 3],
}
impl Lattice {
    fn count(&self) -> usize {
        self.dims[0] * self.dims[1] * self.dims[2]
    }
    /// pointsFor: (index + i + offset) * step, transformed by the inverse
    /// matrix, rounded to Float32.
    fn point(&self, e: &[f64; 16], sample: usize) -> [f32; 3] {
        let [nx, ny, _] = self.dims;
        let row = sample / nx;
        let local = [sample - row * nx, row % ny, row / ny];
        let [x, y, z] = [0, 1, 2]
            .map(|a| ((self.index[a] + local[a] as i64) as f64 + self.offset[a]) * self.step[a]);
        let w = 1. / (e[3] * x + e[7] * y + e[11] * z + e[15]);
        [
            ((e[0] * x + e[4] * y + e[8] * z + e[12]) * w) as f32,
            ((e[1] * x + e[5] * y + e[9] * z + e[13]) * w) as f32,
            ((e[2] * x + e[6] * y + e[10] * z + e[14]) * w) as f32,
        ]
    }
}

struct Plan {
    lattice: Lattice,
    blend: f64,
    capping: bool,
    slack: f64,
    margin: f64,
    inside: bool,
    /// A one-off job (an export): its operand regions and meshed chunks are
    /// not kept, so they neither fill the caches nor push out a drag's.
    transient: bool,
    /// Samples near a volume's surface take exact distances to its mesh
    /// rather than its grid's trilinear estimate (settled and export jobs).
    exact_near: bool,
    /// How many times finer an export is meshed where it strays (see
    /// adaptive.rs); 0 or 1 for not at all.
    refine: usize,
    component: Vec<Operand>,
    applicable: Vec<Operand>,
    cutter: Option<Operand>,
    /// Grouped operators' tree over `component` then `applicable` (see
    /// scope.rs); None when every operator cuts the whole component.
    scopes: Option<crate::scope::Tree>,
    /// Every operator (indices into `applicable`), and each group's own,
    /// for evaluating at points without building them each time.
    operators: Vec<usize>,
    group_operators: Vec<Vec<usize>>,
}

/// Which operand: an additive one by index, an operator, or the screen cutter.
#[derive(Clone, Copy, PartialEq)]
enum Role {
    Component(usize),
    Operator(usize),
    Cutter,
}

impl Plan {
    /// Whether a hard cut (or a Hard edge) and a stored volume are both in
    /// this plan: the cut's edge may then run through cells whose corners
    /// the volume's estimate and the cut's exact plane decide, which the
    /// mesher and sharpening take more care over (`sdf::mesh_lattice_cut`,
    /// `sharp::Options::cut`). The plan decides it as a whole, not where
    /// the cut reaches (nor its group, scope.rs): the mesher's care and
    /// sharpening's at creases hold across the whole field; only the probe
    /// of a vertex the volume decides looks for a hard operand's corner.
    /// Every other field meshes as it always did.
    fn cuts_volume(&self) -> bool {
        let mut shapes = self
            .component
            .iter()
            .chain(&self.applicable)
            .chain(&self.cutter);
        shapes.clone().any(Operand::is_volume) && shapes.any(Operand::hard)
    }
    /// Whether an export's samples are kept off zero (`sdf::kept_off_zero`):
    /// an export (Export STL, and the pieces Slice and Make Panels bake, and
    /// Matrix's settled pass, which mesh as an export does) with a stored
    /// volume, cut or not. Previews mesh their samples as they are.
    fn keeps_off_zero(&self) -> bool {
        self.transient
            && self
                .component
                .iter()
                .chain(&self.applicable)
                .chain(&self.cutter)
                .any(Operand::is_volume)
    }
    /// Whether the mesher takes that care: not when the mesh is refined
    /// where detailed (adaptive.rs remeshes a cell as the six tetrahedra
    /// meshed it, bit for bit).
    fn meshes_cut(&self) -> bool {
        self.cuts_volume() && !(self.exact_near && self.refine >= 2)
    }
    fn operand(&self, role: Role) -> &Operand {
        match role {
            Role::Component(i) => &self.component[i],
            Role::Operator(i) => &self.applicable[i],
            Role::Cutter => self.cutter.as_ref().unwrap(),
        }
    }
    /// sampleBlend: the cutter samples without blend.
    /// Whether the field is combined a block at a time, skipping blocks
    /// whose middle is certainly that far from the surface: always with
    /// certified caps; with a group tree (which takes no caps) whenever the
    /// plan gives a margin, the tree's own Lipschitz bound over a block.
    fn skips_blocks(&self) -> bool {
        self.capping || self.scopes.is_some() && self.margin > 0.
    }
    fn sample_blend(&self, role: Role) -> f64 {
        if role == Role::Cutter {
            0.
        } else {
            self.blend
        }
    }
    fn certified_cap(&self, index: usize, slack: f64) -> f64 {
        let (mut margin, mut accumulated) = (0., 0.);
        for (step, shape) in self.component.iter().enumerate() {
            accumulated = jsmath::max(accumulated, shape.blend);
            if step >= index.max(1) {
                margin += 1.25 * accumulated;
            }
        }
        margin * (1. + 1e-4) + slack
    }
    fn interior_cap(&self, slack: f64) -> f64 {
        let accumulated = self
            .component
            .iter()
            .map(|shape| shape.blend)
            .fold(f64::NEG_INFINITY, jsmath::max);
        let mut margin = 0.;
        for shape in &self.applicable {
            if shape.operation != Operation::Union {
                margin += 1.25
                    * if shape.hard() {
                        0.
                    } else {
                        jsmath::max(accumulated, shape.blend)
                    };
            }
        }
        margin * (1. + 1e-4) + slack
    }
}

// --------------------------------------------------------------------------
// Operand cache

struct Region {
    /// The registered volume sampled here: dropping it drops the region.
    volume: u32,
    index: [i64; 3],
    dims: [usize; 3],
    stored: Vec<f32>,
    exact: Vec<f32>,
    beyond: Vec<f32>,
    /// Whether `stored` holds exact distances near the surface.
    near: bool,
}

#[derive(Default)]
struct OperandCache {
    /// Least recently used first.
    regions: Vec<(String, Region)>,
}

impl OperandCache {
    /// operandRegion: the cached region for `key` grown to cover `lattice`.
    /// Returns its position, or None for a region too large to keep, which is
    /// then left in `scratch`.
    fn region(
        &mut self,
        key: &str,
        volume: u32,
        lattice: &Lattice,
        keep: bool,
        near: bool,
        scratch: &mut Option<Region>,
    ) -> Option<usize> {
        // Stored values of the other kind (exact or estimated near the surface) do not count.
        let found = self
            .regions
            .iter()
            .position(|(k, region)| k == key && region.near == near);
        if let Some(position) = found {
            let old = &self.regions[position].1;
            if (0..3).all(|a| {
                old.index[a] <= lattice.index[a]
                    && lattice.index[a] + lattice.dims[a] as i64
                        <= old.index[a] + old.dims[a] as i64
            }) {
                let mut entry = self.regions.remove(position);
                // The same content may come back under a new id.
                entry.1.volume = volume;
                self.regions.push(entry);
                return Some(self.regions.len() - 1);
            }
        }
        // Not kept: a fresh region for this job only, the cache untouched.
        let old = if keep {
            found.map(|position| self.regions.remove(position).1)
        } else {
            None
        };
        let index = [0, 1, 2].map(|a| {
            old.as_ref()
                .map_or(lattice.index[a], |old| old.index[a].min(lattice.index[a]))
        });
        let dims = [0, 1, 2].map(|a| {
            let end = lattice.index[a] + lattice.dims[a] as i64;
            (old.as_ref()
                .map_or(end, |old| end.max(old.index[a] + old.dims[a] as i64))
                - index[a]) as usize
        });
        let count = dims[0] * dims[1] * dims[2];
        let mut region = Region {
            volume,
            index,
            dims,
            stored: vec![f32::NAN; count],
            exact: vec![f32::NAN; count],
            beyond: vec![0.; count],
            near,
        };
        if let Some(old) = old {
            for z in 0..old.dims[2] {
                for y in 0..old.dims[1] {
                    let from = (z * old.dims[1] + y) * old.dims[0];
                    let to = (((old.index[2] + z as i64 - index[2]) as usize * dims[1]
                        + (old.index[1] + y as i64 - index[1]) as usize)
                        * dims[0])
                        + (old.index[0] - index[0]) as usize;
                    let n = old.dims[0];
                    region.stored[to..to + n].copy_from_slice(&old.stored[from..from + n]);
                    region.exact[to..to + n].copy_from_slice(&old.exact[from..from + n]);
                    region.beyond[to..to + n].copy_from_slice(&old.beyond[from..from + n]);
                }
            }
        }
        if !keep || count * 12 > OPERAND_CACHE_LIMIT {
            *scratch = Some(region);
            return None;
        }
        self.regions.push((key.to_string(), region));
        let mut total: usize = self.regions.iter().map(|(_, r)| r.stored.len() * 12).sum();
        while total > OPERAND_CACHE_LIMIT {
            total -= self.regions[0].1.stored.len() * 12;
            self.regions.remove(0);
        }
        Some(self.regions.len() - 1)
    }
}

// --------------------------------------------------------------------------
// Sampling

struct Context<'a> {
    plan: &'a Plan,
    volumes: &'a mut HashMap<u32, Volume>,
    cache: &'a mut OperandCache,
    /// Budget bytes left before this job's transient arrays.
    available: f64,
    transient: f64,
}

impl Context<'_> {
    /// queryMemoryMB: half the remaining budget, in MiB.
    fn query_memory_mb(&self) -> f64 {
        jsmath::max(0., (self.available - self.transient) / 2.) / MIB
    }

    /// distances(): one operand at all samples or a subset, in world units.
    fn distances(
        &mut self,
        role: Role,
        blend: f64,
        caps: Option<&[f32]>,
        subset: Option<&[u32]>,
        interior: f64,
    ) -> Result<Vec<f32>, Error> {
        let plan = self.plan;
        let shape = plan.operand(role);
        let lattice = &plan.lattice;
        let count = subset.map_or(lattice.count(), |s| s.len());
        let sample_at = |j: usize| subset.map_or(j, |s| s[j] as usize);
        if let Kind::Volume(id) = shape.kind {
            let memory = self.query_memory_mb();
            let mut values = self.volume_samples(
                shape,
                id,
                subset,
                shape.extends_beyond_band(blend),
                memory,
                caps,
                interior,
            )?;
            for value in &mut values {
                *value = (*value as f64 * shape.scale) as f32;
            }
            return Ok(values);
        }
        Ok((0..count)
            .map(|j| {
                let p = lattice.point(&shape.inverse, sample_at(j));
                (shape.evaluate(p[0] as f64, p[1] as f64, p[2] as f64) * shape.scale) as f32
            })
            .collect())
    }

    /// cachedVolumeSamples: stored values and exact distances, from the
    /// operand cache where possible and the kernel otherwise.
    #[allow(clippy::too_many_arguments)]
    fn volume_samples(
        &mut self,
        shape: &Operand,
        id: u32,
        subset: Option<&[u32]>,
        extended: bool,
        memory_limit_mb: f64,
        caps: Option<&[f32]>,
        interior: f64,
    ) -> Result<Vec<f32>, Error> {
        let lattice = &self.plan.lattice;
        let volume = self
            .volumes
            .get_mut(&id)
            .ok_or(error(1, "The volume is no longer loaded."))?;
        let count = subset.map_or(lattice.count(), |s| s.len());
        let sample_at = |j: usize| subset.map_or(j, |s| s[j] as usize);
        let points_at = |list: &[usize]| -> Vec<f32> {
            list.iter()
                .flat_map(|&j| lattice.point(&shape.inverse, sample_at(j)))
                .collect()
        };
        let mut scratch = None;
        let position = self.cache.region(
            &shape.key,
            id,
            lattice,
            !self.plan.transient,
            self.plan.exact_near,
            &mut scratch,
        );
        let cache = match position {
            Some(position) => &mut self.cache.regions[position].1,
            None => scratch.as_mut().unwrap(),
        };
        let [nx, ny, _] = lattice.dims;
        let [cx, cy, _] = cache.dims;
        let slots: Vec<usize> = (0..count)
            .map(|j| {
                let i = sample_at(j);
                let row = i / nx;
                let (x, y, z) = ((i - row * nx) as i64, (row % ny) as i64, (row / ny) as i64);
                (((lattice.index[2] + z - cache.index[2]) as usize * cy
                    + (lattice.index[1] + y - cache.index[1]) as usize)
                    * cx)
                    + (lattice.index[0] + x - cache.index[0]) as usize
            })
            .collect();
        // Stored values first, for points not yet seen.
        let unseen: Vec<usize> = (0..count)
            .filter(|&j| cache.stored[slots[j]].is_nan())
            .collect();
        if !unseen.is_empty() {
            let points = points_at(&unseen);
            let mut stored = vec![0f32; unseen.len()];
            crate::volume::sample(&volume.grid, &points, &mut stored)?;
            if self.plan.exact_near && !volume.kept {
                // Within 1.5 lattice steps, in the volume's own units.
                let near = EXACT_NEAR_STEPS * lattice.step[0] / shape.scale;
                if volume.bvh.is_none() {
                    volume.bvh = Some(Bvh::from_mesh(&volume.triangles, volume.external)?);
                }
                crate::volume::exact_near(volume.bvh.as_ref().unwrap(), &points, &mut stored, near);
            }
            for (k, &j) in unseen.iter().enumerate() {
                cache.stored[slots[j]] = stored[k];
            }
        }
        let mut values = vec![0f32; count];
        if !extended {
            for j in 0..count {
                values[j] = cache.stored[slots[j]];
            }
            return Ok(values);
        }
        let threshold = shape.threshold;
        let inside = interior as f32 as f64;
        let mut pending = Vec::new();
        for j in 0..count {
            let slot = slots[j];
            let stored = cache.stored[slot] as f64;
            let magnitude = stored.abs();
            let exact = cache.exact[slot];
            if magnitude < threshold * (1. - 1e-6) {
                values[j] = stored as f32;
                continue;
            }
            if magnitude <= threshold * (1. + 1e-6) {
                pending.push(j);
                continue;
            }
            let cap = if stored > 0. {
                caps.map_or(f64::NAN, |caps| caps[j] as f64)
            } else {
                inside
            };
            if cap <= 0. {
                values[j] = stored as f32;
                continue;
            }
            let sign = if stored > 0. { 1. } else { -1. };
            if !exact.is_nan() {
                let distance = (exact as f64).abs();
                values[j] = if !cap.is_nan() && !(distance < cap) {
                    (sign * cap) as f32
                } else {
                    exact
                };
                continue;
            }
            if !cap.is_nan() && cache.beyond[slot] as f64 >= cap {
                values[j] = (sign * cap) as f32;
                continue;
            }
            pending.push(j);
        }
        if pending.is_empty() {
            return Ok(values);
        }
        let points = points_at(&pending);
        let subset_caps: Option<Vec<f32>> =
            caps.map(|caps| pending.iter().map(|&j| caps[j]).collect());
        // The kernel wrapper's budget check, before any search.
        let capped = caps.is_some() || !interior.is_nan();
        let limit = (if memory_limit_mb.is_finite() {
            jsmath::max(0., jsmath::min(MAX_NATIVE_VOLUME_MB, memory_limit_mb))
        } else {
            128.
        }) * MIB;
        let triangle_floats = volume.triangles.len() as f64;
        let working = volume.grid_bytes as f64
            + pending.len() as f64 * 12.
            + pending.len() as f64 * if capped && caps.is_some() { 8. } else { 4. }
            + triangle_floats * 4.
            + triangle_floats / 9. * crate::volume::TRIANGLE_BYTES as f64;
        if pending.len() > 16 * 1024 * 1024
            || triangle_floats / 9. > crate::volume::TRIANGLE_LIMIT as f64
            || working > limit
        {
            let message = format!(
                "Distance extension exceeds the {} MiB CPU budget. Lower detail, increase RAM allowance, or use a smaller mesh.",
                (limit / MIB).floor()
            );
            return Err(Error {
                code: 2,
                message: Box::leak(message.into_boxed_str()),
            });
        }
        if volume.bvh.is_none() {
            volume.bvh = Some(Bvh::from_mesh(&volume.triangles, volume.external)?);
        }
        let mut results = vec![0f32; pending.len()];
        crate::volume::sample(&volume.grid, &points, &mut results)?;
        crate::volume::extend(
            &volume.grid,
            volume.bvh.as_ref().unwrap(),
            &points,
            &mut results,
            subset_caps.as_deref(),
            interior as f32,
        )?;
        for (k, &j) in pending.iter().enumerate() {
            let slot = slots[j];
            let value = results[k];
            let stored = cache.stored[slot] as f64;
            values[j] = value;
            if stored.abs() <= threshold * (1. + 1e-6) {
                continue;
            }
            let cap = if stored > 0. {
                subset_caps.as_ref().map_or(f64::NAN, |caps| caps[k] as f64)
            } else {
                inside
            };
            if !cap.is_nan() && (value as f64).abs() == cap {
                cache.beyond[slot] = jsmath::max(cache.beyond[slot] as f64, cap) as f32;
            } else {
                cache.exact[slot] = value;
            }
        }
        Ok(values)
    }

    fn here(&mut self, role: Role, subset: Option<&[u32]>) -> Result<Vec<f32>, Error> {
        let blend = self.plan.sample_blend(role);
        self.distances(role, blend, None, subset, f64::NAN)
    }
}

/// How combineField obtains each operand's samples.
enum Sampler<'s> {
    /// Exact distances (no caps) at all samples or a subset.
    Exact(Option<&'s [u32]>),
    /// Certified caps; `flags` marks samples that returned a cap.
    Capped {
        subset: Option<&'s [u32]>,
        flags: Option<&'s mut [u8]>,
        floor: f64,
        lookahead: Option<Vec<f32>>,
    },
}

impl Sampler<'_> {
    fn sample(
        &mut self,
        context: &mut Context,
        role: Role,
        current: &[f32],
    ) -> Result<Vec<f32>, Error> {
        match self {
            Sampler::Exact(subset) => context.here(role, *subset),
            Sampler::Capped {
                subset,
                flags,
                floor,
                lookahead,
            } => {
                let plan = context.plan;
                if role == Role::Component(1) {
                    if let Some(values) = lookahead.take() {
                        return Ok(values);
                    }
                }
                let index = match role {
                    Role::Component(index)
                        if plan.component[index].extends_beyond_band(plan.blend) =>
                    {
                        index
                    }
                    _ => return context.here(role, *subset),
                };
                let shape = &plan.component[index];
                let count = subset.map_or(plan.lattice.count(), |s| s.len());
                let cap_slack = jsmath::max(plan.slack, *floor);
                // The value this operand blends into: the field so far, or a
                // following analytic operand when it comes first.
                let mut looked_ahead = None;
                let (previous, previous_blend): (Option<&[f32]>, f64) = if index > 0 {
                    (
                        Some(current),
                        plan.component[..=index]
                            .iter()
                            .map(|s| s.blend)
                            .fold(f64::NEG_INFINITY, jsmath::max),
                    )
                } else if plan.component.len() > 1 && !plan.component[1].is_volume() {
                    looked_ahead = Some(context.here(Role::Component(1), *subset)?);
                    (
                        None,
                        jsmath::max(plan.component[0].blend, plan.component[1].blend),
                    )
                } else {
                    (None, 0.)
                };
                let previous = previous.or(looked_ahead.as_deref());
                let cap = plan.certified_cap(index, cap_slack);
                let inside = plan.interior_cap(cap_slack);
                let step = plan
                    .lattice
                    .step
                    .iter()
                    .copied()
                    .fold(f64::NEG_INFINITY, jsmath::max);
                let near = jsmath::max(plan.certified_cap(index.max(1) + 1, cap_slack), 5. * step);
                let clear = (near + previous_blend) * (1. + 1e-5);
                let mut caps = vec![0f32; count];
                let mut certified = vec![0u8; count];
                for i in 0..count {
                    let unchanged = previous.map_or(f64::INFINITY, |p| {
                        (p[i] as f64 + previous_blend) * (1. + 1e-5)
                    });
                    if previous.is_some_and(|p| p[i] as f64 >= clear)
                        && near < jsmath::min(unchanged, cap)
                    {
                        caps[i] = (near / shape.scale) as f32;
                        certified[i] = 1;
                    } else if unchanged <= jsmath::max(cap, *floor) {
                        caps[i] = (jsmath::max(unchanged, *floor) / shape.scale) as f32;
                    } else {
                        caps[i] = (cap / shape.scale) as f32;
                        certified[i] = 1;
                    }
                }
                if looked_ahead.is_some() {
                    *lookahead = looked_ahead;
                }
                context.transient += count as f64 * 5.;
                let sampled =
                    context.distances(role, plan.blend, Some(&caps), *subset, inside / shape.scale);
                context.transient -= count as f64 * 5.;
                // Caps only remove work. If their buffers do not fit, answer as before.
                let Ok(sampled) = sampled else {
                    return context.here(role, *subset);
                };
                if let Some(flags) = flags {
                    for i in 0..count {
                        let value = sampled[i] as f64;
                        if certified[i] == 1 && value >= caps[i] as f64 * shape.scale * (1. - 1e-6)
                            || value <= -inside * (1. - 1e-6)
                        {
                            flags[i] = 1;
                        }
                    }
                }
                Ok(sampled)
            }
        }
    }
}

fn smooth_min(a: f64, b: f64, blend: f64) -> f64 {
    if !(blend > 0.) || (a - b).abs() >= blend {
        return jsmath::min(a, b);
    }
    let h = jsmath::clamp(0.5 + 0.5 * (b - a) / blend, 0., 1.);
    b + (a - b) * h - blend * h * (1. - h)
}

/// Two pieces of one Slice joined (scope.rs), as sdf.rs `apart_min` joins
/// them: the lesser, with no blend, and just inside where both read exactly
/// nothing (the cut face of two pieces in place).
fn apart_min(a: f64, b: f64) -> f64 {
    if a == 0. && b == 0. {
        -f64::from(f32::MIN_POSITIVE)
    } else if a <= b {
        a
    } else {
        b
    }
}

impl Plan {
    /// One operand's world-unit distance at a world point, and whether it
    /// is a stored volume's estimate. A stored volume gives its grid's
    /// value, or with `reach` (a point query) `volume_at`'s.
    fn operand_at(
        &self,
        shape: &Operand,
        volumes: &HashMap<u32, Volume>,
        p: [f64; 3],
        reach: Option<f64>,
    ) -> (f64, bool) {
        let e = &shape.inverse;
        let w = 1. / (e[3] * p[0] + e[7] * p[1] + e[11] * p[2] + e[15]);
        let local =
            [0, 1, 2].map(|i| (e[i] * p[0] + e[i + 4] * p[1] + e[i + 8] * p[2] + e[i + 12]) * w);
        match shape.kind {
            Kind::Volume(id) => match volumes.get(&id) {
                Some(volume) => {
                    let local = local.map(|c| c as f32);
                    let value = match reach {
                        Some(reach) => self.volume_at(shape, volume, local, reach),
                        None => volume.grid.sample(local) as f64,
                    };
                    (value * shape.scale, true)
                }
                None => (f64::NAN, true),
            },
            _ => (
                shape.evaluate(local[0], local[1], local[2]) * shape.scale,
                false,
            ),
        }
    }

    /// A stored volume at a local point, in its own units, for a point query
    /// (`nv_field_points`): its grid's value, made the exact distance to its
    /// triangles (with the grid's sign) within `reach` world units of its
    /// surface, and where the grid saturates, out to `reach` or as far as
    /// the plan's blends and shells need (as `nv_field` extends it; there a
    /// little further, then held).
    fn volume_at(&self, shape: &Operand, volume: &Volume, local: [f32; 3], reach: f64) -> f64 {
        let stored = volume.grid.sample(local) as f64;
        let Some(bvh) = volume.bvh.as_ref() else {
            return stored;
        };
        let near = jsmath::max(0., reach) / shape.scale;
        let deep = if shape.extends_beyond_band(self.blend) {
            jsmath::max(near, (2. * self.blend + shape.band) / shape.scale)
        } else {
            near
        };
        let magnitude = stored.abs();
        let limit = if magnitude >= shape.threshold * (1. - 1e-6) && deep > shape.threshold {
            deep
        } else if magnitude < near && !volume.kept {
            jsmath::max(near, shape.threshold)
        } else {
            return stored;
        };
        let distance = crate::volume::distance_at(bvh, local, limit);
        let voxel = volume.grid.voxel();
        if EXACT_SIGNS.with(Cell::get) && !volume.kept && distance < limit && distance < 2. * voxel
        {
            let tree = volume.scan.as_ref().unwrap_or(bvh);
            if let Some(inside) = crate::volume::inside(tree, local, voxel) {
                return if inside { -distance } else { distance };
            }
        }
        if stored < 0. {
            -distance
        } else {
            distance
        }
    }

    /// `combine` at one world point, off the lattice: the field's value, and
    /// whether a stored volume grid decides it (see sharp.rs). `reach`: as
    /// `operand_at` takes it.
    fn evaluate_at(
        &self,
        volumes: &HashMap<u32, Volume>,
        p: [f64; 3],
        reach: Option<f64>,
    ) -> (f64, bool) {
        self.evaluate(volumes, p, reach, true)
    }

    /// Whether a hard operand (a hard cut, a Hard edge) decides the field at
    /// `p`: the value differs from the field's without them. Sharpening
    /// probes a vertex a volume decides when its lattice edge reaches such
    /// a corner (sharp.rs `Options::cut`).
    fn hard_decides(&self, volumes: &HashMap<u32, Volume>, p: [f64; 3]) -> bool {
        self.evaluate(volumes, p, None, true).0 != self.evaluate(volumes, p, None, false).0
    }

    /// `evaluate_at`, with the hard operands or without them (`hard`).
    fn evaluate(
        &self,
        volumes: &HashMap<u32, Volume>,
        p: [f64; 3],
        reach: Option<f64>,
        hard: bool,
    ) -> (f64, bool) {
        let (mut value, mut pinned) = match &self.scopes {
            Some(tree) => self
                .evaluate_group(tree, 0, volumes, p, reach, hard)
                .map_or((1., false), |(value, pinned, _)| (value, pinned)),
            None => {
                let (mut value, mut pinned, mut accumulated) = (0f64, false, 0f64);
                for (index, shape) in self.component.iter().enumerate() {
                    let (sampled, pin) = self.operand_at(shape, volumes, p, reach);
                    accumulated = jsmath::max(accumulated, shape.blend);
                    if index == 0 {
                        (value, pinned) = (sampled, pin);
                    } else {
                        pinned = pick(value, sampled, accumulated, pinned, pin);
                        value = smooth_min(value, sampled, accumulated);
                    }
                }
                self.cut_at(
                    &self.operators,
                    accumulated,
                    volumes,
                    p,
                    reach,
                    &mut value,
                    &mut pinned,
                    None,
                    hard,
                );
                (value, pinned)
            }
        };
        if let Some(cutter) = self.cutter.as_ref().filter(|cutter| hard || !cutter.hard()) {
            let (sampled, pin) = self.operand_at(cutter, volumes, p, reach);
            let sign = if self.inside { 1. } else { -1. };
            if sampled * sign > value {
                (value, pinned) = (sampled * sign, pin);
            }
        }
        (value, pinned)
    }

    /// Operators (indices into `applicable`) at one point, in `combine`'s
    /// order: soft subtractions, soft intersections, then the hard cuts
    /// (left out without `hard`).
    #[allow(clippy::too_many_arguments)]
    fn cut_at(
        &self,
        operators: &[usize],
        accumulated: f64,
        volumes: &HashMap<u32, Volume>,
        p: [f64; 3],
        reach: Option<f64>,
        value: &mut f64,
        pinned: &mut bool,
        assemblies: Option<(&crate::scope::Tree, usize)>,
        hard: bool,
    ) {
        let rim = assemblies.and_then(|(tree, index)| tree.groups[index].rim);
        for final_hard in [false, true].into_iter().filter(|&h| hard || !h) {
            for operation in [Operation::Subtract, Operation::Intersect] {
                for shape in operators.iter().map(|&i| &self.applicable[i]) {
                    if shape.operation != operation || shape.hard() != final_hard {
                        continue;
                    }
                    let (sampled, pin) = self.operand_at(shape, volumes, p, reach);
                    let k = if shape.hard() {
                        0.
                    } else {
                        jsmath::max(accumulated, shape.blend)
                    };
                    let sign = if operation == Operation::Subtract {
                        1.
                    } else {
                        -1.
                    };
                    *pinned = cut_pick(*value, -sign * sampled, k, rim, *pinned, pin);
                    *value = cut_value(*value, -sign * sampled, k, rim);
                }
                // Assemblies of this kind cut as their combined shape.
                let Some((tree, index)) = assemblies else {
                    continue;
                };
                for &inner in &tree.groups[index].assemblies {
                    let Some((kind, own_blend)) = tree.groups[inner].cut else {
                        continue;
                    };
                    if assembly_kind(kind) != (operation, final_hard) {
                        continue;
                    }
                    let Some((sampled, pin, _)) =
                        self.evaluate_group(tree, inner, volumes, p, reach, hard)
                    else {
                        continue;
                    };
                    let k = if final_hard {
                        0.
                    } else {
                        jsmath::max(accumulated, own_blend as f64)
                    };
                    let sign = if operation == Operation::Subtract {
                        1.
                    } else {
                        -1.
                    };
                    *pinned = cut_pick(*value, -sign * sampled, k, rim, *pinned, pin);
                    *value = cut_value(*value, -sign * sampled, k, rim);
                }
            }
        }
    }

    /// `evaluate_at` for one group of grouped cutters (see `combine_group`):
    /// value, pinned and the group's blend, or None without members here.
    fn evaluate_group(
        &self,
        tree: &crate::scope::Tree,
        index: usize,
        volumes: &HashMap<u32, Volume>,
        p: [f64; 3],
        reach: Option<f64>,
        hard: bool,
    ) -> Option<(f64, bool, f64)> {
        let group = &tree.groups[index];
        let mut current: Option<(f64, bool, f64)> = None;
        for item in &group.items {
            let (sampled, pin, blend) = match *item {
                crate::scope::Item::Operand(i) => {
                    // An assembly's shapes are rows among the operators.
                    let n = self.component.len();
                    let shape = if i < n {
                        &self.component[i]
                    } else {
                        &self.applicable[i - n]
                    };
                    let (sampled, pin) = self.operand_at(shape, volumes, p, reach);
                    (sampled, pin, shape.blend)
                }
                crate::scope::Item::Group(inner) => {
                    match self.evaluate_group(tree, inner, volumes, p, reach, hard) {
                        Some(value) => value,
                        None => continue,
                    }
                }
            };
            current = Some(match current {
                None => (sampled, pin, jsmath::max(0., blend)),
                Some((value, pinned, accumulated)) => {
                    let accumulated = jsmath::max(accumulated, blend);
                    // The pieces of one Slice join with no blend (scope.rs).
                    if group.apart {
                        (
                            apart_min(value, sampled),
                            pick(value, sampled, 0., pinned, pin),
                            accumulated,
                        )
                    } else {
                        (
                            smooth_min(value, sampled, accumulated),
                            pick(value, sampled, accumulated, pinned, pin),
                            accumulated,
                        )
                    }
                }
            });
        }
        let (mut value, mut pinned, accumulated) = current?;
        // A shell's wall, before its own cutters open it (scope.rs).
        if let Some(wall) = group.shell {
            value = jsmath::max(value, -value - wall as f64);
        }
        self.cut_at(
            &self.group_operators[index],
            accumulated,
            volumes,
            p,
            reach,
            &mut value,
            &mut pinned,
            Some((tree, index)),
            hard,
        );
        Some((value, pinned, accumulated))
    }
}

/// Which input decides min(a, b): the smaller, or both inside a blend.
fn pick(a: f64, b: f64, k: f64, pa: bool, pb: bool) -> bool {
    if !(k > 0.) || (a - b).abs() >= k {
        if b < a {
            pb
        } else {
            pa
        }
    } else {
        pa || pb
    }
}

/// A cut of `value` by `other` (negated already for a subtraction) with
/// blend `k`: smooth max, or in a group with a rim (scope.rs) the corner
/// rounded to at most the rim, as sdf.rs `round_max` cuts.
fn cut_value(value: f64, other: f64, k: f64, rim: Option<f32>) -> f64 {
    match rim {
        Some(rim) if k > 0. => {
            let r = if (rim as f64) < k { rim as f64 } else { k };
            if value <= -r || other <= -r {
                return jsmath::max(value, other);
            }
            let (x, y) = (value + r, other + r);
            (x * x + y * y).sqrt() - r
        }
        _ => -smooth_min(-value, -other, k),
    }
}

/// `pick` for `cut_value`: inside a rounded corner both inputs decide.
fn cut_pick(value: f64, other: f64, k: f64, rim: Option<f32>, pv: bool, po: bool) -> bool {
    match rim {
        Some(rim) if k > 0. => {
            let r = if (rim as f64) < k { rim as f64 } else { k };
            if value <= -r || other <= -r {
                pick(-value, -other, 0., pv, po)
            } else {
                pv || po
            }
        }
        _ => pick(-value, -other, k, pv, po),
    }
}

/// combineField: additive operands in order, then soft operators, then hard
/// cuts, then the screen cutter. Grouped cutters go through their tree.
fn combine(
    context: &mut Context,
    values: &mut [f32],
    owners: &mut [u16],
    sampler: &mut Sampler,
) -> Result<(), Error> {
    let plan = context.plan;
    if let Some(tree) = &plan.scopes {
        match combine_group(context, tree, 0, sampler, values.len())? {
            Some((grouped, grouped_owners, _)) => {
                values.copy_from_slice(&grouped);
                owners.copy_from_slice(&grouped_owners);
            }
            None => values.fill(1.),
        }
    } else {
        let mut accumulated = 0.;
        for (index, shape) in plan.component.iter().enumerate() {
            let sampled = sampler.sample(context, Role::Component(index), values)?;
            accumulated = jsmath::max(accumulated, shape.blend);
            for i in 0..values.len() {
                if index == 0 {
                    values[i] = sampled[i];
                } else {
                    if sampled[i] < values[i] {
                        owners[i] = index as u16;
                    }
                    values[i] = smooth_min(values[i] as f64, sampled[i] as f64, accumulated) as f32;
                }
            }
        }
        let operators: Vec<usize> = (0..plan.applicable.len()).collect();
        cut(context, &operators, accumulated, sampler, values, None)?;
    }
    if plan.cutter.is_some() {
        let sampled = sampler.sample(context, Role::Cutter, values)?;
        let sign = if plan.inside { 1. } else { -1. };
        for i in 0..values.len() {
            values[i] = jsmath::max(values[i] as f64, sampled[i] as f64 * sign) as f32;
        }
    }
    Ok(())
}

/// Operators (indices into `applicable`) on combined values: soft
/// subtractions, soft intersections, then the hard cuts, each in order.
fn cut(
    context: &mut Context,
    operators: &[usize],
    accumulated: f64,
    sampler: &mut Sampler,
    values: &mut [f32],
    assemblies: Option<(&crate::scope::Tree, usize)>,
) -> Result<(), Error> {
    let plan = context.plan;
    let rim = assemblies.and_then(|(tree, index)| tree.groups[index].rim);
    for final_hard in [false, true] {
        for operation in [Operation::Subtract, Operation::Intersect] {
            for &position in operators {
                let shape = &plan.applicable[position];
                if shape.operation != operation || shape.hard() != final_hard {
                    continue;
                }
                let sampled = sampler.sample(context, Role::Operator(position), values)?;
                let k = if shape.hard() {
                    0.
                } else {
                    jsmath::max(accumulated, shape.blend)
                };
                let sign = if operation == Operation::Subtract {
                    1.
                } else {
                    -1.
                };
                for i in 0..values.len() {
                    values[i] =
                        cut_value(values[i] as f64, -sign * sampled[i] as f64, k, rim) as f32;
                }
            }
            // Assemblies of this kind cut as their combined shape.
            let Some((tree, index)) = assemblies else {
                continue;
            };
            for &inner in &tree.groups[index].assemblies {
                let Some((kind, own_blend)) = tree.groups[inner].cut else {
                    continue;
                };
                if assembly_kind(kind) != (operation, final_hard) {
                    continue;
                }
                let Some((sampled, _, _)) =
                    combine_group(context, tree, inner, sampler, values.len())?
                else {
                    continue;
                };
                let k = if final_hard {
                    0.
                } else {
                    jsmath::max(accumulated, own_blend as f64)
                };
                let sign = if operation == Operation::Subtract {
                    1.
                } else {
                    -1.
                };
                for i in 0..values.len() {
                    values[i] =
                        cut_value(values[i] as f64, -sign * sampled[i] as f64, k, rim) as f32;
                }
            }
        }
    }
    Ok(())
}

/// An assembly's operation code as (operation, hard): 1 subtract, 2
/// intersect, 3 hard subtract.
fn assembly_kind(kind: u32) -> (Operation, bool) {
    match kind {
        2 => (Operation::Intersect, false),
        3 => (Operation::Subtract, true),
        _ => (Operation::Subtract, false),
    }
}

/// A group's combined values, owners and the largest blend inside it.
type Grouped = (Vec<f32>, Vec<u16>, f64);

/// One group of grouped cutters (see scope.rs): its members in order, an
/// inner group as one member carrying the largest blend inside it (the pieces
/// of one Slice joined with no blend, `apart_min`), then its own operators. Values, owners and that blend, or None without members.
/// Only exact sampling reaches here: certified caps assume the flat fold.
fn combine_group(
    context: &mut Context,
    tree: &crate::scope::Tree,
    index: usize,
    sampler: &mut Sampler,
    count: usize,
) -> Result<Option<Grouped>, Error> {
    // Each level holds its own values and owners while inner ones combine.
    context.transient += count as f64 * 6.;
    let result = combine_members(context, tree, index, sampler, count);
    context.transient -= count as f64 * 6.;
    result
}

fn combine_members(
    context: &mut Context,
    tree: &crate::scope::Tree,
    index: usize,
    sampler: &mut Sampler,
    count: usize,
) -> Result<Option<Grouped>, Error> {
    let plan = context.plan;
    let group = &tree.groups[index];
    let (mut values, mut owners) = (Vec::new(), Vec::new());
    let (mut started, mut accumulated) = (false, 0f64);
    for item in &group.items {
        let (sampled, sampled_owners, blend) = match *item {
            crate::scope::Item::Operand(i) => {
                // An assembly's shapes are rows among the operators; they own nothing.
                let n = plan.component.len();
                let (role, blend, owner) = if i < n {
                    (Role::Component(i), plan.component[i].blend, i)
                } else {
                    (Role::Operator(i - n), plan.applicable[i - n].blend, 0)
                };
                let sampled = sampler.sample(context, role, &values)?;
                (sampled, vec![owner as u16; count], blend)
            }
            crate::scope::Item::Group(inner) => {
                match combine_group(context, tree, inner, sampler, count)? {
                    Some(value) => value,
                    None => continue,
                }
            }
        };
        accumulated = jsmath::max(accumulated, blend);
        if !started {
            (values, owners, started) = (sampled, sampled_owners, true);
            continue;
        }
        for i in 0..count {
            if sampled[i] < values[i] {
                owners[i] = sampled_owners[i];
            }
            // The pieces of one Slice join with no blend (scope.rs).
            values[i] = if group.apart {
                apart_min(values[i] as f64, sampled[i] as f64)
            } else {
                smooth_min(values[i] as f64, sampled[i] as f64, accumulated)
            } as f32;
        }
    }
    if !started {
        return Ok(None);
    }
    // A shell's wall, before its own cutters open it (scope.rs).
    if let Some(wall) = group.shell {
        for value in &mut values {
            *value = jsmath::max(*value as f64, -(*value as f64) - wall as f64) as f32;
        }
    }
    let operators: Vec<usize> = group
        .operators
        .iter()
        .map(|&i| i - plan.component.len())
        .collect();
    cut(
        context,
        &operators,
        accumulated,
        sampler,
        &mut values,
        Some((tree, index)),
    )?;
    Ok(Some((values, owners, accumulated)))
}

/// Corners of every cell with mixed signs, plus one sample around them.
pub fn mesh_stencil(values: &[f32], dims: [usize; 3]) -> Vec<u8> {
    let [nx, ny, nz] = dims;
    let negative: Vec<u8> = values.iter().map(|&v| (v < 0.) as u8).collect();
    let mut stencil = vec![0u8; values.len()];
    let mut column = vec![0u8; nx];
    let plane = nx * ny;
    for z in 0..nz.saturating_sub(1) {
        for y in 0..ny.saturating_sub(1) {
            let a = (z * ny + y) * nx;
            let (b, c, d) = (a + nx, a + plane, a + plane + nx);
            for x in 0..nx {
                column[x] = negative[a + x] + negative[b + x] + negative[c + x] + negative[d + x];
            }
            for x in 0..nx - 1 {
                let inside = column[x] + column[x + 1];
                if inside == 0 || inside == 8 {
                    continue;
                }
                let (x0, x1) = (x.saturating_sub(1), (x + 2).min(nx - 1));
                for zz in z.saturating_sub(1)..=(z + 2).min(nz - 1) {
                    for yy in y.saturating_sub(1)..=(y + 2).min(ny - 1) {
                        let row = (zz * ny + yy) * nx;
                        stencil[row + x0..=row + x1].fill(1);
                    }
                }
            }
        }
    }
    stencil
}

/// skipBlocks: lattice-aligned 4^3 blocks whose center is certified to keep
/// its sign take the center's value and are flagged. Returns the samples
/// left to combine, ascending.
fn skip_blocks(
    context: &mut Context,
    values: &mut [f32],
    owners: &mut [u16],
    flagged: &mut [u8],
) -> Result<Vec<u32>, Error> {
    let plan = context.plan;
    let lattice = &plan.lattice;
    let [nx, ny, _] = lattice.dims;
    let size = 4i64;
    let ranges: Vec<Vec<[usize; 3]>> = (0..3)
        .map(|a| {
            let (index, dims) = (lattice.index[a], lattice.dims[a] as i64);
            let mut list = Vec::new();
            let mut b = index.div_euclid(size);
            while b * size < index + dims {
                let lo = (b * size - index).max(0);
                let hi = (dims - 1).min(b * size + size - 1 - index);
                list.push([
                    lo as usize,
                    hi as usize,
                    hi.min(lo + ((hi - lo + 1) >> 1)) as usize,
                ]);
                b += 1;
            }
            list
        })
        .collect();
    let mut centers = Vec::new();
    for z in &ranges[2] {
        for y in &ranges[1] {
            for x in &ranges[0] {
                centers.push(((z[2] * ny + y[2]) * nx + x[2]) as u32);
            }
        }
    }
    let margin = plan.margin;
    let mut center = vec![0f32; centers.len()];
    let mut center_owners = vec![0u16; centers.len()];
    // A group tree takes no caps: its middles are exact.
    let mut sampler = if plan.capping {
        Sampler::Capped {
            subset: Some(&centers),
            flags: None,
            floor: margin * (1. + 1e-3),
            lookahead: None,
        }
    } else {
        Sampler::Exact(Some(&centers))
    };
    combine(context, &mut center, &mut center_owners, &mut sampler)?;
    let mut uncertain = vec![false; values.len()];
    let mut count = 0;
    let mut b = 0;
    for z in &ranges[2] {
        for y in &ranges[1] {
            for x in &ranges[0] {
                let certain = (center[b] as f64).abs() * (1. - 1e-4) > margin;
                for zz in z[0]..=z[1] {
                    for yy in y[0]..=y[1] {
                        let row = (zz * ny + yy) * nx;
                        let span = row + x[0]..row + x[1] + 1;
                        if certain {
                            values[span.clone()].fill(center[b]);
                            owners[span.clone()].fill(center_owners[b]);
                            flagged[span].fill(1);
                        } else {
                            count += span.len();
                            uncertain[span].fill(true);
                        }
                    }
                }
                b += 1;
            }
        }
    }
    let mut fine = Vec::with_capacity(count);
    fine.extend(
        (0..values.len())
            .filter(|&i| uncertain[i])
            .map(|i| i as u32),
    );
    Ok(fine)
}

pub struct Field {
    pub values: Vec<f32>,
    pub owners: Vec<u16>,
    /// The mesh stencil, when exact recomputation computed it.
    pub stencil: Option<Vec<u8>>,
    pub capped: usize,
    pub recomputed: usize,
    pub fallbacks: usize,
    pub skipped: usize,
}

/// Run `body` with the module's volumes and operand cache.
fn with_context<T>(
    plan: &Plan,
    available: f64,
    body: impl FnOnce(&mut Context) -> Result<T, Error>,
) -> Result<T, Error> {
    VOLUMES.with(|volumes| {
        CACHE.with(|cache| {
            let mut volumes = volumes.borrow_mut();
            let mut cache = cache.borrow_mut();
            let mut context = Context {
                plan,
                volumes: &mut volumes,
                cache: &mut cache,
                available,
                transient: 0.,
            };
            body(&mut context)
        })
    })
}

/// A field combined a block at a time (`Plan::skips_blocks`), between its
/// steps: skipped blocks are filled in, and the
/// `fine` samples wait for `combine_part`, which any instance holding the
/// same volumes can run on any subset (each sample depends only on itself).
struct Partial {
    values: Vec<f32>,
    owners: Vec<u16>,
    flagged: Vec<u8>,
    fine: Vec<u32>,
    skipped: usize,
}

fn begin_capped(context: &mut Context) -> Result<Partial, Error> {
    let count = context.plan.lattice.count();
    let mut values = vec![0f32; count];
    let mut owners = vec![0u16; count];
    let mut flagged = vec![0u8; count];
    context.transient += count as f64 * 7.;
    let fine = skip_blocks(context, &mut values, &mut owners, &mut flagged)?;
    let skipped = count - fine.len();
    Ok(Partial {
        values,
        owners,
        flagged,
        fine,
        skipped,
    })
}

/// Values, owners and cap flags of some samples.
type Part = (Vec<f32>, Vec<u16>, Vec<u8>);

/// Combine the field at `subset`: capped, or exactly for a group tree (whose
/// samples then carry no cap flags).
fn combine_part(context: &mut Context, subset: &[u32]) -> Result<Part, Error> {
    let mut local = vec![0f32; subset.len()];
    let mut local_owners = vec![0u16; subset.len()];
    let mut local_flags = vec![0u8; subset.len()];
    if context.plan.capping {
        let mut sampler = Sampler::Capped {
            subset: Some(subset),
            flags: Some(&mut local_flags),
            floor: 0.,
            lookahead: None,
        };
        combine(context, &mut local, &mut local_owners, &mut sampler)?;
    } else {
        combine(
            context,
            &mut local,
            &mut local_owners,
            &mut Sampler::Exact(Some(subset)),
        )?;
    }
    Ok((local, local_owners, local_flags))
}

fn merge_part(partial: &mut Partial, subset: &[u32], part: (&[f32], &[u16], &[u8])) {
    for (j, &i) in subset.iter().enumerate() {
        let i = i as usize;
        partial.values[i] = part.0[j];
        partial.owners[i] = part.1[j];
        partial.flagged[i] = part.2[j];
    }
}

/// Recompute exactly what the mesher reads where a cap or a skipped block answered.
fn finish_capped(context: &mut Context, partial: Partial) -> Result<Field, Error> {
    let plan = context.plan;
    let count = plan.lattice.count();
    let Partial {
        mut values,
        mut owners,
        flagged,
        skipped,
        ..
    } = partial;
    let mut field = Field {
        values: Vec::new(),
        owners: Vec::new(),
        stencil: None,
        capped: flagged.iter().map(|&f| f as usize).sum(),
        recomputed: 0,
        fallbacks: 0,
        skipped,
    };
    let stencil = if field.capped > 0 {
        Some(mesh_stencil(&values, plan.lattice.dims))
    } else {
        None
    };
    let selected: Vec<u32> = match &stencil {
        Some(stencil) => (0..count)
            .filter(|&i| flagged[i] == 1 && stencil[i] == 1)
            .map(|i| i as u32)
            .collect(),
        None => Vec::new(),
    };
    field.stencil = stencil;
    if !selected.is_empty() {
        let mut exact = vec![0f32; selected.len()];
        let mut exact_owners = vec![0u16; selected.len()];
        combine(
            context,
            &mut exact,
            &mut exact_owners,
            &mut Sampler::Exact(Some(&selected)),
        )?;
        let changed_sign = selected
            .iter()
            .enumerate()
            .any(|(j, &i)| (exact[j] < 0.) != (values[i as usize] < 0.));
        for (j, &i) in selected.iter().enumerate() {
            values[i as usize] = exact[j];
            owners[i as usize] = exact_owners[j];
        }
        field.recomputed = selected.len();
        // The sign margin makes this unreachable; if it ever fails, use the exact field.
        if changed_sign {
            field.fallbacks += 1;
            values.fill(0.);
            owners.fill(0);
            field.stencil = None;
            combine(context, &mut values, &mut owners, &mut Sampler::Exact(None))?;
        }
    }
    field.values = values;
    field.owners = owners;
    Ok(field)
}

fn compute(plan: &Plan, available: f64) -> Result<Field, Error> {
    with_context(plan, available, |context| {
        if !plan.skips_blocks() {
            let count = plan.lattice.count();
            let mut values = vec![0f32; count];
            let mut owners = vec![0u16; count];
            context.transient += count as f64 * 6.;
            combine(context, &mut values, &mut owners, &mut Sampler::Exact(None))?;
            return Ok(Field {
                values,
                owners,
                stencil: None,
                capped: 0,
                recomputed: 0,
                fallbacks: 0,
                skipped: 0,
            });
        }
        let mut partial = begin_capped(context)?;
        let fine = std::mem::take(&mut partial.fine);
        let (local, local_owners, local_flags) = combine_part(context, &fine)?;
        merge_part(&mut partial, &fine, (&local, &local_owners, &local_flags));
        finish_capped(context, partial)
    })
}

// --------------------------------------------------------------------------
// Plan encoding and C ABI

/// Decode a plan from doubles (see `src/volume.ts`, fieldPlan) and the
/// UTF-8 cache keys it references.
fn decode(data: &[f64], keys: &[u8]) -> Result<Plan, Error> {
    let invalid = error(1, "Invalid volume field plan.");
    let mut at = 0;
    let mut take = |n: usize| -> Result<&[f64], Error> {
        let slice = data.get(at..at + n).ok_or(invalid)?;
        at += n;
        Ok(slice)
    };
    let header = take(21)?.to_vec();
    let lattice = Lattice {
        index: [header[0] as i64, header[1] as i64, header[2] as i64],
        dims: [header[3] as usize, header[4] as usize, header[5] as usize],
        offset: [header[6], header[7], header[8]],
        step: [header[9], header[10], header[11]],
    };
    if lattice.dims.iter().any(|&n| n < 2) || lattice.count() > 64 * 1024 * 1024 {
        return Err(invalid);
    }
    let mut operand = || -> Result<Operand, Error> {
        let row = take(38)?.to_vec();
        let contour_count = row[37] as usize;
        let contour: Vec<[f64; 2]> = take(contour_count * 2)?
            .chunks(2)
            .map(|c| [c[0], c[1]])
            .collect();
        let kind = match row[0] as i32 {
            0 => Kind::Volume(row[1] as u32),
            1 => Kind::Sphere,
            2 => Kind::Cube,
            3 => Kind::Cone,
            4 => Kind::Torus,
            5 if contour.len() >= 3 => Kind::Polygon,
            _ => return Err(invalid),
        };
        let (offset, length) = (row[24] as usize, row[25] as usize);
        let key = std::str::from_utf8(keys.get(offset..offset + length).ok_or(invalid)?)
            .map_err(|_| invalid)?
            .to_string();
        let mut inverse = [0f64; 16];
        inverse.copy_from_slice(&row[2..18]);
        Ok(Operand {
            kind,
            inverse,
            scale: row[18],
            blend: row[19],
            operation: match row[20] as i32 {
                1 => Operation::Subtract,
                2 => Operation::Intersect,
                _ => Operation::Union,
            },
            // 1: a hard cut, 2: a Hard edge (src/volume.ts fieldPlan).
            hard_cut: row[21] as i32 & 1 != 0,
            hard_edge: row[21] as i32 & 2 != 0,
            threshold: row[22],
            band: row[23],
            key,
            radius: row[26],
            width: row[27],
            height: row[28],
            depth: row[29],
            bottom: row[30],
            top: row[31],
            major: row[32],
            tube: row[33],
            bevel: row[34],
            sweep: row[35],
            contour,
            scope: if crate::scope::valid(row[36]) {
                row[36] as u32
            } else {
                return Err(invalid);
            },
        })
    };
    let component = (0..header[18] as usize)
        .map(|_| operand())
        .collect::<Result<Vec<_>, _>>()?;
    let applicable = (0..header[19] as usize)
        .map(|_| operand())
        .collect::<Result<Vec<_>, _>>()?;
    let cutter = if header[20] != 0. {
        Some(operand()?)
    } else {
        None
    };
    if component.is_empty() {
        return Err(invalid);
    }
    // Assemblies (scope.rs) may follow: a count, then four numbers each.
    let assemblies = match take(1) {
        Err(_) => Vec::new(),
        Ok(count) => {
            let count = count[0];
            if !(0. ..=crate::scope::MAX_SCOPES as f64).contains(&count) || count.fract() != 0. {
                return Err(invalid);
            }
            (0..count as usize)
                .map(|_| {
                    take(4)
                        .ok()
                        .and_then(crate::scope::Assembly::read)
                        .ok_or(invalid)
                })
                .collect::<Result<Vec<_>, _>>()?
        }
    };
    // An assembly's shapes are additive rows among the operators.
    let operands: Vec<(bool, u32)> = component
        .iter()
        .map(|shape| (true, shape.scope))
        .chain(
            applicable
                .iter()
                .map(|shape| (shape.operation == Operation::Union, shape.scope)),
        )
        .collect();
    let scopes = crate::scope::build(&operands, &assemblies);
    let group_operators = scopes.as_ref().map_or(Vec::new(), |tree| {
        tree.groups
            .iter()
            .map(|group| {
                group
                    .operators
                    .iter()
                    .map(|&i| i - component.len())
                    .collect()
            })
            .collect()
    });
    let operators = (0..applicable.len()).collect();
    Ok(Plan {
        lattice,
        blend: header[12],
        // Certified caps follow the flat fold; a group tree samples exactly.
        capping: header[13] != 0. && scopes.is_none(),
        slack: header[14],
        margin: header[15],
        inside: header[16] != 0.,
        transient: header[17] as u32 & 1 != 0,
        exact_near: header[17] as u32 & 2 != 0,
        refine: (header[17] as u32 >> 2 & 7) as usize,
        component,
        applicable,
        cutter,
        scopes,
        operators,
        group_operators,
    })
}

/// A computed field, kept for meshing and reading out.
struct Dynamic {
    field: Field,
    /// Its plan, for exact values off the lattice (sharpening).
    plan: Plan,
    transient: bool,
    index: [i64; 3],
    dims: [usize; 3],
    offset: [f64; 3],
    step: [f64; 3],
    triangles: Option<Vec<f32>>,
    finished: Option<crate::post::Finished>,
}

impl Dynamic {
    /// A computed field ready to mesh: an export's samples kept off zero
    /// (`Plan::keeps_off_zero`), here once, so the chunks, wherever they
    /// are meshed, and the finer mesher read the same values.
    fn new(plan: Plan, mut field: Field) -> Self {
        if plan.keeps_off_zero() {
            let step = plan.lattice.step.into_iter().fold(f64::INFINITY, f64::min);
            let mut turned = false;
            for value in &mut field.values {
                let kept = crate::sdf::kept_off_zero(*value, step);
                turned |= (kept < 0.) != (*value < 0.);
                *value = kept;
            }
            // A sample turned outside can change which cells cross the
            // surface: the chunks find the stencil afresh.
            if turned {
                field.stencil = None;
            }
        }
        let Lattice {
            index,
            dims,
            offset,
            step,
        } = plan.lattice;
        Dynamic {
            field,
            transient: plan.transient,
            plan,
            index,
            dims,
            offset,
            step,
            triangles: None,
            finished: None,
        }
    }
}

// --------------------------------------------------------------------------
// Chunked meshing

const CHUNK_CACHE_LIMIT: usize = 32 * 1024 * 1024;

/// Chunk meshes by chunk key, each with the signature of what it was meshed from.
#[derive(Default)]
struct ChunkCache {
    entries: Vec<(String, String, std::rc::Rc<Vec<f32>>)>,
    bytes: usize,
}

thread_local! {
    static CHUNKS: RefCell<ChunkCache> = RefCell::new(ChunkCache::default());
    static PLAN: RefCell<Option<ChunkPlan>> = const { RefCell::new(None) };
    static PENDING: RefCell<Option<(Plan, f64, Partial)>> = const { RefCell::new(None) };
    static MESHED: RefCell<Vec<f32>> = const { RefCell::new(Vec::new()) };
}

/// A chunk to mesh: its samples (with a one-sample margin), their dims, the
/// lattice they lie on and the cells it owns.
struct ChunkJob {
    key: String,
    hash: String,
    sub: Vec<f32>,
    dims: [usize; 3],
    lattice: crate::sdf::Lattice,
    own: [[usize; 2]; 3],
    /// Meshed with `sdf::mesh_lattice_cut` (`Plan::meshes_cut`).
    cut: bool,
}
enum Piece {
    Cached(std::rc::Rc<Vec<f32>>),
    Job(usize),
}
#[derive(Default)]
struct ChunkPlan {
    pieces: Vec<Piece>,
    jobs: Vec<ChunkJob>,
    results: Vec<Option<Vec<f32>>>,
}

/// What the sampled mesher reads from a grid: every sample's sign class and
/// full values wherever `stencil` marks them (a larger grid's stencil is
/// allowed; equal signatures still imply equal signs, hence equal own
/// stencils, and equal values there).
fn signature(values: &[f32], stencil: &[u8]) -> String {
    let (mut a, mut b) = (2166136261u32, 0x9747b28cu32);
    for (value, &marked) in values.iter().zip(stencil) {
        let word = if marked != 0 {
            value.to_bits()
        } else {
            0x7fc00000
                + if *value < 0. {
                    1
                } else if *value == 0. {
                    2
                } else {
                    0
                }
        };
        a = (a ^ word).wrapping_mul(16777619);
        b = (b ^ word).wrapping_mul(2246822507) ^ (b >> 15);
    }
    format!("{}:{a}:{b}", values.len())
}

/// Math.round: the nearest integer, ties toward +infinity.
fn js_round(x: f64) -> f64 {
    if !x.is_finite() {
        return x;
    }
    let up = x.ceil();
    if up - 0.5 > x {
        up - 1.
    } else {
        up
    }
}

/// Mesh the stored field in world-aligned chunks of `chunk` cells, reusing
/// chunks whose mesh-relevant samples are unchanged, then tag each triangle
/// with the owner of its nearest sample.
/// Plan a field's chunked meshing: cached chunk meshes are taken as they
/// are, and the rest become jobs any instance can mesh (`mesh_chunk`).
fn plan_chunks(dynamic: &Dynamic, chunk: i64) -> Result<ChunkPlan, Error> {
    let values = &dynamic.field.values;
    let [nx, ny, nz] = dynamic.dims;
    let computed;
    let stencil = match &dynamic.field.stencil {
        Some(stencil) => stencil,
        None => {
            computed = mesh_stencil(values, dynamic.dims);
            &computed
        }
    };
    let cells = [nx - 1, ny - 1, nz - 1];
    let ranges: Vec<Vec<[usize; 2]>> = (0..3)
        .map(|a| {
            let index = dynamic.index[a];
            let mut list = Vec::new();
            let mut c = index.div_euclid(chunk);
            while c * chunk < index + cells[a] as i64 {
                list.push([
                    (c * chunk - index).max(0) as usize,
                    ((c + 1) * chunk - index).min(cells[a] as i64) as usize,
                ]);
                c += 1;
            }
            list
        })
        .collect();
    let cut = dynamic.plan.meshes_cut();
    // A chunk meshed for a cut is not the same chunk meshed without one.
    let lattice = format!(
        "{:?}:{:?}{}",
        dynamic.step[0],
        dynamic.offset,
        if cut { ":cut" } else { "" }
    );
    let mut plan = ChunkPlan::default();
    CHUNKS.with(|cache| -> Result<(), Error> {
        let cache = cache.borrow();
        for &[z0, z1] in &ranges[2] {
            for &[y0, y1] in &ranges[1] {
                for &[x0, x1] in &ranges[0] {
                    // Corner samples decide whether any cell here crosses the surface.
                    let (mut negative, mut positive) = (false, false);
                    'scan: for z in z0..=z1 {
                        for y in y0..=y1 {
                            let row = (z * ny + y) * nx;
                            for x in x0..=x1 {
                                if values[row + x] < 0. {
                                    negative = true;
                                } else {
                                    positive = true;
                                }
                            }
                            if negative && positive {
                                break 'scan;
                            }
                        }
                    }
                    if !negative || !positive {
                        continue;
                    }
                    let lo = [
                        x0.saturating_sub(1),
                        y0.saturating_sub(1),
                        z0.saturating_sub(1),
                    ];
                    let hi = [
                        (x1 + 1).min(nx - 1),
                        (y1 + 1).min(ny - 1),
                        (z1 + 1).min(nz - 1),
                    ];
                    let dims = [0, 1, 2].map(|a| hi[a] - lo[a] + 1);
                    let mut sub = Vec::with_capacity(dims[0] * dims[1] * dims[2]);
                    let mut sub_stencil = Vec::with_capacity(sub.capacity());
                    for z in 0..dims[2] {
                        for y in 0..dims[1] {
                            let from = ((lo[2] + z) * ny + lo[1] + y) * nx + lo[0];
                            sub.extend_from_slice(&values[from..from + dims[0]]);
                            sub_stencil.extend_from_slice(&stencil[from..from + dims[0]]);
                        }
                    }
                    let origin = [0, 1, 2].map(|a| dynamic.index[a] + lo[a] as i64);
                    let start = [
                        dynamic.index[0] + x0 as i64,
                        dynamic.index[1] + y0 as i64,
                        dynamic.index[2] + z0 as i64,
                    ];
                    let key = format!("{lattice}:{origin:?}:{dims:?}:{start:?}");
                    let hash = signature(&sub, &sub_stencil);
                    let found = cache.entries.iter().find(|(k, _, _)| *k == key);
                    if let Some((_, signature, triangles)) = found {
                        if *signature == hash {
                            plan.pieces.push(Piece::Cached(triangles.clone()));
                            continue;
                        }
                    }
                    // Only this chunk's own cells are meshed; the margin serves their neighbourhood.
                    let own = [
                        [x0 - lo[0], x1 - lo[0]],
                        [y0 - lo[1], y1 - lo[1]],
                        [z0 - lo[2], z1 - lo[2]],
                    ];
                    let lattice = crate::sdf::Lattice {
                        origin,
                        offset: dynamic.offset,
                        step: dynamic.step[0],
                    };
                    plan.pieces.push(Piece::Job(plan.jobs.len()));
                    plan.jobs.push(ChunkJob {
                        key,
                        hash,
                        sub,
                        dims,
                        lattice,
                        own,
                        cut,
                    });
                }
            }
        }
        Ok(())
    })?;
    plan.results = vec![None; plan.jobs.len()];
    Ok(plan)
}

/// Mesh one planned chunk.
fn mesh_chunk(
    values: &[f32],
    dims: [usize; 3],
    lattice: crate::sdf::Lattice,
    own: [[usize; 2]; 3],
    cut: bool,
) -> Result<Vec<f32>, Error> {
    let mesh = if cut {
        crate::sdf::mesh_lattice_cut
    } else {
        crate::sdf::mesh_lattice
    };
    mesh(values, dims, lattice, own).ok_or(error(
        2,
        "The volume exceeds the meshing limit. Choose lower output detail.",
    ))
}

/// Join a plan's chunk meshes in chunk order, remember the new ones, and tag
/// owners. The result equals meshing every chunk here.
fn assemble_chunks(dynamic: &Dynamic, plan: ChunkPlan) -> Result<Vec<f32>, Error> {
    let [nx, ny, _] = dynamic.dims;
    let ChunkPlan {
        pieces,
        jobs,
        results,
    } = plan;
    let mut results: Vec<Vec<f32>> = results
        .into_iter()
        .map(|result| result.ok_or(error(1, "A volume chunk was not meshed.")))
        .collect::<Result<_, _>>()?;
    let mut parts: Vec<f32> = Vec::new();
    for piece in &pieces {
        match piece {
            Piece::Cached(triangles) => parts.extend_from_slice(triangles),
            Piece::Job(i) => parts.extend_from_slice(&results[*i]),
        }
    }
    CHUNKS.with(|cache| {
        if dynamic.transient {
            return;
        }
        let mut cache = cache.borrow_mut();
        for (job, triangles) in jobs.into_iter().zip(results.iter_mut()) {
            let triangles = std::mem::take(triangles);
            if let Some(position) = cache.entries.iter().position(|(k, _, _)| *k == job.key) {
                let (_, _, old) = cache.entries.remove(position);
                cache.bytes -= old.len() * 4;
            }
            cache.bytes += triangles.len() * 4;
            cache
                .entries
                .push((job.key, job.hash, std::rc::Rc::new(triangles)));
            while cache.bytes > CHUNK_CACHE_LIMIT {
                let (_, _, old) = cache.entries.remove(0);
                cache.bytes -= old.len() * 4;
            }
        }
    });
    // Preserve positive-object ownership; cut walls belong to their target.
    let minimum =
        [0, 1, 2].map(|a| (dynamic.index[a] as f64 + dynamic.offset[a]) * dynamic.step[a]);
    let owners = &dynamic.field.owners;
    for triangle in parts.as_chunks_mut::<21>().0 {
        let at = |a: usize| {
            let centroid =
                (triangle[a] as f64 + triangle[a + 7] as f64 + triangle[a + 14] as f64) / 3.;
            let limit = dynamic.dims[a] as f64 - 1.;
            jsmath::max(
                0.,
                jsmath::min(limit, js_round((centroid - minimum[a]) / dynamic.step[a])),
            ) as usize
        };
        let owner = owners[at(0) + nx * (at(1) + ny * at(2))] as f32;
        triangle[6] = owner;
        triangle[13] = owner;
        triangle[20] = owner;
    }
    // A refined export reads each volume's triangles for exact distances
    // and signs: index them first.
    let refine = dynamic.plan.exact_near && dynamic.plan.refine >= 2;
    if refine {
        VOLUMES.with(|volumes| -> Result<(), Error> {
            let mut volumes = volumes.borrow_mut();
            for shape in dynamic
                .plan
                .component
                .iter()
                .chain(&dynamic.plan.applicable)
                .chain(&dynamic.plan.cutter)
            {
                let Kind::Volume(id) = shape.kind else {
                    continue;
                };
                let Some(volume) = volumes.get_mut(&id) else {
                    continue;
                };
                if volume.triangles.is_empty() {
                    continue;
                }
                if volume.bvh.is_none() {
                    volume.bvh = Some(Bvh::from_mesh(&volume.triangles, volume.external)?);
                }
                if volume.external && volume.scan.is_none() {
                    volume.scan = Some(crate::volume::winding_tree(&volume.triangles)?);
                }
            }
            Ok(())
        })?;
    }
    REFINED.with(|stored| stored.set(crate::adaptive::Report::default()));
    // Crisp creases and corners for settled and export jobs (see sharp.rs).
    if dynamic.plan.exact_near {
        VOLUMES.with(|volumes| {
            let volumes = volumes.borrow();
            sharpen_export(dynamic, &volumes, &mut parts, dynamic.plan.cuts_volume());
            if refine {
                // Finer where the mesh strays from the true surface (adaptive.rs).
                let reach = 2. * dynamic.step[0];
                let base = crate::adaptive::Base {
                    values: &dynamic.field.values,
                    dims: dynamic.dims,
                    lattice: crate::sdf::Lattice {
                        origin: dynamic.index,
                        offset: dynamic.offset,
                        step: dynamic.step[0],
                    },
                    kept_off_zero: dynamic.plan.keeps_off_zero(),
                };
                let measure = |p: [f64; 3]| dynamic.plan.evaluate_at(&volumes, p, Some(reach)).0;
                let exact = |p: [f64; 3]| {
                    EXACT_SIGNS.with(|on| on.set(true));
                    let value = dynamic.plan.evaluate_at(&volumes, p, Some(reach)).0;
                    EXACT_SIGNS.with(|on| on.set(false));
                    value
                };
                let owner = |p: [f64; 3]| {
                    let at = |a: usize| {
                        let limit = dynamic.dims[a] as f64 - 1.;
                        jsmath::max(
                            0.,
                            jsmath::min(limit, js_round((p[a] - minimum[a]) / dynamic.step[a])),
                        ) as usize
                    };
                    owners[at(0) + nx * (at(1) + ny * at(2))] as f32
                };
                let report = crate::adaptive::refine(
                    &mut parts,
                    &base,
                    dynamic.plan.refine,
                    &measure,
                    &exact,
                    &owner,
                );
                REFINED.with(|stored| stored.set(report));
            }
            transfer_source_normals(&mut parts, &dynamic.plan, &volumes, dynamic.step);
        });
    }
    if refine {
        // The winding trees answer this export alone: a heap never shrinks,
        // so they are not kept for the next job (they are rebuilt if wanted).
        VOLUMES.with(|volumes| {
            for volume in volumes.borrow_mut().values_mut() {
                volume.scan = None;
            }
        });
    }
    Ok(parts)
}

/// Crisp creases and corners on an export's triangles (see sharp.rs), with
/// the care a hard cut through a stored volume takes (`cut`, see
/// `Plan::cuts_volume`; tests compare without it).
fn sharpen_export(
    dynamic: &Dynamic,
    volumes: &HashMap<u32, Volume>,
    parts: &mut Vec<f32>,
    cut: bool,
) {
    let minimum =
        [0, 1, 2].map(|a| (dynamic.index[a] as f64 + dynamic.offset[a]) * dynamic.step[a]);
    let hard = |p: [f64; 3]| dynamic.plan.hard_decides(volumes, p);
    crate::sharp::sharpen(
        parts,
        &crate::sharp::Cells {
            min: minimum,
            step: dynamic.step,
        },
        &|p| dynamic.plan.evaluate_at(volumes, p, None),
        crate::sharp::Options {
            cut: cut.then_some(&hard),
            // Only an exact operand can show a crease the lattice missed.
            probe: dynamic
                .plan
                .component
                .iter()
                .chain(&dynamic.plan.applicable)
                .chain(&dynamic.plan.cutter)
                .any(|shape| !shape.is_volume()),
            // A stored volume's values are estimates.
            pins: true,
            // Decided on one worker, in cell order.
            slabs: false,
            // The care that makes an export print ready, for an export
            // alone: a settled preview is sharpened as it was before it.
            export: dynamic.plan.keeps_off_zero(),
            // (A form with a stored volume that holds a Slice's pieces is
            // not given that care yet: sharp.rs `Options::apart`.)
            apart: false,
        },
        &crate::sharp::Known::default(),
    );
}

/// A converted mesh's surface shades as its source did: each corner on a
/// volume's source surface takes the source's smooth normal at the nearest
/// point (its auto-smoothed vertex normals). Without this a low-poly source
/// shows its flat facets. The normal must agree with the corner's face and
/// with the normal the mesher gave it, so a corner on a cut or a primitive,
/// and either side of a hard edge, keeps its own and creases stay crisp.
/// Both tests, and the distance to the source, fade the source normal in
/// rather than switch it, so where the volume rounds a fold of the source
/// the shading has no seam.
const FACE_GATE: f32 = 0.35;

/// Source normals found for corner positions (see `transfer_source_normals`).
#[derive(Default)]
struct TransferCache {
    context: u64,
    positions: crate::fasthash::FastMap<[u32; 3], [u32; 2]>,
    pool: Vec<[f32; 4]>,
}
/// Candidates kept between jobs, at most (16 bytes each).
const TRANSFER_CACHE_LIMIT: usize = 1 << 21;
thread_local! {
    static TRANSFER: RefCell<TransferCache> = RefCell::new(TransferCache::default());
}

fn transfer_source_normals(
    parts: &mut [f32],
    plan: &Plan,
    volumes: &HashMap<u32, Volume>,
    step: [f64; 3],
) {
    let sources: Vec<(&Operand, &Bvh)> = plan
        .component
        .iter()
        .chain(&plan.applicable)
        .chain(&plan.cutter)
        .filter_map(|shape| match shape.kind {
            // (Not a kept grid's: its surface, and how it shades, are its grid's.)
            Kind::Volume(id) => volumes
                .get(&id)
                .filter(|v| !v.kept)
                .and_then(|v| v.bvh.as_ref())
                .map(|bvh| (shape, bvh)),
            _ => None,
        })
        .collect();
    if sources.is_empty() {
        return;
    }
    let min_step = step.iter().copied().fold(f64::INFINITY, f64::min);
    // Full weight within half a step of the source, none beyond one step.
    let (full, reach) = (0.5 * min_step as f32, min_step as f32);
    // Full weight within 45 degrees of the corner's own normal, none beyond
    // 60; never on a face turned more than about 70 degrees from it.
    let agreement =
        |dot: f32| ((dot - 0.5) / (std::f32::consts::FRAC_1_SQRT_2 - 0.5)).clamp(0., 1.);
    // Each distinct corner position's candidates, as a range of `pool`:
    // world normal and distance. Kept between jobs while the volumes, their
    // placement and the step stay the same: a settled update after moving
    // another object meets the same vertices again outside the changed part.
    let mut context = crate::fasthash::Fx::default();
    for (shape, _) in &sources {
        if let Kind::Volume(id) = shape.kind {
            id.hash(&mut context);
        }
        shape.inverse.map(f64::to_bits).hash(&mut context);
        shape.scale.to_bits().hash(&mut context);
    }
    step.map(f64::to_bits).hash(&mut context);
    let context = context.finish();
    let mut kept = TRANSFER.with(|kept| std::mem::take(&mut *kept.borrow_mut()));
    if kept.context != context || kept.pool.len() > TRANSFER_CACHE_LIMIT {
        kept = TransferCache {
            context,
            ..Default::default()
        };
    }
    let TransferCache {
        positions: ref mut cache,
        ref mut pool,
        ..
    } = kept;
    let mut found = Vec::new();
    let mut hints = vec![0usize; sources.len()];
    for triangle in parts.as_chunks_mut::<21>().0 {
        let corner = |c: usize| [0, 1, 2].map(|k| triangle[c * 7 + k] as f64);
        let (a, b, c) = (corner(0), corner(1), corner(2));
        let (u, v) = (
            [0, 1, 2].map(|k| b[k] - a[k]),
            [0, 1, 2].map(|k| c[k] - a[k]),
        );
        let face = [
            u[1] * v[2] - u[2] * v[1],
            u[2] * v[0] - u[0] * v[2],
            u[0] * v[1] - u[1] * v[0],
        ];
        let length = (face[0] * face[0] + face[1] * face[1] + face[2] * face[2]).sqrt();
        if !(length > 0.) {
            continue;
        }
        let face = face.map(|x| (x / length) as f32);
        for corner in 0..3 {
            let base = corner * 7;
            let key = [
                triangle[base].to_bits(),
                triangle[base + 1].to_bits(),
                triangle[base + 2].to_bits(),
            ];
            let [begin, end] = *cache.entry(key).or_insert_with(|| {
                let p = [0, 1, 2].map(|k| triangle[base + k] as f64);
                let begin = pool.len();
                for ((shape, bvh), hint) in sources.iter().zip(hints.iter_mut()) {
                    let e = &shape.inverse;
                    let w = 1. / (e[3] * p[0] + e[7] * p[1] + e[11] * p[2] + e[15]);
                    let local = [0, 1, 2]
                        .map(|i| (e[i] * p[0] + e[i + 4] * p[1] + e[i + 8] * p[2] + e[i + 12]) * w);
                    let scale = shape.scale.max(1e-12);
                    let local_begin = pool.len();
                    bvh.smooth_normals_near(
                        local,
                        reach as f64 / scale,
                        0.015 * min_step / scale,
                        hint,
                        &mut found,
                        pool,
                    );
                    // Local to world: the inverse's transpose.
                    let mut keep = local_begin;
                    for i in local_begin..pool.len() {
                        let n = pool[i];
                        let world = [0, 1, 2].map(|j| {
                            e[j * 4] * n[0] as f64
                                + e[j * 4 + 1] * n[1] as f64
                                + e[j * 4 + 2] * n[2] as f64
                        });
                        let length =
                            (world[0] * world[0] + world[1] * world[1] + world[2] * world[2])
                                .sqrt();
                        if length > 0. && length.is_finite() {
                            let world = world.map(|x| (x / length) as f32);
                            pool[keep] =
                                [world[0], world[1], world[2], (n[3] as f64 * scale) as f32];
                            keep += 1;
                        }
                    }
                    pool.truncate(keep);
                }
                [begin as u32, pool.len() as u32]
            });
            let own = [triangle[base + 3], triangle[base + 4], triangle[base + 5]];
            let dot = |m: &[f32; 4], n: [f32; 3]| m[0] * n[0] + m[1] * n[1] + m[2] * n[2];
            // The weight depends only on what the vertex's corners share (its
            // position and the mesher's normal there), so they all blend
            // alike and no shading seam opens at the vertex. The face only
            // gates: a corner on a cut beside the surface keeps its own.
            let weight = |m: &[f32; 4]| {
                let near = ((reach - m[3]) / (reach - full)).clamp(0., 1.);
                if dot(m, face) > FACE_GATE {
                    near * agreement(dot(m, own))
                } else {
                    0.
                }
            };
            let Some((n, w)) = pool[begin as usize..end as usize]
                .iter()
                .map(|m| (m, weight(m)))
                .filter(|&(_, w)| w > 0.)
                .max_by(|a, b| dot(a.0, face).total_cmp(&dot(b.0, face)))
            else {
                continue;
            };
            let blend = [0, 1, 2].map(|k| own[k] * (1. - w) + n[k] * w);
            let length = (blend[0] * blend[0] + blend[1] * blend[1] + blend[2] * blend[2]).sqrt();
            if length > 1e-6 {
                triangle[base + 3..base + 6].copy_from_slice(&blend.map(|x| x / length));
            }
        }
    }
    TRANSFER.with(|stored| *stored.borrow_mut() = kept);
}

fn mesh_field(dynamic: &Dynamic, chunk: i64) -> Result<Vec<f32>, Error> {
    let mut plan = plan_chunks(dynamic, chunk)?;
    for (job, result) in plan.jobs.iter().zip(plan.results.iter_mut()) {
        *result = Some(mesh_chunk(
            &job.sub,
            job.dims,
            job.lattice,
            job.own,
            job.cut,
        )?);
    }
    assemble_chunks(dynamic, plan)
}

/// Copy a volume in: its grid and closed triangles; `external` nonzero for a
/// source mesh, whose internal triangles distances leave out. Returns its id,
/// or 0 (message from `nv_error`).
///
/// # Safety
/// `grid` must hold `grid_bytes` bytes and `triangles` `triangle_count * 9` floats.
#[no_mangle]
pub unsafe extern "C" fn nv_volume_add(
    grid: *const u8,
    grid_bytes: usize,
    triangles: *const f32,
    triangle_count: usize,
    external: i32,
) -> u32 {
    if grid.is_null() || (triangles.is_null() && triangle_count > 0) {
        return 0;
    }
    let mesh = if triangle_count == 0 {
        &[][..]
    } else {
        std::slice::from_raw_parts(triangles, triangle_count * 9)
    };
    match add_volume(
        std::slice::from_raw_parts(grid, grid_bytes),
        mesh,
        external != 0,
    ) {
        Ok(id) => id,
        Err(failure) => {
            crate::volume::report_error(failure);
            0
        }
    }
}

/// `nv_volume_add` under a given id, so a helper instance holds the same
/// volumes as the instance whose plans it combines. Returns 0 or -1.
///
/// # Safety
/// As `nv_volume_add`.
#[no_mangle]
pub unsafe extern "C" fn nv_volume_add_as(
    id: u32,
    grid: *const u8,
    grid_bytes: usize,
    triangles: *const f32,
    triangle_count: usize,
    external: i32,
) -> i32 {
    if id == 0 || grid.is_null() || (triangles.is_null() && triangle_count > 0) {
        return crate::volume::report_error(error(1, "Invalid volume."));
    }
    let mesh = if triangle_count == 0 {
        &[][..]
    } else {
        std::slice::from_raw_parts(triangles, triangle_count * 9)
    };
    let volume = match read_volume(
        std::slice::from_raw_parts(grid, grid_bytes),
        mesh,
        external != 0,
    ) {
        Ok(volume) => volume,
        Err(failure) => return crate::volume::report_error(failure),
    };
    VOLUMES.with(|volumes| volumes.borrow_mut().insert(id, volume));
    0
}

#[no_mangle]
pub extern "C" fn nv_volume_drop(id: u32) {
    drop_volume(id);
}

#[no_mangle]
pub extern "C" fn nv_field_clear_caches() {
    clear_caches();
}

/// Bytes a registered volume holds (grid, triangles and BVH once built), or 0.
#[no_mangle]
pub extern "C" fn nv_volume_bytes(id: u32) -> f64 {
    VOLUMES.with(|volumes| {
        volumes.borrow().get(&id).map_or(0., |v| {
            (v.grid_bytes + v.triangles.capacity() * 4 + v.bvh.as_ref().map_or(0, |b| b.bytes()))
                as f64
        })
    })
}

/// Bytes held between jobs, for memory diagnostics: registered volumes
/// (grids, triangles and BVHs), operand regions, meshed chunks, internal-
/// triangle masks and the last distance BVH.
///
/// # Safety
/// `out` must have room for five doubles.
#[no_mangle]
pub unsafe extern "C" fn nv_cache_bytes(out: *mut f64) {
    let volumes: usize = VOLUMES.with(|volumes| {
        volumes
            .borrow()
            .values()
            .map(|v| {
                v.grid_bytes + v.triangles.capacity() * 4 + v.bvh.as_ref().map_or(0, |b| b.bytes())
            })
            .sum()
    });
    let operands: usize = CACHE.with(|cache| {
        cache
            .borrow()
            .regions
            .iter()
            .map(|(_, r)| r.stored.len() * 12)
            .sum()
    });
    let chunks = CHUNKS.with(|cache| cache.borrow().bytes);
    let [shells, bvh] = crate::volume::cache_bytes();
    let values = [volumes, operands, chunks, shells, bvh].map(|b| b as f64);
    std::slice::from_raw_parts_mut(out, 5).copy_from_slice(&values);
}

/// Compute a component's field. Results stay in the module until
/// `nv_field_read` copies them out. Writes five metrics: capped,
/// recomputed, fallbacks, skipped samples and whether a stencil exists.
///
/// # Safety
/// `plan` must hold `plan_length` doubles, `keys` `keys_length` bytes and `metrics` five doubles.
#[no_mangle]
pub unsafe extern "C" fn nv_field(
    plan: *const f64,
    plan_length: usize,
    keys: *const u8,
    keys_length: usize,
    available: f64,
    metrics: *mut f64,
) -> i32 {
    crate::volume::clear_error();
    DYNAMIC.with(|dynamic| *dynamic.borrow_mut() = None);
    if plan.is_null() || metrics.is_null() {
        return crate::volume::report_error(error(1, "Invalid volume field plan."));
    }
    let keys = if keys.is_null() {
        &[][..]
    } else {
        std::slice::from_raw_parts(keys, keys_length)
    };
    let result = decode(std::slice::from_raw_parts(plan, plan_length), keys)
        .and_then(|plan| compute(&plan, available).map(|field| (plan, field)));
    match result {
        Ok((plan, field)) => {
            store_field(plan, field, metrics);
            0
        }
        Err(failure) => crate::volume::report_error(failure),
    }
}

/// Keep a computed field for meshing and write its five metrics.
unsafe fn store_field(plan: Plan, field: Field, metrics: *mut f64) {
    let out = std::slice::from_raw_parts_mut(metrics, 5);
    out.copy_from_slice(&[
        field.capped as f64,
        field.recomputed as f64,
        field.fallbacks as f64,
        field.skipped as f64,
        field.stencil.is_some() as u8 as f64,
    ]);
    DYNAMIC.with(|dynamic| *dynamic.borrow_mut() = Some(Dynamic::new(plan, field)));
}

unsafe fn plan_from(
    plan: *const f64,
    plan_length: usize,
    keys: *const u8,
    keys_length: usize,
) -> Result<Plan, Error> {
    if plan.is_null() {
        return Err(error(1, "Invalid volume field plan."));
    }
    let keys = if keys.is_null() {
        &[][..]
    } else {
        std::slice::from_raw_parts(keys, keys_length)
    };
    decode(std::slice::from_raw_parts(plan, plan_length), keys)
}

/// The field a plan describes at `count` world points (xyz each), into
/// `output`, combined as `nv_field` combines it; its lattice is unused.
/// Stored volumes give exact distances to their triangles, with their
/// grids' signs, within `reach` world units of their surfaces, and where
/// their grids saturate as deep as the plan's blends and shells need (see
/// `Plan::volume_at`). Tools ask it where shapes include converted meshes.
/// Returns 0 or -1 (message from `nv_error`).
///
/// # Safety
/// As `nv_field`; `points` must hold `count * 3` floats and `output` `count`.
#[no_mangle]
#[allow(clippy::too_many_arguments)]
pub unsafe extern "C" fn nv_field_points(
    plan: *const f64,
    plan_length: usize,
    keys: *const u8,
    keys_length: usize,
    points: *const f32,
    count: usize,
    reach: f64,
    output: *mut f32,
) -> i32 {
    crate::volume::clear_error();
    if count > 0 && (points.is_null() || output.is_null()) {
        return crate::volume::report_error(error(1, "Invalid field points."));
    }
    let result = plan_from(plan, plan_length, keys, keys_length).and_then(|plan| {
        let (points, output) = if count == 0 {
            (&[][..], &mut [][..])
        } else {
            (
                std::slice::from_raw_parts(points, count * 3),
                std::slice::from_raw_parts_mut(output, count),
            )
        };
        field_points(&plan, points, reach, output)
    });
    match result {
        Ok(()) => 0,
        Err(failure) => crate::volume::report_error(failure),
    }
}

/// `nv_field_points` for a decoded plan.
fn field_points(plan: &Plan, points: &[f32], reach: f64, output: &mut [f32]) -> Result<(), Error> {
    if !(reach >= 0.) || !reach.is_finite() {
        return Err(error(
            1,
            "Choose a finite reach of zero or more for field points.",
        ));
    }
    VOLUMES.with(|volumes| {
        let mut volumes = volumes.borrow_mut();
        // Exact distances need each volume's triangles indexed, once.
        for shape in plan
            .component
            .iter()
            .chain(&plan.applicable)
            .chain(&plan.cutter)
        {
            let Kind::Volume(id) = shape.kind else {
                continue;
            };
            let volume = volumes
                .get_mut(&id)
                .ok_or(error(1, "The volume is no longer loaded."))?;
            if volume.bvh.is_none()
                && !volume.triangles.is_empty()
                && (reach > 0. || shape.extends_beyond_band(plan.blend))
            {
                volume.bvh = Some(Bvh::from_mesh(&volume.triangles, volume.external)?);
            }
        }
        for (i, value) in output.iter_mut().enumerate() {
            let p = [
                points[i * 3] as f64,
                points[i * 3 + 1] as f64,
                points[i * 3 + 2] as f64,
            ];
            if !p.iter().all(|c| c.is_finite()) {
                return Err(error(1, "Sample point is not finite."));
            }
            *value = plan.evaluate_at(&volumes, p, Some(reach)).0 as f32;
        }
        Ok(())
    })
}

/// `nv_field` in steps, so its samples can be combined on several instances.
/// Returns 0 with the count of samples left to combine (read them with
/// `nv_field_fine`, combine subsets with `nv_field_part`, return them with
/// `nv_field_merge`, then call `nv_field_end`), 1 when the field is not
/// capped (use `nv_field`), or -1 (message from `nv_error`).
///
/// # Safety
/// As `nv_field`; `count` must point to a usize.
#[no_mangle]
pub unsafe extern "C" fn nv_field_begin(
    plan: *const f64,
    plan_length: usize,
    keys: *const u8,
    keys_length: usize,
    available: f64,
    count: *mut usize,
) -> i32 {
    crate::volume::clear_error();
    DYNAMIC.with(|dynamic| *dynamic.borrow_mut() = None);
    PENDING.with(|pending| *pending.borrow_mut() = None);
    let plan = match plan_from(plan, plan_length, keys, keys_length) {
        Ok(plan) => plan,
        Err(failure) => {
            crate::volume::report_error(failure);
            return -1;
        }
    };
    if !plan.skips_blocks() {
        return 1;
    }
    match with_context(&plan, available, begin_capped) {
        Ok(partial) => {
            *count = partial.fine.len();
            PENDING.with(|pending| *pending.borrow_mut() = Some((plan, available, partial)));
            0
        }
        Err(failure) => {
            crate::volume::report_error(failure);
            -1
        }
    }
}

/// # Safety
/// `output` must hold the count `nv_field_begin` wrote.
#[no_mangle]
pub unsafe extern "C" fn nv_field_fine(output: *mut u32) {
    PENDING.with(|pending| {
        if let Some((_, _, partial)) = pending.borrow().as_ref() {
            std::ptr::copy_nonoverlapping(partial.fine.as_ptr(), output, partial.fine.len());
        }
    });
}

/// Combine a capped field's samples `subset` on this instance, which must
/// hold the plan's volumes (`nv_volume_add_as`): values, owners and flags.
///
/// # Safety
/// As `nv_field`; `subset` and the outputs must hold `count` elements.
#[no_mangle]
pub unsafe extern "C" fn nv_field_part(
    plan: *const f64,
    plan_length: usize,
    keys: *const u8,
    keys_length: usize,
    available: f64,
    subset: *const u32,
    count: usize,
    values: *mut f32,
    owners: *mut u16,
    flags: *mut u8,
) -> i32 {
    crate::volume::clear_error();
    let result = plan_from(plan, plan_length, keys, keys_length).and_then(|plan| {
        let subset = std::slice::from_raw_parts(subset, count);
        with_context(&plan, available, |context| combine_part(context, subset))
    });
    match result {
        Ok((v, o, f)) => {
            std::ptr::copy_nonoverlapping(v.as_ptr(), values, count);
            std::ptr::copy_nonoverlapping(o.as_ptr(), owners, count);
            std::ptr::copy_nonoverlapping(f.as_ptr(), flags, count);
            0
        }
        Err(failure) => crate::volume::report_error(failure),
    }
}

/// Return combined samples to the field `nv_field_begin` started.
///
/// # Safety
/// Each pointer must hold `count` elements.
#[no_mangle]
pub unsafe extern "C" fn nv_field_merge(
    subset: *const u32,
    count: usize,
    values: *const f32,
    owners: *const u16,
    flags: *const u8,
) -> i32 {
    PENDING.with(|pending| {
        let mut pending = pending.borrow_mut();
        let Some((_, _, partial)) = pending.as_mut() else {
            return crate::volume::report_error(error(1, "No volume field is being combined."));
        };
        let subset = std::slice::from_raw_parts(subset, count);
        if subset.iter().any(|&i| i as usize >= partial.values.len()) {
            return crate::volume::report_error(error(1, "Invalid volume field samples."));
        }
        let part = (
            std::slice::from_raw_parts(values, count),
            std::slice::from_raw_parts(owners, count),
            std::slice::from_raw_parts(flags, count),
        );
        merge_part(partial, subset, part);
        0
    })
}

/// Finish the field `nv_field_begin` started; continue as after `nv_field`.
///
/// # Safety
/// `metrics` must hold 5 doubles.
#[no_mangle]
pub unsafe extern "C" fn nv_field_end(metrics: *mut f64) -> i32 {
    crate::volume::clear_error();
    let Some((plan, available, partial)) = PENDING.with(|pending| pending.borrow_mut().take())
    else {
        return crate::volume::report_error(error(1, "No volume field is being combined."));
    };
    match with_context(&plan, available, |context| finish_capped(context, partial)) {
        Ok(field) => {
            store_field(plan, field, metrics);
            0
        }
        Err(failure) => crate::volume::report_error(failure),
    }
}

/// Copy the last field out: values (count floats), owners (count u16) and,
/// when one exists, the stencil (count bytes). Releases it.
///
/// # Safety
/// Each non-null output must hold `count` elements of its type.
#[no_mangle]
pub unsafe extern "C" fn nv_field_read(
    values: *mut f32,
    owners: *mut u16,
    stencil: *mut u8,
    count: usize,
) -> i32 {
    let stored = DYNAMIC.with(|dynamic| dynamic.borrow_mut().take());
    let Some(dynamic) = stored else {
        return crate::volume::report_error(error(1, "No volume field is waiting to be read."));
    };
    let field = &dynamic.field;
    if field.values.len() != count {
        return crate::volume::report_error(error(1, "Volume field size mismatch."));
    }
    if !values.is_null() {
        std::slice::from_raw_parts_mut(values, count).copy_from_slice(&field.values);
    }
    if !owners.is_null() {
        std::slice::from_raw_parts_mut(owners, count).copy_from_slice(&field.owners);
    }
    if let (false, Some(source)) = (stencil.is_null(), field.stencil.as_ref()) {
        std::slice::from_raw_parts_mut(stencil, count).copy_from_slice(source);
    }
    DYNAMIC.with(|stored| *stored.borrow_mut() = Some(dynamic));
    0
}

/// Mesh the last field in chunks of `chunk` cells; writes the triangle
/// float count (21 per triangle) for `nv_field_triangles`.
///
/// # Safety
/// `count` must point to one usize.
#[no_mangle]
pub unsafe extern "C" fn nv_field_mesh(chunk: f64, count: *mut usize) -> i32 {
    crate::volume::clear_error();
    let result = DYNAMIC.with(|stored| {
        let mut stored = stored.borrow_mut();
        let dynamic = stored
            .as_mut()
            .ok_or(error(1, "No volume field is waiting to be meshed."))?;
        let triangles = mesh_field(dynamic, (chunk.max(1.) as i64).max(1))?;
        let length = triangles.len();
        dynamic.triangles = Some(triangles);
        Ok(length)
    });
    match result {
        Ok(length) => {
            if !count.is_null() {
                *count = length;
            }
            0
        }
        Err(failure) => crate::volume::report_error(failure),
    }
}

/// Finish the meshed field: `params` holds the reduction, whether to weld,
/// the owner count, then per owner 16 inverse-matrix, 9 normal-matrix
/// elements and a mirrored flag. Writes the triangle counts before and after
/// simplification; read each owner with `nv_field_output`.
///
/// # Safety
/// `params` must hold `length` doubles and `counts` two usize.
#[no_mangle]
pub unsafe extern "C" fn nv_field_finish(
    params: *const f64,
    length: usize,
    counts: *mut usize,
) -> i32 {
    crate::volume::clear_error();
    let params = std::slice::from_raw_parts(params, length);
    let result = DYNAMIC.with(|stored| {
        let mut stored = stored.borrow_mut();
        let dynamic = stored
            .as_mut()
            .ok_or(error(1, "No volume field is waiting to be finished."))?;
        let triangles = dynamic
            .triangles
            .take()
            .ok_or(error(1, "The volume field has not been meshed."))?;
        let invalid = error(1, "Invalid volume finishing parameters.");
        let n = *params.get(2).ok_or(invalid)? as usize;
        if params.len() != 3 + n * 26 {
            return Err(invalid);
        }
        let owners: Vec<([f64; 16], [f64; 9], bool)> = params[3..]
            .as_chunks::<26>()
            .0
            .iter()
            .map(|row| {
                (
                    row[..16].try_into().unwrap(),
                    row[16..25].try_into().unwrap(),
                    row[25] != 0.,
                )
            })
            .collect();
        let done = crate::post::finish(triangles, params[0], params[1] != 0., &owners);
        let result = (done.sampled, done.kept);
        dynamic.finished = Some(done);
        Ok(result)
    });
    match result {
        Ok((sampled, kept)) => {
            std::slice::from_raw_parts_mut(counts, 2).copy_from_slice(&[sampled, kept]);
            0
        }
        Err(failure) => crate::volume::report_error(failure),
    }
}

/// Sizes of one finished owner's buffers: vertex floats and index count
/// (zero when not indexed).
///
/// # Safety
/// `sizes` must hold two usize.
#[no_mangle]
pub unsafe extern "C" fn nv_field_output_size(owner: usize, sizes: *mut usize) -> i32 {
    let size = DYNAMIC.with(|stored| {
        let stored = stored.borrow();
        let (vertices, index) = stored.as_ref()?.finished.as_ref()?.outputs.get(owner)?;
        Some([vertices.len(), index.as_ref().map_or(0, |i| i.len())])
    });
    match size {
        Some(size) => {
            std::slice::from_raw_parts_mut(sizes, 2).copy_from_slice(&size);
            0
        }
        None => crate::volume::report_error(error(1, "No finished volume output for that owner.")),
    }
}

/// Copy one finished owner's vertices and indices out.
///
/// # Safety
/// The outputs must hold the sizes `nv_field_output_size` reported.
#[no_mangle]
pub unsafe extern "C" fn nv_field_output(
    owner: usize,
    vertices: *mut f32,
    indices: *mut u32,
) -> i32 {
    let copied = DYNAMIC.with(|stored| {
        let stored = stored.borrow();
        let (data, index) = stored.as_ref()?.finished.as_ref()?.outputs.get(owner)?;
        std::ptr::copy_nonoverlapping(data.as_ptr(), vertices, data.len());
        if let Some(index) = index {
            std::ptr::copy_nonoverlapping(index.as_ptr(), indices, index.len());
        }
        Some(())
    });
    match copied {
        Some(()) => 0,
        None => crate::volume::report_error(error(1, "No finished volume output for that owner.")),
    }
}

/// Release the stored field and its outputs.
#[no_mangle]
pub extern "C" fn nv_field_release() {
    DYNAMIC.with(|stored| *stored.borrow_mut() = None);
}

/// Copy the meshed triangles out and release the field.
///
/// # Safety
/// `output` must hold the float count `nv_field_mesh` reported.
#[no_mangle]
pub unsafe extern "C" fn nv_field_triangles(output: *mut f32, count: usize) -> i32 {
    let stored = DYNAMIC.with(|stored| stored.borrow_mut().take());
    match stored.and_then(|dynamic| dynamic.triangles) {
        Some(triangles) if triangles.len() == count => {
            if count > 0 {
                std::slice::from_raw_parts_mut(output, count).copy_from_slice(&triangles);
            }
            0
        }
        _ => crate::volume::report_error(error(1, "No meshed volume field is waiting to be read.")),
    }
}

/// Plan the waiting field's chunked meshing (see `plan_chunks`) and write how
/// many chunks still need meshing. Read each with `nv_field_mesh_job`, mesh
/// it anywhere with `nv_mesh_chunk`, return it with `nv_field_mesh_put`, then
/// call `nv_field_mesh_assemble`; the result equals `nv_field_mesh`.
///
/// # Safety
/// `jobs` must point to a usize.
#[no_mangle]
pub unsafe extern "C" fn nv_field_mesh_plan(chunk: f64, jobs: *mut usize) -> i32 {
    crate::volume::clear_error();
    let result = DYNAMIC.with(|stored| {
        let stored = stored.borrow();
        let dynamic = stored
            .as_ref()
            .ok_or(error(1, "No volume field is waiting to be meshed."))?;
        plan_chunks(dynamic, (chunk.max(1.) as i64).max(1))
    });
    match result {
        Ok(plan) => {
            *jobs = plan.jobs.len();
            PLAN.with(|stored| *stored.borrow_mut() = Some(plan));
            0
        }
        Err(failure) => crate::volume::report_error(failure),
    }
}

/// Write planned chunk `i`'s 17 parameters (sample dims, lattice origin,
/// offset and step, owned cell ranges x0 x1 y0 y1 z0 z1, then 1 when it is
/// meshed for a cut, `Plan::meshes_cut`) and, when `values` is not null,
/// its samples (the product of the dims).
///
/// # Safety
/// `params` must hold 17 doubles and `values` the sample count.
#[no_mangle]
pub unsafe extern "C" fn nv_field_mesh_job(i: usize, values: *mut f32, params: *mut f64) -> i32 {
    PLAN.with(|stored| {
        let stored = stored.borrow();
        let Some(job) = stored.as_ref().and_then(|plan| plan.jobs.get(i)) else {
            return crate::volume::report_error(error(1, "No such volume chunk."));
        };
        let p = std::slice::from_raw_parts_mut(params, CHUNK_PARAMS);
        for a in 0..3 {
            p[a] = job.dims[a] as f64;
            p[3 + a] = job.lattice.origin[a] as f64;
            p[6 + a] = job.lattice.offset[a];
            p[10 + 2 * a] = job.own[a][0] as f64;
            p[11 + 2 * a] = job.own[a][1] as f64;
        }
        p[9] = job.lattice.step;
        p[16] = job.cut as u8 as f64;
        if !values.is_null() {
            std::ptr::copy_nonoverlapping(job.sub.as_ptr(), values, job.sub.len());
        }
        0
    })
}

/// Mesh one chunk from its samples and the parameters `nv_field_mesh_job`
/// wrote. Works on any instance. Returns the triangle float count, taken with
/// `nv_mesh_chunk_take`, or -1 (message from `nv_error`).
///
/// # Safety
/// `values` must hold `count` floats and `params` 17 doubles.
#[no_mangle]
pub unsafe extern "C" fn nv_mesh_chunk(
    values: *const f32,
    count: usize,
    params: *const f64,
) -> isize {
    crate::volume::clear_error();
    let p = std::slice::from_raw_parts(params, CHUNK_PARAMS);
    let whole = |value: f64| value >= 0. && value.fract() == 0. && value < 1e9;
    if !p[..3].iter().chain(&p[10..]).copied().all(whole)
        || !p[3..6].iter().all(|v| v.fract() == 0. && v.abs() < 9e15)
        || p[16] > 1.
    {
        crate::volume::report_error(error(1, "Invalid volume chunk parameters."));
        return -1;
    }
    let dims = [p[0] as usize, p[1] as usize, p[2] as usize];
    let lattice = crate::sdf::Lattice {
        origin: [p[3] as i64, p[4] as i64, p[5] as i64],
        offset: [p[6], p[7], p[8]],
        step: p[9],
    };
    let own = [0, 1, 2].map(|a| [p[10 + 2 * a] as usize, p[11 + 2 * a] as usize]);
    match mesh_chunk(
        std::slice::from_raw_parts(values, count),
        dims,
        lattice,
        own,
        p[16] == 1.,
    ) {
        Ok(triangles) => {
            let length = triangles.len() as isize;
            MESHED.with(|stored| *stored.borrow_mut() = triangles);
            length
        }
        Err(failure) => {
            crate::volume::report_error(failure);
            -1
        }
    }
}

/// Take the last chunk's triangles; a null `output` releases them uncopied.
///
/// # Safety
/// `output` must hold the count `nv_mesh_chunk` returned, or be null.
#[no_mangle]
pub unsafe extern "C" fn nv_mesh_chunk_take(output: *mut f32) {
    let triangles = MESHED.with(|stored| std::mem::take(&mut *stored.borrow_mut()));
    if !output.is_null() {
        std::ptr::copy_nonoverlapping(triangles.as_ptr(), output, triangles.len());
    }
}

/// Return planned chunk `i`'s mesh.
///
/// # Safety
/// `triangles` must hold `count` floats.
#[no_mangle]
pub unsafe extern "C" fn nv_field_mesh_put(i: usize, triangles: *const f32, count: usize) -> i32 {
    PLAN.with(|stored| {
        let mut stored = stored.borrow_mut();
        match stored.as_mut().and_then(|plan| plan.results.get_mut(i)) {
            Some(slot) if count.is_multiple_of(21) => {
                *slot = Some(std::slice::from_raw_parts(triangles, count).to_vec());
                0
            }
            _ => crate::volume::report_error(error(1, "No such volume chunk.")),
        }
    })
}

/// Join the planned chunks (see `assemble_chunks`); continue with
/// `nv_field_finish` as after `nv_field_mesh`.
///
/// # Safety
/// `count` must be null or point to a usize.
#[no_mangle]
pub unsafe extern "C" fn nv_field_mesh_assemble(count: *mut usize) -> i32 {
    crate::volume::clear_error();
    let result = DYNAMIC.with(|stored| {
        let mut stored = stored.borrow_mut();
        let dynamic = stored
            .as_mut()
            .ok_or(error(1, "No volume field is waiting to be meshed."))?;
        let plan = PLAN
            .with(|plan| plan.borrow_mut().take())
            .ok_or(error(1, "No volume chunks are planned."))?;
        let triangles = assemble_chunks(dynamic, plan)?;
        let length = triangles.len();
        dynamic.triangles = Some(triangles);
        Ok(length)
    });
    match result {
        Ok(length) => {
            if !count.is_null() {
                *count = length;
            }
            0
        }
        Err(failure) => crate::volume::report_error(failure),
    }
}

/// What the last meshing's refinement did (see adaptive.rs): cells marked,
/// cells refined, triangles before and after, and true field evaluations.
/// All zero when it was not asked for.
///
/// # Safety
/// `output` must hold seven doubles: those, then open edges before and
/// after (a refinement that would open any is undone).
#[no_mangle]
pub unsafe extern "C" fn nv_field_refined(output: *mut f64) {
    let report = REFINED.with(Cell::get);
    let output = std::slice::from_raw_parts_mut(output, 7);
    output.copy_from_slice(&[
        report.marked as f64,
        report.refined as f64,
        report.before as f64,
        report.after as f64,
        report.evaluations as f64,
        report.open_before as f64,
        report.open_after as f64,
    ]);
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A sphere's plan row (see fieldPlan in src/volume.ts).
    fn sphere(radius: f64, x: f64, operation: f64, scope: f64) -> Vec<f64> {
        let mut row = vec![0.; 38];
        row[0] = 1.;
        row[2..18].copy_from_slice(&[
            1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1., 0., -x, 0., 0., 1.,
        ]);
        row[18] = 1.;
        row[20] = operation;
        row[26] = radius;
        row[36] = scope;
        row
    }

    /// Samples at x = -0.5..0.5 in quarters (the origin is sample 2).
    fn plan(component: &[Vec<f64>], applicable: &[Vec<f64>], capping: bool) -> Plan {
        let mut data = vec![
            -2.,
            0.,
            0.,
            5.,
            2.,
            2.,
            0.,
            0.,
            0.,
            0.25,
            0.25,
            0.25,
            0.,
            capping as u8 as f64,
            0.,
            0.,
            0.,
            0.,
            component.len() as f64,
            applicable.len() as f64,
            0.,
        ];
        for row in component.iter().chain(applicable) {
            data.extend(row);
        }
        decode(&data, &[]).unwrap()
    }

    #[test]
    fn a_group_tree_skips_blocks_and_gives_the_mesher_what_the_exact_field_gives() {
        // A unit sphere in a shell (bit 1, wall 0.2) opened by a smooth
        // subtracting sphere: a tree, which takes no caps. Combined a block at
        // a time (its margin the tree's Lipschitz bound over a block, √2 for
        // the rounded cut), every sample the mesher reads, and every sign,
        // are those of the field combined sample by sample.
        let target = sphere(1., 0., 0., 1.);
        let mut opening = sphere(0.5, 1., 1., 1.);
        opening[19] = 0.3;
        let lattice = |margin: f64| {
            let mut data = vec![
                -24., -24., -24., 49., 49., 49., 0., 0., 0., 0.05, 0.05, 0.05, 0.3, 0., 0., margin,
                0., 0., 1., 1., 0.,
            ];
            data.extend(&target);
            data.extend(&opening);
            data.extend([1., 1., 0., 4., 0.2]);
            decode(&data, &[]).unwrap()
        };
        let margin = 0.1f64 * 3f64.sqrt() * (1. + 1e-4) * std::f64::consts::SQRT_2 * (1. + 1e-6);
        let (exact, skipping) = (lattice(0.), lattice(margin));
        assert!(!exact.skips_blocks() && skipping.skips_blocks());
        let all = compute(&exact, 1e9).unwrap();
        let blocks = compute(&skipping, 1e9).unwrap();
        assert!(
            blocks.skipped > all.values.len() / 3,
            "{} of {} skipped",
            blocks.skipped,
            all.values.len()
        );
        let stencil = mesh_stencil(&all.values, exact.lattice.dims);
        let pairs = all.values.iter().zip(&blocks.values).zip(&stencil);
        for (i, ((&exact, &skipped), &read)) in pairs.enumerate() {
            assert_eq!(exact < 0., skipped < 0., "sign at {i}");
            if read == 1 {
                assert_eq!(exact.to_bits(), skipped.to_bits(), "value at {i}");
                assert_eq!(all.owners[i], blocks.owners[i], "owner at {i}");
            }
        }
        assert_eq!(blocks.fallbacks, 0);
    }

    /// A closed box from -h to h on every axis, its faces facing out.
    fn box_triangles(h: f32) -> Vec<f32> {
        let v = |i: usize| {
            [
                if matches!(i % 4, 1 | 2) { h } else { -h },
                if i % 4 >= 2 { h } else { -h },
                if i >= 4 { h } else { -h },
            ]
        };
        let faces = [
            [0, 2, 1],
            [0, 3, 2],
            [4, 5, 6],
            [4, 6, 7],
            [0, 1, 5],
            [0, 5, 4],
            [3, 7, 6],
            [3, 6, 2],
            [0, 4, 7],
            [0, 7, 3],
            [1, 2, 6],
            [1, 6, 5],
        ];
        faces
            .iter()
            .flat_map(|face| face.iter().flat_map(|&i| v(i)))
            .collect()
    }

    /// A Cage's grid (volume/samples.rs) of `distance`, sampled 0.1 apart
    /// from -2 to 2, its values kept.
    fn kept_grid(distance: impl Fn([f64; 3]) -> f64) -> Vec<u8> {
        let (n, origin, spacing) = (41, -2., 0.1);
        let mut values = Vec::with_capacity(n * n * n);
        for k in 0..n {
            for j in 0..n {
                for i in 0..n {
                    values.push(distance([i, j, k].map(|c| origin + spacing * c as f64)) as f32);
                }
            }
        }
        crate::volume::grid_from_samples(&values, [n; 3], [origin; 3], spacing, 1., 1 << 28)
            .unwrap()
    }
    fn ball_distance(p: [f64; 3]) -> f64 {
        (p[0] * p[0] + p[1] * p[1] + p[2] * p[2]).sqrt() - 1.
    }
    /// A box from -0.6 to 0.6 on every axis, its triangles' shape.
    fn box_distance(p: [f64; 3]) -> f64 {
        let q = p.map(|c| c.abs() - 0.6);
        let outside = q.map(|c| c.max(0.));
        (outside[0] * outside[0] + outside[1] * outside[1] + outside[2] * outside[2]).sqrt()
            + q[0].max(q[1]).max(q[2]).min(0.)
    }

    /// A kept grid of a box, with the box's own triangles: near its surface
    /// the field reads the grid as it is (its edges as the grid's nodes
    /// round them), so its export is the same to the bit as with no
    /// triangles at all, refined or not, its corners' normals included. Wrong cures this fails on: the
    /// exact distances near the surface left on, left on for the refined
    /// export's reads between lattice points, and the triangles' normals
    /// given to the corners (`transfer_source_normals`).
    #[test]
    fn a_kept_grid_exports_its_own_surface_whatever_its_triangles() {
        let grid = kept_grid(box_distance);
        let meta = Grid::read(&grid).unwrap().meta();
        let threshold = (meta[7] - meta[6]) as f64;
        let exported = |triangles: &[f32], refine: u32| {
            let id = add_volume(&grid, triangles, false).unwrap();
            let (step, offset): (f64, [f64; 3]) = (0.07, [0.173, 0.319, 0.437]);
            let index = offset.map(|o| (-1. / step - o).floor());
            let mut data = index.to_vec();
            data.extend([0, 1, 2].map(|a| (1. / step - offset[a]).ceil() + 1. - index[a]));
            data.extend(offset);
            data.extend([step; 3]);
            // An export with exact distances near the surface (and refined),
            // one shape, no blend, nothing cutting it.
            let flags = 3 | (refine << 2);
            data.extend([0., 0., 3f64.sqrt() * step, 0., 0., flags as f64, 1., 0., 0.]);
            data.extend(volume_row(id, [0.; 3], threshold, 0., 0.));
            // Each corner whole: its place, its normal and its owner.
            let plan = decode(&data, &[]).unwrap();
            let field = compute(&plan, 1e10).unwrap();
            let corners = mesh_field(&Dynamic::new(plan, field), 32).unwrap();
            drop_volume(id);
            corners
        };
        let own = exported(&[], 0);
        let furthest = own
            .as_chunks::<7>()
            .0
            .iter()
            .map(|c| box_distance([c[0], c[1], c[2]].map(|v| v as f64)).abs())
            .fold(0., f64::max);
        assert!(
            !own.is_empty() && furthest < 0.05,
            "the box's own surface: {furthest}"
        );
        let triangles = box_triangles(0.6);
        for refine in [0, 2] {
            let same = exported(&triangles, refine) == exported(&[], refine);
            assert!(same, "refined {refine}: the triangles changed the export");
        }
    }

    /// Point queries of a kept grid: its values where it holds them, and
    /// beyond its band the triangles' distances, as for a converted mesh (a
    /// cure that took no distance from the triangles at all fails here).
    #[test]
    fn a_kept_grid_answers_point_queries_from_its_values_then_its_triangles() {
        let grid = kept_grid(ball_distance);
        let meta = Grid::read(&grid).unwrap().meta();
        let threshold = (meta[7] - meta[6]) as f64;
        let id = add_volume(&grid, &box_triangles(1.), false).unwrap();
        let mut data = vec![
            -2., 0., 0., 5., 2., 2., 0., 0., 0., 0.25, 0.25, 0.25, 0., 0., 0., 0., 0., 0., 1., 0.,
            0.,
        ];
        data.extend(volume_row(id, [0.; 3], threshold, 0., 0.));
        let plan = decode(&data, &[]).unwrap();
        // Just inside the ball (the box's faces are 0.3 away there), then
        // far outside the grid, where the box is nearer than the ball.
        let points = [0.7, 0.7, 0., 6., 6., 0.];
        let mut values = vec![0f32; 2];
        field_points(&plan, &points, 10., &mut values).unwrap();
        drop_volume(id);
        let ball = (0.98f64.sqrt() - 1.) as f32;
        assert!((values[0] - ball).abs() < 2e-3, "{} for {ball}", values[0]);
        let boxed = 50f32.sqrt();
        assert!(
            (values[1] - boxed).abs() < 1e-4,
            "{} for {boxed}",
            values[1]
        );
    }

    #[test]
    fn point_queries_give_converted_meshes_exact_distances_where_asked() {
        // A box from -1 to 1, stored with voxels of 0.1 and a band of 4: the
        // grid holds distances to about 0.3 and saturates beyond.
        let mesh = box_triangles(1.);
        let grid = crate::volume::grid_from_mesh(&mesh, 0.1, 4, 1 << 28, true).unwrap();
        let id = add_volume(&grid, &mesh, true).unwrap();
        let meta = Grid::read(&grid).unwrap().meta();
        let (threshold, band) = ((meta[7] - meta[6]) as f64, meta[7] as f64);
        let decoded = |blend: f64, scope: f64, assemblies: &[f64]| {
            let mut data = vec![
                -2., 0., 0., 5., 2., 2., 0., 0., 0., 0.25, 0.25, 0.25, blend, 0., 0., 0., 0., 0.,
                1., 0., 0.,
            ];
            let mut row = vec![0.; 38];
            row[1] = id as f64;
            row[2..18].copy_from_slice(&[
                1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1.,
            ]);
            row[18] = 1.;
            row[22] = threshold;
            row[23] = threshold;
            row[36] = scope;
            data.extend(row);
            data.extend(assemblies);
            decode(&data, &[]).unwrap()
        };
        let at = |plan: &Plan, points: &[f32], reach: f64| {
            let mut values = vec![0f32; points.len() / 3];
            field_points(plan, points, reach, &mut values).map(|_| values)
        };
        // The middle, far outside, just outside a face, and half deep.
        let points = [0., 0., 0., 3., 0., 0., 1.05, 0.3, 0.2, 0.5, 0.1, -0.2];
        let solid = decoded(0., 0., &[]);
        let stored = at(&solid, &points, 0.).unwrap();
        assert!((stored[0] as f64 + band).abs() < 1e-6, "{}", stored[0]);
        assert!((stored[1] as f64 - band).abs() < 1e-6, "{}", stored[1]);
        assert!((stored[2] - 0.05).abs() < 0.02, "{}", stored[2]);
        let exact = at(&solid, &points, 4.).unwrap();
        for (value, expected) in exact.iter().zip([-1., 2., 0.05, -0.5]) {
            assert!((value - expected).abs() < 1e-6, "{value} for {expected}");
        }
        // Beyond the reach, held there.
        let held = at(&solid, &points, 0.5).unwrap();
        assert!((held[0] + 0.5).abs() < 1e-6 && (held[1] - 0.5).abs() < 1e-6);
        assert!((held[2] - 0.05).abs() < 1e-6 && (held[3] + 0.5).abs() < 1e-6);
        // In a Shell (bit 1) with a wall of 0.6, deeper than the band: the
        // grid alone would put the cavity's middle inside the wall; the
        // point query extends it as far as the wall needs, without a reach.
        let shell = decoded(0.6, 1., &[1., 1., 0., 4., 0.6]);
        assert!(shell.scopes.is_some());
        let walled = at(&shell, &points, 0.).unwrap();
        assert!((walled[0] - 0.4).abs() < 1e-5, "the cavity: {}", walled[0]);
        assert!((walled[3] + 0.1).abs() < 1e-5, "the wall: {}", walled[3]);
        VOLUMES.with(|volumes| {
            assert!(shell.evaluate_at(&volumes.borrow(), [0., 0., 0.], None).0 < 0.);
        });
        assert!(at(&solid, &points, f64::NAN).is_err() && at(&solid, &points, -1.).is_err());
        drop_volume(id);
        assert!(at(&solid, &points, 0.).is_err(), "a dropped volume");
    }

    /// The Finer path's exact values (`exact` in `mesh_field`: EXACT_SIGNS
    /// set about `evaluate_at`, as here): near a converted mesh's surface
    /// its sign is its triangles' (inside or not), where the grid's
    /// straight lines cut off a crease; a kept grid's (a Cage's) stays its
    /// own, wherever its triangles lie. Seen failing on the guard turned
    /// about (`volume.kept`: a reviewer's mutant, which every other test
    /// passed), on the guard left out (every grid's sign its triangles'),
    /// and on no exact signs at all.
    #[test]
    fn the_finer_path_signs_a_converted_mesh_by_its_triangles_and_a_kept_grid_by_its_own() {
        let query = |grid: &[u8],
                     triangles: &[f32],
                     external: bool,
                     points: &[f32],
                     exact: bool,
                     reach: f64| {
            let id = add_volume(grid, triangles, external).unwrap();
            let meta = Grid::read(grid).unwrap().meta();
            let mut data = vec![
                -2., 0., 0., 5., 2., 2., 0., 0., 0., 0.25, 0.25, 0.25, 0., 0., 0., 0., 0., 0., 1.,
                0., 0.,
            ];
            data.extend(volume_row(id, [0.; 3], (meta[7] - meta[6]) as f64, 0., 0.));
            let plan = decode(&data, &[]).unwrap();
            let mut values = vec![0f32; points.len() / 3];
            EXACT_SIGNS.with(|on| on.set(exact));
            let done = field_points(&plan, points, reach, &mut values);
            EXACT_SIGNS.with(|on| on.set(false));
            drop_volume(id);
            done.unwrap();
            values
        };
        // A box from -1.025 to 1.025, its grid's nodes 0.1 apart from its
        // low corner, so that its high faces lie halfway between them;
        // points 0.01 inside both faces along one of its high edges.
        let mesh = box_triangles(1.025);
        let grid = crate::volume::grid_from_mesh(&mesh, 0.1, 4, 1 << 28, true).unwrap();
        let points: Vec<f32> = (0..9)
            .flat_map(|k| [1.015, 1.015, 0.2 * k as f32 - 0.8])
            .collect();
        let plain = query(&grid, &mesh, true, &points, false, 0.5);
        assert!(
            plain.iter().all(|v| (v - 0.01).abs() < 1e-4),
            "the grid reads the crease outside: {plain:?}"
        );
        let exact = query(&grid, &mesh, true, &points, true, 0.5);
        assert!(
            exact.iter().all(|v| (v + 0.01).abs() < 1e-4),
            "its triangles put it inside: {exact:?}"
        );
        // A kept grid of a ball (radius 1) given a box's triangles, 2.5 out:
        // just inside the box's face, far beyond the ball's band, its sign
        // is its own (outside), not the box's.
        let kept = kept_grid(ball_distance);
        let value = query(&kept, &box_triangles(2.5), false, &[2.45, 0., 0.], true, 2.)[0];
        assert!((value - 0.05).abs() < 1e-4, "{value}");
    }

    /// A UV sphere of `radius` about the origin, as triangle soup.
    fn uv_sphere(radius: f64, around: usize, rings: usize) -> Vec<f32> {
        let point = |i: usize, j: usize| -> [f32; 3] {
            let (u, v) = (
                (i % around) as f64 / around as f64 * std::f64::consts::TAU,
                j as f64 / rings as f64 * std::f64::consts::PI,
            );
            match j {
                0 => [0., radius as f32, 0.],
                _ if j == rings => [0., -radius as f32, 0.],
                _ => [
                    (radius * v.sin() * u.cos()) as f32,
                    (radius * v.cos()) as f32,
                    (radius * v.sin() * u.sin()) as f32,
                ],
            }
        };
        let mut mesh = Vec::new();
        for i in 0..around {
            for j in 0..rings {
                let (a, b, c, d) = (
                    point(i, j),
                    point(i + 1, j),
                    point(i + 1, j + 1),
                    point(i, j + 1),
                );
                if j > 0 {
                    mesh.extend([a, b, d].concat());
                }
                if j + 1 < rings {
                    mesh.extend([b, c, d].concat());
                }
            }
        }
        mesh
    }

    fn unit(v: [f64; 3]) -> [f64; 3] {
        let l = (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt();
        v.map(|c| c / l)
    }

    fn dot(a: [f64; 3], b: [f64; 3]) -> f64 {
        a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
    }

    /// A converted volume's plan row, placed at `centre`, with a blend.
    fn volume_row(id: u32, centre: [f64; 3], threshold: f64, blend: f64, scope: f64) -> Vec<f64> {
        let mut row = vec![0.; 38];
        row[1] = id as f64;
        row[2..18].copy_from_slice(&[
            1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1., 0., -centre[0], -centre[1], -centre[2], 1.,
        ]);
        row[18] = 1.;
        row[19] = blend;
        row[22] = threshold;
        row[23] = threshold;
        row[36] = scope;
        row
    }

    /// A hard Line cut's plan row: a box `size` across beyond the plane of
    /// unit normal `n` at `d` from `centre`; what lies beyond is cut away.
    fn cut_row(centre: [f64; 3], n: [f64; 3], d: f64, size: f64) -> Vec<f64> {
        let cross = |a: [f64; 3], b: [f64; 3]| {
            [
                a[1] * b[2] - a[2] * b[1],
                a[2] * b[0] - a[0] * b[2],
                a[0] * b[1] - a[1] * b[0],
            ]
        };
        let side = unit(cross(
            n,
            if n[0].abs() < 0.9 {
                [1., 0., 0.]
            } else {
                [0., 1., 0.]
            },
        ));
        let axes = [n, side, cross(n, side)];
        let middle = [0, 1, 2].map(|a| centre[a] + n[a] * (d + size));
        let mut inverse = [0.; 16];
        for (r, axis) in axes.iter().enumerate() {
            for c in 0..3 {
                inverse[c * 4 + r] = axis[c] / size;
            }
            inverse[12 + r] = -dot(*axis, middle) / size;
        }
        inverse[15] = 1.;
        let mut row = vec![2., 0.];
        row.extend(inverse);
        row.extend([
            size, 0., 1., 1., 0., 0., 0., 0., 1., 2., 2., 2., 0.75, 0.75, 0.7, 0.25,
        ]);
        row.extend([0., 360., 0., 0.]);
        row
    }

    /// The export's triangles for a plan, as `nv_field` and its helpers
    /// mesh it: positions, three to a corner.
    fn export(plan: Plan) -> Vec<f32> {
        let field = compute(&plan, 1e10).unwrap();
        let dynamic = Dynamic::new(plan, field);
        mesh_field(&dynamic, 32)
            .unwrap()
            .as_chunks::<7>()
            .0
            .iter()
            .flat_map(|c| [c[0], c[1], c[2]])
            .collect()
    }

    /// A converted ball hollowed to a wall and cut by hard planes, as the
    /// owner made it (13 December): a ball of radius 25 converted at a
    /// voxel of 0.39, a Shell of 2, and three hard Line cuts at a slant to
    /// the lattice and to each other (one meets the inner wall at about
    /// 30 degrees). The export carried a saw-tooth along each cut's edge and
    /// went to Mesh Master with crossings and slivers it could not clean.
    #[test]
    fn hard_cuts_through_a_hollowed_volume_export_print_ready() {
        // A UV sphere about the origin, placed with its centre at y = 25.
        let (radius, wall, centre) = (25f64, 2f64, [0., 25., 0.]);
        let mesh = uv_sphere(radius, 256, 128);
        let step = 0.390625;
        let grid = crate::volume::grid_from_mesh(&mesh, step as f32, 9, 1 << 28, true).unwrap();
        let id = add_volume(&grid, &mesh, true).unwrap();
        let meta = Grid::read(&grid).unwrap().meta();
        let threshold = (meta[7] - meta[6]) as f64;
        // The plan src/volume.ts gave the owner's export: the ball's
        // lattice, its slack and block margin, an export job with exact
        // distances near the surface, the ball in a Shell (group 1).
        let mut data = vec![-67., -3., -67., 134., 134., 134.];
        // src/volume-types.ts LATTICE_OFFSET.
        data.extend([0.173, 0.319, 0.437]);
        data.extend([step; 3]);
        data.extend([
            0.,
            0.,
            3f64.sqrt() * step,
            7.142725886145281,
            0.,
            3.,
            1.,
            3.,
            0.,
        ]);
        data.extend(volume_row(id, centre, threshold, 0., 1.));
        // Each cut: a box twice 173 mm across beyond a plane, its normal
        // (unit) and its distance from the ball's centre; what lies beyond
        // is cut away.
        let cuts: [([f64; 3], f64); 3] = [
            ([-0.16568, -0.88336, -0.43843], -11.8529),
            ([0.50445, 0.7841, 0.36155], 20.0121),
            ([-0.15739, 0.97373, -0.16457], 12.9864),
        ];
        let size = 173.20457860601732;
        let cuts = cuts.map(|(n, d)| (unit(n), d));
        for &(n, d) in &cuts {
            data.extend(cut_row(centre, n, d, size));
        }
        data.extend([1., 1., 0., 4., wall]);
        let plan = decode(&data, &[]).unwrap();
        assert!(plan.cuts_volume() && plan.meshes_cut());
        let positions = export(plan);
        drop_volume(id);
        // Mesh Master's print check on what it cleaned, at the tolerance it
        // checks with: closed, manifold, no sliver, no crossing.
        let cleaned =
            crate::meshmaster::cleaned(&positions, None, crate::meshmaster::Options::default())
                .unwrap();
        assert_eq!(cleaned.tangled, 0, "crossings it could not undo");
        let (points, index) = cleaned.mesh(cleaned.base);
        let report =
            crate::printcheck::check_at(&points, Some(&index), 1., Some(cleaned.tolerance))
                .unwrap();
        assert!(report.passes(), "{:?}", report.counts);
        // Along the cuts' edges, the corners lie on the true surfaces: the
        // shell's two spheres and the planes. Within a step of a plane a
        // cell can straddle the tip of a thin wedge (the 30 degree one) and
        // the lattice cannot resolve it. Out to a cell's diagonal, a lattice
        // edge can still end beyond the plane, where the cut decides its
        // value and the volume the other end's: such corners are held to a
        // quarter of a step (under 0.1 mm; the saw-tooth stood 0.22 mm off
        // there). Beyond, every edge lies under one term, and its corners
        // to a sixteenth of a step, as on the rest of the ball (0.008 mm).
        let diagonal = 3f64.sqrt() * step;
        let mut worst = [(0f64, [0f64; 3]); 2];
        for p in positions.as_chunks::<3>().0 {
            let p = p.map(|c| c as f64);
            let r = (0..3)
                .map(|a| (p[a] - centre[a]).powi(2))
                .sum::<f64>()
                .sqrt();
            let (mut value, mut nearest) = ((r - radius).max(radius - wall - r), f64::INFINITY);
            for &(n, d) in &cuts {
                let beyond = dot(n, [0, 1, 2].map(|a| p[a] - centre[a])) - d;
                value = value.max(beyond);
                nearest = nearest.min(beyond.abs());
            }
            if nearest > step {
                let tier = &mut worst[(nearest > diagonal) as usize];
                if value.abs() > tier.0 {
                    *tier = (value.abs(), p);
                }
            }
        }
        for ((off, at), limit) in worst.into_iter().zip([step / 4., step / 16.]) {
            assert!(off < limit, "a corner {off:.3} mm off at {at:?}");
        }
    }

    /// A converted ball blended (soft) with a primitive sphere, and a hard
    /// cut through the ball's far side. Sharpening probes a vertex the
    /// volume decides where its lattice edge reaches a corner a hard cut
    /// decides (sharp.rs `Options::cut`); along the blend's seam, far from
    /// the cut, a corner the sphere decides leaves its vertices as they were
    /// without that care. (The mesher's care for near-zero samples,
    /// `sdf::mesh_lattice_cut`, holds across the whole field: the triangles
    /// are meshed once here and sharpened both ways.)
    #[test]
    fn a_hard_cut_leaves_a_blend_seam_elsewhere_as_it_was() {
        let (radius, step, blend) = (12f64, 0.25, 1f64);
        let mesh = uv_sphere(radius, 128, 64);
        let grid = crate::volume::grid_from_mesh(&mesh, step as f32, 9, 1 << 28, true).unwrap();
        let id = add_volume(&grid, &mesh, true).unwrap();
        let meta = Grid::read(&grid).unwrap().meta();
        let threshold = (meta[7] - meta[6]) as f64;
        // The primitive: a sphere of 7 at x = 16, its seam with the ball
        // about x = 10 to 12. The cut: what lies beyond a plane 6 mm out
        // from the ball's centre on its other side.
        let (cut, d) = (unit([-1., -0.4, 0.2]), 6.);
        let mut data = vec![-64., -64., -64., 168., 128., 128.];
        data.extend([0.173, 0.319, 0.437]);
        data.extend([step; 3]);
        data.extend([blend, 0., 3f64.sqrt() * step, 4., 0., 3., 2., 1., 0.]);
        data.extend(volume_row(id, [0.; 3], threshold, blend, 0.));
        let mut sphere = sphere(7., 16., 0., 0.);
        sphere[19] = blend;
        data.extend(sphere);
        data.extend(cut_row([0.; 3], cut, d, 100.));
        let plan = decode(&data, &[]).unwrap();
        assert!(plan.cuts_volume() && plan.meshes_cut());
        let field = compute(&plan, 1e10).unwrap();
        let mut dynamic = Dynamic::new(plan, field);
        // Meshed as the export meshes it, before sharpening.
        dynamic.plan.exact_near = false;
        let meshed = mesh_field(&dynamic, 32).unwrap();
        dynamic.plan.exact_near = true;
        let [with_cut, without] = [true, false].map(|care| {
            let mut parts = meshed.clone();
            VOLUMES.with(|volumes| sharpen_export(&dynamic, &volumes.borrow(), &mut parts, care));
            parts
        });
        drop_volume(id);
        // The seam's corners: beyond x = 7, 8 mm and more from the plane.
        let seam = |parts: &[f32]| -> Vec<[u32; 3]> {
            let mut corners: Vec<[u32; 3]> = parts
                .as_chunks::<7>()
                .0
                .iter()
                .map(|c| [c[0], c[1], c[2]])
                .filter(|p| p[0] > 7. && dot(cut, p.map(|c| c as f64)) - d < -8.)
                .map(|p| p.map(f32::to_bits))
                .collect();
            corners.sort_unstable();
            corners.dedup();
            corners
        };
        let (a, b) = (seam(&with_cut), seam(&without));
        assert!(b.len() > 10000, "{} corners on the seam's side", b.len());
        let plain: std::collections::HashSet<_> = b.iter().collect();
        let moved = a.iter().filter(|p| !plain.contains(p)).count();
        assert!(
            moved == 0 && a.len() == b.len(),
            "{moved} of {} corners moved ({} without the care)",
            a.len(),
            b.len()
        );
        // Beside the cut, the care is taken.
        assert_ne!(with_cut, without);
    }

    /// Whether every edge of a triangle soup is used once each way, by
    /// position: a closed, manifold surface.
    fn closed(positions: &[f32]) -> Result<(), String> {
        let mut edges: std::collections::HashMap<([u32; 3], [u32; 3]), u32> = Default::default();
        for t in positions.as_chunks::<9>().0 {
            let c = [0, 3, 6].map(|k| [t[k], t[k + 1], t[k + 2]].map(f32::to_bits));
            for k in 0..3 {
                *edges.entry((c[k], c[(k + 1) % 3])).or_insert(0) += 1;
            }
        }
        let bad = edges
            .iter()
            .filter(|&(&(a, b), &n)| n != 1 || edges.get(&(b, a)) != Some(&1))
            .count();
        match bad {
            0 => Ok(()),
            _ => Err(format!("{bad} edges not used once each way")),
        }
    }

    /// One hard Line cut through the owner's hollowed ball, where two cells
    /// rebuilt about the crease each closed their patch with a triangle in
    /// the face they share, facing opposite ways: a fin, its edges used
    /// twice each way, and Mesh Master refused the export as not closed.
    #[test]
    fn a_hard_cut_through_a_hollowed_volume_exports_closed() {
        let (id, threshold) = owner_ball();
        let (centre, step) = ([0., 25., 0.], 0.390625);
        let mut data = vec![-67., -3., -67., 134., 134., 134.];
        data.extend([0.173, 0.319, 0.437]);
        data.extend([step; 3]);
        data.extend([
            0.,
            0.,
            3f64.sqrt() * step,
            7.142725886145281,
            0.,
            3.,
            1.,
            1.,
            0.,
        ]);
        data.extend(volume_row(id, centre, threshold, 0., 1.));
        let n = [0.7424184249573673, 0.6387867427369279, 0.20190685869322963];
        data.extend(cut_row(centre, n, 7.119142806232701, 173.20457860601732));
        data.extend([1., 1., 0., 4., 2.]);
        let positions = as_written(export(decode(&data, &[]).unwrap()));
        drop_volume(id);
        assert_eq!(closed(&positions), Ok(()));
        assert_eq!(print_ready(&positions), Ok(()));
    }

    /// A seeded generator for the random searches (xorshift).
    struct SearchRng(u64);
    impl SearchRng {
        fn new(seed: u64) -> Self {
            let mut rng =
                SearchRng(0x9E3779B97F4A7C15 ^ (seed.wrapping_mul(0xD1B54A32D192ED03) | 1));
            for _ in 0..8 {
                rng.next();
            }
            rng
        }
        fn next(&mut self) -> u64 {
            let mut x = self.0;
            x ^= x << 13;
            x ^= x >> 7;
            x ^= x << 17;
            self.0 = x;
            x
        }
        fn unit(&mut self) -> f64 {
            (self.next() >> 11) as f64 / (1u64 << 53) as f64
        }
    }

    /// The owner's hollowed ball (radius 25, wall 2, converted at 0.39 and
    /// exported at it) cut by one to three hard Line cuts placed at random
    /// by `seed`: the plan, and each cut's unit normal and distance.
    fn cut_ball_scene(seed: u64, id: u32, threshold: f64) -> (Vec<f64>, Vec<([f64; 3], f64)>) {
        cut_scene(seed, id, threshold, 25., 0.390625, 2.)
    }

    /// `cut_ball_scene` for a converted ball of `radius` (a whole number of
    /// `step`s) resting on the floor, hollowed to `wall`.
    fn cut_scene(
        seed: u64,
        id: u32,
        threshold: f64,
        radius: f64,
        step: f64,
        wall: f64,
    ) -> (Vec<f64>, Vec<([f64; 3], f64)>) {
        let centre = [0., radius, 0.];
        let reach = (radius / step).ceil() + 3.;
        let mut rng = SearchRng::new(seed);
        let count = 1 + (rng.next() % 3) as usize;
        let mut data = vec![-reach, (radius / step).round() - reach, -reach];
        data.extend([2. * reach; 3]);
        data.extend([0.173, 0.319, 0.437]);
        data.extend([step; 3]);
        data.extend([0., 0., 3f64.sqrt() * step, 7.142725886145281, 0., 3., 1.]);
        data.extend([count as f64, 0.]);
        data.extend(volume_row(id, centre, threshold, 0., 1.));
        let mut cuts = Vec::new();
        for _ in 0..count {
            let n = unit([rng.unit() - 0.5, rng.unit() - 0.5, rng.unit() - 0.5]);
            let d = (rng.unit() * 1.7 - 0.85) * radius;
            cuts.push((n, d));
            data.extend(cut_row(centre, n, d, 173.20457860601732));
        }
        data.extend([1., 1., 0., 4., wall]);
        (data, cuts)
    }

    /// A UV sphere of `radius` (`around` by `rings` facets) converted at
    /// `step`: its volume id and threshold.
    fn converted_ball(radius: f64, step: f64, around: usize, rings: usize) -> (u32, f64) {
        let mesh = uv_sphere(radius, around, rings);
        let grid = crate::volume::grid_from_mesh(&mesh, step as f32, 9, 1 << 28, true).unwrap();
        let id = add_volume(&grid, &mesh, true).unwrap();
        let meta = Grid::read(&grid).unwrap().meta();
        (id, (meta[7] - meta[6]) as f64)
    }

    /// The owner's ball as converted for `cut_ball_scene`: its volume id
    /// and threshold.
    fn owner_ball() -> (u32, f64) {
        converted_ball(25., 0.390625, 256, 128)
    }

    /// Triangles as Export STL writes them: welded and cleaned (stl.rs).
    fn as_written(positions: Vec<f32>) -> Vec<f32> {
        let mut bytes = vec![0u8; 84];
        bytes[80..84].copy_from_slice(&((positions.len() / 9) as u32).to_le_bytes());
        for t in positions.as_chunks::<9>().0 {
            bytes.extend_from_slice(&[0u8; 12]);
            for v in t {
                bytes.extend_from_slice(&v.to_le_bytes());
            }
            bytes.extend_from_slice(&[0u8; 2]);
        }
        let Some(cleaned) = crate::stl::clean(&bytes, None, 4096.).unwrap() else {
            return positions;
        };
        let faces = u32::from_le_bytes(cleaned[80..84].try_into().unwrap()) as usize;
        (0..faces * 9)
            .map(|k| {
                let at = 84 + k / 9 * 50 + 12 + k % 9 * 4;
                f32::from_le_bytes(cleaned[at..at + 4].try_into().unwrap())
            })
            .collect()
    }

    /// Mesh Master's verdict on an export, as its worker gives it: cleaned,
    /// then the print check at its tolerance. Err says what is wrong.
    fn print_ready(positions: &[f32]) -> Result<(), String> {
        let cleaned =
            crate::meshmaster::cleaned(positions, None, crate::meshmaster::Options::default())
                .map_err(|e| format!("refused {e:?}"))?;
        let (points, index) = cleaned.mesh(cleaned.base);
        let report =
            crate::printcheck::check_at(&points, Some(&index), 1., Some(cleaned.tolerance))
                .unwrap();
        if cleaned.tangled == 0 && report.passes() {
            Ok(())
        } else {
            Err(format!("tangled {} {:?}", cleaned.tangled, report.counts))
        }
    }

    /// One to three hard Line cuts, placed by seed, through a small
    /// hollowed converted ball: each export closed and print ready as Mesh
    /// Master judges it. The quick search, for every test run, in two halves
    /// that run side by side; the owner's ball has the long one
    /// (`search_hard_cuts_through_a_hollowed_volume`). Before sharpening
    /// held its faults and refused needles beside a cut (sharp.rs
    /// `sharpened`, `needle`), seeds 6, 12 and 13 failed.
    fn small_search(seeds: std::ops::Range<u64>) {
        let (radius, step) = (10., 0.3125);
        let (id, threshold) = converted_ball(radius, step, 96, 48);
        let failures: Vec<String> = seeds
            .filter_map(|seed| {
                let (data, cuts) = cut_scene(seed, id, threshold, radius, step, 2.);
                let positions = as_written(export(decode(&data, &[]).unwrap()));
                // Cuts that leave nothing (a few seeds) export nothing.
                if positions.is_empty() {
                    return None;
                }
                let verdict = closed(&positions).and_then(|()| print_ready(&positions));
                verdict
                    .err()
                    .map(|e| format!("seed {seed}, cuts {cuts:?}: {e}"))
            })
            .collect();
        drop_volume(id);
        assert!(failures.is_empty(), "{failures:#?}");
    }

    /// A settled preview (exact distances near the surface, but not an
    /// export) is sharpened once, as before the export's care: no holds,
    /// whatever its faults. The same scenes' exports hold some (seeds 6, 12
    /// and 13 of `small_search` failed without the holds).
    #[test]
    fn a_settled_preview_is_sharpened_once() {
        let (radius, step) = (10., 0.3125);
        let (id, threshold) = converted_ball(radius, step, 96, 48);
        let rounds = |data: &[f64]| {
            crate::sharp::ROUNDS.with(|rounds| rounds.set(0));
            export(decode(data, &[]).unwrap());
            crate::sharp::ROUNDS.with(std::cell::Cell::get)
        };
        let mut held = 0;
        for seed in [6, 12, 13] {
            let (mut data, _) = cut_scene(seed, id, threshold, radius, step, 2.);
            // An export, with exact distances near the surface.
            assert_eq!(data[17], 3.);
            held = held.max(rounds(&data));
            // A settled preview.
            data[17] = 2.;
            assert_eq!(rounds(&data), 1, "seed {seed}");
        }
        drop_volume(id);
        assert!(held > 1);
    }

    /// No needle beside a cut is left in an export once the holds are
    /// done: each one `faults` finds is held and sharpened again, and a
    /// stray's move that would make one is refused as every other change's
    /// is. (A stray is taken in a held cell too, so one that made a needle
    /// made it again in every run: 399 were left over seeds 0 to 199 of
    /// `small_search`, in 134 of them, before.)
    #[test]
    fn no_needle_beside_a_cut_is_left() {
        let (radius, step) = (10., 0.3125);
        let (id, threshold) = converted_ball(radius, step, 96, 48);
        let left: Vec<(u64, usize)> = (0..14)
            .filter_map(|seed| {
                let (data, _) = cut_scene(seed, id, threshold, radius, step, 2.);
                crate::sharp::NEEDLES.with(|needles| needles.set(0));
                export(decode(&data, &[]).unwrap());
                let left = crate::sharp::NEEDLES.with(std::cell::Cell::get);
                (left > 0).then_some((seed, left))
            })
            .collect();
        drop_volume(id);
        assert!(left.is_empty(), "needles left by seed: {left:?}");
    }

    #[test]
    fn hard_cuts_through_small_hollowed_volumes_export_print_ready() {
        small_search(0..7);
    }

    #[test]
    fn more_hard_cuts_through_small_hollowed_volumes_export_print_ready() {
        small_search(7..14);
    }

    /// `small_search` over seeds ESPER_FROM..ESPER_TO (0..200 by default):
    /// `cargo test --release small_search_long -- --ignored`.
    #[test]
    #[ignore]
    fn small_search_long() {
        let env = |name: &str, default: u64| {
            std::env::var(name)
                .ok()
                .and_then(|v| v.parse().ok())
                .unwrap_or(default)
        };
        small_search(env("ESPER_FROM", 0)..env("ESPER_TO", 200));
    }

    /// A torus about the y axis (`major` to the tube's centre, `minor` its
    /// radius), `around` by `tube` facets, as triangle soup.
    fn torus(major: f64, minor: f64, around: usize, tube: usize) -> Vec<f32> {
        let point = |i: usize, j: usize| -> [f32; 3] {
            let u = (i % around) as f64 / around as f64 * std::f64::consts::TAU;
            let v = (j % tube) as f64 / tube as f64 * std::f64::consts::TAU;
            let r = major + minor * v.cos();
            [
                (r * u.cos()) as f32,
                (minor * v.sin()) as f32,
                (r * u.sin()) as f32,
            ]
        };
        let mut mesh = Vec::new();
        for i in 0..around {
            for j in 0..tube {
                let (a, b, c, d) = (
                    point(i, j),
                    point(i + 1, j),
                    point(i + 1, j + 1),
                    point(i, j + 1),
                );
                mesh.extend([a, c, b].concat());
                mesh.extend([a, d, c].concat());
            }
        }
        mesh
    }

    /// A box whose faces lie on lattice planes of `step` (src/volume-types.ts
    /// LATTICE_OFFSET), from lattice point `low` to `high`, as triangle soup.
    fn lattice_box(step: f64, low: [i64; 3], high: [i64; 3]) -> Vec<f32> {
        let offset = [0.173, 0.319, 0.437];
        let at = |a: usize, i: i64| ((i as f64 + offset[a]) * step) as f32;
        let c = |x: usize, y: usize, z: usize| -> [f32; 3] {
            [
                at(0, [low[0], high[0]][x]),
                at(1, [low[1], high[1]][y]),
                at(2, [low[2], high[2]][z]),
            ]
        };
        let mut mesh = Vec::new();
        let mut quad = |a: [f32; 3], b: [f32; 3], cc: [f32; 3], d: [f32; 3]| {
            mesh.extend([a, b, cc].concat());
            mesh.extend([a, cc, d].concat());
        };
        quad(c(0, 0, 0), c(0, 1, 0), c(1, 1, 0), c(1, 0, 0));
        quad(c(0, 0, 1), c(1, 0, 1), c(1, 1, 1), c(0, 1, 1));
        quad(c(0, 0, 0), c(1, 0, 0), c(1, 0, 1), c(0, 0, 1));
        quad(c(0, 1, 0), c(0, 1, 1), c(1, 1, 1), c(1, 1, 0));
        quad(c(0, 0, 0), c(0, 0, 1), c(0, 1, 1), c(0, 1, 0));
        quad(c(1, 0, 0), c(1, 1, 0), c(1, 1, 1), c(1, 0, 1));
        mesh
    }

    /// `mesh` turned off the lattice's axes (20 degrees about a slanted
    /// axis).
    fn slanted(mesh: &[f32]) -> Vec<f32> {
        turned(mesh, [0.3, 0.8, 0.5], 0.35)
    }

    /// `mesh` turned by `angle` (radians) about `axis`.
    fn turned(mesh: &[f32], axis: [f64; 3], angle: f64) -> Vec<f32> {
        let axis = unit(axis);
        let (sin, cos) = angle.sin_cos();
        mesh.as_chunks::<3>()
            .0
            .iter()
            .flat_map(|p| {
                let p = p.map(|c| c as f64);
                let along = dot(axis, p);
                let across = [
                    axis[1] * p[2] - axis[2] * p[1],
                    axis[2] * p[0] - axis[0] * p[2],
                    axis[0] * p[1] - axis[1] * p[0],
                ];
                [0, 1, 2]
                    .map(|a| (p[a] * cos + across[a] * sin + axis[a] * along * (1. - cos)) as f32)
            })
            .collect()
    }

    /// The export plan of a converted `mesh`, solid and uncut, at `step`:
    /// its volume id and plan data. `refine` as Finer where detailed sets
    /// it (src/volume.ts `fieldPlan`; 0 for not at all).
    fn uncut_plan(mesh: &[f32], step: f64, refine: u32) -> (u32, Vec<f64>) {
        let grid = crate::volume::grid_from_mesh(mesh, step as f32, 9, 1 << 28, true).unwrap();
        let id = add_volume(&grid, mesh, true).unwrap();
        let meta = Grid::read(&grid).unwrap().meta();
        let threshold = (meta[7] - meta[6]) as f64;
        let offset = [0.173, 0.319, 0.437];
        let (mut lo, mut hi) = ([f64::INFINITY; 3], [f64::NEG_INFINITY; 3]);
        for p in mesh.as_chunks::<3>().0 {
            for a in 0..3 {
                lo[a] = lo[a].min(p[a] as f64);
                hi[a] = hi[a].max(p[a] as f64);
            }
        }
        let index = [0, 1, 2].map(|a| (lo[a] / step - offset[a]).floor() - 4.);
        let mut data = index.to_vec();
        data.extend([0, 1, 2].map(|a| (hi[a] / step - offset[a]).ceil() + 5. - index[a]));
        data.extend(offset);
        data.extend([step; 3]);
        // Blend, capping, slack, margin, inside; an export with exact
        // distances near the surface; one shape, no operator, no cutter.
        let flags = 3 | (refine << 2);
        data.extend([0., 0., 3f64.sqrt() * step, 0., 0., flags as f64, 1., 0., 0.]);
        data.extend(volume_row(id, [0.; 3], threshold, 0., 0.));
        (id, data)
    }

    /// Converted meshes exported with no cut at a step of 0.39 (`refine` as
    /// in `uncut_plan`): each closed and print ready as Mesh Master judges
    /// it, and with `refine`, each actually remade finer somewhere.
    fn uncut_exports(cases: Vec<(&str, Vec<f32>)>, refine: u32) {
        let step = 0.390625;
        let failures: Vec<String> = cases
            .into_iter()
            .filter_map(|(name, mesh)| {
                let (id, data) = uncut_plan(&mesh, step, refine);
                let positions = as_written(export(decode(&data, &[]).unwrap()));
                let report = REFINED.with(|r| r.get());
                drop_volume(id);
                let finer = if refine >= 2 && report.refined == 0 {
                    Err(format!("not meshed finer ({:?})", report.declined))
                } else {
                    Ok(())
                };
                let verdict = finer
                    .and_then(|()| closed(&positions))
                    .and_then(|()| print_ready(&positions));
                verdict.err().map(|e| format!("{name}: {e}"))
            })
            .collect();
        assert!(failures.is_empty(), "{failures:#?}");
    }

    /// Before an export kept its samples off zero (`sdf::kept_off_zero`),
    /// the owner's ball had 6 crossings Mesh Master could not undo, and a
    /// box with its faces on lattice planes was refused as not closed.
    #[test]
    fn uncut_converted_exports_print_ready() {
        uncut_exports(
            vec![
                ("the owner's ball", uv_sphere(25., 256, 128)),
                ("a torus", torus(20., 7., 192, 64)),
                (
                    "a box on lattice planes",
                    lattice_box(0.390625, [-40, -30, -20], [40, 30, 20]),
                ),
            ],
            0,
        );
    }

    /// Meshed finer where detailed (adaptive.rs), where a converted box's
    /// edges stray: the finer mesher reads the samples as the mesher did,
    /// and keeps its own off zero too. Before it did, the box on lattice
    /// planes was left unrefined (every marked cell beside a sharpened one,
    /// and with the samples alone kept, its finer mesh would have been
    /// open).
    #[test]
    fn uncut_converted_exports_print_ready_meshed_finer() {
        uncut_exports(
            vec![
                (
                    "a box on lattice planes",
                    lattice_box(0.390625, [-40, -30, -20], [40, 30, 20]),
                ),
                (
                    "a box at a slant",
                    slanted(&lattice_box(1., [-12, -9, -6], [12, 9, 6])),
                ),
            ],
            2,
        );
    }

    /// A converted shape chosen by `seed`, exported with no cut: a UV
    /// sphere, a torus, a box on lattice planes or a box turned at random,
    /// at a step of 0.2 to 0.5. Its name and its verdict (closed, then
    /// print ready as Mesh Master judges it); None when nothing exports.
    fn uncut_case(seed: u64) -> Option<(String, Result<(), String>)> {
        let mut rng = SearchRng::new(seed);
        let step = [0.2, 0.25, 0.3125, 0.390625, 0.5][(rng.next() % 5) as usize];
        let (name, mesh) = match rng.next() % 4 {
            0 => {
                let radius = 4. + rng.unit() * 10.;
                let around = 24 + (rng.next() % 140) as usize;
                let shift = [0, 1, 2].map(|_| (rng.unit() - 0.5) * step);
                let mesh: Vec<f32> = uv_sphere(radius, around, around / 2)
                    .as_chunks::<3>()
                    .0
                    .iter()
                    .flat_map(|p| [0, 1, 2].map(|a| p[a] + shift[a] as f32))
                    .collect();
                (format!("sphere r {radius:.3} of {around}"), mesh)
            }
            1 => {
                let major = 5. + rng.unit() * 7.;
                let minor = 1.5 + rng.unit() * (major * 0.5 - 1.5);
                let around = 32 + (rng.next() % 160) as usize;
                let tube = 12 + (rng.next() % 52) as usize;
                let axis = [rng.unit() - 0.5, rng.unit() - 0.5, rng.unit() - 0.5];
                let angle = rng.unit() * 3.;
                let mesh = turned(&torus(major, minor, around, tube), axis, angle);
                (
                    format!("torus {major:.3}/{minor:.3} of {around}x{tube}"),
                    mesh,
                )
            }
            2 => {
                let low = [0, 1, 2].map(|_| -(4 + (rng.next() % 30) as i64));
                let high = [0, 1, 2].map(|_| 4 + (rng.next() % 30) as i64);
                (
                    format!("lattice box {low:?} {high:?}"),
                    lattice_box(step, low, high),
                )
            }
            _ => {
                let half = [0, 1, 2].map(|_| (1. + rng.unit() * 8.) as f32);
                let axis = [rng.unit() - 0.5, rng.unit() - 0.5, rng.unit() - 0.5];
                let angle = rng.unit() * 3.;
                let corner: Vec<f32> = lattice_box(1., [-1; 3], [1; 3])
                    .as_chunks::<3>()
                    .0
                    .iter()
                    .flat_map(|p| {
                        let offset = [0.173f32, 0.319, 0.437];
                        [0, 1, 2].map(|a| (p[a] - offset[a]) * half[a])
                    })
                    .collect();
                (
                    format!("box {half:?} turned {angle:.3}"),
                    turned(&corner, axis, angle),
                )
            }
        };
        let (id, data) = uncut_plan(&mesh, step, 0);
        let positions = as_written(export(decode(&data, &[]).unwrap()));
        drop_volume(id);
        if positions.is_empty() {
            return None;
        }
        let verdict = closed(&positions).and_then(|()| print_ready(&positions));
        Some((format!("{name} at {step}"), verdict))
    }

    /// `uncut_case` over seeds ESPER_FROM..ESPER_TO (0..300 by default),
    /// each verdict printed:
    /// `cargo test --release search_uncut -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn search_uncut_converted_exports() {
        let env = |name: &str, default: u64| {
            std::env::var(name)
                .ok()
                .and_then(|v| v.parse().ok())
                .unwrap_or(default)
        };
        let mut failed = 0;
        for seed in env("ESPER_FROM", 0)..env("ESPER_TO", 300) {
            if let Some((name, verdict)) = uncut_case(seed) {
                failed += verdict.is_err() as usize;
                match verdict {
                    Ok(()) => println!("seed {seed}: {name}: ok"),
                    Err(e) => println!("seed {seed}: {name}: {e}"),
                }
            }
        }
        assert_eq!(failed, 0);
    }

    /// A converted box whose six faces lie on lattice planes that are also
    /// chunk borders (chunks of 10): the samples on a border are kept off
    /// zero once, before the chunks are cut, so the chunks either side read
    /// them alike and the export closes.
    #[test]
    fn faces_on_chunk_borders_export_closed() {
        let step = 0.390625;
        let mesh = lattice_box(step, [-40, -30, -20], [40, 30, 20]);
        let (id, data) = uncut_plan(&mesh, step, 0);
        let plan = decode(&data, &[]).unwrap();
        let field = compute(&plan, 1e10).unwrap();
        let dynamic = Dynamic::new(plan, field);
        let positions: Vec<f32> = mesh_field(&dynamic, 10)
            .unwrap()
            .as_chunks::<7>()
            .0
            .iter()
            .flat_map(|c| [c[0], c[1], c[2]])
            .collect();
        drop_volume(id);
        let positions = as_written(positions);
        closed(&positions).unwrap();
        print_ready(&positions).unwrap();
    }

    /// The random search of `cut_ball_scene`, seeds ESPER_FROM..ESPER_TO
    /// (0..547 by default), each seed's verdict printed:
    /// `cargo test --release search_hard_cuts -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn search_hard_cuts_through_a_hollowed_volume() {
        let env = |name: &str, default: u64| {
            std::env::var(name)
                .ok()
                .and_then(|v| v.parse().ok())
                .unwrap_or(default)
        };
        let (from, to) = (env("ESPER_FROM", 0), env("ESPER_TO", 547));
        let (id, threshold) = owner_ball();
        let mut failed = 0;
        for seed in from..to {
            let (data, cuts) = cut_ball_scene(seed, id, threshold);
            let positions = as_written(export(decode(&data, &[]).unwrap()));
            let verdict = if positions.is_empty() {
                Ok(())
            } else {
                print_ready(&positions)
            };
            failed += verdict.is_err() as usize;
            println!(
                "seed {seed}: {} triangles, {} cuts {cuts:?}: {}",
                positions.len() / 9,
                cuts.len(),
                verdict.err().unwrap_or("ok".into())
            );
        }
        drop_volume(id);
        println!("SUMMARY {failed} of {} fail", to - from);
    }

    /// Replays a volume job dumped from the app (its plan, keys and
    /// allowance, and the volume the plan names) for timing and profiling:
    /// `ESPER_REPLAY=<directory> cargo test --release replay -- --ignored`.
    #[test]
    #[ignore]
    fn replay_a_dumped_volume_job() {
        let Ok(dir) = std::env::var("ESPER_REPLAY") else {
            return;
        };
        let read = |name: &str| std::fs::read(format!("{dir}/{name}")).unwrap();
        let text = |name: &str| String::from_utf8(read(name)).unwrap();
        let words = |bytes: Vec<u8>, size: usize| -> Vec<[u8; 8]> {
            bytes
                .chunks(size)
                .map(|b| {
                    let mut word = [0u8; 8];
                    word[..size].copy_from_slice(b);
                    word
                })
                .collect()
        };
        let triangles: Vec<f32> = words(read("triangles.bin"), 4)
            .iter()
            .map(|w| f32::from_le_bytes([w[0], w[1], w[2], w[3]]))
            .collect();
        let plan: Vec<f64> = words(read("plan.bin"), 8)
            .iter()
            .map(|w| f64::from_le_bytes(*w))
            .collect();
        let keys = read("keys.bin");
        let available: f64 = text("available.json").trim().parse().unwrap();
        let external = text("volume.json").contains("\"external\":true");
        let id = add_volume(&read("grid.bin"), &triangles, external).unwrap();
        assert!(
            text("volume.json").contains(&format!("\"id\":{id},")),
            "the plan's volume id"
        );
        for round in 0..2 {
            let started = std::time::Instant::now();
            let mut metrics = [0f64; 5];
            let status = unsafe {
                nv_field(
                    plan.as_ptr(),
                    plan.len(),
                    keys.as_ptr(),
                    keys.len(),
                    available,
                    metrics.as_mut_ptr(),
                )
            };
            assert_eq!(status, 0);
            let field = started.elapsed();
            let mut length = 0usize;
            assert_eq!(unsafe { nv_field_mesh(16., &mut length) }, 0);
            let meshed = started.elapsed() - field;
            // One owner, in place: the finish as a job asks it.
            let mut params = vec![0., 1., 1.];
            params.extend([
                1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1.,
            ]);
            params.extend([1., 0., 0., 0., 1., 0., 0., 0., 1., 0.]);
            let mut counts = [0usize; 2];
            assert_eq!(
                unsafe { nv_field_finish(params.as_ptr(), params.len(), counts.as_mut_ptr()) },
                0
            );
            let finished = started.elapsed() - field - meshed;
            nv_field_release();
            eprintln!(
                "round {round}: field {field:?}, mesh {meshed:?} ({length} floats), finish {finished:?}"
            );
        }
        drop_volume(id);
    }

    #[test]
    fn grouped_cutters_cut_only_their_group_in_volume_fields() {
        // A unit sphere and its cutter share group bit 1; a small sphere
        // outside the group fills the hole.
        let target = sphere(1., 0., 0., 1.);
        let filler = sphere(0.3, 0., 0., 0.);
        let grouped = plan(
            &[target.clone(), filler.clone()],
            &[sphere(0.5, 0., 1., 1.)],
            true,
        );
        assert!(grouped.scopes.is_some());
        assert!(!grouped.capping, "caps follow the flat fold");
        let field = compute(&grouped, 1e9).unwrap();
        assert!((field.values[2] - -0.3).abs() < 1e-6);
        assert_eq!(field.owners[2], 1, "the filler owns its surface");
        assert!(
            (field.values[4] - 0.).abs() < 1e-6,
            "the cut wall stays at 0.5"
        );
        let flat = plan(
            &[target.clone(), filler.clone()],
            &[sphere(0.5, 0., 1., 0.)],
            false,
        );
        assert!(flat.scopes.is_none());
        assert!(plan(&[target, filler], &[sphere(0.5, 0., 1., 0.)], true).capping);
        let field = compute(&flat, 1e9).unwrap();
        assert!(
            (field.values[2] - 0.5).abs() < 1e-6,
            "ungrouped, the cutter removes the filler"
        );
        VOLUMES.with(|volumes| {
            let volumes = volumes.borrow();
            assert!((grouped.evaluate_at(&volumes, [0., 0., 0.], None).0 + 0.3).abs() < 1e-9);
            assert!((grouped.evaluate_at(&volumes, [0.45, 0., 0.], None).0 - 0.05).abs() < 1e-9);
            assert!((flat.evaluate_at(&volumes, [0., 0., 0.], None).0 - 0.5).abs() < 1e-9);
        });
    }

    #[test]
    fn a_smooth_cut_rounds_a_shells_rim_in_volume_fields() {
        // A unit sphere in a shell (bit 1) with a 0.2 wall, opened by a
        // sphere of radius 0.5 at x = 1 blended by 0.3: the rim's corner is
        // rounded to half the wall, 0.1, as sdf.rs rounds it.
        let target = sphere(1., 0., 0., 1.);
        let mut opening = sphere(0.5, 1., 1., 1.);
        opening[19] = 0.3;
        let mut data = vec![
            -2., 0., 0., 5., 2., 2., 0., 0., 0., 0.25, 0.25, 0.25, 0., 0., 0., 0., 0., 0., 1., 1.,
            0.,
        ];
        data.extend(&target);
        data.extend(&opening);
        data.extend([1., 1., 0., 4., 0.2]);
        let plan = decode(&data, &[]).unwrap();
        assert_eq!(plan.scopes.as_ref().unwrap().groups[1].rim, Some(0.1));
        let expected = |p: [f64; 3]| {
            let v = (p[0] * p[0] + p[1] * p[1] + p[2] * p[2]).sqrt() - 1.;
            let a = v.max(-v - 0.2);
            let b = 0.5 - ((p[0] - 1.) * (p[0] - 1.) + p[1] * p[1] + p[2] * p[2]).sqrt();
            if a <= -0.1 || b <= -0.1 {
                a.max(b)
            } else {
                ((a + 0.1) * (a + 0.1) + (b + 0.1) * (b + 0.1)).sqrt() - 0.1
            }
        };
        let field = compute(&plan, 1e9).unwrap();
        // The lattice: x = -0.5..0.5 by quarters, y and z 0 or 0.25.
        for (i, &value) in field.values.iter().enumerate() {
            let p = [
                -0.5 + (i % 5) as f64 * 0.25,
                ((i / 5) % 2) as f64 * 0.25,
                (i / 10) as f64 * 0.25,
            ];
            assert!(
                (value as f64 - expected(p)).abs() < 1e-6,
                "{value} at {p:?}"
            );
        }
        // Where the opening meets the cavity, rounded: more than the plain max.
        assert!(field.values[4] as f64 > 0.31);
        VOLUMES.with(|volumes| {
            let volumes = volumes.borrow();
            // Shapes evaluate in f32 here too.
            for p in [[0.9, 0.3, 0.], [0.62, 0.45, 0.1], [0.5, 0.75, 0.]] {
                let value = plan.evaluate_at(&volumes, p, None).0;
                assert!((value - expected(p)).abs() < 1e-6, "{value} at {p:?}");
            }
        });
    }

    #[test]
    fn a_hard_edge_keeps_inside_with_no_blend_and_counts_only_on_an_intersection() {
        // A unit sphere blended by 0.3, kept inside a sphere of radius 0.6 at
        // x = 0.6: with a Hard edge (2) the plain larger of the two; with the
        // hard cut mark (1) alone, on an intersection, as without either.
        let mut target = sphere(1., 0., 0., 0.);
        target[19] = 0.3;
        let keep = |mark: f64| {
            let mut row = sphere(0.6, 0.6, 2., 0.);
            row[21] = mark;
            compute(&plan(std::slice::from_ref(&target), &[row], true), 1e9).unwrap()
        };
        let (soft, marked, hard) = (keep(0.), keep(1.), keep(2.));
        assert_eq!(
            marked.values, soft.values,
            "the hard cut mark means nothing on an intersection"
        );
        let mut rounded = 0;
        for (i, &value) in hard.values.iter().enumerate() {
            let p = [
                -0.5 + (i % 5) as f64 * 0.25,
                ((i / 5) % 2) as f64 * 0.25,
                (i / 10) as f64 * 0.25,
            ];
            let form = (p[0] * p[0] + p[1] * p[1] + p[2] * p[2]).sqrt() - 1.;
            let inside = ((p[0] - 0.6) * (p[0] - 0.6) + p[1] * p[1] + p[2] * p[2]).sqrt() - 0.6;
            assert!(
                (value as f64 - form.max(inside)).abs() < 1e-6,
                "{value} at {p:?}"
            );
            if soft.values[i] > value + 1e-3 {
                rounded += 1;
            }
        }
        assert!(rounded > 0, "without it the cut is blended");
        // A subtraction reads the hard cut mark (1), not the Hard edge (2).
        let cut = |mark: f64| {
            let mut row = sphere(0.6, 0.6, 1., 0.);
            row[21] = mark;
            compute(&plan(std::slice::from_ref(&target), &[row], true), 1e9).unwrap()
        };
        assert_eq!(cut(2.).values, cut(0.).values);
        assert_ne!(cut(1.).values, cut(0.).values);
        assert_eq!(cut(3.).values, cut(1.).values);
    }

    #[test]
    fn assemblies_cut_volume_fields_as_one_shape() {
        // A unit sphere cut by an assembly (bit 1) of a sphere of radius 0.5;
        // the member is an additive row among the operators.
        let target = sphere(1., 0., 0., 0.);
        let member = sphere(0.5, 0., 0., 1.);
        let mut data = vec![
            -2., 0., 0., 5., 2., 2., 0., 0., 0., 0.25, 0.25, 0.25, 0., 0., 0., 0., 0., 0., 1., 1.,
            0.,
        ];
        data.extend(&target);
        data.extend(&member);
        data.extend([1., 1., 0., 1., 0.]);
        let plan = decode(&data, &[]).unwrap();
        let field = compute(&plan, 1e9).unwrap();
        assert!((field.values[2] - 0.5).abs() < 1e-6, "cut at the centre");
        assert_eq!(field.owners[2], 0);
        VOLUMES.with(|volumes| {
            let volumes = volumes.borrow();
            assert!((plan.evaluate_at(&volumes, [0., 0., 0.], None).0 - 0.5).abs() < 1e-9);
            assert!((plan.evaluate_at(&volumes, [0., 0.8, 0.], None).0 + 0.2).abs() < 1e-9);
        });
        // A bad assembly block is refused.
        let bad = [&data[..data.len() - 4], &[3., 0., 1., 0.]].concat();
        assert!(decode(&bad, &[]).is_err());
    }

    #[test]
    fn the_pieces_of_a_slice_join_with_no_blend_in_volume_fields() {
        // Two unit spheres at x = -0.3 and 0.3, each blended by 0.3: the
        // pieces of one Slice (bit 1). A sphere of radius 0.4 at the middle,
        // blended by 0.2, is another shape that blends into both.
        let mut left = sphere(1., -0.3, 0., 1.);
        let mut right = sphere(1., 0.3, 0., 1.);
        let mut third = sphere(0.4, 0., 0., 0.);
        (left[19], right[19], third[19]) = (0.3, 0.3, 0.2);
        let header = |count: f64| {
            vec![
                -2., 0., 0., 5., 2., 2., 0., 0., 0., 0.25, 0.25, 0.25, 0., 0., 0., 0., 0., 0.,
                count, 0., 0.,
            ]
        };
        let mut data = header(3.);
        for row in [&left, &right, &third] {
            data.extend(row);
        }
        // Not marked: no group at all, and the three blend in turn.
        let unmarked = decode(&data, &[]).unwrap();
        assert!(unmarked.scopes.is_none());
        data.extend([1., 1., 0., 5., 0.]);
        let marked = decode(&data, &[]).unwrap();
        assert!(marked.scopes.as_ref().unwrap().groups[1].apart);
        assert!(!marked.capping, "caps follow the flat fold");
        let distance = |p: [f64; 3], x: f64, radius: f64| {
            ((p[0] - x) * (p[0] - x) + p[1] * p[1] + p[2] * p[2]).sqrt() - radius
        };
        let blended = |a: f64, b: f64, k: f64| {
            if (a - b).abs() >= k {
                return a.min(b);
            }
            let h = (0.5 + 0.5 * (b - a) / k).clamp(0., 1.);
            b + (a - b) * h - k * h * (1. - h)
        };
        // The pieces joined plainly, then the third with the largest blend so far.
        let apart = |p: [f64; 3]| {
            let joined = distance(p, -0.3, 1.).min(distance(p, 0.3, 1.));
            blended(joined, distance(p, 0., 0.4), 0.3)
        };
        let welted = |p: [f64; 3]| {
            let joined = blended(distance(p, -0.3, 1.), distance(p, 0.3, 1.), 0.3);
            blended(joined, distance(p, 0., 0.4), 0.3)
        };
        // The lattice: x = -0.5..0.5 by quarters, y and z 0 or 0.25.
        let at = |i: usize| {
            [
                -0.5 + (i % 5) as f64 * 0.25,
                ((i / 5) % 2) as f64 * 0.25,
                (i / 10) as f64 * 0.25,
            ]
        };
        let (with, without) = (
            compute(&marked, 1e9).unwrap(),
            compute(&unmarked, 1e9).unwrap(),
        );
        let mut differing = 0;
        for i in 0..20 {
            let (value, plain) = (with.values[i] as f64, without.values[i] as f64);
            assert!(
                (value - apart(at(i))).abs() < 1e-6,
                "{value} at {:?}",
                at(i)
            );
            assert!(
                (plain - welted(at(i))).abs() < 1e-6,
                "{plain} at {:?}",
                at(i)
            );
            assert!(value >= plain - 1e-6, "no blend never adds material");
            if value > plain + 0.05 {
                differing += 1;
            }
        }
        assert!(
            differing >= 4,
            "unmarked, the two blend: a welt ({differing})"
        );
        VOLUMES.with(|volumes| {
            let volumes = volumes.borrow();
            for p in [
                [0., 0., 0.],
                [0.1, 0.3, 0.],
                [0.05, 0.9, 0.1],
                [0.6, 0.2, 0.3],
            ] {
                let value = marked.evaluate_at(&volumes, p, None).0;
                assert!((value - apart(p)).abs() < 1e-6, "{value} at {p:?}");
                let plain = unmarked.evaluate_at(&volumes, p, None).0;
                assert!((plain - welted(p)).abs() < 1e-6, "{plain} at {p:?}");
            }
        });
        // Where both pieces read exactly nothing (the same sphere of radius
        // 0.5 twice: samples 0 and 4, at x = -0.5 and 0.5, lie on it) the
        // join is just inside, on the lattice and at a point alike; unmarked
        // it is 0. Every other sample is as it was.
        let piece = sphere(0.5, 0., 0., 1.);
        let mut data = header(2.);
        data.extend(&piece);
        data.extend(&piece);
        let plain = compute(&decode(&data, &[]).unwrap(), 1e9).unwrap();
        assert_eq!((plain.values[0], plain.values[4]), (0., 0.));
        data.extend([1., 1., 0., 5., 0.]);
        let plan = decode(&data, &[]).unwrap();
        let field = compute(&plan, 1e9).unwrap();
        for (i, (&value, &before)) in field.values.iter().zip(&plain.values).enumerate() {
            if i == 0 || i == 4 {
                assert_eq!(
                    value.to_bits(),
                    (-f32::MIN_POSITIVE).to_bits(),
                    "sample {i}"
                );
            } else {
                assert_eq!(value.to_bits(), before.to_bits(), "sample {i}");
            }
        }
        VOLUMES.with(|volumes| {
            let value = plan.evaluate_at(&volumes.borrow(), [0.5, 0., 0.], None).0;
            assert_eq!(value, -f64::from(f32::MIN_POSITIVE));
        });
        // A row for a Slice's pieces that cuts or has a width is refused.
        let bad = [&data[..data.len() - 4], &[1., 0., 5., 0.2]].concat();
        assert!(decode(&bad, &[]).is_err());
    }

    #[test]
    fn scopes_must_be_valid() {
        let mut data = vec![
            -2., 0., 0., 5., 2., 2., 0., 0., 0., 0.25, 0.25, 0.25, 0., 0., 0., 0., 0., 0., 1., 0.,
            0.,
        ];
        data.extend(sphere(1., 0., 0., 0.5));
        assert!(decode(&data, &[]).is_err());
    }
}
