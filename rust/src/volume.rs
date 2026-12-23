//! Narrow-band signed distance grids from closed triangle meshes, with exact
//! far-field distances from a triangle BVH. This replaces the former C++
//! NanoVDB kernel and keeps its arithmetic, so the same inputs give the same
//! Float32 answers. Grids use a small sparse format of 8^3 voxel blocks: a
//! block is either one stored leaf or a uniform inside/outside tile.
// Negated comparisons deliberately treat NaN as a failed check.
#![allow(clippy::neg_cmp_op_on_partial_ord)]
use std::alloc::{alloc, dealloc, Layout};
use std::cell::{Cell, RefCell};
use std::sync::atomic::{AtomicUsize, Ordering};

mod crisp;
mod samples;
pub use samples::grid_from_samples;

const KERNEL_LIMIT: usize = 2 * 1024 * 1024 * 1024;
const CELL_LIMIT: usize = 16 * 1024 * 1024;
/// The most triangles a mesh converts with (src/volume-types.ts
/// VOLUME_TRIANGLE_LIMIT; `nv_triangle_limit`).
pub(crate) const TRIANGLE_LIMIT: usize = 2_000_000;
/// What a conversion, or a tree for exact distances, is reckoned to hold
/// for each triangle beyond its caller's copy of the coordinates (36
/// bytes). Measured in the WebAssembly build (`esper_heap_peak`) on
/// sculpts of 0.33, 1.31 and 1.97 million triangles: a tree alone 142; a
/// conversion that leaves no triangle out 147; a source's with nothing
/// buried 223, and 257 with its record kept from before; a source's with
/// buried parts 384 (its triangles, the tree of all of them, its own copy
/// of the coordinates, and its outer parts twice: kept, and for their tree).
pub(crate) const TRIANGLE_BYTES: usize = 512;
/// The most a tree kept for the work that follows a conversion holds, its
/// mesh's coordinates included (`Conversion::keep_bvh`): a mesh of the most
/// triangles a conversion takes (two million: 282 MiB; 300k, 43 MB), and
/// an eighth more parts than triangles where some were split.
const LAST_BVH_LIMIT: usize = 320 * 1024 * 1024;
const ALLOCATION_MAGIC: u64 = 0x736f_6a6f_7572_6e31;
const GRID_MAGIC: u32 = 0x3147_4a53; // "SJG1"
const HEADER_BYTES: usize = 128;
const TILE_OUTSIDE: u32 = u32::MAX;
const TILE_INSIDE: u32 = u32::MAX - 1;

// --------------------------------------------------------------------------
// Errors and ABI state

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Error {
    pub code: i32,
    pub message: &'static str,
}
const fn error(code: i32, message: &'static str) -> Error {
    Error { code, message }
}

/// A source mesh, what `external_parts` decided for each triangle or piece
/// of one (`external_decisions`), and its outer parts (None when that is
/// the whole mesh).
struct Shell {
    source: Vec<f32>,
    decisions: std::rc::Rc<Vec<u8>>,
    parts: std::rc::Rc<Option<Vec<Triangle>>>,
}

thread_local! {
    static STATUS: Cell<i32> = const { Cell::new(0) };
    static MESSAGE: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
    static RESULT_BYTES: Cell<usize> = const { Cell::new(0) };
    /// The last conversion's BVH and its input, for the extension that
    /// usually follows on the same triangles (`Bvh::from_mesh`).
    static LAST_BVH: RefCell<Option<(Vec<f32>, bool, Bvh)>> = const { RefCell::new(None) };
    /// Internal-triangle masks of recent source meshes, newest last.
    static SHELLS: RefCell<Vec<Shell>> = const { RefCell::new(Vec::new()) };
    /// The mesh the last classification on this instance read (`ReadMesh`).
    static READ: RefCell<Option<ReadMesh>> = const { RefCell::new(None) };
    /// Whether extensions keep their trees (`nv_keep_extension_trees`).
    static KEEP_TREES: Cell<bool> = const { Cell::new(false) };
}

/// Keep `bvh`, of `xyz`, for the next extension on the same triangles, when
/// this instance keeps extension trees (the display's texture worker, which
/// builds again for the same source at each new reach or band, and readies
/// one while the grid is made: `nv_extension_tree`).
fn keep_extension_tree(xyz: &[f32], bvh: Bvh) {
    if KEEP_TREES.with(Cell::get) {
        LAST_BVH.with(|last| *last.borrow_mut() = Some((xyz.to_vec(), false, bvh)));
    }
}

/// A mesh as a classification read it (`external_runs`), kept for the
/// conversion that follows it on the same instance (`prepare_conversion`),
/// which would read it and build the same tree again: its triangles,
/// bounds and tree of every triangle. The next classification or
/// conversion takes it, whatever its mesh, and uses it only for the same.
struct ReadMesh {
    source: Vec<f32>,
    triangles: Vec<Triangle>,
    bounds: Bounds,
    all: Bvh,
}

/// The kept `ReadMesh`, if it is of `xyz`; whatever is kept goes.
fn take_read(xyz: &[f32]) -> Option<ReadMesh> {
    READ.with(|read| read.borrow_mut().take())
        .filter(|read| read.source.as_slice() == xyz)
}

/// Release the BVH kept from the last conversion.
pub(crate) fn release_last_bvh() {
    LAST_BVH.with(|last| *last.borrow_mut() = None);
}
static LIVE_BYTES: AtomicUsize = AtomicUsize::new(0);
static PEAK_BYTES: AtomicUsize = AtomicUsize::new(0);

fn report(result: Error) -> i32 {
    STATUS.with(|status| status.set(result.code));
    // Keep a NUL-terminated copy for C callers, valid until the next call.
    MESSAGE.with(|message| {
        let mut message = message.borrow_mut();
        message.clear();
        message.extend_from_slice(result.message.as_bytes());
        message.push(0);
    });
    result.code
}
fn clear() {
    report(error(0, ""));
}
pub(crate) fn report_error(result: Error) -> i32 {
    report(result)
}
pub(crate) fn clear_error() {
    clear();
}
fn live() -> usize {
    LIVE_BYTES.load(Ordering::Relaxed)
}
fn raise_peak(bytes: usize) {
    PEAK_BYTES.fetch_max(bytes, Ordering::Relaxed);
}

// --------------------------------------------------------------------------
// Geometry, mirroring the former kernel's double-precision predicates

#[derive(Clone, Copy, Debug, Default)]
struct Vec3 {
    x: f64,
    y: f64,
    z: f64,
}
impl Vec3 {
    fn at(self, axis: usize) -> f64 {
        match axis {
            0 => self.x,
            1 => self.y,
            _ => self.z,
        }
    }
}
impl std::ops::Add for Vec3 {
    type Output = Vec3;
    fn add(self, b: Vec3) -> Vec3 {
        Vec3 {
            x: self.x + b.x,
            y: self.y + b.y,
            z: self.z + b.z,
        }
    }
}
impl std::ops::Sub for Vec3 {
    type Output = Vec3;
    fn sub(self, b: Vec3) -> Vec3 {
        Vec3 {
            x: self.x - b.x,
            y: self.y - b.y,
            z: self.z - b.z,
        }
    }
}
impl std::ops::Mul<f64> for Vec3 {
    type Output = Vec3;
    fn mul(self, f: f64) -> Vec3 {
        Vec3 {
            x: self.x * f,
            y: self.y * f,
            z: self.z * f,
        }
    }
}
fn dot(a: Vec3, b: Vec3) -> f64 {
    a.x * b.x + a.y * b.y + a.z * b.z
}
fn cross(a: Vec3, b: Vec3) -> Vec3 {
    Vec3 {
        x: a.y * b.z - a.z * b.y,
        y: a.z * b.x - a.x * b.z,
        z: a.x * b.y - a.y * b.x,
    }
}
// std::min/std::max semantics: the first argument wins unless the second is strictly better.
fn min(a: f64, b: f64) -> f64 {
    if b < a {
        b
    } else {
        a
    }
}
fn max(a: f64, b: f64) -> f64 {
    if a < b {
        b
    } else {
        a
    }
}

#[derive(Clone, Copy, Debug)]
struct Bounds {
    min: Vec3,
    max: Vec3,
}
impl Default for Bounds {
    fn default() -> Self {
        let inf = f64::INFINITY;
        Bounds {
            min: Vec3 {
                x: inf,
                y: inf,
                z: inf,
            },
            max: Vec3 {
                x: -inf,
                y: -inf,
                z: -inf,
            },
        }
    }
}
impl Bounds {
    fn include(&mut self, p: Vec3) {
        self.min = Vec3 {
            x: min(self.min.x, p.x),
            y: min(self.min.y, p.y),
            z: min(self.min.z, p.z),
        };
        self.max = Vec3 {
            x: max(self.max.x, p.x),
            y: max(self.max.y, p.y),
            z: max(self.max.z, p.z),
        };
    }
    fn distance_squared(&self, p: Vec3) -> f64 {
        let mut sum = 0.;
        for axis in 0..3 {
            let d = max(
                max(self.min.at(axis) - p.at(axis), 0.),
                p.at(axis) - self.max.at(axis),
            );
            sum += d * d;
        }
        sum
    }
}

#[derive(Clone, Copy, Debug)]
struct Triangle {
    a: Vec3,
    b: Vec3,
    c: Vec3,
    component: u32,
}
impl Triangle {
    fn new(points: [Vec3; 3]) -> Self {
        let [a, b, c] = points;
        Triangle {
            a,
            b,
            c,
            component: 0,
        }
    }
    fn center(&self) -> Vec3 {
        (self.a + self.b + self.c) * (1.0 / 3.0)
    }
}

#[derive(Clone, Copy, Debug)]
struct Crossing {
    z: f64,
    precision: f64,
    component: u32,
    winding: i32,
}

/// Barycentric weights (for a, b, c) of the point of `t` nearest `p`.
fn closest_barycentric(p: Vec3, t: &Triangle) -> [f64; 3] {
    let Triangle { a, b, c, .. } = *t;
    let (ab, ac, ap) = (b - a, c - a, p - a);
    let (d1, d2) = (dot(ab, ap), dot(ac, ap));
    if d1 <= 0. && d2 <= 0. {
        return [1., 0., 0.];
    }
    let bp = p - b;
    let (d3, d4) = (dot(ab, bp), dot(ac, bp));
    if d3 >= 0. && d4 <= d3 {
        return [0., 1., 0.];
    }
    let vc = d1 * d4 - d3 * d2;
    if vc <= 0. && d1 >= 0. && d3 <= 0. {
        let v = d1 / (d1 - d3);
        return [1. - v, v, 0.];
    }
    let cp = p - c;
    let (d5, d6) = (dot(ab, cp), dot(ac, cp));
    if d6 >= 0. && d5 <= d6 {
        return [0., 0., 1.];
    }
    let vb = d5 * d2 - d1 * d6;
    if vb <= 0. && d2 >= 0. && d6 <= 0. {
        let w = d2 / (d2 - d6);
        return [1. - w, 0., w];
    }
    let va = d3 * d6 - d5 * d4;
    if va <= 0. && d4 - d3 >= 0. && d5 - d6 >= 0. {
        let w = (d4 - d3) / ((d4 - d3) + (d5 - d6));
        return [0., 1. - w, w];
    }
    let inv = 1. / (va + vb + vc);
    let (v, w) = (vb * inv, vc * inv);
    [1. - v - w, v, w]
}

// Ericson's closest-point regions give the actual triangle distance.
fn triangle_distance_squared(p: Vec3, t: &Triangle) -> f64 {
    let Triangle { a, b, c, .. } = *t;
    let ab = b - a;
    let ac = c - a;
    let ap = p - a;
    let d1 = dot(ab, ap);
    let d2 = dot(ac, ap);
    if d1 <= 0. && d2 <= 0. {
        return dot(ap, ap);
    }
    let bp = p - b;
    let d3 = dot(ab, bp);
    let d4 = dot(ac, bp);
    if d3 >= 0. && d4 <= d3 {
        return dot(bp, bp);
    }
    let vc = d1 * d4 - d3 * d2;
    if vc <= 0. && d1 >= 0. && d3 <= 0. {
        let q = ap - ab * (d1 / (d1 - d3));
        return dot(q, q);
    }
    let cp = p - c;
    let d5 = dot(ab, cp);
    let d6 = dot(ac, cp);
    if d6 >= 0. && d5 <= d6 {
        return dot(cp, cp);
    }
    let vb = d5 * d2 - d1 * d6;
    if vb <= 0. && d2 >= 0. && d6 <= 0. {
        let q = ap - ac * (d2 / (d2 - d6));
        return dot(q, q);
    }
    let va = d3 * d6 - d5 * d4;
    if va <= 0. && d4 - d3 >= 0. && d5 - d6 >= 0. {
        let q = bp - (c - b) * ((d4 - d3) / ((d4 - d3) + (d5 - d6)));
        return dot(q, q);
    }
    let inv = 1.0 / (va + vb + vc);
    let q = ap - ab * (vb * inv) - ac * (vc * inv);
    max(0., dot(q, q))
}

#[derive(Clone, Copy, Default)]
struct Node {
    bounds: Bounds,
    begin: u32,
    count: u32,
    left: u32,
    right: u32,
}

/// A bounding volume hierarchy over triangles. Its shape never changes an
/// answer: nearest distances are exact minima and crossings are complete sets.
pub(crate) struct Bvh {
    /// In leaf order once built.
    triangles: Vec<Triangle>,
    /// Triangle indices and centers, used only while building.
    order: Vec<u32>,
    centers: Vec<Vec3>,
    nodes: Vec<Node>,
    /// Each triangle's smooth corner normals, built on first use (see
    /// `smooth_normals`).
    smooth: std::cell::OnceCell<Vec<[f32; 9]>>,
}
/// In a build order, a place whose triangle has moved to it: no triangle's
/// index, since a mesh has fewer than this many.
const MOVED: u32 = u32::MAX;

impl Bvh {
    /// The most nodes a tree of `triangles` has. Nine or more split in two
    /// halves, so a leaf of such a tree holds at least four (nine split
    /// four and five): it has at most a quarter as many leaves as
    /// triangles, and one node fewer than twice its leaves.
    fn most_nodes(triangles: usize) -> usize {
        triangles / 2 + 1
    }
    fn new(triangles: Vec<Triangle>) -> Self {
        let count = triangles.len() as u32;
        let mut bvh = Bvh {
            order: (0..count).collect(),
            centers: triangles.iter().map(Triangle::center).collect(),
            nodes: Vec::with_capacity(Self::most_nodes(triangles.len())),
            triangles,
            smooth: std::cell::OnceCell::new(),
        };
        bvh.build(0, count);
        // Store triangles in leaf order so leaves read contiguous memory.
        // Each leaf still visits its triangles in the same order. They move
        // in place, a cycle of the order at a time: a second list of them
        // was the most a conversion held at once (80 bytes a triangle).
        let mut order = std::mem::take(&mut bvh.order);
        for start in 0..order.len() {
            if order[start] == MOVED {
                continue;
            }
            let first = bvh.triangles[start];
            let mut at = start;
            loop {
                let from = order[at] as usize;
                order[at] = MOVED;
                if from == start {
                    bvh.triangles[at] = first;
                    break;
                }
                bvh.triangles[at] = bvh.triangles[from];
                at = from;
            }
        }
        drop(order);
        bvh.centers = Vec::new();
        bvh.nodes.shrink_to_fit();
        bvh
    }
    /// Validate closed triangles and index them for distance queries,
    /// reusing the last conversion's BVH when it was built from the same
    /// coordinates the same way. `external` leaves out internal triangles
    /// (see `external_parts`), as source conversions do.
    pub(crate) fn from_mesh(xyz: &[f32], external: bool) -> Result<Self, Error> {
        let reused = LAST_BVH.with(|last| {
            let mut last = last.borrow_mut();
            // Validation welds -0 to +0, so equal values give an equal BVH.
            if last
                .as_ref()
                .is_some_and(|(source, kind, _)| *kind == external && source.as_slice() == xyz)
            {
                last.take().map(|(_, _, bvh)| bvh)
            } else {
                None
            }
        });
        if let Some(bvh) = reused {
            return Ok(bvh);
        }
        let (triangles, bounds) = read_mesh(xyz)?;
        if !external {
            return Ok(Bvh::new(triangles));
        }
        let outer = external_triangles(xyz, &triangles, &bounds, None);
        Ok(Bvh::new(outer.unwrap_or(triangles)))
    }
    fn build(&mut self, begin: u32, count: u32) -> u32 {
        let id = self.nodes.len() as u32;
        self.nodes.push(Node::default());
        let mut bounds = Bounds::default();
        let mut centers = Bounds::default();
        for &index in &self.order[begin as usize..(begin + count) as usize] {
            let t = &self.triangles[index as usize];
            bounds.include(t.a);
            bounds.include(t.b);
            bounds.include(t.c);
            centers.include(self.centers[index as usize]);
        }
        self.nodes[id as usize].bounds = bounds;
        if count <= 8 {
            self.nodes[id as usize].begin = begin;
            self.nodes[id as usize].count = count;
            return id;
        }
        let extent = centers.max - centers.min;
        let axis = if extent.x >= extent.y && extent.x >= extent.z {
            0
        } else if extent.y >= extent.z {
            1
        } else {
            2
        };
        let half = count / 2;
        let centers = &self.centers;
        self.order[begin as usize..(begin + count) as usize].select_nth_unstable_by(
            half as usize,
            |&a, &b| {
                centers[a as usize]
                    .at(axis)
                    .total_cmp(&centers[b as usize].at(axis))
            },
        );
        let left = self.build(begin, half);
        let right = self.build(begin + half, count - half);
        self.nodes[id as usize].left = left;
        self.nodes[id as usize].right = right;
        id
    }
    // Parent bounds depend only on the box and query; recheck the latest best
    // here after the first child returns.
    fn nearest(&self, id: u32, p: Vec3, best: &mut f64, bound: f64) {
        let node = &self.nodes[id as usize];
        if bound >= *best {
            return;
        }
        if node.count > 0 {
            for t in &self.triangles[node.begin as usize..(node.begin + node.count) as usize] {
                *best = min(*best, triangle_distance_squared(p, t));
            }
        } else {
            let l = self.nodes[node.left as usize].bounds.distance_squared(p);
            let r = self.nodes[node.right as usize].bounds.distance_squared(p);
            if l < r {
                self.nearest(node.left, p, best, l);
                self.nearest(node.right, p, best, r);
            } else {
                self.nearest(node.right, p, best, r);
                self.nearest(node.left, p, best, l);
            }
        }
    }
    /// `nearest`, keeping which triangle (in leaf order) is nearest.
    fn nearest_index(&self, id: u32, p: Vec3, best: &mut f64, index: &mut u32, bound: f64) {
        let node = &self.nodes[id as usize];
        if bound >= *best {
            return;
        }
        if node.count > 0 {
            let first = node.begin as usize;
            for (k, t) in self.triangles[first..first + node.count as usize]
                .iter()
                .enumerate()
            {
                let d = triangle_distance_squared(p, t);
                if d < *best {
                    *best = d;
                    *index = (first + k) as u32;
                }
            }
        } else {
            let l = self.nodes[node.left as usize].bounds.distance_squared(p);
            let r = self.nodes[node.right as usize].bounds.distance_squared(p);
            if l < r {
                self.nearest_index(node.left, p, best, index, l);
                self.nearest_index(node.right, p, best, index, r);
            } else {
                self.nearest_index(node.right, p, best, index, r);
                self.nearest_index(node.left, p, best, index, l);
            }
        }
    }
    /// Whether no triangle lies within `limit` of `p`.
    fn clear(&self, p: Vec3, limit: f64) -> bool {
        let mut best = limit * limit;
        self.nearest(0, p, &mut best, self.nodes[0].bounds.distance_squared(p));
        best >= limit * limit
    }
    /// Distance to the nearest triangle, or `limit` if none is closer.
    fn distance(&self, p: Vec3, limit: f64) -> f64 {
        let mut best = limit * limit;
        self.nearest(0, p, &mut best, self.nodes[0].bounds.distance_squared(p));
        best.sqrt()
    }
    fn intersections(&self, id: u32, x: f64, y: f64, hits: &mut Vec<Crossing>) {
        let node = &self.nodes[id as usize];
        if outside_xy(&node.bounds, x, y) {
            return;
        }
        if node.count == 0 {
            self.intersections(node.left, x, y, hits);
            self.intersections(node.right, x, y, hits);
            return;
        }
        self.leaf_crossings(node, x, y, hits);
    }
    /// A leaf's crossings of the +Z ray at (x, y), unmerged.
    fn leaf_crossings(&self, node: &Node, x: f64, y: f64, hits: &mut Vec<Crossing>) {
        for t in &self.triangles[node.begin as usize..(node.begin + node.count) as usize] {
            Self::crossing(t, x, y, hits);
        }
    }
    /// The +Z ray at (x, y) through `t`, if it crosses it.
    #[inline(always)]
    fn crossing(t: &Triangle, x: f64, y: f64, hits: &mut Vec<Crossing>) {
        let a = t.a;
        let ab = t.b - a;
        let ac = t.c - a;
        let det = ab.x * ac.y - ab.y * ac.x;
        if det == 0. {
            return; // A ray parallel to a triangle cannot cross it.
        }
        let dx = x - a.x;
        let dy = y - a.y;
        let u = (dx * ac.y - dy * ac.x) / det;
        let v = (ab.x * dy - ab.y * dx) / det;
        if u >= 0. && v >= 0. && u + v <= 1. {
            let z = a.z + u * ab.z + v * ac.z;
            // Only absorb interpolation roundoff at a shared edge.
            let precision = (a.z.abs() + (u * ab.z).abs() + (v * ac.z).abs()) * f64::EPSILON * 32.;
            hits.push(Crossing {
                z,
                precision,
                component: t.component,
                winding: if det > 0. { 1 } else { -1 },
            });
        }
    }
    /// `leaf_crossings` of the leaf's triangles that start no higher than
    /// `limit` (ScanIndex::scanline_below).
    fn leaf_crossings_below(
        &self,
        node: &Node,
        x: f64,
        y: f64,
        limit: f64,
        hits: &mut Vec<Crossing>,
    ) {
        for t in &self.triangles[node.begin as usize..(node.begin + node.count) as usize] {
            if t.a.z.min(t.b.z).min(t.c.z) <= limit {
                Self::crossing(t, x, y, hits);
            }
        }
    }
    /// Oriented crossings of the +Z ray at (x, y), merged per surface crossing.
    fn scanline(&self, x: f64, y: f64, hits: &mut Vec<Crossing>) {
        hits.clear();
        self.intersections(0, x, y, hits);
        merge_crossings(hits);
    }
}

/// How far above a depth a crossing that counts below it can come from
/// (ScanIndex::scanline_below), for a mesh within `bounds`: past a
/// crossing's rounding from its triangle's depths (a convex combination,
/// three rounded steps) and the tolerance it merges within (32 epsilons of
/// three of its terms, each at most twice the largest depth), many times
/// over.
fn below_margin(bounds: &Bounds) -> f64 {
    1024. * f64::EPSILON * (bounds.min.z.abs() + bounds.max.z.abs())
}

/// Whether (x, y) lies outside `bounds` in x or y, as a +Z ray misses them.
fn outside_xy(bounds: &Bounds, x: f64, y: f64) -> bool {
    x < bounds.min.x || x > bounds.max.x || y < bounds.min.y || y > bounds.max.y
}

/// Crossings in any order, merged per surface crossing and sorted by depth.
/// The result depends only on which crossings there are: their order
/// changes nothing.
fn merge_crossings(hits: &mut Vec<Crossing>) {
    hits.sort_by(|a, b| a.z.total_cmp(&b.z));
    let mut output = 0;
    let mut begin = 0;
    while begin < hits.len() {
        let z = hits[begin].z;
        let mut precision = hits[begin].precision;
        let mut end = begin + 1;
        while end < hits.len() && hits[end].z - z <= max(precision, hits[end].precision) {
            precision = max(precision, hits[end].precision);
            end += 1;
        }
        // Adjacent triangles can report one crossing twice; different
        // shells stay separate even at coincident depths.
        hits[begin..end].sort_by_key(|hit| hit.component);
        let mut first = begin;
        while first < end {
            let component = hits[first].component;
            let (mut positive, mut negative) = (false, false);
            let mut next = first;
            while next < end && hits[next].component == component {
                positive |= hits[next].winding > 0;
                negative |= hits[next].winding < 0;
                next += 1;
            }
            let winding = positive as i32 - negative as i32;
            if winding != 0 {
                hits[output] = Crossing {
                    z,
                    precision,
                    component,
                    winding,
                };
                output += 1;
            }
            first = next;
        }
        begin = end;
    }
    hits.truncate(output);
}

/// A BVH's leaves binned by their bounds in x and y, for the crossings of
/// +Z rays: a ray reads the leaves of its bin rather than walking the tree,
/// and tests each as the tree does (its bounds, then its triangles). The
/// tree reaches exactly the leaves whose bounds hold (x, y), since every
/// node's bounds hold its leaves', and a leaf's bounds lie in the bins they
/// overlap; so the crossings are the same set, and merge alike.
struct ScanIndex<'a> {
    bvh: &'a Bvh,
    min: [f64; 2],
    step: [f64; 2],
    counts: [usize; 2],
    /// Each bin's run of `leaves` (node ids), bin (ix, iy) at ix * ny + iy.
    starts: Vec<u32>,
    leaves: Vec<u32>,
}

impl<'a> ScanIndex<'a> {
    /// About one bin per leaf; coarser while leaves would fill more than
    /// 16 bins each on average. None for a tree with no extent in x or y.
    fn new(bvh: &'a Bvh) -> Option<Self> {
        let root = bvh.nodes.first()?.bounds;
        let (width, height) = (root.max.x - root.min.x, root.max.y - root.min.y);
        if !(width > 0. && height > 0. && width.is_finite() && height.is_finite()) {
            return None;
        }
        let leaves: Vec<u32> = (0..bvh.nodes.len() as u32)
            .filter(|&id| bvh.nodes[id as usize].count > 0)
            .collect();
        let mut target = leaves.len().max(1) as f64;
        loop {
            let nx = ((target * width / height).sqrt().round() as usize).clamp(1, 4096);
            let ny = ((target / nx as f64).round() as usize).clamp(1, 4096);
            let mut index = ScanIndex {
                bvh,
                min: [root.min.x, root.min.y],
                step: [width / nx as f64, height / ny as f64],
                counts: [nx, ny],
                starts: vec![0; nx * ny + 1],
                leaves: Vec::new(),
            };
            let span = |index: &ScanIndex, id: u32| {
                let bounds = &bvh.nodes[id as usize].bounds;
                (
                    index.bin(bounds.min.x, 0)..=index.bin(bounds.max.x, 0),
                    index.bin(bounds.min.y, 1)..=index.bin(bounds.max.y, 1),
                )
            };
            let total: usize = leaves
                .iter()
                .map(|&id| {
                    let (xs, ys) = span(&index, id);
                    xs.count() * ys.count()
                })
                .sum();
            if total > 16 * leaves.len() + 1024 && (nx > 1 || ny > 1) {
                target /= 4.;
                continue;
            }
            for &id in &leaves {
                let (xs, ys) = span(&index, id);
                for ix in xs {
                    for iy in ys.clone() {
                        index.starts[ix * ny + iy + 1] += 1;
                    }
                }
            }
            for bin in 0..nx * ny {
                index.starts[bin + 1] += index.starts[bin];
            }
            let mut next = index.starts.clone();
            index.leaves = vec![0; total];
            for &id in &leaves {
                let (xs, ys) = span(&index, id);
                for ix in xs {
                    for iy in ys.clone() {
                        let slot = &mut next[ix * ny + iy];
                        index.leaves[*slot as usize] = id;
                        *slot += 1;
                    }
                }
            }
            return Some(index);
        }
    }
    /// The bin holding `value` along an axis: monotone in `value`, so a
    /// value within a leaf's bounds falls in a bin they overlap.
    fn bin(&self, value: f64, axis: usize) -> usize {
        let at = ((value - self.min[axis]) / self.step[axis]).floor();
        if at > 0. {
            (at as usize).min(self.counts[axis] - 1)
        } else {
            0
        }
    }
    /// The crossings of `scanline` that can count below depth `below`: the
    /// leaves and triangles that start higher than `below + margin` are
    /// passed by. Crossings within a triangle's depths, rounded, merge only
    /// with those within their tolerance (`merge_crossings`); with `margin`
    /// past both (`below_margin`), whatever merges into a crossing below
    /// `below` is kept, and the winding below it is `scanline`'s.
    fn scanline_below(&self, x: f64, y: f64, below: f64, margin: f64, hits: &mut Vec<Crossing>) {
        hits.clear();
        let limit = below + margin;
        if !outside_xy(&self.bvh.nodes[0].bounds, x, y) {
            let bin = self.bin(x, 0) * self.counts[1] + self.bin(y, 1);
            for &id in &self.leaves[self.starts[bin] as usize..self.starts[bin + 1] as usize] {
                let node = &self.bvh.nodes[id as usize];
                if node.bounds.min.z <= limit && !outside_xy(&node.bounds, x, y) {
                    self.bvh.leaf_crossings_below(node, x, y, limit, hits);
                }
            }
        }
        merge_crossings(hits);
    }
    /// `Bvh::scanline`, the same crossings (what `scanline_below` is
    /// checked against).
    #[cfg(test)]
    fn scanline(&self, x: f64, y: f64, hits: &mut Vec<Crossing>) {
        hits.clear();
        if !outside_xy(&self.bvh.nodes[0].bounds, x, y) {
            let bin = self.bin(x, 0) * self.counts[1] + self.bin(y, 1);
            for &id in &self.leaves[self.starts[bin] as usize..self.starts[bin + 1] as usize] {
                let node = &self.bvh.nodes[id as usize];
                if !outside_xy(&node.bounds, x, y) {
                    self.bvh.leaf_crossings(node, x, y, hits);
                }
            }
        }
        merge_crossings(hits);
    }
}

/// A closed surface for the Hollower (hollow.rs): triangles validated as
/// conversions validate them, indexed for exact distances and Z crossings.
/// Shells that overlap bound their union only where they are outside each
/// other: distances are to those parts (`external_parts`), and crossings
/// count every triangle, as conversions do.
pub(crate) struct Surface {
    bvh: Bvh,
    /// Every triangle, when distances leave some out.
    scan: Option<Bvh>,
    pub(crate) min: [f64; 3],
    pub(crate) max: [f64; 3],
    hits: RefCell<Vec<Crossing>>,
}
impl Surface {
    pub(crate) fn new(xyz: &[f32]) -> Result<Surface, Error> {
        let (triangles, bounds) = read_mesh(xyz)?;
        let (min, max) = (
            [bounds.min.x, bounds.min.y, bounds.min.z],
            [bounds.max.x, bounds.max.y, bounds.max.z],
        );
        // One shell has no parts inside another; only more can.
        let first = triangles.first().map(|t| t.component);
        let shells = triangles.iter().any(|t| Some(t.component) != first);
        let (bvh, scan) = if shells {
            let all = Bvh::new(triangles.clone());
            match external_triangles(xyz, &triangles, &bounds, Some(&all)) {
                Some(outer) => (Bvh::new(outer), Some(all)),
                None => (all, None),
            }
        } else {
            (Bvh::new(triangles), None)
        };
        Ok(Surface {
            bvh,
            scan,
            min,
            max,
            hits: RefCell::new(Vec::new()),
        })
    }
    /// The distance to the nearest triangle, or `limit` if none is nearer.
    pub(crate) fn distance(&self, p: [f64; 3], limit: f64) -> f64 {
        self.bvh.distance(
            Vec3 {
                x: p[0],
                y: p[1],
                z: p[2],
            },
            limit,
        )
    }
    /// The distance to the nearest triangle, when one is nearer than
    /// `limit` (the same as `distance` gives then).
    pub(crate) fn distance_below(&self, p: [f64; 3], limit: f64) -> Option<f64> {
        let p = Vec3 {
            x: p[0],
            y: p[1],
            z: p[2],
        };
        let start = limit * limit;
        let mut best = start;
        self.bvh.nearest(
            0,
            p,
            &mut best,
            self.bvh.nodes[0].bounds.distance_squared(p),
        );
        (best < start).then(|| best.sqrt())
    }
    /// The nearest triangle within `limit` of `p` (an index for
    /// `distance_to`) and its distance.
    pub(crate) fn nearest(&self, p: [f64; 3], limit: f64) -> Option<(u32, f64)> {
        let p = Vec3 {
            x: p[0],
            y: p[1],
            z: p[2],
        };
        let (mut best, mut index) = (limit * limit, u32::MAX);
        self.bvh.nearest_index(
            0,
            p,
            &mut best,
            &mut index,
            self.bvh.nodes[0].bounds.distance_squared(p),
        );
        (index != u32::MAX).then(|| (index, best.sqrt()))
    }
    /// The distance from `p` to triangle `index` (from `nearest`).
    pub(crate) fn distance_to(&self, p: [f64; 3], index: u32) -> f64 {
        let p = Vec3 {
            x: p[0],
            y: p[1],
            z: p[2],
        };
        triangle_distance_squared(p, &self.bvh.triangles[index as usize]).sqrt()
    }
    /// Whether no triangle lies within `limit` of `p`.
    pub(crate) fn clear(&self, p: [f64; 3], limit: f64) -> bool {
        self.bvh.clear(
            Vec3 {
                x: p[0],
                y: p[1],
                z: p[2],
            },
            limit,
        )
    }
    /// Where the +Z ray at (x, y) crosses the surface, ascending, with each
    /// crossing's winding (as `grid_from_mesh` scans); false when they do not
    /// balance, as when the ray grazes an edge: try a nearby ray.
    pub(crate) fn crossings(&self, x: f64, y: f64, out: &mut Vec<(f64, i32)>) -> bool {
        let mut hits = self.hits.borrow_mut();
        self.scan
            .as_ref()
            .unwrap_or(&self.bvh)
            .scanline(x, y, &mut hits);
        out.clear();
        out.extend(hits.iter().map(|hit| (hit.z, hit.winding)));
        hits.iter().map(|hit| hit.winding).sum::<i32>() == 0
    }
    pub(crate) fn bytes(&self) -> usize {
        self.bvh.bytes()
            + self.scan.as_ref().map_or(0, Bvh::bytes)
            + self.hits.borrow().capacity() * std::mem::size_of::<Crossing>()
    }
    /// Whether some triangles lie inside other shells (and distances leave them out).
    pub(crate) fn buried(&self) -> bool {
        self.scan.is_some()
    }
}

/// Validated closed triangles: finite, nondegenerate, every edge shared by
/// exactly two oppositely wound faces, and a reliable enclosed volume.
///
/// Corners are welded by their bits, and edges matched, in hash tables
/// rather than by sorting (a 300k-triangle mesh: 130 ms natively, most of
/// it two sorts). Each triangle's `component` names its shell: triangles of
/// one shell share it, those of different shells differ. Only that is read
/// of it (crossings merge per shell), so which triangle names a shell does
/// not matter.
fn read_mesh(xyz: &[f32]) -> Result<(Vec<Triangle>, Bounds), Error> {
    let count = xyz.len() / 9;
    let mut vertices = crate::fasthash::Ids::<3>::new(count * 3, count / 2 + 16);
    let mut ids: Vec<u32> = Vec::with_capacity(count * 3);
    let mut triangles = Vec::with_capacity(count);
    let mut bounds = Bounds::default();
    for i in 0..count {
        let mut points = [Vec3::default(); 3];
        for (j, point) in points.iter_mut().enumerate() {
            let mut bits = [0u32; 3];
            let mut coordinates = [0f64; 3];
            for axis in 0..3 {
                let mut value = xyz[i * 9 + j * 3 + axis];
                if !value.is_finite() {
                    return Err(error(1, "Mesh contains a non-finite coordinate."));
                }
                if value == 0. {
                    value = 0.; // Weld -0 and +0 identically.
                }
                bits[axis] = value.to_bits();
                coordinates[axis] = value as f64;
            }
            ids.push(vertices.id(bits).0);
            *point = Vec3 {
                x: coordinates[0],
                y: coordinates[1],
                z: coordinates[2],
            };
            bounds.include(*point);
        }
        let [a, b, c] = points;
        let normal = cross(b - a, c - a);
        if !(dot(normal, normal) > 0.) {
            return Err(error(1, "Mesh contains a degenerate triangle."));
        }
        triangles.push(Triangle::new([a, b, c]));
    }
    drop(vertices);
    // Each edge by its two vertices: how many faces run it, the sum of
    // their directions along it, and the first of them. Faces sharing an
    // edge are one shell.
    let mut edges = crate::fasthash::Ids::<2>::new(count * 3, count * 3 / 2 + 16);
    let mut runs: Vec<(u32, i32, u32)> = Vec::with_capacity(count * 3 / 2 + 16);
    let mut components: Vec<u32> = (0..count as u32).collect();
    fn root(components: &mut [u32], mut face: u32) -> u32 {
        while components[face as usize] != face {
            components[face as usize] = components[components[face as usize] as usize];
            face = components[face as usize];
        }
        face
    }
    for i in 0..count {
        for j in 0..3 {
            let (a, b) = (ids[i * 3 + j], ids[i * 3 + (j + 1) % 3]);
            let direction = if a < b { 1 } else { -1 };
            let (edge, new) = edges.id([a.min(b), a.max(b)]);
            if new {
                runs.push((1, direction, i as u32));
                continue;
            }
            let run = &mut runs[edge as usize];
            run.0 += 1;
            run.1 += direction;
            let (first, second) = (
                root(&mut components, run.2),
                root(&mut components, i as u32),
            );
            components[second as usize] = first;
        }
    }
    if runs.iter().any(|&(faces, turn, _)| faces != 2 || turn != 0) {
        return Err(error(
            3,
            "Mesh must be closed and consistently wound: each edge needs two opposite faces.",
        ));
    }
    drop((edges, runs, ids));
    for (i, triangle) in triangles.iter_mut().enumerate() {
        triangle.component = root(&mut components, i as u32);
    }
    // Edge manifold validation is intentionally focused; it does not prove that
    // a mesh has no self-intersections or point-touching shells.
    let center = (bounds.min + bounds.max) * 0.5;
    let mut volume6 = 0.;
    for t in &triangles {
        volume6 += dot(t.a - center, cross(t.b - center, t.c - center));
    }
    let extent = bounds.max - bounds.min;
    let box_volume = extent.x * extent.y * extent.z;
    if !(box_volume > 0.) || volume6.abs() < box_volume * 1e-12 {
        return Err(error(1, "Mesh has no reliable enclosed volume."));
    }
    Ok((triangles, bounds))
}

// --------------------------------------------------------------------------
// Grids

/// A serialized grid, read in place.
///
/// Layout (little endian): a 128-byte header, then one u32 per 8^3 block
/// (a leaf index, or TILE_INSIDE / TILE_OUTSIDE), then 512 floats per leaf.
/// Leaf voxels are ordered x * 64 + y * 8 + z within the block.
pub struct Grid<'a> {
    dims: [i32; 3],
    blocks: [i32; 3],
    band: f32,
    origin: [f64; 3],
    voxel: f64,
    inverse: f64,
    active: [[i32; 3]; 2],
    /// Its values are its shape's own distances, kept as they are (a Cage's:
    /// samples.rs), not a converted mesh's estimate of its triangles'.
    kept: bool,
    table: Values<'a, u32>,
    leaves: Values<'a, f32>,
}

/// Aligned buffers are read in place; anything else is copied once.
enum Values<'a, T> {
    Borrowed(&'a [T]),
    Owned(Vec<T>),
}
impl<T> std::ops::Deref for Values<'_, T> {
    type Target = [T];
    fn deref(&self) -> &[T] {
        match self {
            Values::Borrowed(values) => values,
            Values::Owned(values) => values,
        }
    }
}
fn words<T: Copy>(bytes: &[u8], read: fn([u8; 4]) -> T) -> Values<'_, T> {
    // SAFETY: u32 and f32 have no invalid bit patterns; align_to only yields
    // a middle slice of correctly aligned, fully contained elements.
    let (head, middle, tail) = unsafe { bytes.align_to::<T>() };
    if head.is_empty() && tail.is_empty() && cfg!(target_endian = "little") {
        Values::Borrowed(middle)
    } else {
        Values::Owned(
            bytes
                .as_chunks::<4>()
                .0
                .iter()
                .map(|chunk| read(*chunk))
                .collect(),
        )
    }
}

fn header_i32(bytes: &[u8], at: usize) -> i32 {
    i32::from_le_bytes(bytes[at..at + 4].try_into().unwrap())
}
fn header_f64(bytes: &[u8], at: usize) -> f64 {
    f64::from_le_bytes(bytes[at..at + 8].try_into().unwrap())
}

impl<'a> Grid<'a> {
    pub fn read(bytes: &'a [u8]) -> Result<Grid<'a>, Error> {
        let invalid = error(1, "Expected one serialized Esper distance grid.");
        if bytes.len() < HEADER_BYTES
            || header_i32(bytes, 0) as u32 != GRID_MAGIC
            || header_i32(bytes, 4) != 1
        {
            return Err(invalid);
        }
        let dims = [
            header_i32(bytes, 8),
            header_i32(bytes, 12),
            header_i32(bytes, 16),
        ];
        let leaf_count = header_i32(bytes, 20);
        let band = f32::from_le_bytes(bytes[24..28].try_into().unwrap());
        let flags = header_i32(bytes, 28) as u32;
        let origin = [
            header_f64(bytes, 32),
            header_f64(bytes, 40),
            header_f64(bytes, 48),
        ];
        let voxel = header_f64(bytes, 56);
        let active = [
            [
                header_i32(bytes, 64),
                header_i32(bytes, 68),
                header_i32(bytes, 72),
            ],
            [
                header_i32(bytes, 76),
                header_i32(bytes, 80),
                header_i32(bytes, 84),
            ],
        ];
        if dims.iter().any(|&n| !(1..=4096).contains(&n))
            || leaf_count < 0
            || !(band > 0.)
            || !(voxel > 0.)
            || !voxel.is_finite()
        {
            return Err(invalid);
        }
        let blocks = dims.map(|n| (n + 7) / 8);
        let block_count = blocks.iter().map(|&n| n as usize).product::<usize>();
        let table_end = HEADER_BYTES + block_count * 4;
        let end = table_end + leaf_count as usize * 2048;
        if bytes.len() < end {
            return Err(invalid);
        }
        let table = words(&bytes[HEADER_BYTES..table_end], u32::from_le_bytes);
        if table
            .iter()
            .any(|&entry| entry < TILE_INSIDE && entry >= leaf_count as u32)
        {
            return Err(invalid);
        }
        Ok(Grid {
            dims,
            blocks,
            band,
            origin,
            voxel,
            inverse: 1.0 / voxel,
            active,
            kept: flags & samples::KEPT != 0,
            table,
            leaves: words(&bytes[table_end..end], f32::from_le_bytes),
        })
    }

    /// A copy that owns its values, for grids kept between calls.
    pub fn into_owned(self) -> Grid<'static> {
        let own = |values: Values<'_, u32>| Values::Owned(values.to_vec());
        Grid {
            dims: self.dims,
            blocks: self.blocks,
            band: self.band,
            origin: self.origin,
            voxel: self.voxel,
            inverse: self.inverse,
            active: self.active,
            kept: self.kept,
            table: own(self.table),
            leaves: Values::Owned(self.leaves.to_vec()),
        }
    }

    /// Whether its values are its shape's own distances, kept as they are
    /// (samples.rs): nothing measured from triangles replaces them.
    pub fn kept(&self) -> bool {
        self.kept
    }

    /// The stored value at an index; +band outside the sampled domain.
    fn value(&self, x: i32, y: i32, z: i32) -> f32 {
        if x < 0 || y < 0 || z < 0 || x >= self.dims[0] || y >= self.dims[1] || z >= self.dims[2] {
            return self.band;
        }
        let block = (((x >> 3) * self.blocks[1] + (y >> 3)) * self.blocks[2] + (z >> 3)) as usize;
        match self.table[block] {
            TILE_OUTSIDE => self.band,
            TILE_INSIDE => -self.band,
            leaf => {
                self.leaves
                    [leaf as usize * 512 + (((x & 7) << 6) | ((y & 7) << 3) | (z & 7)) as usize]
            }
        }
    }

    /// Its voxel, in its own units.
    pub(crate) fn voxel(&self) -> f64 {
        self.voxel
    }

    /// Trilinear interpolation of the stored values.
    pub fn sample(&self, p: [f32; 3]) -> f32 {
        // World to index: (p - origin) * (1 / voxel), in double precision.
        let q = [0, 1, 2].map(|axis| (p[axis] as f64 - self.origin[axis]) * self.inverse);
        // Avoid undefined float-to-int conversion for remote query points.
        if q.iter().any(|value| value.abs() > 1e9) {
            return self.band;
        }
        let (x, y, z) = (
            q[0].floor() as i32,
            q[1].floor() as i32,
            q[2].floor() as i32,
        );
        let (tx, ty, tz) = (q[0] - x as f64, q[1] - y as f64, q[2] - z as f64);
        let corners = self.corners(x, y, z);
        let mut value = 0f64;
        for dx in 0..2 {
            for dy in 0..2 {
                for dz in 0..2 {
                    let corner = corners[(dx * 4 + dy * 2 + dz) as usize] as f64;
                    value += corner
                        * if dx == 1 { tx } else { 1. - tx }
                        * if dy == 1 { ty } else { 1. - ty }
                        * if dz == 1 { tz } else { 1. - tz };
                }
            }
        }
        value as f32
    }

    /// The stored values at the 8 corners of the cell from (x, y, z), in
    /// `value`'s order (dx, then dy, then dz): read with one look into the
    /// table when the cell lies inside one block, as it mostly does.
    fn corners(&self, x: i32, y: i32, z: i32) -> [f32; 8] {
        let inside = x >= 0
            && y >= 0
            && z >= 0
            && x + 1 < self.dims[0]
            && y + 1 < self.dims[1]
            && z + 1 < self.dims[2];
        if inside && x & 7 < 7 && y & 7 < 7 && z & 7 < 7 {
            let block =
                (((x >> 3) * self.blocks[1] + (y >> 3)) * self.blocks[2] + (z >> 3)) as usize;
            match self.table[block] {
                TILE_OUTSIDE => return [self.band; 8],
                TILE_INSIDE => return [-self.band; 8],
                leaf => {
                    let base =
                        leaf as usize * 512 + (((x & 7) << 6) | ((y & 7) << 3) | (z & 7)) as usize;
                    let at = |offset: usize| self.leaves[base + offset];
                    return [at(0), at(1), at(8), at(9), at(64), at(65), at(72), at(73)];
                }
            }
        }
        let mut corners = [0f32; 8];
        for (i, corner) in corners.iter_mut().enumerate() {
            let (dx, dy, dz) = ((i >> 2) as i32, ((i >> 1) & 1) as i32, (i & 1) as i32);
            *corner = self.value(x + dx, y + dy, z + dz);
        }
        corners
    }

    /// The x component of index-to-world for one voxel: (voxel + origin) - origin.
    fn voxel_size(&self) -> f64 {
        (self.voxel + self.origin[0]) - self.origin[0]
    }

    /// [active world bbox minimum XYZ, maximum XYZ, voxel size, band distance].
    /// Whether any node of the grid lies inside (a value below zero). A
    /// converted mesh with none has no surface at its detail: its features
    /// are all thinner than its voxels.
    pub fn encloses(&self) -> bool {
        let [_, by, bz] = self.blocks;
        (0..self.table.len()).any(|block| match self.table[block] {
            TILE_INSIDE => true,
            TILE_OUTSIDE => false,
            leaf => {
                let (block, values) = (block as i32, &self.leaves[leaf as usize * 512..][..512]);
                let corner = [block / (by * bz) * 8, block / bz % by * 8, block % bz * 8];
                values.iter().enumerate().any(|(i, &value)| {
                    let at = [i as i32 >> 6, (i as i32 >> 3) & 7, i as i32 & 7];
                    value < 0. && (0..3).all(|axis| corner[axis] + at[axis] < self.dims[axis])
                })
            }
        })
    }

    pub fn meta(&self) -> [f32; 8] {
        let mut output = [0f32; 8];
        for axis in 0..3 {
            output[axis] =
                (self.active[0][axis] as f64).mul_add(self.voxel, self.origin[axis]) as f32;
            output[axis + 3] =
                ((self.active[1][axis] + 1) as f64).mul_add(self.voxel, self.origin[axis]) as f32;
        }
        output[6] = self.voxel_size() as f32;
        output[7] = self.band;
        output
    }

    /// The stored values as a 3D texture for the GPU display
    /// (src/sdf-raymarch.ts): every `stride`-th node of the domain from its
    /// first, the stride the smallest that keeps to `max_texels` in all and
    /// `max_count` along each axis, and one node more on each side, which holds +band as `value` answers beyond the
    /// domain (so a texture clamped at its edge interpolates as `sample`
    /// does). X varies fastest; each texel is its value over the band, as a
    /// half float. Eight floats come first: the first texel's node position,
    /// the spacing between texels, the texel counts along x, y and z, and the
    /// band.
    pub fn texture(&self, max_texels: usize, max_count: i32) -> Vec<u8> {
        let counts = |stride: i32| self.dims.map(|n| (n - 1 + stride - 1) / stride + 3);
        let texels = |stride: i32| {
            counts(stride)
                .iter()
                .map(|&n| n as usize)
                .product::<usize>()
        };
        let fits = |stride: i32| {
            texels(stride) <= max_texels && counts(stride).iter().all(|&n| n <= max_count)
        };
        let mut stride = 1;
        while !fits(stride) && stride < 4096 {
            stride += 1;
        }
        let (counts, spacing) = (counts(stride), self.voxel * stride as f64);
        let mut output = Vec::with_capacity(32 + texels(stride) * 2);
        for axis in 0..3 {
            output.extend(((self.origin[axis] - spacing) as f32).to_le_bytes());
        }
        output.extend((spacing as f32).to_le_bytes());
        for count in counts {
            output.extend((count as f32).to_le_bytes());
        }
        output.extend(self.band.to_le_bytes());
        // Texel t holds node (t - 1) * stride.
        let node = |t: i32| (t - 1) * stride;
        for z in 0..counts[2] {
            for y in 0..counts[1] {
                for x in 0..counts[0] {
                    let value = self.value(node(x), node(y), node(z)) / self.band;
                    output.extend(half_bits(value).to_le_bytes());
                }
            }
        }
        output
    }
}

/// The IEEE 754 half float nearest `value` (ties to even), as its bits: the
/// GPU display's textures hold them (`Grid::texture`).
pub fn half_bits(value: f32) -> u16 {
    let bits = value.to_bits();
    let sign = ((bits >> 16) & 0x8000) as u16;
    let exponent = ((bits >> 23) & 0xff) as i32;
    let fraction = bits & 0x7f_ffff;
    if exponent == 0xff {
        // Infinity stays infinite; any NaN becomes a quiet NaN.
        return sign | 0x7c00 | if fraction != 0 { 0x0200 } else { 0 };
    }
    // The half's biased exponent; at or above 31 the value overflows.
    let biased = exponent - 127 + 15;
    if biased >= 0x1f {
        return sign | 0x7c00;
    }
    // The significand with its leading one shifts right into the half's ten
    // fraction bits (and its leading one), further for a subnormal half; a
    // Float32 subnormal is far below the smallest half and rounds to zero.
    let shift = if biased > 0 { 13 } else { 14 - biased };
    if exponent == 0 || shift > 24 {
        return sign;
    }
    let significand = fraction | 0x80_0000;
    let shift = shift as u32;
    let kept = significand >> shift;
    let rest = significand & ((1 << shift) - 1);
    let halfway = 1 << (shift - 1);
    let rounded = kept + u32::from(rest > halfway || rest == halfway && kept & 1 == 1);
    // A normal half: the exponent, plus the fraction (a carry out of it
    // moves to the next exponent, up to infinity). A subnormal: the fraction
    // (a carry makes it the smallest normal).
    let magnitude = if biased > 0 {
        ((biased as u32) << 10) + rounded - 0x400
    } else {
        rounded
    };
    sign | magnitude as u16
}

fn parameters_valid(voxel_size: f32, band_voxels: i32) -> bool {
    voxel_size.is_finite()
        && voxel_size as f64 >= 1.0 / f32::MAX as f64
        && (2..=16).contains(&band_voxels)
        && voxel_size as f64 * band_voxels as f64 <= f32::MAX as f64
}

/// Convert a closed mesh to a narrow-band signed distance grid. Distances are
/// exact within `band_voxels` voxels of the surface; beyond it values are
/// ±band, negative inside by nonzero winding.
/// The parts of a source mesh's triangles that bound the union from outside.
/// A triangle whose faces both border solid interior, at the center and at
/// six points pulled toward the corners, and that lies inside the other
/// shells by each of its corners, lies inside the union (eye-socket caps,
/// eyeball backs) and is dropped. One only partly inside (where an eyeball
/// passes through the head, or a coarse shell's corners poke through
/// another) is split at its edge midpoints, again and again down to 1/512 of
/// the mesh's size, and only its parts outside are kept (the smallest pieces
/// judged by the seven points alone). Distances to buried parts would carve
/// phantom grooves, seal bubbles under smooth operators and pull the surface
/// where shells meet (the jagged ring around Suzanne's eyes); the
/// inside/outside winding always uses every triangle. None when nothing is
/// dropped or split; with the decisions that give them (`external_decisions`).
fn external_parts(
    all: &Bvh,
    triangles: &[Triangle],
    bounds: &Bounds,
) -> (Vec<u8>, Option<Vec<Triangle>>) {
    // The index goes before the parts are listed beside it.
    let decisions = {
        let index = ScanIndex::new(all);
        external_decisions(all, index.as_ref(), triangles, bounds, 0..triangles.len())
    };
    // Its own decisions always replay; were they ever refused, every
    // triangle would count, as for a mesh of one shell.
    let parts = replay_external(triangles, &decisions).unwrap_or(None);
    (decisions, parts)
}

/// `external_parts` with its rays cast by `index` where given, else by the
/// tree: the same crossings either way.
#[cfg(test)]
fn external_parts_by(
    all: &Bvh,
    index: Option<&ScanIndex>,
    triangles: &[Triangle],
    bounds: &Bounds,
) -> Option<Vec<Triangle>> {
    let decisions = external_decisions(all, index, triangles, bounds, 0..triangles.len());
    // Its own decisions always replay; were they ever refused, every
    // triangle would count, as for a mesh of one shell.
    replay_external(triangles, &decisions).unwrap_or(None)
}

/// What `external_parts` does with a triangle, or a piece of one.
const KEPT: u8 = 0;
const LEFT_OUT: u8 = 1;
const SPLIT: u8 = 2;

/// `external_parts`' decisions for `triangles[range]`: one for each
/// triangle and each piece of one, in the order it visits them. Any
/// instance can make those of some triangles: `replay_external` gives the
/// parts from all of them.
fn external_decisions(
    all: &Bvh,
    index: Option<&ScanIndex>,
    triangles: &[Triangle],
    bounds: &Bounds,
    range: std::ops::Range<usize>,
) -> Vec<u8> {
    let extent = bounds.max - bounds.min;
    let size = dot(extent, extent).sqrt();
    let offset = 1e-4 * size;
    let finest = size / 512.;
    let mut hits = Vec::new();
    let margin = below_margin(bounds);
    // The winding at `p` of every shell but `own` (of all of them for None).
    let mut winding = |p: Vec3, own: Option<u32>| {
        let (x, y) = (p.x + offset * 1.414213562e-3, p.y + offset * 1.732050808e-3);
        match index {
            // Only crossings that can lie below the probe count.
            Some(index) => index.scanline_below(x, y, p.z, margin, &mut hits),
            None => all.scanline(x, y, &mut hits),
        }
        hits.iter()
            .filter(|hit| hit.z < p.z && Some(hit.component) != own)
            .map(|hit| hit.winding)
            .sum::<i32>()
    };
    let mut decisions = Vec::with_capacity(range.len());
    let mut stack: Vec<(Triangle, u32)> = Vec::new();
    for triangle in &triangles[range] {
        let normal = cross(triangle.b - triangle.a, triangle.c - triangle.a);
        let normal = normal * (1.0 / dot(normal, normal).sqrt());
        stack.push((*triangle, 0));
        while let Some((t, depth)) = stack.pop() {
            let center = t.center();
            let toward = |v: Vec3, f: f64| center + (v - center) * f;
            let probes = [
                center,
                toward(t.a, 0.5),
                toward(t.b, 0.5),
                toward(t.c, 0.5),
                toward(t.a, 0.9),
                toward(t.b, 0.9),
                toward(t.c, 0.9),
            ];
            let buried = probes
                .iter()
                .filter(|&&p| {
                    winding(p + normal * offset, None) != 0
                        && winding(p - normal * offset, None) != 0
                })
                .count();
            let longest = [t.b - t.a, t.c - t.b, t.a - t.c]
                .iter()
                .map(|e| dot(*e, *e))
                .fold(0., f64::max)
                .sqrt();
            let smallest = depth >= 10 || longest <= finest;
            // Buried at all seven, a piece can still reach out of the union
            // at a corner, past the probes nearest it (a coarse shell's
            // corners poking through another), and the distances to that
            // part of the boundary would go with it, overstated there. One
            // that can still be split is left out only when, by each of its
            // corners, it lies inside the other shells: one ray a corner, a
            // hundredth of the way in, so that a corner lying on another
            // shell's face is judged off that face.
            if buried == probes.len()
                && (smallest
                    || [t.a, t.b, t.c]
                        .into_iter()
                        .all(|v| winding(toward(v, 0.99), Some(t.component)) != 0))
            {
                decisions.push(LEFT_OUT);
                continue;
            }
            if buried == 0 || smallest {
                decisions.push(KEPT);
                continue;
            }
            decisions.push(SPLIT);
            for piece in quarters(&t) {
                stack.push((piece, depth + 1));
            }
        }
    }
    decisions
}

/// A triangle's four pieces, split at its edges' midpoints, in the order
/// `external_parts` puts them on its stack.
fn quarters(t: &Triangle) -> [Triangle; 4] {
    let (ab, bc, ca) = ((t.a + t.b) * 0.5, (t.b + t.c) * 0.5, (t.c + t.a) * 0.5);
    [[t.a, ab, ca], [ab, t.b, bc], [ca, bc, t.c], [ab, bc, ca]].map(|[a, b, c]| Triangle {
        a,
        b,
        c,
        component: t.component,
    })
}

/// The outer parts `external_parts` gives for `triangles`, from its
/// decisions for all of them; refused for decisions that do not fit them.
fn replay_external(
    triangles: &[Triangle],
    decisions: &[u8],
) -> Result<Option<Vec<Triangle>>, Error> {
    // Counted first, so that a mesh with nothing left out or split makes
    // no list, and any other a list of exactly its parts: one grown as
    // they came held twice the triangles at its last doubling.
    let (kept, changed) = replayed_parts(triangles.len(), decisions)?;
    if !changed || kept == 0 {
        return Ok(None);
    }
    let mut out = Vec::with_capacity(kept);
    let mut next = decisions.iter();
    let mut stack: Vec<(Triangle, u32)> = Vec::new();
    for triangle in triangles {
        stack.push((*triangle, 0));
        while let Some((t, depth)) = stack.pop() {
            match next.next() {
                Some(&KEPT) => out.push(t),
                Some(&SPLIT) => {
                    for piece in quarters(&t) {
                        stack.push((piece, depth + 1));
                    }
                }
                _ => {}
            }
        }
    }
    Ok(Some(out))
}

/// How many parts `decisions` keep of a mesh of `count` triangles, and
/// whether they leave out or split any; refused for decisions that do not
/// fit that many (`replay_external`, which this walks without the parts).
fn replayed_parts(count: usize, decisions: &[u8]) -> Result<(usize, bool), Error> {
    let misfit = || error(1, "The mesh's outer parts were decided for another mesh.");
    let (mut kept, mut changed, mut next) = (0, false, decisions.iter());
    // The depths of a triangle's pieces yet to be decided; the next
    // triangle starts once they all are.
    let (mut stack, mut left): (Vec<u32>, usize) = (Vec::new(), count);
    loop {
        let depth = match stack.pop() {
            Some(depth) => depth,
            None if left > 0 => {
                left -= 1;
                0
            }
            None => break,
        };
        match next.next() {
            Some(&KEPT) => kept += 1,
            Some(&LEFT_OUT) => changed = true,
            Some(&SPLIT) if depth < 10 => {
                changed = true;
                stack.extend([depth + 1; 4]);
            }
            _ => return Err(misfit()),
        }
    }
    if next.next().is_some() {
        return Err(misfit());
    }
    Ok((kept, changed))
}

/// A source mesh's outer parts (see `external_parts`), or None when that is
/// the whole mesh. They are cached by mesh contents, so the work runs once per
/// mesh, not per pose. `all` is a BVH over every triangle when the caller has
/// one.
fn external_triangles(
    xyz: &[f32],
    triangles: &[Triangle],
    bounds: &Bounds,
    all: Option<&Bvh>,
) -> Option<Vec<Triangle>> {
    if let Some((_, parts)) = cached_shell(xyz) {
        return parts.as_ref().clone();
    }
    let built;
    let all = match all {
        Some(all) => all,
        None => {
            built = Bvh::new(triangles.to_vec());
            &built
        }
    };
    let (decisions, parts) = external_parts(all, triangles, bounds);
    remember_shell(xyz, decisions, parts.clone());
    parts
}

/// The cached decisions and parts of `xyz`, made the newest.
#[allow(clippy::type_complexity)]
fn cached_shell(xyz: &[f32]) -> Option<(std::rc::Rc<Vec<u8>>, std::rc::Rc<Option<Vec<Triangle>>>)> {
    SHELLS.with(|shells| {
        let mut shells = shells.borrow_mut();
        let position = shells
            .iter()
            .position(|shell| shell.source.as_slice() == xyz)?;
        let shell = shells.remove(position);
        let found = (shell.decisions.clone(), shell.parts.clone());
        shells.push(shell);
        Some(found)
    })
}

fn remember_shell(xyz: &[f32], decisions: Vec<u8>, parts: Option<Vec<Triangle>>) {
    const SHELL_CACHE_LIMIT: usize = 16 * 1024 * 1024;
    SHELLS.with(|shells| {
        let mut shells = shells.borrow_mut();
        shells.push(Shell {
            source: xyz.to_vec(),
            decisions: std::rc::Rc::new(decisions),
            parts: std::rc::Rc::new(parts),
        });
        while shells.len() > 1 && shell_bytes(&shells) > SHELL_CACHE_LIMIT {
            shells.remove(0);
        }
    });
}

fn shell_bytes(shells: &[Shell]) -> usize {
    shells
        .iter()
        .map(|shell| {
            shell.source.capacity() * 4
                + shell.decisions.capacity()
                + shell.parts.as_ref().as_ref().map_or(0, |parts| {
                    parts.capacity() * std::mem::size_of::<Triangle>()
                })
        })
        .sum()
}

/// A mesh's coordinates as one number, so a record of its external
/// decisions is never replayed for another mesh.
fn mesh_hash(xyz: &[f32]) -> u64 {
    xyz.iter().fold(0xcbf2_9ce4_8422_2325u64, |hash, value| {
        (hash ^ value.to_bits() as u64).wrapping_mul(0x0000_0100_0000_01b3)
    })
}

const EXTERNAL_RUN_MAGIC: u32 = 0x5045_4a53; // "SJEP"
const EXTERNAL_MAGIC: u32 = 0x4445_4a53; // "SJED"

/// What `external_parts` decides for a source mesh's triangles, cut into
/// `parts` equal runs, in runs `first`, `first + step` and so on, each
/// serialized; so that several instances share the work, and
/// `join_external_runs` makes one record of all of them.
pub fn external_runs(
    xyz: &[f32],
    first: usize,
    step: usize,
    parts: usize,
) -> Result<Vec<u8>, Error> {
    if step == 0 || parts == 0 || parts > u32::MAX as usize {
        return Err(error(1, "Choose a positive count of classification runs."));
    }
    // The conversion that follows reads the mesh and builds this tree again:
    // they are kept for it (`ReadMesh`), and taken from an earlier run here.
    let ReadMesh {
        source,
        triangles,
        bounds,
        all,
    } = match take_read(xyz) {
        Some(read) => read,
        None => {
            let (triangles, bounds) = read_mesh(xyz)?;
            let all = Bvh::new(triangles.clone());
            ReadMesh {
                source: xyz.to_vec(),
                triangles,
                bounds,
                all,
            }
        }
    };
    let index = ScanIndex::new(&all);
    let (count, hash) = (triangles.len(), mesh_hash(xyz));
    let mut output = Vec::new();
    let mut part = first;
    while part < parts {
        let range = count * part / parts..count * (part + 1) / parts;
        let decisions = external_decisions(&all, index.as_ref(), &triangles, &bounds, range);
        output.extend(EXTERNAL_RUN_MAGIC.to_le_bytes());
        output.extend((count as u32).to_le_bytes());
        output.extend(hash.to_le_bytes());
        output.extend((parts as u32).to_le_bytes());
        output.extend((part as u32).to_le_bytes());
        output.extend((decisions.len() as u32).to_le_bytes());
        output.extend(decisions);
        part += step;
    }
    drop(index);
    READ.with(|read| {
        *read.borrow_mut() = Some(ReadMesh {
            source,
            triangles,
            bounds,
            all,
        })
    });
    Ok(output)
}

/// One record of a mesh's external decisions, from every run
/// `external_runs` made of it, concatenated in any order; refused unless
/// they are of one mesh and cover it once.
pub fn join_external_runs(bytes: &[u8]) -> Result<Vec<u8>, Error> {
    let refused = || error(1, "The classification runs do not cover one mesh once.");
    let word = |at: usize| -> Result<u32, Error> {
        Ok(u32::from_le_bytes(
            bytes
                .get(at..at + 4)
                .ok_or_else(refused)?
                .try_into()
                .unwrap(),
        ))
    };
    let mut runs: Vec<(u32, &[u8])> = Vec::new();
    let (mut shape, mut at) = (None, 0);
    while at < bytes.len() {
        if word(at)? != EXTERNAL_RUN_MAGIC {
            return Err(refused());
        }
        let hash = u64::from_le_bytes(
            bytes
                .get(at + 8..at + 16)
                .ok_or_else(refused)?
                .try_into()
                .unwrap(),
        );
        let this = (word(at + 4)?, hash, word(at + 16)?);
        if *shape.get_or_insert(this) != this {
            return Err(refused());
        }
        let (part, length) = (word(at + 20)?, word(at + 24)? as usize);
        let decisions = bytes.get(at + 28..at + 28 + length).ok_or_else(refused)?;
        runs.push((part, decisions));
        at += 28 + length;
    }
    let (count, hash, parts) = shape.ok_or_else(refused)?;
    runs.sort_by_key(|run| run.0);
    if runs.len() != parts as usize || runs.iter().enumerate().any(|(i, run)| run.0 != i as u32) {
        return Err(refused());
    }
    let mut record = Vec::with_capacity(16 + runs.iter().map(|run| run.1.len()).sum::<usize>());
    record.extend(EXTERNAL_MAGIC.to_le_bytes());
    record.extend(count.to_le_bytes());
    record.extend(hash.to_le_bytes());
    for (_, decisions) in runs {
        record.extend(decisions);
    }
    Ok(record)
}

/// This instance's record of a source mesh's external decisions (as
/// `join_external_runs` makes one), when it holds them.
pub fn known_external(xyz: &[f32]) -> Option<Vec<u8>> {
    let (decisions, _) = cached_shell(xyz)?;
    let mut record = Vec::with_capacity(16 + decisions.len());
    record.extend(EXTERNAL_MAGIC.to_le_bytes());
    record.extend(((xyz.len() / 9) as u32).to_le_bytes());
    record.extend(mesh_hash(xyz).to_le_bytes());
    record.extend(decisions.iter());
    Some(record)
}

/// Take another instance's record of `xyz`'s external decisions, unless
/// this one holds them already: replayed and cached, as if decided here.
fn remember_external(xyz: &[f32], triangles: &[Triangle], record: &[u8]) -> Result<(), Error> {
    if cached_shell(xyz).is_some() {
        return Ok(());
    }
    let misfit = || error(1, "The mesh's outer parts were decided for another mesh.");
    if record.len() < 16
        || record[0..4] != EXTERNAL_MAGIC.to_le_bytes()
        || record[4..8] != (triangles.len() as u32).to_le_bytes()
        || record[8..16] != mesh_hash(xyz).to_le_bytes()
    {
        return Err(misfit());
    }
    let decisions = record[16..].to_vec();
    let parts = replay_external(triangles, &decisions)?;
    remember_shell(xyz, decisions, parts);
    Ok(())
}

impl Bvh {
    /// Bytes held: triangles, nodes and any build order still kept.
    pub(crate) fn bytes(&self) -> usize {
        self.triangles.capacity() * std::mem::size_of::<Triangle>()
            + self.nodes.capacity() * std::mem::size_of::<Node>()
            + self.order.capacity() * 4
            + self.centers.capacity() * std::mem::size_of::<Vec3>()
            + self
                .smooth
                .get()
                .map_or(0, |normals| normals.capacity() * 36)
    }
    /// Smooth normals at each triangle's corners: the faces around the corner's
    /// vertex that turn less than 60 degrees from this face, weighted by their
    /// angle there. An auto-smooth, so a box keeps its hard edges.
    fn smooth_normals(&self) -> &[[f32; 9]] {
        self.smooth.get_or_init(|| {
            let limit = 60f64.to_radians().cos();
            let unit = |n: Vec3| {
                let length = dot(n, n).sqrt();
                if length > 0. && length.is_finite() {
                    n * (1. / length)
                } else {
                    Vec3::default()
                }
            };
            let faces: Vec<Vec3> = self
                .triangles
                .iter()
                .map(|t| unit(cross(t.b - t.a, t.c - t.a)))
                .collect();
            // Corners around each welded vertex, flat: vertex v's corners
            // are `around[start[v]..start[v + 1]]` (triangle, angle there).
            let mut ids: crate::fasthash::FastMap<[u64; 3], u32> = Default::default();
            let mut vertex = vec![[0u32; 3]; self.triangles.len()];
            let mut angles = vec![[0f64; 3]; self.triangles.len()];
            for (t, triangle) in self.triangles.iter().enumerate() {
                let points = [triangle.a, triangle.b, triangle.c];
                for c in 0..3 {
                    let p = points[c];
                    let next = ids.len() as u32;
                    vertex[t][c] = *ids
                        .entry([p.x.to_bits(), p.y.to_bits(), p.z.to_bits()])
                        .or_insert(next);
                    let (u, w) = (points[(c + 1) % 3] - p, points[(c + 2) % 3] - p);
                    let lengths = dot(u, u).sqrt() * dot(w, w).sqrt();
                    angles[t][c] = if lengths > 0. {
                        (dot(u, w) / lengths).clamp(-1., 1.).acos()
                    } else {
                        0.
                    };
                }
            }
            let mut start = vec![0u32; ids.len() + 1];
            for corners in &vertex {
                for &v in corners {
                    start[v as usize + 1] += 1;
                }
            }
            for v in 0..ids.len() {
                start[v + 1] += start[v];
            }
            let mut fill = start.clone();
            let mut around = vec![(0u32, 0f64); self.triangles.len() * 3];
            for (t, corners) in vertex.iter().enumerate() {
                for c in 0..3 {
                    let slot = &mut fill[corners[c] as usize];
                    around[*slot as usize] = (t as u32, angles[t][c]);
                    *slot += 1;
                }
            }
            (0..self.triangles.len())
                .map(|t| {
                    let mut out = [0f32; 9];
                    for c in 0..3 {
                        let v = vertex[t][c] as usize;
                        let mut sum = Vec3::default();
                        for &(other, angle) in &around[start[v] as usize..start[v + 1] as usize] {
                            if dot(faces[other as usize], faces[t]) >= limit {
                                sum = sum + faces[other as usize] * angle;
                            }
                        }
                        let n = unit(sum);
                        let n = if dot(n, n) > 0. { n } else { faces[t] };
                        out[c * 3] = n.x as f32;
                        out[c * 3 + 1] = n.y as f32;
                        out[c * 3 + 2] = n.z as f32;
                    }
                    out
                })
                .collect()
        })
    }
    /// Triangles whose distance from `p` is within `slack` of the nearest
    /// one's, pruning with the nearest found so far (`best`, squared).
    fn nearest_triangles(
        &self,
        id: u32,
        p: Vec3,
        best: &mut f64,
        bound: f64,
        slack: f64,
        found: &mut Vec<(usize, f64)>,
    ) {
        let reach = |best: f64| (best.sqrt() + slack).powi(2);
        if bound > reach(*best) {
            return;
        }
        let node = &self.nodes[id as usize];
        if node.count > 0 {
            let begin = node.begin as usize;
            for (offset, t) in self.triangles[begin..begin + node.count as usize]
                .iter()
                .enumerate()
            {
                let d = triangle_distance_squared(p, t);
                if d <= reach(*best) {
                    found.push((begin + offset, d));
                    *best = best.min(d);
                }
            }
        } else {
            let l = self.nodes[node.left as usize].bounds.distance_squared(p);
            let r = self.nodes[node.right as usize].bounds.distance_squared(p);
            let (first, second) = if l < r {
                ((node.left, l), (node.right, r))
            } else {
                ((node.right, r), (node.left, l))
            };
            self.nearest_triangles(first.0, p, best, first.1, slack, found);
            self.nearest_triangles(second.0, p, best, second.1, slack, found);
        }
    }
    /// The source's smooth normals at its surface points nearest `p`, when
    /// those lie within `limit`: the shading the original mesh had there.
    /// Each is pushed with the nearest distance as its fourth value.
    /// Every triangle within `slack` of the nearest distance contributes, so a
    /// point on a hard edge offers both faces' normals and the caller picks the
    /// one its own face agrees with.
    ///
    /// `hint` is a triangle near the last query: neighbouring queries start
    /// from its distance and prune sooner. `found` is scratch space.
    pub(crate) fn smooth_normals_near(
        &self,
        p: [f64; 3],
        limit: f64,
        slack: f64,
        hint: &mut usize,
        found: &mut Vec<(usize, f64)>,
        normals: &mut Vec<[f32; 4]>,
    ) {
        if self.nodes.is_empty() || !(limit > 0.) {
            return;
        }
        let p = Vec3 {
            x: p[0],
            y: p[1],
            z: p[2],
        };
        // Any triangle's distance bounds the nearest one's.
        let mut best = limit * limit;
        if let Some(t) = self.triangles.get(*hint) {
            best = best.min(triangle_distance_squared(p, t));
        }
        found.clear();
        self.nearest_triangles(
            0,
            p,
            &mut best,
            self.nodes[0].bounds.distance_squared(p),
            slack,
            found,
        );
        if !(best <= limit * limit) || found.is_empty() {
            return;
        }
        let reach = (best.sqrt() + slack).powi(2);
        let distance = best.sqrt() as f32;
        let smooth = self.smooth_normals();
        let first = normals.len();
        for &(t, d) in found.iter() {
            if d > reach {
                continue;
            }
            let weights = closest_barycentric(p, &self.triangles[t]);
            let corners = &smooth[t];
            let n = [0, 1, 2].map(|k| {
                weights[0] * corners[k] as f64
                    + weights[1] * corners[3 + k] as f64
                    + weights[2] * corners[6 + k] as f64
            });
            let length = (n[0] * n[0] + n[1] * n[1] + n[2] * n[2]).sqrt();
            if length > 0. && length.is_finite() {
                let n = n.map(|v| (v / length) as f32);
                // Neighbours across a smooth edge give the same normal.
                if !normals[first..]
                    .iter()
                    .any(|m| m[0] * n[0] + m[1] * n[1] + m[2] * n[2] > 0.9999)
                {
                    normals.push([n[0], n[1], n[2], distance]);
                }
                if d <= best {
                    *hint = t;
                }
            }
        }
    }
}

/// Bytes held by the cached outer parts of source meshes and the last distance BVH.
pub(crate) fn cache_bytes() -> [usize; 2] {
    let shells = SHELLS.with(|shells| shell_bytes(&shells.borrow()));
    let bvh = LAST_BVH.with(|last| {
        last.borrow()
            .as_ref()
            .map_or(0, |(xyz, _, bvh)| xyz.capacity() * 4 + bvh.bytes())
    });
    [shells, bvh]
}

/// Release the cached outer parts of source meshes.
pub(crate) fn release_shells() {
    SHELLS.with(|shells| shells.borrow_mut().clear());
}

/// A mesh ready to convert: its lattice, and the BVHs that give its
/// distances (a source's external triangles) and windings (all of them).
struct Conversion {
    layout: GridLattice,
    limit: usize,
    triangle_count: usize,
    bvh: Bvh,
    scan: Option<Bvh>,
}

/// A converted grid's lattice: samples (`dims`) from `origin`, `voxel` apart,
/// in 8³ blocks, distances stored to `band`.
#[derive(Clone, Copy)]
struct GridLattice {
    dims: [i32; 3],
    origin: Vec3,
    voxel: f64,
    band: f64,
}

impl GridLattice {
    fn blocks(&self) -> [i32; 3] {
        self.dims.map(|n| (n + 7) / 8)
    }
    /// Block columns, `bx * blocks[1] + by`.
    fn columns(&self) -> usize {
        let blocks = self.blocks();
        blocks[0] as usize * blocks[1] as usize
    }
    /// The same lattice, bit for bit.
    fn same(&self, other: &GridLattice) -> bool {
        let bits = |l: &GridLattice| {
            [l.origin.x, l.origin.y, l.origin.z, l.voxel, l.band].map(f64::to_bits)
        };
        self.dims == other.dims && bits(self) == bits(other)
    }
}

/// Some of a conversion's block columns, `start..end`, each column's
/// `blocks[2]` blocks in order: table entries (leaf indices counted from this
/// part's first leaf), its leaves, and the box of its active voxels.
struct Columns {
    start: usize,
    end: usize,
    table: Vec<u32>,
    leaves: Vec<f32>,
    active: [[i32; 3]; 2],
}

/// A conversion's lattice: its samples along each axis, for a mesh `extent`
/// across at `voxel` with a band of `band_voxels`; None past what an axis or
/// the whole lattice may hold.
fn lattice_dims(extent: Vec3, voxel: f64, band_voxels: i32) -> Option<[i32; 3]> {
    let padding = band_voxels + 2;
    let mut dims = [0i32; 3];
    let mut cells = 1usize;
    for (axis, size) in dims.iter_mut().enumerate() {
        let dim = (extent.at(axis) / voxel).ceil() + 2. * padding as f64 + 1.;
        if !dim.is_finite() || !(1. ..=4096.).contains(&dim) || cells > CELL_LIMIT / dim as usize {
            return None;
        }
        *size = dim as i32;
        cells *= *size as usize;
    }
    Some(dims)
}

/// What a conversion of `triangle_count` triangles onto a lattice of `dims`
/// is reckoned to hold at most, beyond its caller's buffers. Worst case:
/// every block a leaf, plus the output copy, one column of working values,
/// mesh/BVH data and a small reserve.
fn conversion_bytes(triangle_count: usize, dims: [i32; 3]) -> usize {
    let blocks = dims.map(|n| (n + 7) / 8);
    let block_count = blocks.iter().map(|&n| n as usize).product::<usize>();
    triangle_count * TRIANGLE_BYTES
        + block_count * 2048 * 2
        + (8 * 8 * dims[2] as usize) * 5
        + 2 * 1024 * 1024
}

/// What the module holds besides its callers' buffers: trees, outer parts
/// and volumes kept from earlier work. Its linear memory ends at
/// `KERNEL_LIMIT` whatever a caller allows; elsewhere nothing does.
fn held_besides() -> usize {
    if cfg!(target_arch = "wasm32") {
        crate::esper_heap_bytes().saturating_sub(live())
    } else {
        0
    }
}

/// Bytes of the cached outer parts of `xyz`, if it has any (`Shell`).
fn own_shell_bytes(xyz: &[f32]) -> usize {
    SHELLS.with(|shells| {
        shells
            .borrow()
            .iter()
            .find(|shell| shell.source.as_slice() == xyz)
            .map_or(0, |shell| shell_bytes(std::slice::from_ref(shell)))
    })
}

/// Check a mesh and its conversion's settings, size its lattice and index
/// its triangles (see `grid_from_mesh`).
/// `decided`: another instance's record of the mesh's external decisions
/// (`join_external_runs`), taken in place of deciding them here.
fn prepare_conversion(
    xyz: &[f32],
    voxel_size: f32,
    band_voxels: i32,
    max_bytes: usize,
    external: bool,
    decided: Option<&[u8]>,
) -> Result<Conversion, Error> {
    release_last_bvh();
    // The mesh as a classification here just read it, if it did (`ReadMesh`).
    let read = take_read(xyz);
    let limit = max_bytes.min(KERNEL_LIMIT);
    let triangle_count = xyz.len() / 9;
    if triangle_count == 0
        || !xyz.len().is_multiple_of(9)
        || !parameters_valid(voxel_size, band_voxels)
    {
        return Err(error(
            1,
            "Use a nonempty triangle mesh, positive voxel size, and a 2-16 voxel half-band.",
        ));
    }
    if triangle_count > TRIANGLE_LIMIT
        || triangle_count > limit.saturating_sub(live()) / TRIANGLE_BYTES
    {
        return Err(error(
            2,
            "Mesh exceeds the CPU conversion memory or triangle limit.",
        ));
    }
    let (triangles, bounds, all) = match read {
        Some(read) => (read.triangles, read.bounds, Some(read.all)),
        None => {
            let (triangles, bounds) = read_mesh(xyz)?;
            (triangles, bounds, None)
        }
    };
    let extent = bounds.max - bounds.min;
    let voxel = voxel_size as f64;
    let band = voxel * band_voxels as f64;
    let padding = band_voxels + 2;
    let Some(dims) = lattice_dims(extent, voxel, band_voxels) else {
        return Err(error(
            2,
            "Voxel resolution exceeds the 16-million-sample CPU limit. Choose lower source detail.",
        ));
    };
    let estimate = live() + conversion_bytes(triangle_count, dims);
    raise_peak(estimate);
    // The module's own ceiling first: no allowance raises it, and what the
    // module holds besides (other meshes' trees and volumes) counts against
    // it. Not what it holds of this mesh already, which the estimate
    // reckons too: the triangles just read, the tree a classification left
    // of them, and the outer parts kept from an earlier conversion (378 MiB
    // of a two-million-triangle sculpt's: converted again at 240 across
    // after an export, the sum was 1,965 MiB of the 2,048 with them).
    let own = triangles.capacity() * std::mem::size_of::<Triangle>()
        + all.as_ref().map_or(0, Bvh::bytes)
        + if external { own_shell_bytes(xyz) } else { 0 };
    if held_besides().saturating_sub(own).saturating_add(estimate) > KERNEL_LIMIT {
        return Err(error(2, "Conversion needs more memory than the converter's two gigabytes leave free, whatever the RAM allowance. Lower source detail, decimate the mesh, or keep fewer large converted meshes in the scene."));
    }
    if estimate > limit {
        return Err(error(2, "Conversion exceeds the requested CPU memory budget. Lower source detail or increase RAM allowance."));
    }
    let pad = padding as f64 * voxel;
    let origin = bounds.min
        - Vec3 {
            x: pad,
            y: pad,
            z: pad,
        };
    for (axis, size) in dims.into_iter().enumerate() {
        if origin.at(axis).abs() > f32::MAX as f64
            || (origin.at(axis) + (size - 1) as f64 * voxel).abs() > f32::MAX as f64
        {
            return Err(error(
                1,
                "Voxel bounds exceed the Float32 coordinate range.",
            ));
        }
    }
    // The winding scan uses every triangle; distances use the external ones
    // of a source mesh (see `external_parts`).
    let (scan, bvh) = if external {
        if let Some(record) = decided {
            remember_external(xyz, &triangles, record)?;
        }
        let all = all.unwrap_or_else(|| Bvh::new(triangles.clone()));
        match external_triangles(xyz, &triangles, &bounds, Some(&all)) {
            Some(outer) => {
                // Read no more: gone before the outer parts' tree is built
                // beside them (80 bytes a triangle).
                drop(triangles);
                (Some(all), Bvh::new(outer))
            }
            None => (None, all),
        }
    } else {
        (None, all.unwrap_or_else(|| Bvh::new(triangles)))
    };
    Ok(Conversion {
        layout: GridLattice {
            dims,
            origin,
            voxel,
            band,
        },
        limit,
        triangle_count,
        bvh,
        scan,
    })
}

impl Conversion {
    /// Convert block columns `start..end`.
    fn columns(&self, start: usize, end: usize) -> Result<Columns, Error> {
        let GridLattice {
            dims,
            origin,
            voxel,
            band,
        } = self.layout;
        let blocks = self.layout.blocks();
        let bvh = &self.bvh;
        let scan = self.scan.as_ref().unwrap_or(bvh);
        let mut table = vec![TILE_OUTSIDE; (end - start) * blocks[2] as usize];
        let mut leaves: Vec<f32> = Vec::new();
        let mut active = [[i32::MAX; 3], [i32::MIN; 3]];
        let mut hits = Vec::with_capacity(self.triangle_count.min(1 << 16));
        let column = 64 * dims[2] as usize;
        let (mut values, mut set) = (vec![0f32; column], vec![false; column]);
        let background = band as f32;
        // A Z scanline determines oriented occupancy once per X/Y row. Irrational
        // subvoxel offsets avoid ray/edge coincidences without moving samples.
        // Nonzero winding unions overlapping outward shells while opposite-wound
        // nested shells remain cavities; global reversal keeps inside/outside.
        for index in start..end {
            let (bx, by) = (
                (index / blocks[1] as usize) as i32,
                (index % blocks[1] as usize) as i32,
            );
            {
                set.fill(false);
                // Voxels provably outside the band skip their distance query,
                // which would return the band: the output is unchanged. An 8³
                // block whose center has no triangle within the band plus its
                // half-diagonal (under 6.1 voxels) and a voxel of margin is
                // skipped whole. Otherwise each 4³ quarter's center distance D
                // (or its query limit, a lower bound) clears any voxel p with
                // D - |p - center| past the band by a 1e-3 voxel margin.
                let center = |start: f64, quarter: i32, size: f64| {
                    start + (quarter as f64 * 4. + size / 2. - 0.5) * voxel
                };
                let mut clearance = vec![f64::INFINITY; 4 * blocks[2] as usize * 2];
                for bz in 0..blocks[2] {
                    let c = Vec3 {
                        x: center(origin.x, bx * 2, 8.),
                        y: center(origin.y, by * 2, 8.),
                        z: center(origin.z, bz * 2, 8.),
                    };
                    if bvh.clear(c, band + 8. * voxel) {
                        continue;
                    }
                    for (qx, qy, qz) in (0..8).map(|q| (q / 4, q / 2 % 2, q % 2)) {
                        let quarter = ((qx * 2 + qy) * blocks[2] * 2 + bz * 2 + qz) as usize;
                        let c = Vec3 {
                            x: center(origin.x, bx * 2 + qx, 4.),
                            y: center(origin.y, by * 2 + qy, 4.),
                            z: center(origin.z, bz * 2 + qz, 4.),
                        };
                        clearance[quarter] = bvh.distance(c, band + 4. * voxel);
                    }
                }
                let cleared = band + voxel * 1e-3;
                for x in bx * 8..(bx * 8 + 8).min(dims[0]) {
                    for y in by * 8..(by * 8 + 8).min(dims[1]) {
                        let px = origin.x + x as f64 * voxel;
                        let py = origin.y + y as f64 * voxel;
                        scan.scanline(
                            px + voxel * 1.414213562e-7,
                            py + voxel * 1.732050808e-7,
                            &mut hits,
                        );
                        let balanced = |hits: &Vec<Crossing>| {
                            hits.iter().map(|hit| hit.winding).sum::<i32>() == 0
                        };
                        if !balanced(&hits) {
                            scan.scanline(
                                px + voxel * 2.236067977e-7,
                                py + voxel * 2.645751311e-7,
                                &mut hits,
                            );
                            if !balanced(&hits) {
                                return Err(error(1, "Ambiguous mesh crossings; check for intersecting or touching surfaces."));
                            }
                        }
                        let (mut crossing, mut winding) = (0, 0);
                        // The voxel before in the column is one voxel away: its
                        // distance and a voxel bound this one's, so the query
                        // starts there (a hair over, for rounding) rather than at
                        // the band, and finds the same nearest distance sooner.
                        let mut before = band;
                        for z in 0..dims[2] {
                            let p = Vec3 {
                                x: px,
                                y: py,
                                z: origin.z + z as f64 * voxel,
                            };
                            while crossing < hits.len() && hits[crossing].z < p.z {
                                winding += hits[crossing].winding;
                                crossing += 1;
                            }
                            let quarter =
                                (((x & 7) / 4 * 2 + (y & 7) / 4) * blocks[2] * 2 + z / 4) as usize;
                            let offset = |i: i32| (i & 3) as f64 - 1.5;
                            let (ox, oy, oz) = (offset(x), offset(y), offset(z));
                            let reach = voxel * (ox * ox + oy * oy + oz * oz).sqrt();
                            let distance = if clearance[quarter] - reach >= cleared {
                                band
                            } else if before < band {
                                bvh.distance(p, ((before + voxel) * (1. + 1e-9)).min(band))
                            } else {
                                bvh.distance(p, band)
                            };
                            before = distance;
                            let slot = (((x & 7) * 8 + (y & 7)) * dims[2] + z) as usize;
                            if distance < band {
                                values[slot] =
                                    (if winding != 0 { -distance } else { distance }) as f32;
                                set[slot] = true;
                                for (axis, index) in [x, y, z].into_iter().enumerate() {
                                    active[0][axis] = active[0][axis].min(index);
                                    active[1][axis] = active[1][axis].max(index);
                                }
                            } else {
                                values[slot] = if winding != 0 {
                                    -background
                                } else {
                                    background
                                };
                            }
                        }
                    }
                }
                // Blocks with an active voxel become leaves; the rest are tiles of
                // one sign, since a surface crossing activates nearby voxels.
                for bz in 0..blocks[2] {
                    let block = (index - start) * blocks[2] as usize + bz as usize;
                    let voxels = |each: &mut dyn FnMut(usize, usize)| {
                        for lx in 0..8 {
                            for ly in 0..8 {
                                for lz in 0..8 {
                                    let (x, y, z) = (bx * 8 + lx, by * 8 + ly, bz * 8 + lz);
                                    if x < dims[0] && y < dims[1] && z < dims[2] {
                                        each(
                                            (((lx * 8 + ly) * 8) + lz) as usize,
                                            ((lx * 8 + ly) * dims[2] + z) as usize,
                                        );
                                    }
                                }
                            }
                        }
                    };
                    let mut any = false;
                    let mut inside = false;
                    voxels(&mut |_, slot| {
                        any |= set[slot];
                        inside = values[slot] < 0.;
                    });
                    if any {
                        table[block] = (leaves.len() / 512) as u32;
                        let start = leaves.len();
                        // Voxels past the domain edge are outside, as the sampler reads them.
                        leaves.resize(start + 512, background);
                        voxels(&mut |offset, slot| leaves[start + offset] = values[slot]);
                    } else {
                        table[block] = if inside { TILE_INSIDE } else { TILE_OUTSIDE };
                    }
                }
            }
        }
        Ok(Columns {
            start,
            end,
            table,
            leaves,
            active,
        })
    }

    /// Keep the distance BVH for the work that follows on the same mesh: the
    /// volume its settled mesh samples, and each helper's share of a field
    /// (`from_mesh` takes it rather than building the same again: 0.2 to
    /// 0.3 s for 300k triangles), or converting it again. The instance has
    /// grown to hold it already, since the module never returns memory
    /// (`LAST_BVH_LIMIT`).
    fn keep_bvh(self, xyz: &[f32], external: bool) {
        let bvh = self.bvh;
        let keep = xyz.len() * 4 + bvh.bytes() <= LAST_BVH_LIMIT;
        LAST_BVH.with(|last| *last.borrow_mut() = keep.then(|| (xyz.to_vec(), external, bvh)));
    }
}

/// The stored grid of a conversion's parts, which cover its block columns
/// once, in order.
fn assemble(layout: &GridLattice, parts: &[Columns], limit: usize) -> Result<Vec<u8>, Error> {
    let GridLattice {
        dims,
        origin,
        voxel,
        band,
    } = *layout;
    let blocks = layout.blocks();
    let block_count = blocks.iter().map(|&n| n as usize).product::<usize>();
    let background = band as f32;
    let leaf_count: usize = parts.iter().map(|part| part.leaves.len() / 512).sum();
    let mut active = [[i32::MAX; 3], [i32::MIN; 3]];
    for part in parts {
        let [low, high] = &mut active;
        for (axis, (low, high)) in low.iter_mut().zip(high.iter_mut()).enumerate() {
            *low = (*low).min(part.active[0][axis]);
            *high = (*high).max(part.active[1][axis]);
        }
    }
    if active[0][0] == i32::MAX {
        return Err(error(
            1,
            "No surface detail was found. Increase source detail.",
        ));
    }
    let bytes = HEADER_BYTES + block_count * 4 + leaf_count * 512 * 4;
    if bytes > limit || live() + bytes > limit {
        return Err(error(2, "Serialized volume exceeds the CPU memory budget."));
    }
    let mut output = Vec::with_capacity(bytes);
    output.extend(GRID_MAGIC.to_le_bytes());
    output.extend(1i32.to_le_bytes());
    for n in dims {
        output.extend(n.to_le_bytes());
    }
    output.extend((leaf_count as i32).to_le_bytes());
    output.extend(background.to_le_bytes());
    output.extend([0u8; 4]);
    for value in [origin.x, origin.y, origin.z, voxel] {
        output.extend(value.to_le_bytes());
    }
    for corner in active {
        for index in corner {
            output.extend(index.to_le_bytes());
        }
    }
    output.resize(HEADER_BYTES, 0);
    // Each part counted its leaves from zero: they follow the parts before it.
    let mut first = 0u32;
    for part in parts {
        for &entry in &part.table {
            let entry = if entry < TILE_INSIDE {
                entry + first
            } else {
                entry
            };
            output.extend(entry.to_le_bytes());
        }
        first += (part.leaves.len() / 512) as u32;
    }
    for part in parts {
        for value in &part.leaves {
            output.extend(value.to_le_bytes());
        }
    }
    Ok(output)
}

/// A narrow-band distance grid of a closed mesh, its voxels `voxel_size`
/// apart, distances stored `band_voxels` deep; `external` for a source mesh,
/// whose distances leave out its internal triangles (see `external_parts`).
pub fn grid_from_mesh(
    xyz: &[f32],
    voxel_size: f32,
    band_voxels: i32,
    max_bytes: usize,
    external: bool,
) -> Result<Vec<u8>, Error> {
    let conversion = prepare_conversion(xyz, voxel_size, band_voxels, max_bytes, external, None)?;
    let part = conversion.columns(0, conversion.layout.columns())?;
    let output = assemble(&conversion.layout, &[part], conversion.limit)?;
    conversion.keep_bvh(xyz, external);
    Ok(output)
}

const PART_MAGIC: u32 = 0x5050_4a53; // "SJPP"
const PART_HEADER_BYTES: usize = 104;

/// `grid_from_mesh` in parts, so several instances convert one mesh: of the
/// block columns cut into `parts` equal runs, runs `first`, `first + step`
/// and so on, each serialized. `grid_from_parts` joins all of them into the
/// grid `grid_from_mesh` makes, byte for byte. `decided`: a record of the
/// mesh's external decisions (`join_external_runs`), so that instances
/// share them rather than each decide them all.
#[allow(clippy::too_many_arguments)]
pub fn grid_parts_from_mesh(
    xyz: &[f32],
    voxel_size: f32,
    band_voxels: i32,
    max_bytes: usize,
    external: bool,
    decided: Option<&[u8]>,
    first: usize,
    step: usize,
    parts: usize,
) -> Result<Vec<u8>, Error> {
    if step == 0 || parts == 0 {
        return Err(error(1, "Choose a positive count of conversion parts."));
    }
    let conversion =
        prepare_conversion(xyz, voxel_size, band_voxels, max_bytes, external, decided)?;
    let columns = conversion.layout.columns();
    let mut output = Vec::new();
    let mut part = first;
    while part < parts {
        let (start, end) = (columns * part / parts, columns * (part + 1) / parts);
        let converted = conversion.columns(start, end)?;
        let length = PART_HEADER_BYTES + converted.table.len() * 4 + converted.leaves.len() * 4;
        if live() + output.len() + length > conversion.limit {
            return Err(error(2, "Conversion exceeds the requested CPU memory budget. Lower source detail or increase RAM allowance."));
        }
        write_part(&mut output, &conversion.layout, &converted);
        part += step;
    }
    conversion.keep_bvh(xyz, external);
    Ok(output)
}

/// A part's bytes: its lattice, its columns, its active box, its leaf count,
/// then its table entries and leaves.
fn write_part(output: &mut Vec<u8>, layout: &GridLattice, part: &Columns) {
    let length = PART_HEADER_BYTES + part.table.len() * 4 + part.leaves.len() * 4;
    output.reserve(length);
    output.extend(PART_MAGIC.to_le_bytes());
    output.extend((length as u32).to_le_bytes());
    for n in layout.dims {
        output.extend(n.to_le_bytes());
    }
    for value in [
        layout.origin.x,
        layout.origin.y,
        layout.origin.z,
        layout.voxel,
        layout.band,
    ] {
        output.extend(value.to_le_bytes());
    }
    output.extend((part.start as u64).to_le_bytes());
    output.extend((part.end as u64).to_le_bytes());
    for corner in part.active {
        for index in corner {
            output.extend(index.to_le_bytes());
        }
    }
    output.extend(((part.leaves.len() / 512) as u32).to_le_bytes());
    for entry in &part.table {
        output.extend(entry.to_le_bytes());
    }
    for value in &part.leaves {
        output.extend(value.to_le_bytes());
    }
}

/// One part at the start of `bytes`: its lattice, the part, and its length.
fn read_part(bytes: &[u8]) -> Result<(GridLattice, Columns, usize), Error> {
    let invalid = error(1, "Invalid conversion part.");
    let u32_at = |at: usize| {
        bytes
            .get(at..at + 4)
            .map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]]))
    };
    let u64_at = |at: usize| {
        bytes.get(at..at + 8).map(|b| {
            let mut word = [0u8; 8];
            word.copy_from_slice(b);
            u64::from_le_bytes(word)
        })
    };
    let f64_at = |at: usize| u64_at(at).map(f64::from_bits);
    if u32_at(0) != Some(PART_MAGIC) {
        return Err(invalid);
    }
    let length = u32_at(4).ok_or(invalid)? as usize;
    if length < PART_HEADER_BYTES || length > bytes.len() {
        return Err(invalid);
    }
    let int = |at: usize| u32_at(at).map(|v| v as i32).ok_or(invalid);
    let dims = [int(8)?, int(12)?, int(16)?];
    let layout = GridLattice {
        dims,
        origin: Vec3 {
            x: f64_at(20).ok_or(invalid)?,
            y: f64_at(28).ok_or(invalid)?,
            z: f64_at(36).ok_or(invalid)?,
        },
        voxel: f64_at(44).ok_or(invalid)?,
        band: f64_at(52).ok_or(invalid)?,
    };
    let start = u64_at(60).ok_or(invalid)? as usize;
    let end = u64_at(68).ok_or(invalid)? as usize;
    let active = [
        [int(76)?, int(80)?, int(84)?],
        [int(88)?, int(92)?, int(96)?],
    ];
    let leaf_count = u32_at(100).ok_or(invalid)? as usize;
    if dims.iter().any(|&n| !(1..=4096).contains(&n)) || start > end || end > layout.columns() {
        return Err(invalid);
    }
    let blocks = layout.blocks();
    let entries = (end - start) * blocks[2] as usize;
    if length != PART_HEADER_BYTES + entries * 4 + leaf_count * 512 * 4 {
        return Err(invalid);
    }
    let words = |from: usize, count: usize| {
        (0..count).map(move |i| {
            let at = from + i * 4;
            [bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]]
        })
    };
    let table: Vec<u32> = words(PART_HEADER_BYTES, entries)
        .map(u32::from_le_bytes)
        .collect();
    if table
        .iter()
        .any(|&entry| entry < TILE_INSIDE && entry as usize >= leaf_count)
    {
        return Err(invalid);
    }
    let leaves = words(PART_HEADER_BYTES + entries * 4, leaf_count * 512)
        .map(f32::from_le_bytes)
        .collect();
    Ok((
        layout,
        Columns {
            start,
            end,
            table,
            leaves,
            active,
        },
        length,
    ))
}

/// The grid `grid_from_mesh` makes, from the parts `grid_parts_from_mesh`
/// made of it (all of them, concatenated in any order).
pub fn grid_from_parts(bytes: &[u8], max_bytes: usize) -> Result<Vec<u8>, Error> {
    let limit = max_bytes.min(KERNEL_LIMIT);
    let (mut layout, mut parts, mut at) = (None, Vec::new(), 0);
    while at < bytes.len() {
        let (own, part, length) = read_part(&bytes[at..])?;
        if layout.is_some_and(|layout: GridLattice| !layout.same(&own)) {
            return Err(error(1, "Conversion parts of different grids."));
        }
        layout = Some(own);
        parts.push(part);
        at += length;
    }
    let Some(layout) = layout else {
        return Err(error(1, "No conversion parts."));
    };
    parts.sort_by_key(|part| (part.start, part.end));
    let mut next = 0;
    for part in &parts {
        if part.start != next {
            return Err(error(
                1,
                "Conversion parts leave out or repeat block columns.",
            ));
        }
        next = part.end;
    }
    if next != layout.columns() {
        return Err(error(
            1,
            "Conversion parts leave out or repeat block columns.",
        ));
    }
    assemble(&layout, &parts, limit)
}

/// Stored samples, extending saturated ones with exact distances to the same
/// closed triangles. A saturated sample returns its sign times
/// min(exact distance, cap); caps apply per point outside and as one value
/// inside, NaN means none, and a cap at or below zero keeps the stored value.
#[allow(clippy::too_many_arguments)]
pub fn sample_extended(
    grid: &Grid,
    triangles: &[f32],
    points: &[f32],
    output: &mut [f32],
    max_bytes: usize,
    caps: Option<&[f32]>,
    negative_cap: f32,
) -> Result<(), Error> {
    let limit = max_bytes.min(KERNEL_LIMIT);
    let count = output.len();
    if live() > limit {
        return Err(error(
            2,
            "Distance extension exceeds the requested CPU memory budget.",
        ));
    }
    if count > CELL_LIMIT {
        return Err(error(2, "Distance extension exceeds the CPU sample limit."));
    }
    sample(grid, points, output)?;
    let threshold = max(0., grid.band as f64 - grid.voxel_size());
    // A stored band value can exceed the exact distance, so it stands only for
    // a cap at or below zero, which every distance reaches.
    let bound = |i: usize, value: f32| {
        let cap = if value > 0. {
            caps.map_or(f32::NAN, |caps| caps[i])
        } else if value < 0. {
            negative_cap
        } else {
            f32::NAN
        };
        if !cap.is_nan() {
            cap as f64
        } else {
            f64::INFINITY
        }
    };
    let needed = |i: usize, value: f32| (value.abs() as f64) >= threshold && bound(i, value) > 0.;
    if !(0..count).any(|i| needed(i, output[i])) {
        return Ok(());
    }
    let triangle_count = triangles.len() / 9;
    if triangle_count == 0 {
        return Err(error(
            1,
            "Distance extension requires the closed source mesh.",
        ));
    }
    if triangle_count > TRIANGLE_LIMIT || triangle_count > (limit - live()) / TRIANGLE_BYTES {
        return Err(error(
            2,
            "Distance extension exceeds the CPU query or mesh memory limit.",
        ));
    }
    raise_peak(live() + triangle_count * TRIANGLE_BYTES);
    let bvh = Bvh::from_mesh(triangles, false)?;
    let extended = extend(grid, &bvh, points, output, caps, negative_cap);
    keep_extension_tree(triangles, bvh);
    extended
}

/// Replace the stored samples in `output` that need it with exact distances,
/// as `sample_extended` does, using an existing BVH of the closed triangles.
pub(crate) fn extend(
    grid: &Grid,
    bvh: &Bvh,
    points: &[f32],
    output: &mut [f32],
    caps: Option<&[f32]>,
    negative_cap: f32,
) -> Result<(), Error> {
    let threshold = max(0., grid.band as f64 - grid.voxel_size());
    let bound = |i: usize, value: f32| {
        let cap = if value > 0. {
            caps.map_or(f32::NAN, |caps| caps[i])
        } else if value < 0. {
            negative_cap
        } else {
            f32::NAN
        };
        if !cap.is_nan() {
            cap as f64
        } else {
            f64::INFINITY
        }
    };
    let needed = |i: usize, value: f32| (value.abs() as f64) >= threshold && bound(i, value) > 0.;
    for i in 0..output.len() {
        let value = output[i];
        if !needed(i, value) {
            continue;
        }
        let p = &points[i * 3..i * 3 + 3];
        let distance = bvh.distance(
            Vec3 {
                x: p[0] as f64,
                y: p[1] as f64,
                z: p[2] as f64,
            },
            bound(i, value),
        );
        if !distance.is_finite() || distance > f32::MAX as f64 {
            return Err(error(
                1,
                "Extended distance exceeds the Float32 coordinate range.",
            ));
        }
        output[i] = (if value < 0. { -distance } else { distance }) as f32;
    }
    Ok(())
}

/// Replace samples within `near` of the surface by the exact distance to
/// the source triangles, keeping their sign: the mesher then places the
/// surface from the original, not from the stored grid's interpolation.
pub(crate) fn exact_near(bvh: &Bvh, points: &[f32], output: &mut [f32], near: f64) {
    for (i, value) in output.iter_mut().enumerate() {
        if !((*value as f64).abs() < near) {
            continue;
        }
        let p = &points[i * 3..i * 3 + 3];
        let distance = bvh.distance(
            Vec3 {
                x: p[0] as f64,
                y: p[1] as f64,
                z: p[2] as f64,
            },
            near * 2.,
        );
        *value = (if *value < 0. { -distance } else { distance }) as f32;
    }
}

/// Every triangle of a closed mesh, indexed for `inside`: its windings
/// count all of them, as a conversion's do (`grid_from_mesh`).
pub(crate) fn winding_tree(xyz: &[f32]) -> Result<Bvh, Error> {
    let (triangles, _) = read_mesh(xyz)?;
    Ok(Bvh::new(triangles))
}

/// Whether `p` lies inside `bvh`'s triangles by nonzero winding, as a
/// conversion decides its samples' signs: a +Z ray nudged off the lattice
/// by irrational fractions of `voxel`, and a second where the first grazes
/// an edge and its crossings do not balance. None when neither balances.
pub(crate) fn inside(bvh: &Bvh, p: [f32; 3], voxel: f64) -> Option<bool> {
    let mut hits = Vec::new();
    let (x, y, z) = (p[0] as f64, p[1] as f64, p[2] as f64);
    for (dx, dy) in [
        (1.414213562e-7, 1.732050808e-7),
        (2.236067977e-7, 2.645751311e-7),
    ] {
        bvh.scanline(x + voxel * dx, y + voxel * dy, &mut hits);
        if hits.iter().map(|hit| hit.winding).sum::<i32>() != 0 {
            continue;
        }
        let below: i32 = hits
            .iter()
            .filter(|hit| hit.z < z)
            .map(|hit| hit.winding)
            .sum();
        return Some(below != 0);
    }
    None
}

/// The distance from `p` to the nearest of `bvh`'s triangles, or `limit` if
/// none is nearer: one point's exact distance (field.rs point queries).
pub(crate) fn distance_at(bvh: &Bvh, p: [f32; 3], limit: f64) -> f64 {
    bvh.distance(
        Vec3 {
            x: p[0] as f64,
            y: p[1] as f64,
            z: p[2] as f64,
        },
        limit,
    )
}

/// Trilinear samples of a grid at XYZ points.
pub fn sample(grid: &Grid, points: &[f32], output: &mut [f32]) -> Result<(), Error> {
    for (i, value) in output.iter_mut().enumerate() {
        let p = [points[i * 3], points[i * 3 + 1], points[i * 3 + 2]];
        if !p.iter().all(|c| c.is_finite()) {
            return Err(error(1, "Sample point is not finite."));
        }
        *value = grid.sample(p);
    }
    Ok(())
}

// --------------------------------------------------------------------------
// C ABI, matching the former nv_* exports

#[repr(C, align(32))]
struct Allocation {
    bytes: usize,
    magic: u64,
}

/// # Safety
/// Returns a 32-byte aligned buffer to be released with `nv_free`.
#[no_mangle]
pub extern "C" fn nv_alloc(bytes: usize) -> *mut u8 {
    if bytes == 0
        || bytes > KERNEL_LIMIT
        || live() > KERNEL_LIMIT - bytes
        || bytes > usize::MAX - 63
    {
        report(error(
            2,
            "Requested allocation exceeds the experiment memory limit.",
        ));
        return std::ptr::null_mut();
    }
    let total = (bytes + std::mem::size_of::<Allocation>() + 31) & !31;
    let Ok(layout) = Layout::from_size_align(total, 32) else {
        report(error(2, "Not enough memory for the requested buffer."));
        return std::ptr::null_mut();
    };
    // SAFETY: the layout has nonzero size.
    let header = unsafe { alloc(layout) } as *mut Allocation;
    if header.is_null() {
        report(error(2, "Not enough memory for the requested buffer."));
        return std::ptr::null_mut();
    }
    // SAFETY: header points to at least size_of::<Allocation>() aligned bytes.
    unsafe {
        header.write(Allocation {
            bytes,
            magic: ALLOCATION_MAGIC,
        })
    };
    let now = LIVE_BYTES.fetch_add(bytes, Ordering::Relaxed) + bytes;
    raise_peak(now);
    // SAFETY: the user region follows the header within the allocation.
    unsafe { header.add(1) as *mut u8 }
}

/// # Safety
/// `pointer` must come from `nv_alloc` and not have been freed.
#[no_mangle]
pub unsafe extern "C" fn nv_free(pointer: *mut u8, _bytes: usize) {
    if pointer.is_null() {
        return;
    }
    let header = (pointer as *mut Allocation).sub(1);
    if (*header).magic != ALLOCATION_MAGIC {
        report(error(1, "Buffer was not allocated by nv_alloc."));
        return;
    }
    let bytes = (*header).bytes;
    (*header).magic = 0;
    LIVE_BYTES.fetch_sub(bytes, Ordering::Relaxed);
    let total = (bytes + std::mem::size_of::<Allocation>() + 31) & !31;
    dealloc(
        header as *mut u8,
        Layout::from_size_align_unchecked(total, 32),
    );
}

fn copy_out(bytes: Vec<u8>) -> *mut u8 {
    let pointer = nv_alloc(bytes.len());
    if pointer.is_null() {
        return pointer;
    }
    // SAFETY: nv_alloc returned at least bytes.len() writable bytes.
    unsafe { std::ptr::copy_nonoverlapping(bytes.as_ptr(), pointer, bytes.len()) };
    RESULT_BYTES.with(|size| size.set(bytes.len()));
    pointer
}

/// # Safety
/// `xyz` must hold `triangle_count * 9` floats.
#[no_mangle]
pub unsafe extern "C" fn nv_from_mesh(
    xyz: *const f32,
    triangle_count: usize,
    voxel_size: f32,
    band_voxels: i32,
    max_bytes: usize,
) -> *mut u8 {
    from_mesh(
        xyz,
        triangle_count,
        voxel_size,
        band_voxels,
        max_bytes,
        false,
    )
}

/// `nv_from_mesh` for a source mesh: distances leave out internal triangles
/// (see `external_parts`).
///
/// # Safety
/// `xyz` must hold `triangle_count * 9` floats.
#[no_mangle]
pub unsafe extern "C" fn nv_from_mesh_external(
    xyz: *const f32,
    triangle_count: usize,
    voxel_size: f32,
    band_voxels: i32,
    max_bytes: usize,
) -> *mut u8 {
    from_mesh(
        xyz,
        triangle_count,
        voxel_size,
        band_voxels,
        max_bytes,
        true,
    )
}

unsafe fn from_mesh(
    xyz: *const f32,
    triangle_count: usize,
    voxel_size: f32,
    band_voxels: i32,
    max_bytes: usize,
    external: bool,
) -> *mut u8 {
    clear();
    RESULT_BYTES.with(|size| size.set(0));
    PEAK_BYTES.store(live(), Ordering::Relaxed);
    if xyz.is_null() || triangle_count == 0 || !parameters_valid(voxel_size, band_voxels) {
        report(error(
            1,
            "Use a nonempty triangle mesh, positive voxel size, and a 2-16 voxel half-band.",
        ));
        return std::ptr::null_mut();
    }
    if triangle_count > TRIANGLE_LIMIT {
        report(error(
            2,
            "Mesh exceeds the CPU conversion memory or triangle limit.",
        ));
        return std::ptr::null_mut();
    }
    let mesh = std::slice::from_raw_parts(xyz, triangle_count * 9);
    match grid_from_mesh(mesh, voxel_size, band_voxels, max_bytes, external) {
        Ok(bytes) => copy_out(bytes),
        Err(failure) => {
            report(failure);
            std::ptr::null_mut()
        }
    }
}

/// `nv_from_mesh` in parts, for several instances to convert one mesh: of
/// its block columns cut into `parts` equal runs, runs `first`, `first +
/// step` and so on (see `grid_parts_from_mesh`), each serialized; join all
/// of them with `nv_from_mesh_join`. `external` nonzero for a source mesh;
/// `decided` (`decided_length` bytes, or null) the record of its external
/// decisions from `nv_external_join` or `nv_external_known`. Returns the
/// bytes (`nv_result_size` long) or null (message from `nv_error`).
///
/// # Safety
/// `xyz` must hold `triangle_count * 9` floats, and `decided`, unless null,
/// `decided_length` bytes.
#[no_mangle]
#[allow(clippy::too_many_arguments)]
pub unsafe extern "C" fn nv_from_mesh_parts(
    xyz: *const f32,
    triangle_count: usize,
    voxel_size: f32,
    band_voxels: i32,
    max_bytes: usize,
    external: i32,
    first: usize,
    step: usize,
    parts: usize,
    decided: *const u8,
    decided_length: usize,
) -> *mut u8 {
    clear();
    RESULT_BYTES.with(|size| size.set(0));
    PEAK_BYTES.store(live(), Ordering::Relaxed);
    if xyz.is_null() || triangle_count == 0 || triangle_count > TRIANGLE_LIMIT {
        report(error(
            1,
            "Use a nonempty triangle mesh within the conversion limit.",
        ));
        return std::ptr::null_mut();
    }
    let mesh = std::slice::from_raw_parts(xyz, triangle_count * 9);
    let decided = (!decided.is_null() && decided_length > 0)
        .then(|| std::slice::from_raw_parts(decided, decided_length));
    match grid_parts_from_mesh(
        mesh,
        voxel_size,
        band_voxels,
        max_bytes,
        external != 0,
        decided,
        first,
        step,
        parts,
    ) {
        Ok(bytes) => copy_out(bytes),
        Err(failure) => {
            report(failure);
            std::ptr::null_mut()
        }
    }
}

/// The grid `nv_from_mesh` makes, byte for byte, from every part
/// `nv_from_mesh_parts` made of it, concatenated in any order. Returns the
/// bytes (`nv_result_size` long) or null (message from `nv_error`).
///
/// # Safety
/// `parts` must hold `length` bytes.
#[no_mangle]
pub unsafe extern "C" fn nv_from_mesh_join(
    parts: *const u8,
    length: usize,
    max_bytes: usize,
) -> *mut u8 {
    clear();
    RESULT_BYTES.with(|size| size.set(0));
    if parts.is_null() || length == 0 {
        report(error(1, "No conversion parts."));
        return std::ptr::null_mut();
    }
    match grid_from_parts(std::slice::from_raw_parts(parts, length), max_bytes) {
        Ok(bytes) => copy_out(bytes),
        Err(failure) => {
            report(failure);
            std::ptr::null_mut()
        }
    }
}

/// What `external_parts` decides for runs `first`, `first + step` and so on
/// of a source mesh's triangles cut into `parts` runs (`external_runs`),
/// for instances that share the work; join every run with
/// `nv_external_join`. Returns the bytes (`nv_result_size` long) or null
/// (message from `nv_error`).
///
/// # Safety
/// `xyz` must hold `triangle_count * 9` floats.
#[no_mangle]
pub unsafe extern "C" fn nv_external_runs(
    xyz: *const f32,
    triangle_count: usize,
    first: usize,
    step: usize,
    parts: usize,
) -> *mut u8 {
    clear();
    RESULT_BYTES.with(|size| size.set(0));
    if xyz.is_null() || triangle_count == 0 || triangle_count > TRIANGLE_LIMIT {
        report(error(
            1,
            "Use a nonempty triangle mesh within the conversion limit.",
        ));
        return std::ptr::null_mut();
    }
    match external_runs(
        std::slice::from_raw_parts(xyz, triangle_count * 9),
        first,
        step,
        parts,
    ) {
        Ok(bytes) => copy_out(bytes),
        Err(failure) => {
            report(failure);
            std::ptr::null_mut()
        }
    }
}

/// The record of a mesh's external decisions (`join_external_runs`) from
/// every run `nv_external_runs` made of it, concatenated in any order.
/// Returns the bytes (`nv_result_size` long) or null (message from
/// `nv_error`).
///
/// # Safety
/// `runs` must hold `length` bytes.
#[no_mangle]
pub unsafe extern "C" fn nv_external_join(runs: *const u8, length: usize) -> *mut u8 {
    clear();
    RESULT_BYTES.with(|size| size.set(0));
    if runs.is_null() || length == 0 {
        report(error(1, "No classification runs."));
        return std::ptr::null_mut();
    }
    match join_external_runs(std::slice::from_raw_parts(runs, length)) {
        Ok(bytes) => copy_out(bytes),
        Err(failure) => {
            report(failure);
            std::ptr::null_mut()
        }
    }
}

/// This instance's record of a source mesh's external decisions, when it
/// holds them; null with no error otherwise. The bytes are `nv_result_size`
/// long.
///
/// # Safety
/// `xyz` must hold `triangle_count * 9` floats.
#[no_mangle]
pub unsafe extern "C" fn nv_external_known(xyz: *const f32, triangle_count: usize) -> *mut u8 {
    clear();
    RESULT_BYTES.with(|size| size.set(0));
    if xyz.is_null() || triangle_count == 0 {
        return std::ptr::null_mut();
    }
    match known_external(std::slice::from_raw_parts(xyz, triangle_count * 9)) {
        Some(bytes) => copy_out(bytes),
        None => std::ptr::null_mut(),
    }
}

#[no_mangle]
pub extern "C" fn nv_result_size() -> usize {
    RESULT_BYTES.with(|size| size.get())
}
#[no_mangle]
pub extern "C" fn nv_status() -> i32 {
    STATUS.with(|status| status.get())
}
#[no_mangle]
pub extern "C" fn nv_error() -> *const u8 {
    MESSAGE.with(|message| {
        let mut message = message.borrow_mut();
        if message.is_empty() {
            message.push(0);
        }
        message.as_ptr()
    })
}
#[no_mangle]
pub extern "C" fn nv_peak_bytes() -> usize {
    PEAK_BYTES.load(Ordering::Relaxed)
}

/// The most triangles a mesh converts with.
#[no_mangle]
pub extern "C" fn nv_triangle_limit() -> usize {
    TRIANGLE_LIMIT
}

/// What `nv_from_mesh` reckons a conversion holds at most beyond its
/// caller's buffers (`conversion_bytes`): of `triangle_count` triangles
/// that span `x`, `y` and `z`, at `voxel_size` with a band of
/// `band_voxels`. So that a caller can say what a conversion needs before
/// asking for it; 0 for a mesh or lattice the conversion refuses.
#[no_mangle]
pub extern "C" fn nv_conversion_bytes(
    triangle_count: usize,
    x: f64,
    y: f64,
    z: f64,
    voxel_size: f32,
    band_voxels: i32,
) -> f64 {
    if triangle_count > TRIANGLE_LIMIT || !parameters_valid(voxel_size, band_voxels) {
        return 0.;
    }
    match lattice_dims(Vec3 { x, y, z }, voxel_size as f64, band_voxels) {
        Some(dims) => conversion_bytes(triangle_count, dims) as f64,
        None => 0.,
    }
}

unsafe fn grid_at<'a>(data: *const u8, bytes: usize) -> Result<Grid<'a>, Error> {
    if data.is_null() {
        return Err(error(1, "Grid buffer is missing or too small."));
    }
    Grid::read(std::slice::from_raw_parts(data, bytes))
}

/// # Safety
/// `data` must hold `bytes` bytes, `points` `count * 3` floats and `output` `count` floats.
#[no_mangle]
pub unsafe extern "C" fn nv_sample(
    data: *const u8,
    bytes: usize,
    points: *const f32,
    count: usize,
    output: *mut f32,
) -> i32 {
    clear();
    let grid = match grid_at(data, bytes) {
        Ok(grid) => grid,
        Err(failure) => return report(failure),
    };
    if (points.is_null() || output.is_null()) && count > 0 {
        return report(error(1, "Sampling buffers are missing."));
    }
    if count == 0 {
        return 0;
    }
    match sample(
        &grid,
        std::slice::from_raw_parts(points, count * 3),
        std::slice::from_raw_parts_mut(output, count),
    ) {
        Ok(()) => 0,
        Err(failure) => report(failure),
    }
}

/// # Safety
/// As `nv_sample_extended_capped` without caps.
#[no_mangle]
pub unsafe extern "C" fn nv_sample_extended(
    data: *const u8,
    bytes: usize,
    xyz: *const f32,
    triangle_count: usize,
    points: *const f32,
    count: usize,
    output: *mut f32,
    max_bytes: usize,
) -> i32 {
    nv_sample_extended_capped(
        data,
        bytes,
        xyz,
        triangle_count,
        points,
        count,
        output,
        max_bytes,
        std::ptr::null(),
        f32::NAN,
    )
}

/// Whether extensions keep their trees for the next on the same triangles
/// (`keep_extension_tree`): on in the display's texture worker.
#[no_mangle]
pub extern "C" fn nv_keep_extension_trees(keep: i32) {
    KEEP_TREES.with(|trees| trees.set(keep != 0));
}

/// Build the tree that extensions on `count` triangles at `mesh` use, and
/// keep it (with `nv_keep_extension_trees`): the texture worker readies it
/// while the grid is made, which the extension itself needs.
///
/// # Safety
/// `mesh` must hold `count * 9` floats.
#[no_mangle]
pub unsafe extern "C" fn nv_extension_tree(mesh: *const f32, count: usize) -> i32 {
    clear();
    if mesh.is_null() || count == 0 {
        return report(error(
            1,
            "Distance extension requires the closed source mesh.",
        ));
    }
    if count > TRIANGLE_LIMIT || count > KERNEL_LIMIT.saturating_sub(live()) / TRIANGLE_BYTES {
        return report(error(
            2,
            "Distance extension exceeds the CPU query or mesh memory limit.",
        ));
    }
    let xyz = std::slice::from_raw_parts(mesh, count * 9);
    match Bvh::from_mesh(xyz, false) {
        Ok(bvh) => {
            keep_extension_tree(xyz, bvh);
            0
        }
        Err(failure) => report(failure),
    }
}

/// # Safety
/// Buffers must hold their stated counts; `caps` may be null or hold `count` floats.
#[no_mangle]
#[allow(clippy::too_many_arguments)]
pub unsafe extern "C" fn nv_sample_extended_capped(
    data: *const u8,
    bytes: usize,
    xyz: *const f32,
    triangle_count: usize,
    points: *const f32,
    count: usize,
    output: *mut f32,
    max_bytes: usize,
    caps: *const f32,
    negative_cap: f32,
) -> i32 {
    clear();
    let grid = match grid_at(data, bytes) {
        Ok(grid) => grid,
        Err(failure) => return report(failure),
    };
    if (points.is_null() || output.is_null()) && count > 0 {
        return report(error(1, "Sampling buffers are missing."));
    }
    if count == 0 {
        return 0;
    }
    let triangles = if xyz.is_null() || triangle_count > TRIANGLE_LIMIT {
        &[][..]
    } else {
        std::slice::from_raw_parts(xyz, triangle_count * 9)
    };
    if triangle_count > TRIANGLE_LIMIT {
        return report(error(
            2,
            "Distance extension exceeds the CPU query or mesh memory limit.",
        ));
    }
    let caps = if caps.is_null() {
        None
    } else {
        Some(std::slice::from_raw_parts(caps, count))
    };
    match sample_extended(
        &grid,
        triangles,
        std::slice::from_raw_parts(points, count * 3),
        std::slice::from_raw_parts_mut(output, count),
        max_bytes,
        caps,
        negative_cap,
    ) {
        Ok(()) => 0,
        Err(failure) => report(failure),
    }
}

/// 1 when the grid encloses anything (`Grid::encloses`), 0 when not, -1
/// with an error for bytes that are not a grid.
///
/// # Safety
/// `data` must hold `bytes` bytes.
#[no_mangle]
pub unsafe extern "C" fn nv_grid_encloses(data: *const u8, bytes: usize) -> i32 {
    clear();
    match grid_at(data, bytes) {
        Ok(grid) => grid.encloses() as i32,
        Err(failure) => {
            report(failure);
            -1
        }
    }
}

/// # Safety
/// `data` must hold `bytes` bytes and `output` eight floats.
#[no_mangle]
pub unsafe extern "C" fn nv_grid_meta(data: *const u8, bytes: usize, output: *mut f32) -> i32 {
    clear();
    let grid = match grid_at(data, bytes) {
        Ok(grid) => grid,
        Err(failure) => return report(failure),
    };
    if output.is_null() {
        return report(error(1, "Metadata output buffer is missing."));
    }
    std::slice::from_raw_parts_mut(output, 8).copy_from_slice(&grid.meta());
    0
}

/// A grid of distances sampled elsewhere (a Cage's: samples.rs
/// `grid_from_samples`): `nx * ny * nz` values, x fastest, node (i, j, k) at
/// `(ox, oy, oz) + spacing * (i, j, k)`, everything times `scale`, allocated
/// as `nv_alloc` allocates (`nv_result_size` bytes); null with an error on
/// failure.
///
/// # Safety
/// `values` must hold `nx * ny * nz` floats.
#[no_mangle]
#[allow(clippy::too_many_arguments)]
pub unsafe extern "C" fn nv_grid_from_samples(
    values: *const f32,
    nx: usize,
    ny: usize,
    nz: usize,
    ox: f64,
    oy: f64,
    oz: f64,
    spacing: f64,
    scale: f64,
    max_bytes: usize,
) -> *mut u8 {
    clear();
    RESULT_BYTES.with(|size| size.set(0));
    let count = nx.checked_mul(ny).and_then(|n| n.checked_mul(nz));
    let (Some(count), false) = (count, values.is_null()) else {
        report(error(1, "The cage's grid is not a grid of distances."));
        return std::ptr::null_mut();
    };
    let values = std::slice::from_raw_parts(values, count);
    let limit = max_bytes.min(KERNEL_LIMIT);
    match grid_from_samples(values, [nx, ny, nz], [ox, oy, oz], spacing, scale, limit) {
        Ok(bytes) => {
            let pointer = copy_out(bytes);
            if pointer.is_null() {
                report(error(2, "The cage's grid does not fit in memory."));
            }
            pointer
        }
        Err(failure) => {
            report(failure);
            std::ptr::null_mut()
        }
    }
}

/// A grid's 3D texture for the GPU display (`Grid::texture`), at most
/// `max_texels` texels and `max_count` along each axis, allocated as
/// `nv_alloc` allocates (`nv_result_size` bytes); null with an error on
/// failure.
///
/// # Safety
/// `data` must hold `bytes` bytes.
#[no_mangle]
pub unsafe extern "C" fn nv_grid_texture(
    data: *const u8,
    bytes: usize,
    max_texels: usize,
    max_count: i32,
) -> *mut u8 {
    clear();
    RESULT_BYTES.with(|size| size.set(0));
    let grid = match grid_at(data, bytes) {
        Ok(grid) => grid,
        Err(failure) => {
            report(failure);
            return std::ptr::null_mut();
        }
    };
    let texture = grid.texture(max_texels.max(27), max_count.max(3));
    let pointer = copy_out(texture);
    if pointer.is_null() {
        report(error(2, "The display texture does not fit in memory."));
    }
    pointer
}

/// `nv_grid_texture` with the faces either side of the source's creases
/// kept apart (crisp.rs `Grid::crisp_texture`): `xyz` holds the source's
/// `triangle_count` triangles, and faces that turn more than `degrees` from
/// one another make a crease. The same eight floats, then two half floats
/// a texel; or one a texel, as `nv_grid_texture` gives, where the source
/// has no crease the texture can hold.
///
/// # Safety
/// `data` must hold `bytes` bytes and `xyz` `triangle_count * 9` floats.
#[no_mangle]
pub unsafe extern "C" fn nv_grid_texture_crisp(
    data: *const u8,
    bytes: usize,
    max_texels: usize,
    max_count: i32,
    xyz: *const f32,
    triangle_count: usize,
    degrees: f32,
) -> *mut u8 {
    clear();
    RESULT_BYTES.with(|size| size.set(0));
    let grid = match grid_at(data, bytes) {
        Ok(grid) => grid,
        Err(failure) => {
            report(failure);
            return std::ptr::null_mut();
        }
    };
    if xyz.is_null() || triangle_count == 0 || !(degrees > 0. && degrees < 180.) {
        report(error(
            1,
            "Crisp edges need the closed source mesh and an angle.",
        ));
        return std::ptr::null_mut();
    }
    if triangle_count > TRIANGLE_LIMIT
        || triangle_count > KERNEL_LIMIT.saturating_sub(live()) / TRIANGLE_BYTES
    {
        report(error(
            2,
            "Crisp edges exceed the CPU query or mesh memory limit.",
        ));
        return std::ptr::null_mut();
    }
    let triangles = std::slice::from_raw_parts(xyz, triangle_count * 9);
    // (The tree the far texture's distances use, kept or built, and kept on.)
    let bvh = match Bvh::from_mesh(triangles, false) {
        Ok(bvh) => bvh,
        Err(failure) => {
            report(failure);
            return std::ptr::null_mut();
        }
    };
    let texture = grid.crisp_texture(max_texels.max(27), max_count.max(3), &bvh, degrees as f64);
    keep_extension_tree(triangles, bvh);
    let pointer = copy_out(texture);
    if pointer.is_null() {
        report(error(2, "The display texture does not fit in memory."));
    }
    pointer
}

#[cfg(test)]
mod tests {
    use super::*;

    fn box_mesh() -> Vec<f32> {
        let v: [[f32; 3]; 8] = [
            [-5., -4., -3.],
            [5., -4., -3.],
            [5., 4., -3.],
            [-5., 4., -3.],
            [-5., -4., 3.],
            [5., -4., 3.],
            [5., 4., 3.],
            [-5., 4., 3.],
        ];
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
            .flat_map(|face| face.iter().flat_map(|&i| v[i]))
            .collect()
    }
    /// A torus of `around` by `tube` quads, turned about x by `tilt`.
    fn torus_mesh(around: usize, tube: usize, tilt: f64) -> Vec<f32> {
        let point = |i: usize, j: usize| {
            let (u, v) = (
                (i % around) as f64 / around as f64 * std::f64::consts::TAU,
                (j % tube) as f64 / tube as f64 * std::f64::consts::TAU,
            );
            let r = 0.35 * (1. + 0.06 * (12. * u).sin() * (8. * v).sin());
            let (x, y, z) = (
                (1. + r * v.cos()) * u.cos(),
                r * v.sin(),
                (1. + r * v.cos()) * u.sin(),
            );
            [
                x,
                y * tilt.cos() - z * tilt.sin(),
                y * tilt.sin() + z * tilt.cos(),
            ]
        };
        let mut out = Vec::new();
        for i in 0..around {
            for j in 0..tube {
                let (a, b, c, d) = (
                    point(i, j),
                    point(i + 1, j),
                    point(i + 1, j + 1),
                    point(i, j + 1),
                );
                for p in [a, c, b, a, d, c] {
                    out.extend(p.map(|value| value as f32));
                }
            }
        }
        out
    }

    #[test]
    fn a_grid_encloses_what_its_mesh_holds_at_its_detail() {
        let solid = grid_from_mesh(&box_mesh(), 0.37, 4, 1 << 28, true).unwrap();
        assert!(Grid::read(&solid).unwrap().encloses());
        // A plate a thousandth of the box thick, tilted down to a corner that
        // no column of nodes passes through (a layer of nodes lies at its
        // lowest point): nothing inside at this detail, nodes all outside.
        let plate: Vec<f32> = box_mesh()
            .chunks(3)
            .flat_map(|p| {
                let (x, y) = (p[0] * 1.0371, p[1] * 0.9137);
                [x, y, p[2] * 0.001 - x * 0.01 - y * 0.007]
            })
            .collect();
        let thin = grid_from_mesh(&plate, 0.37, 4, 1 << 28, true).unwrap();
        let read = Grid::read(&thin).unwrap();
        assert!(!read.encloses());
        assert!(!read.leaves.is_empty(), "its surface's band is stored");
        // Not a grid: refused.
        assert_eq!(unsafe { nv_grid_encloses(thin.as_ptr(), 64) }, -1);
        assert_eq!(unsafe { nv_grid_encloses(solid.as_ptr(), solid.len()) }, 1);
        assert_eq!(unsafe { nv_grid_encloses(thin.as_ptr(), thin.len()) }, 0);
    }

    #[test]
    fn a_classification_hands_its_reading_to_the_conversion_of_its_mesh_only() {
        let (torus, other) = (torus_mesh(48, 20, 0.3), torus_mesh(40, 16, 0.7));
        let parts = |mesh: &[f32], record: Option<&[u8]>| {
            grid_parts_from_mesh(mesh, 0.05, 4, 1 << 28, true, record, 0, 1, 1).unwrap()
        };
        release_shells();
        READ.with(|read| *read.borrow_mut() = None);
        let fresh = parts(&torus, None);
        let record = known_external(&torus).unwrap();
        // Read by its classification, then converted: the same grid, and the reading is taken.
        release_shells();
        external_runs(&torus, 0, 1, 3).unwrap();
        assert!(READ.with(|read| read.borrow().is_some()));
        assert!(parts(&torus, Some(&record)) == fresh);
        assert!(READ.with(|read| read.borrow().is_none()));
        // Another mesh's reading is not used, and goes.
        release_shells();
        external_runs(&other, 0, 1, 3).unwrap();
        assert!(parts(&torus, Some(&record)) == fresh);
        assert!(READ.with(|read| read.borrow().is_none()));
        // A second classification of the mesh takes the first's reading and keeps it.
        external_runs(&torus, 0, 2, 4).unwrap();
        let again = external_runs(&torus, 1, 2, 4).unwrap();
        assert!(!again.is_empty() && READ.with(|read| read.borrow().is_some()));
        release_shells();
        assert!(parts(&torus, Some(&record)) == fresh);
    }

    #[test]
    fn a_mesh_classified_in_runs_converts_as_one_classified_whole() {
        // The buried box splits and leaves out triangles; the torus keeps all.
        let mut joined = box_mesh();
        joined.extend(
            box_mesh()
                .chunks(3)
                .flat_map(|p| [p[0] * 0.5 + 4., p[1] * 0.5, p[2] * 0.5]),
        );
        let torus = torus_mesh(60, 24, 0.3);
        for (mesh, voxel) in [(&joined, 0.37f32), (&torus, 0.05)] {
            release_shells();
            let whole = grid_from_mesh(mesh, voxel, 4, 1 << 28, true).unwrap();
            let known = known_external(mesh).expect("a conversion keeps its decisions");
            for (instances, runs) in [(1, 1), (2, 5), (3, 12), (7, 50)] {
                release_shells();
                let mut bytes = Vec::new();
                for first in (0..instances).rev() {
                    bytes.extend(external_runs(mesh, first, instances, runs).unwrap());
                }
                let record = join_external_runs(&bytes).unwrap();
                assert!(
                    record == known,
                    "{instances} instances, {runs} runs: the record"
                );
                // Each instance takes the record, then converts its parts.
                let mut parts = Vec::new();
                for first in 0..instances {
                    release_shells();
                    parts.extend(
                        grid_parts_from_mesh(
                            mesh,
                            voxel,
                            4,
                            1 << 28,
                            true,
                            Some(&record),
                            first,
                            instances,
                            12,
                        )
                        .unwrap(),
                    );
                    assert!(
                        known_external(mesh).as_ref() == Some(&record),
                        "it keeps the record"
                    );
                }
                assert!(
                    grid_from_parts(&parts, 1 << 28).unwrap() == whole,
                    "{instances} instances, {runs} runs: the grid"
                );
            }
        }
        // Runs left out, given twice or of another mesh, and another mesh's
        // record: refused.
        let run = |mesh: &[f32], first| external_runs(mesh, first, 2, 4).unwrap();
        assert!(join_external_runs(&run(&joined, 0)).is_err());
        assert!(
            join_external_runs(&[run(&joined, 0), run(&joined, 0), run(&joined, 1)].concat())
                .is_err()
        );
        assert!(join_external_runs(&[run(&joined, 0), run(&box_mesh(), 1)].concat()).is_err());
        assert!(join_external_runs(&[1u8; 40]).is_err());
        assert!(external_runs(&joined, 0, 0, 4).is_err());
        let other =
            join_external_runs(&[run(&box_mesh(), 0), run(&box_mesh(), 1)].concat()).unwrap();
        release_shells();
        assert!(
            grid_parts_from_mesh(&joined, 0.37, 4, 1 << 28, true, Some(&other), 0, 1, 1).is_err()
        );
        let mut record = join_external_runs(&[run(&joined, 1), run(&joined, 0)].concat()).unwrap();
        record.pop();
        assert!(
            grid_parts_from_mesh(&joined, 0.37, 4, 1 << 28, true, Some(&record), 0, 1, 1).is_err()
        );
    }

    /// `read_mesh` as it was, welding corners and matching edges by sorting.
    fn read_mesh_by_sorting(xyz: &[f32]) -> Result<(Vec<Triangle>, Bounds), Error> {
        let count = xyz.len() / 9;
        let mut keys: Vec<([u32; 3], u32)> = Vec::with_capacity(count * 3);
        let mut triangles = Vec::with_capacity(count);
        let mut bounds = Bounds::default();
        for i in 0..count {
            let mut points = [Vec3::default(); 3];
            for (j, point) in points.iter_mut().enumerate() {
                let mut bits = [0u32; 3];
                let mut coordinates = [0f64; 3];
                for axis in 0..3 {
                    let mut value = xyz[i * 9 + j * 3 + axis];
                    if !value.is_finite() {
                        return Err(error(1, "Mesh contains a non-finite coordinate."));
                    }
                    if value == 0. {
                        value = 0.;
                    }
                    bits[axis] = value.to_bits();
                    coordinates[axis] = value as f64;
                }
                keys.push((bits, (i * 3 + j) as u32));
                *point = Vec3 {
                    x: coordinates[0],
                    y: coordinates[1],
                    z: coordinates[2],
                };
                bounds.include(*point);
            }
            let [a, b, c] = points;
            let normal = cross(b - a, c - a);
            if !(dot(normal, normal) > 0.) {
                return Err(error(1, "Mesh contains a degenerate triangle."));
            }
            triangles.push(Triangle::new([a, b, c]));
        }
        keys.sort_unstable_by_key(|key| key.0);
        let mut ids = vec![0u32; count * 3];
        let mut unique = 0u32;
        for k in 0..keys.len() {
            if k > 0 && keys[k].0 != keys[k - 1].0 {
                unique += 1;
            }
            ids[keys[k].1 as usize] = unique;
        }
        let mut edges: Vec<(u32, u32, i32, u32)> = Vec::with_capacity(count * 3);
        for i in 0..count {
            for j in 0..3 {
                let a = ids[i * 3 + j];
                let b = ids[i * 3 + (j + 1) % 3];
                edges.push((a.min(b), a.max(b), if a < b { 1 } else { -1 }, i as u32));
            }
        }
        edges.sort_unstable_by_key(|edge| (edge.0, edge.1));
        let mut components: Vec<u32> = (0..count as u32).collect();
        fn root(components: &mut [u32], mut face: u32) -> u32 {
            while components[face as usize] != face {
                components[face as usize] = components[components[face as usize] as usize];
                face = components[face as usize];
            }
            face
        }
        let mut i = 0;
        while i < edges.len() {
            let mut end = i + 1;
            while end < edges.len() && edges[end].0 == edges[i].0 && edges[end].1 == edges[i].1 {
                end += 1;
            }
            if end - i != 2 || edges[i].2 + edges[i + 1].2 != 0 {
                return Err(error(
                    3,
                    "Mesh must be closed and consistently wound: each edge needs two opposite faces.",
                ));
            }
            let first = root(&mut components, edges[i].3);
            let second = root(&mut components, edges[i + 1].3);
            components[second as usize] = first;
            i = end;
        }
        for (i, triangle) in triangles.iter_mut().enumerate() {
            triangle.component = root(&mut components, i as u32);
        }
        let center = (bounds.min + bounds.max) * 0.5;
        let mut volume6 = 0.;
        for t in &triangles {
            volume6 += dot(t.a - center, cross(t.b - center, t.c - center));
        }
        let extent = bounds.max - bounds.min;
        let box_volume = extent.x * extent.y * extent.z;
        if !(box_volume > 0.) || volume6.abs() < box_volume * 1e-12 {
            return Err(error(1, "Mesh has no reliable enclosed volume."));
        }
        Ok((triangles, bounds))
    }

    #[test]
    fn read_mesh_welds_and_matches_edges_as_sorting_did() {
        // The same triangles, bounds and shells (triangles share a shell in
        // one exactly when they do in the other), or the same refusal.
        let same = |xyz: &[f32]| {
            let (found, expected) = (read_mesh(xyz), read_mesh_by_sorting(xyz));
            match (found, expected) {
                (Ok((found, bounds)), Ok((expected, expected_bounds))) => {
                    let corners =
                        |t: &Triangle| [t.a, t.b, t.c].map(|p| [p.x, p.y, p.z].map(f64::to_bits));
                    assert_eq!(found.len(), expected.len());
                    let mut names = std::collections::HashMap::new();
                    let mut named = std::collections::HashMap::new();
                    for (f, e) in found.iter().zip(&expected) {
                        assert_eq!(corners(f), corners(e));
                        assert_eq!(
                            *names.entry(f.component).or_insert(e.component),
                            e.component
                        );
                        assert_eq!(
                            *named.entry(e.component).or_insert(f.component),
                            f.component
                        );
                    }
                    let bits =
                        |b: &Bounds| [b.min, b.max].map(|p| [p.x, p.y, p.z].map(f64::to_bits));
                    assert_eq!(bits(&bounds), bits(&expected_bounds));
                    names.len()
                }
                (Err(found), Err(expected)) => {
                    assert_eq!(found, expected);
                    0
                }
                (found, expected) => panic!("{:?} against {:?}", found.err(), expected.err()),
            }
        };
        let shifted = |mesh: Vec<f32>, by: f32| {
            mesh.chunks(3)
                .flat_map(|p| [p[0] + by, p[1], p[2]])
                .collect::<Vec<f32>>()
        };
        assert_eq!(same(&box_mesh()), 1);
        assert_eq!(same(&torus_mesh(64, 24, 0.3)), 1);
        // Shells apart, overlapping and nested.
        assert_eq!(same(&[box_mesh(), shifted(box_mesh(), 30.)].concat()), 2);
        assert_eq!(
            same(&[box_mesh(), shifted(box_mesh(), 4.), torus_mesh(40, 16, 0.)].concat()),
            3
        );
        let inner: Vec<f32> = box_mesh()
            .chunks(9)
            .flat_map(|t| [&t[0..3], &t[6..9], &t[3..6]].concat())
            .map(|v| v * 0.5)
            .collect();
        assert_eq!(same(&[box_mesh(), inner].concat()), 2);
        // -0 and +0 weld.
        let signed: Vec<f32> = [box_mesh(), shifted(box_mesh(), 5.)]
            .concat()
            .iter()
            .map(|&v| if v == 0. { -0. } else { v })
            .collect();
        same(&signed);
        // Refusals: an open mesh, a face turned, a face twice, a degenerate
        // face, a non-finite corner, a flat mesh.
        let mut open = box_mesh();
        open.truncate(open.len() - 9);
        same(&open);
        let mut turned = box_mesh();
        turned[..9].copy_from_slice(
            &[
                box_mesh()[..3].to_vec(),
                box_mesh()[6..9].to_vec(),
                box_mesh()[3..6].to_vec(),
            ]
            .concat(),
        );
        same(&turned);
        same(
            &[
                box_mesh(),
                box_mesh()[..9].to_vec(),
                box_mesh()[..9].to_vec(),
            ]
            .concat(),
        );
        let mut degenerate = box_mesh();
        degenerate[3..6].copy_from_slice(&box_mesh()[..3]);
        same(&degenerate);
        let mut infinite = box_mesh();
        infinite[40] = f32::INFINITY;
        same(&infinite);
        let flat: Vec<f32> = box_mesh()
            .chunks(3)
            .flat_map(|p| [p[0], p[1], 0.])
            .collect();
        same(&flat);
    }

    #[test]
    fn rays_through_the_scan_index_cross_what_the_tree_crosses() {
        let bits = |hits: &[Crossing]| -> Vec<(u64, u64, u32, i32)> {
            hits.iter()
                .map(|h| (h.z.to_bits(), h.precision.to_bits(), h.component, h.winding))
                .collect()
        };
        let triangle_bits = |t: &Triangle| -> [u64; 10] {
            [
                t.a.x.to_bits(),
                t.a.y.to_bits(),
                t.a.z.to_bits(),
                t.b.x.to_bits(),
                t.b.y.to_bits(),
                t.b.z.to_bits(),
                t.c.x.to_bits(),
                t.c.y.to_bits(),
                t.c.z.to_bits(),
                t.component as u64,
            ]
        };
        let mut joined = box_mesh();
        joined.extend(
            box_mesh()
                .chunks(3)
                .flat_map(|p| [p[0] * 0.5 + 4., p[1] * 0.5, p[2] * 0.5]),
        );
        // Walls a hair off vertical: slivers seen along Z.
        let leaning: Vec<f32> = box_mesh()
            .chunks(3)
            .flat_map(|p| {
                let (y, z, t) = (p[1] as f64, p[2] as f64, 1e-7f64);
                [
                    p[0],
                    (y * t.cos() - z * t.sin()) as f32,
                    (y * t.sin() + z * t.cos()) as f32,
                ]
            })
            .collect();
        let meshes = [
            box_mesh(),
            joined,
            leaning,
            torus_mesh(60, 24, 0.3),
            torus_mesh(40, 16, 0.),
        ];
        let mut seed = 12345u64;
        let mut random = move || {
            seed = seed
                .wrapping_mul(6364136223846793005)
                .wrapping_add(1442695040888963407);
            (seed >> 11) as f64 / (1u64 << 53) as f64
        };
        for (m, mesh) in meshes.iter().enumerate() {
            let (triangles, bounds) = read_mesh(mesh).unwrap();
            let tree = Bvh::new(triangles.clone());
            let index = ScanIndex::new(&tree).unwrap();
            let (mut a, mut b) = (Vec::new(), Vec::new());
            let mut rays: Vec<(f64, f64)> = (0..4000)
                .map(|_| {
                    let (u, v) = (random() * 1.2 - 0.1, random() * 1.2 - 0.1);
                    (
                        bounds.min.x + u * (bounds.max.x - bounds.min.x),
                        bounds.min.y + v * (bounds.max.y - bounds.min.y),
                    )
                })
                .collect();
            // Exactly through corners and edges, where crossings merge.
            for t in &triangles {
                rays.push((t.a.x, t.a.y));
                rays.push(((t.a.x + t.b.x) * 0.5, (t.a.y + t.b.y) * 0.5));
            }
            let mut crossed = 0;
            for (x, y) in rays {
                tree.scanline(x, y, &mut a);
                index.scanline(x, y, &mut b);
                assert_eq!(bits(&a), bits(&b), "mesh {m}, ray at ({x}, {y})");
                crossed += a.len();
                // Below a depth, the crossings that can count wind as all of
                // them do: at each crossing, a hair either side and past the mesh.
                let margin = below_margin(&bounds);
                let winding = |hits: &[Crossing], z: f64| {
                    hits.iter()
                        .filter(|hit| hit.z < z)
                        .map(|hit| hit.winding)
                        .sum::<i32>()
                };
                let depths: Vec<f64> = b
                    .iter()
                    .flat_map(|hit| {
                        [
                            hit.z,
                            hit.z - 1e-12 * (1. + hit.z.abs()),
                            hit.z + 1e-12 * (1. + hit.z.abs()),
                        ]
                    })
                    .chain([
                        bounds.min.z - 1.,
                        bounds.max.z + 1.,
                        (bounds.min.z + bounds.max.z) / 2.,
                    ])
                    .collect();
                let mut below = Vec::new();
                for z in depths {
                    index.scanline_below(x, y, z, margin, &mut below);
                    assert_eq!(
                        winding(&below, z),
                        winding(&b, z),
                        "mesh {m}, ray at ({x}, {y}), depth {z}"
                    );
                }
            }
            assert!(crossed > 0, "mesh {m}: rays cross it");
            let by_tree = external_parts_by(&tree, None, &triangles, &bounds);
            let by_index = external_parts_by(&tree, Some(&index), &triangles, &bounds);
            assert_eq!(by_tree.is_some(), m == 1, "mesh {m}: buried parts left out");
            assert_eq!(
                by_tree.map(|parts| parts.iter().map(triangle_bits).collect::<Vec<_>>()),
                by_index.map(|parts| parts.iter().map(triangle_bits).collect::<Vec<_>>()),
                "mesh {m}: the same external parts"
            );
        }
    }

    #[test]
    fn a_grid_converted_in_parts_is_the_grid_converted_whole() {
        // A box, and a box with a half-size one through its +x face (buried
        // triangles a source's distances leave out), plain and external, in
        // parts dealt to several instances and joined in another order.
        let mut joined = box_mesh();
        joined.extend(
            box_mesh()
                .chunks(3)
                .flat_map(|p| [p[0] * 0.5 + 4., p[1] * 0.5, p[2] * 0.5]),
        );
        for mesh in [box_mesh(), joined] {
            for external in [false, true] {
                let whole = grid_from_mesh(&mesh, 0.37, 4, 1 << 28, external).unwrap();
                // More parts than block columns leaves some empty.
                for (instances, parts) in [(1, 1), (2, 8), (3, 12), (4, 5), (7, 200)] {
                    let mut bytes = Vec::new();
                    for first in (0..instances).rev() {
                        bytes.extend(
                            grid_parts_from_mesh(
                                &mesh,
                                0.37,
                                4,
                                1 << 28,
                                external,
                                None,
                                first,
                                instances,
                                parts,
                            )
                            .unwrap(),
                        );
                    }
                    let assembled = grid_from_parts(&bytes, 1 << 28).unwrap();
                    assert!(assembled == whole, "{instances} instances, {parts} parts");
                }
            }
        }
        // A part left out, one given twice, another grid's: refused.
        let mesh = box_mesh();
        let half = |first| {
            grid_parts_from_mesh(&mesh, 0.37, 4, 1 << 28, false, None, first, 2, 4).unwrap()
        };
        assert!(grid_from_parts(&half(0), 1 << 28).is_err());
        assert!(grid_from_parts(&[half(0), half(0), half(1)].concat(), 1 << 28).is_err());
        let other = grid_parts_from_mesh(&mesh, 0.5, 4, 1 << 28, false, None, 1, 2, 4).unwrap();
        assert!(grid_from_parts(&[half(0), other].concat(), 1 << 28).is_err());
        assert!(grid_from_parts(&[0u8; 16], 1 << 28).is_err());
        assert!(grid_parts_from_mesh(&mesh, 0.37, 4, 1 << 28, false, None, 0, 0, 4).is_err());
    }

    #[test]
    fn buried_faces_and_buried_parts_of_faces_are_left_out() {
        // A half-size box through the main box's +x face: its -x face lies
        // inside the main box; its side faces, and the main box's +x face
        // where the small box covers it, lie partly inside.
        let mut mesh = box_mesh();
        mesh.extend(
            box_mesh()
                .chunks(3)
                .flat_map(|p| [p[0] * 0.5 + 4., p[1] * 0.5, p[2] * 0.5]),
        );
        let (triangles, bounds) = read_mesh(&mesh).unwrap();
        let all = Bvh::new(triangles.clone());
        let outer = external_triangles(&mesh, &triangles, &bounds, Some(&all)).unwrap();
        let area = |t: &Triangle| {
            let n = cross(t.b - t.a, t.c - t.a);
            0.5 * dot(n, n).sqrt()
        };
        // The union's outside: the main box (376) less the covered 4 x 3, plus
        // the 1.5 the small box stands out (its +x face, 12, and sides, 21).
        let total: f64 = outer.iter().map(area).sum();
        assert!((total - 397.).abs() < 1.5, "outer area {total}");
        // Nothing kept lies inside the union.
        for t in &outer {
            let c = t.center();
            let in_main = c.x.abs() < 4.99 && c.y.abs() < 3.99 && c.z.abs() < 2.99;
            let in_small = (c.x - 4.).abs() < 2.49 && c.y.abs() < 1.99 && c.z.abs() < 1.49;
            assert!(!(in_main && in_small), "buried part kept at {c:?}");
        }
        // A source conversion measures distance to the external triangles only:
        // just outside the buried face, inside the first box, the distance is
        // to the first box's walls (over 1.5), not to the buried face.
        let grid = grid_from_mesh(&mesh, 0.25, 4, 128 << 20, true).unwrap();
        let read = Grid::read(&grid).unwrap();
        assert!(
            read.sample([1.4, 0., 0.]) <= -0.99,
            "{}",
            read.sample([1.4, 0., 0.])
        );
        let plain = grid_from_mesh(&mesh, 0.25, 4, 128 << 20, false).unwrap();
        near(Grid::read(&plain).unwrap().sample([1.4, 0., 0.]), -0.1);
        release_shells();
    }

    /// Triangles at random within a cube 2 across, every seventh a copy of
    /// the one before it (centres that tie when a tree splits them).
    fn random_triangles(count: usize, seed: u64) -> Vec<Triangle> {
        let mut seed = seed;
        let mut random = move || {
            seed = seed
                .wrapping_mul(6364136223846793005)
                .wrapping_add(1442695040888963407);
            (seed >> 11) as f64 / (1u64 << 53) as f64 * 2. - 1.
        };
        let mut triangles: Vec<Triangle> = Vec::with_capacity(count);
        for i in 0..count {
            if i % 7 == 6 {
                triangles.push(triangles[i - 1]);
                continue;
            }
            let mut point = || Vec3 {
                x: random(),
                y: random(),
                z: random(),
            };
            let a = point();
            let mut triangle = Triangle::new([a, a + point() * 0.1, a + point() * 0.1]);
            triangle.component = (i % 3) as u32;
            triangles.push(triangle);
        }
        triangles
    }

    fn triangle_bits(t: &Triangle) -> [u64; 10] {
        [
            t.a.x.to_bits(),
            t.a.y.to_bits(),
            t.a.z.to_bits(),
            t.b.x.to_bits(),
            t.b.y.to_bits(),
            t.b.z.to_bits(),
            t.c.x.to_bits(),
            t.c.y.to_bits(),
            t.c.z.to_bits(),
            t.component as u64,
        ]
    }

    #[test]
    fn a_tree_has_at_most_half_as_many_nodes_as_triangles_and_one() {
        // By how a tree splits, for every count a mesh converts with.
        let mut nodes = vec![1usize; TRIANGLE_LIMIT + 2];
        for count in 0..nodes.len() {
            if count > 8 {
                nodes[count] = 1 + nodes[count / 2] + nodes[count - count / 2];
            }
            assert!(nodes[count] <= Bvh::most_nodes(count), "{count} triangles");
        }
        // As built: that many nodes, in the room reserved for them.
        for count in [
            1, 2, 8, 9, 10, 15, 16, 17, 18, 19, 35, 36, 37, 100, 1000, 4097, 20_000,
        ] {
            let bvh = Bvh::new(random_triangles(count, count as u64));
            assert_eq!(bvh.nodes.len(), nodes[count], "{count} triangles");
            assert_eq!(bvh.triangles.len(), count);
            assert!(bvh.order.is_empty() && bvh.centers.is_empty());
        }
    }

    #[test]
    fn a_tree_ordered_in_place_is_the_tree_ordered_into_a_second_list() {
        // The leaf order as it was applied before: collected into another
        // list, beside twice as many nodes as triangles.
        fn collected(triangles: Vec<Triangle>) -> Bvh {
            let count = triangles.len() as u32;
            let mut bvh = Bvh {
                order: (0..count).collect(),
                centers: triangles.iter().map(Triangle::center).collect(),
                nodes: Vec::with_capacity(triangles.len() * 2),
                triangles,
                smooth: std::cell::OnceCell::new(),
            };
            bvh.build(0, count);
            bvh.triangles = bvh
                .order
                .iter()
                .map(|&index| bvh.triangles[index as usize])
                .collect();
            bvh.order = Vec::new();
            bvh.centers = Vec::new();
            bvh
        }
        let node_bits = |node: &Node| {
            let b = &node.bounds;
            (
                [b.min.x, b.min.y, b.min.z, b.max.x, b.max.y, b.max.z].map(f64::to_bits),
                [node.begin, node.count, node.left, node.right],
            )
        };
        let crossing_bits = |hits: &[Crossing]| -> Vec<(u64, u64, u32, i32)> {
            hits.iter()
                .map(|h| (h.z.to_bits(), h.precision.to_bits(), h.component, h.winding))
                .collect()
        };
        let mut meshes: Vec<Vec<Triangle>> = [1, 7, 8, 9, 64, 1000, 5003]
            .into_iter()
            .map(|count| random_triangles(count, 77 + count as u64))
            .collect();
        meshes.push(read_mesh(&torus_mesh(60, 24, 0.3)).unwrap().0);
        meshes.push(read_mesh(&box_mesh()).unwrap().0);
        let mut seed = 2024u64;
        let mut random = move || {
            seed = seed
                .wrapping_mul(6364136223846793005)
                .wrapping_add(1442695040888963407);
            (seed >> 11) as f64 / (1u64 << 53) as f64 * 3. - 1.5
        };
        for (m, mesh) in meshes.into_iter().enumerate() {
            let (before, now) = (collected(mesh.clone()), Bvh::new(mesh));
            assert_eq!(
                now.triangles.iter().map(triangle_bits).collect::<Vec<_>>(),
                before
                    .triangles
                    .iter()
                    .map(triangle_bits)
                    .collect::<Vec<_>>(),
                "mesh {m}: triangles in the same order"
            );
            assert_eq!(
                now.nodes.iter().map(node_bits).collect::<Vec<_>>(),
                before.nodes.iter().map(node_bits).collect::<Vec<_>>(),
                "mesh {m}: the same nodes"
            );
            let (mut a, mut b) = (Vec::new(), Vec::new());
            for _ in 0..2000 {
                let p = Vec3 {
                    x: random(),
                    y: random(),
                    z: random(),
                };
                for limit in [0.05, 0.5, 10.] {
                    assert_eq!(
                        now.distance(p, limit).to_bits(),
                        before.distance(p, limit).to_bits(),
                        "mesh {m}: distance at {p:?} within {limit}"
                    );
                }
                now.scanline(p.x, p.y, &mut a);
                before.scanline(p.x, p.y, &mut b);
                assert_eq!(
                    crossing_bits(&a),
                    crossing_bits(&b),
                    "mesh {m}: ray at {p:?}"
                );
            }
        }
    }

    #[test]
    fn outer_parts_are_listed_in_exactly_the_room_they_take() {
        // The list as it grew before, a part at a time from room for the
        // mesh's triangles.
        fn grown(triangles: &[Triangle], decisions: &[u8]) -> Option<Vec<Triangle>> {
            let mut out = Vec::with_capacity(triangles.len());
            let (mut changed, mut next) = (false, decisions.iter());
            let mut stack: Vec<(Triangle, u32)> = Vec::new();
            for triangle in triangles {
                stack.push((*triangle, 0));
                while let Some((t, depth)) = stack.pop() {
                    match next.next() {
                        Some(&KEPT) => out.push(t),
                        Some(&LEFT_OUT) => changed = true,
                        Some(&SPLIT) if depth < 10 => {
                            changed = true;
                            for piece in quarters(&t) {
                                stack.push((piece, depth + 1));
                            }
                        }
                        _ => panic!("decisions of another mesh"),
                    }
                }
            }
            assert!(next.next().is_none());
            (changed && !out.is_empty()).then_some(out)
        }
        // A box with a half-size one through its +x face, then another
        // through that one's: buried faces, and faces buried in part.
        let mut joined = box_mesh();
        for (scale, shift) in [(0.5, 4.), (0.25, 6.)] {
            joined.extend(
                box_mesh()
                    .chunks(3)
                    .flat_map(|p| [p[0] * scale + shift, p[1] * scale, p[2] * scale]),
            );
        }
        for (m, mesh) in [joined, box_mesh(), torus_mesh(40, 16, 0.2)]
            .iter()
            .enumerate()
        {
            let (triangles, bounds) = read_mesh(mesh).unwrap();
            let all = Bvh::new(triangles.clone());
            let decisions = external_decisions(&all, None, &triangles, &bounds, 0..triangles.len());
            let parts = replay_external(&triangles, &decisions).unwrap();
            assert_eq!(parts.is_some(), m == 0, "mesh {m}: buried parts left out");
            if let Some(parts) = &parts {
                assert_eq!(parts.capacity(), parts.len(), "mesh {m}");
                assert!(parts.len() > triangles.len(), "mesh {m}: split into more");
            }
            assert_eq!(
                parts.map(|parts| parts.iter().map(triangle_bits).collect::<Vec<_>>()),
                grown(&triangles, &decisions)
                    .map(|parts| parts.iter().map(triangle_bits).collect::<Vec<_>>()),
                "mesh {m}: the same parts in the same order"
            );
            // Decisions that end early, run on, or split past the last depth fit no mesh.
            assert!(replay_external(&triangles, &decisions[1..]).is_err());
            let mut longer = decisions.clone();
            longer.push(KEPT);
            assert!(replay_external(&triangles, &longer).is_err());
            assert!(replay_external(&triangles[..1], &[SPLIT; 16]).is_err());
            assert!(replay_external(&triangles[..1], &[3]).is_err());
        }
    }

    #[test]
    fn a_conversion_is_reckoned_as_its_export_says() {
        // What a caller is told a conversion holds is what the conversion
        // checks its allowance against, less the caller's own buffers.
        let dims = lattice_dims(
            Vec3 {
                x: 2.,
                y: 1.,
                z: 0.5,
            },
            2. / 96.,
            4,
        )
        .unwrap();
        assert_eq!(dims, [109, 61, 37]);
        let told = nv_conversion_bytes(1000, 2., 1., 0.5, 2. / 96., 4);
        assert_eq!(told, conversion_bytes(1000, dims) as f64);
        assert_eq!(
            conversion_bytes(1000, dims),
            1000 * TRIANGLE_BYTES + 14 * 8 * 5 * 4096 + 64 * 37 * 5 + (2 << 20)
        );
        // A mesh or a lattice the conversion refuses is told as nothing.
        assert_eq!(
            nv_conversion_bytes(TRIANGLE_LIMIT + 1, 2., 1., 0.5, 0.1, 4),
            0.
        );
        assert_eq!(nv_conversion_bytes(1000, 2., 1., 0.5, 1e-4, 4), 0.);
        assert_eq!(nv_conversion_bytes(1000, 2., 1., 0.5, 0.1, 1), 0.);
        assert_eq!(nv_triangle_limit(), TRIANGLE_LIMIT);
    }

    #[test]
    fn the_tree_kept_after_a_conversion_holds_a_mesh_of_the_most_triangles() {
        // A tree holds no more than its triangles and the most nodes they make.
        let most = |count: usize| {
            count * std::mem::size_of::<Triangle>()
                + Bvh::most_nodes(count) * std::mem::size_of::<Node>()
        };
        for count in [1, 9, 1000, 20_000] {
            let bvh = Bvh::new(random_triangles(count, 5 + count as u64));
            assert!(bvh.bytes() <= most(count), "{count} triangles");
        }
        // With its mesh's coordinates, and an eighth more parts than
        // triangles (a source's, split where its shells cross).
        let parts = TRIANGLE_LIMIT + TRIANGLE_LIMIT / 8;
        assert!(TRIANGLE_LIMIT * 36 + most(parts) <= LAST_BVH_LIMIT);
    }

    fn near(actual: f32, expected: f32) {
        assert!(
            (actual - expected).abs() <= 1e-4,
            "expected {expected}, got {actual}"
        );
    }

    // A half float's value from its bits.
    fn half_value(bits: u16) -> f32 {
        let sign = if bits & 0x8000 != 0 { -1. } else { 1. };
        let exponent = ((bits >> 10) & 0x1f) as i32;
        let fraction = (bits & 0x3ff) as f32;
        sign * match exponent {
            0 => fraction * 2f32.powi(-24),
            0x1f if fraction == 0. => f32::INFINITY,
            0x1f => f32::NAN,
            _ => (1. + fraction / 1024.) * 2f32.powi(exponent - 15),
        }
    }

    #[test]
    fn half_floats_are_the_nearest_ties_to_even() {
        for sign in [0u16, 0x8000] {
            for bits in 0..0x7c00u16 {
                let h = sign | bits;
                assert_eq!(half_bits(half_value(h)), h, "{h:#06x} returns to itself");
                if bits + 1 < 0x7c00 {
                    // Halfway to the next half (in magnitude) goes to the even
                    // one; the Float32 either side, to its side.
                    let (low, high) = (half_value(h) as f64, half_value(h + 1) as f64);
                    let middle = ((low + high) / 2.) as f32;
                    assert_eq!(
                        middle as f64,
                        (low + high) / 2.,
                        "the midpoint is a Float32"
                    );
                    let even = if h & 1 == 0 { h } else { h + 1 };
                    assert_eq!(half_bits(middle), even, "between {h:#06x} and the next");
                    assert_eq!(half_bits(f32::from_bits(middle.to_bits() + 1)), h + 1);
                    assert_eq!(half_bits(f32::from_bits(middle.to_bits() - 1)), h);
                }
            }
        }
        assert_eq!(
            half_bits(65519.),
            0x7bff,
            "below the last midpoint: the largest half"
        );
        assert_eq!(
            half_bits(65520.),
            0x7c00,
            "the last midpoint ties to even: infinity"
        );
        assert_eq!(half_bits(1e30), 0x7c00);
        assert_eq!(half_bits(-1e30), 0xfc00);
        assert_eq!(half_bits(f32::INFINITY), 0x7c00);
        assert_eq!(half_bits(f32::NEG_INFINITY), 0xfc00);
        assert_eq!(half_bits(f32::NAN) & 0x7e00, 0x7e00, "a quiet NaN");
        assert_eq!(half_bits(-0.), 0x8000);
        assert_eq!(
            half_bits(2f32.powi(-25)),
            0,
            "half the smallest subnormal ties to zero"
        );
        assert_eq!(half_bits(f32::from_bits(2f32.powi(-25).to_bits() + 1)), 1);
        assert_eq!(half_bits(f32::MIN_POSITIVE / 2.), 0, "a Float32 subnormal");
    }

    #[test]
    fn a_grid_texture_holds_its_nodes_values_and_the_band_around_them() {
        let bytes = grid_from_mesh(&box_mesh(), 0.25, 4, 128 << 20, false).unwrap();
        let grid = Grid::read(&bytes).unwrap();
        let header = |texture: &[u8]| -> [f32; 8] {
            std::array::from_fn(|i| {
                f32::from_le_bytes(texture[i * 4..i * 4 + 4].try_into().unwrap())
            })
        };
        for (budget, axis) in [(usize::MAX, i32::MAX), (20_000, i32::MAX), (usize::MAX, 30)] {
            let texture = grid.texture(budget, axis);
            let [ox, oy, oz, spacing, nx, ny, nz, band] = header(&texture);
            let counts = [nx as i32, ny as i32, nz as i32];
            let stride = (spacing as f64 / grid.voxel).round() as i32;
            assert!(counts.iter().map(|&n| n as usize).product::<usize>() <= budget);
            assert!(
                counts.iter().all(|&n| n <= axis),
                "{counts:?} within {axis} along each axis"
            );
            assert_eq!(band, grid.band);
            assert_eq!(
                texture.len(),
                32 + counts.iter().map(|&n| n as usize).product::<usize>() * 2
            );
            if budget == usize::MAX && axis == i32::MAX {
                assert_eq!(stride, 1);
                assert_eq!(
                    counts,
                    grid.dims.map(|n| n + 2),
                    "every node and one more on each side"
                );
            } else {
                assert!(stride > 1, "a coarser texture within the budget");
            }
            let texel = |x: i32, y: i32, z: i32| {
                let at = 32 + ((z * counts[1] + y) * counts[0] + x) as usize * 2;
                half_value(u16::from_le_bytes([texture[at], texture[at + 1]]))
            };
            // Each texel, its node's value over the band; outside the domain, +band.
            for z in 0..counts[2] {
                for y in 0..counts[1] {
                    for x in 0..counts[0] {
                        let expected =
                            grid.value((x - 1) * stride, (y - 1) * stride, (z - 1) * stride)
                                / grid.band;
                        assert!(
                            (texel(x, y, z) - expected).abs() <= 1. / 2048.,
                            "texel {x} {y} {z}"
                        );
                    }
                }
            }
            for edge in [0, counts[0] - 1] {
                assert_eq!(texel(edge, counts[1] / 2, counts[2] / 2), 1., "padding");
            }
            if stride == 1 {
                // Interpolated as a GPU interpolates a texture, it gives what `sample` gives.
                let origin = [ox as f64, oy as f64, oz as f64];
                let mut rng = 0x2545_f491_4f6c_dd1du64;
                let mut random = || {
                    rng ^= rng << 13;
                    rng ^= rng >> 7;
                    rng ^= rng << 17;
                    (rng >> 11) as f64 / (1u64 << 53) as f64
                };
                for _ in 0..2000 {
                    let p = [
                        random() * 13. - 6.5,
                        random() * 11. - 5.5,
                        random() * 9. - 4.5,
                    ];
                    let q = [0, 1, 2].map(|a| (p[a] - origin[a]) / spacing as f64);
                    let base = q.map(|v| v.floor() as i32);
                    let mut value = 0.;
                    for corner in 0..8 {
                        let mut weight = 1.;
                        let mut at = [0; 3];
                        for a in 0..3 {
                            let step = (corner >> a) & 1;
                            let t = q[a] - base[a] as f64;
                            weight *= if step == 1 { t } else { 1. - t };
                            at[a] = (base[a] + step).clamp(0, counts[a] - 1);
                        }
                        value += weight * texel(at[0], at[1], at[2]) as f64;
                    }
                    let expected = grid.sample(p.map(|v| v as f32)) as f64 / grid.band as f64;
                    assert!(
                        (value - expected).abs() < 2e-3,
                        "at {p:?}: {value} against {expected}"
                    );
                }
            }
        }
    }

    #[test]
    fn the_largest_grid_is_a_texture_of_every_node_within_the_displays_texels() {
        // 256 nodes a side: as many as a conversion makes (`CELL_LIMIT`). One
        // block of it lies inside, to tell where its texels fall.
        let dims = [256i32; 3];
        assert_eq!(
            dims.iter().map(|&n| n as usize).product::<usize>(),
            CELL_LIMIT
        );
        let blocks = dims.map(|n| (n + 7) / 8);
        let mut table = vec![TILE_OUTSIDE; blocks.iter().map(|&n| n as usize).product()];
        let inside = [5, 9, 17];
        table[((inside[0] * blocks[1] + inside[1]) * blocks[2] + inside[2]) as usize] = TILE_INSIDE;
        let grid = Grid {
            dims,
            blocks,
            band: 4.,
            origin: [0.; 3],
            voxel: 1.,
            inverse: 1.,
            active: [[0; 3], dims.map(|n| n - 1)],
            kept: false,
            table: Values::Owned(table),
            leaves: Values::Owned(Vec::new()),
        };
        let header = |texture: &[u8], i: usize| {
            f32::from_le_bytes(texture[i * 4..i * 4 + 4].try_into().unwrap())
        };
        // The display's texels (src/volume-texture.ts NEAR_TEXELS) and the
        // most along an axis the page asks of a GPU.
        let texture = grid.texture(1 << 25, 512);
        assert_eq!(header(&texture, 3), 1., "every node");
        let counts = [4, 5, 6].map(|i| header(&texture, i) as i32);
        assert_eq!(counts, dims.map(|n| n + 2));
        assert_eq!(texture.len(), 32 + 258 * 258 * 258 * 2);
        let texel = |x: i32, y: i32, z: i32| {
            let at = 32 + ((z * counts[1] + y) * counts[0] + x) as usize * 2;
            half_value(u16::from_le_bytes([texture[at], texture[at + 1]]))
        };
        // Texel t holds node t - 1: the inside block's first and last nodes, and the nodes beside them.
        let first = inside.map(|block| block * 8 + 1);
        assert_eq!(texel(first[0], first[1], first[2]), -1.);
        assert_eq!(texel(first[0] + 7, first[1] + 7, first[2] + 7), -1.);
        assert_eq!(texel(first[0] - 1, first[1], first[2]), 1.);
        assert_eq!(texel(first[0] + 7, first[1] + 7, first[2] + 8), 1.);
        // Within the 4 million texels it held before: every second node.
        let before = grid.texture(4_194_304, 512);
        assert_eq!(header(&before, 3), 2.);
    }

    #[test]
    fn a_kept_extension_tree_extends_as_a_fresh_one() {
        let (mesh, other) = (box_mesh(), torus_mesh(40, 16, 0.3));
        let bytes = grid_from_mesh(&mesh, 0.25, 4, 128 << 20, false).unwrap();
        let grid = Grid::read(&bytes).unwrap();
        let points: Vec<f32> = (0..300)
            .flat_map(|i| {
                let t = i as f32 * 0.37;
                [8. * t.cos(), 6. * (t * 1.3).sin(), 4. * (t * 0.7).cos()]
            })
            .collect();
        let caps = vec![1.5f32; 300];
        let extended = || {
            let mut out = vec![0f32; 300];
            sample_extended(&grid, &mesh, &points, &mut out, 128 << 20, Some(&caps), 1.5).unwrap();
            out
        };
        let kept = || LAST_BVH.with(|last| last.borrow().as_ref().map(|(xyz, _, _)| xyz.clone()));
        release_last_bvh();
        let fresh = extended();
        assert!(kept().is_none(), "kept only when asked");
        nv_keep_extension_trees(1);
        assert!(extended() == fresh);
        assert!(
            kept() == Some(mesh.clone()),
            "the tree is kept for the next"
        );
        assert!(extended() == fresh, "and extends the same");
        // Readied ahead, for another mesh and then this one.
        assert_eq!(
            unsafe { nv_extension_tree(other.as_ptr(), other.len() / 9) },
            0
        );
        assert!(kept() == Some(other.clone()));
        assert!(extended() == fresh);
        assert_eq!(
            unsafe { nv_extension_tree(mesh.as_ptr(), mesh.len() / 9) },
            0
        );
        assert!(extended() == fresh);
        assert_eq!(unsafe { nv_extension_tree(mesh.as_ptr(), 0) }, 1);
        nv_keep_extension_trees(0);
        release_last_bvh();
    }

    // The former C++ kernel's tests, on the same box.
    #[test]
    fn box_distances_band_and_extension() {
        let mesh = box_mesh();
        let bytes = grid_from_mesh(&mesh, 0.25, 4, 128 << 20, false).unwrap();
        let grid = Grid::read(&bytes).unwrap();
        let points = [
            0., 0., 0., 5., 0., 0., 4.5, 0., 0., 5.5, 0., 0., 50., 0., 0., 5.125, 0., 0., -5.5, 0.,
            0., 0., 4.5, 0., 0., 0., 3.5,
        ];
        let mut out = [0f32; 9];
        sample(&grid, &points, &mut out).unwrap();
        for (value, expected) in out
            .iter()
            .zip([-1., 0., -0.5, 0.5, 1., 0.125, 0.5, 0.5, 0.5])
        {
            near(*value, expected);
        }
        let meta = grid.meta();
        near(meta[6], 0.25);
        near(meta[7], 1.);
        assert!(
            meta[0] < -5.
                && meta[1] < -4.
                && meta[2] < -3.
                && meta[3] > 5.
                && meta[4] > 4.
                && meta[5] > 3.
        );
        sample_extended(&grid, &mesh, &points, &mut out, 128 << 20, None, f32::NAN).unwrap();
        for (value, expected) in out
            .iter()
            .zip([-3., 0., -0.5, 0.5, 45., 0.125, 0.5, 0.5, 0.5])
        {
            near(*value, expected);
        }
        assert_eq!(
            sample_extended(&grid, &mesh, &points, &mut out, 0, None, f32::NAN)
                .unwrap_err()
                .code,
            2
        );
        // Caps bound saturated answers, even below the stored band value; a cap
        // at or below zero keeps the band value; band samples stay exact.
        let caps = [0.1, 0.1, 0.1, 0.1, 10., 0.1, 0.1, 0.1, 0.1];
        sample_extended(&grid, &mesh, &points, &mut out, 128 << 20, Some(&caps), 0.5).unwrap();
        for (value, expected) in out
            .iter()
            .zip([-0.5, 0., -0.5, 0.5, 10., 0.125, 0.5, 0.5, 0.5])
        {
            near(*value, expected);
        }
        let zero = [9., 9., 9., 9., 0., 9., 9., 9., 9.];
        sample_extended(&grid, &mesh, &points, &mut out, 128 << 20, Some(&zero), 0.).unwrap();
        near(out[0], -1.);
        near(out[4], 1.);
    }

    #[test]
    fn open_and_degenerate_meshes_are_refused() {
        let mut mesh = box_mesh();
        mesh.truncate(mesh.len() - 9);
        assert_eq!(
            grid_from_mesh(&mesh, 0.25, 4, 128 << 20, false)
                .unwrap_err()
                .code,
            3
        );
        let mut flat = box_mesh();
        flat[3..6].copy_from_slice(&[-5., -4., -3.]);
        assert_eq!(
            grid_from_mesh(&flat, 0.25, 4, 128 << 20, false)
                .unwrap_err()
                .code,
            1
        );
    }

    /// A UV sphere of radius `r` about the origin, `around` by `rings` quads.
    pub(super) fn ball_mesh(r: f64, around: usize, rings: usize) -> Vec<f32> {
        let point = |i: usize, j: usize| {
            let (u, v) = (
                (i % around) as f64 / around as f64 * std::f64::consts::TAU,
                j as f64 / rings as f64 * std::f64::consts::PI,
            );
            match j {
                0 => [0., 0., r as f32],
                _ if j == rings => [0., 0., -r as f32],
                _ => [
                    (r * v.sin() * u.cos()) as f32,
                    (r * v.sin() * u.sin()) as f32,
                    (r * v.cos()) as f32,
                ],
            }
        };
        let mut out = Vec::new();
        for i in 0..around {
            for j in 0..rings {
                let (a, b, c, d) = (
                    point(i, j),
                    point(i + 1, j),
                    point(i + 1, j + 1),
                    point(i, j + 1),
                );
                if j > 0 {
                    out.extend([a, d, b].concat());
                }
                if j + 1 < rings {
                    out.extend([b, d, c].concat());
                }
            }
        }
        out
    }
    /// An icosahedron with its corners `r` from the origin.
    fn icosahedron_mesh(r: f64) -> Vec<f32> {
        let t = (1. + 5f64.sqrt()) / 2.;
        let corners = [
            [-1., t, 0.],
            [1., t, 0.],
            [-1., -t, 0.],
            [1., -t, 0.],
            [0., -1., t],
            [0., 1., t],
            [0., -1., -t],
            [0., 1., -t],
            [t, 0., -1.],
            [t, 0., 1.],
            [-t, 0., -1.],
            [-t, 0., 1.],
        ];
        let faces = [
            [0, 11, 5],
            [0, 5, 1],
            [0, 1, 7],
            [0, 7, 10],
            [0, 10, 11],
            [1, 5, 9],
            [5, 11, 4],
            [11, 10, 2],
            [10, 7, 6],
            [7, 1, 8],
            [3, 9, 4],
            [3, 4, 2],
            [3, 2, 6],
            [3, 6, 8],
            [3, 8, 9],
            [4, 9, 5],
            [2, 4, 11],
            [6, 2, 10],
            [8, 6, 7],
            [9, 8, 1],
        ];
        let scale = r / (1. + t * t).sqrt();
        faces
            .iter()
            .flat_map(|face| face.map(|i| corners[i].map(|c: f64| (c * scale) as f32)))
            .flatten()
            .collect()
    }

    #[test]
    fn corners_that_poke_out_of_another_shell_keep_their_distances() {
        // A coarse icosahedron in a ball a little smaller than its corners
        // reach: each of its faces lies mostly inside the ball, and its
        // twelve corners poke 0.03 out of it (a voxel and a half). They
        // bound the union from outside, so the distances outside it are to
        // them: never more than the distance to the nearest triangle, which
        // is the boundary's for a point outside every shell.
        let mesh = [icosahedron_mesh(1.), ball_mesh(0.97, 64, 32)].concat();
        release_shells();
        let bytes = grid_from_mesh(&mesh, 0.02, 4, 1 << 28, true).unwrap();
        let grid = Grid::read(&bytes).unwrap();
        let (triangles, _) = read_mesh(&mesh).unwrap();
        let all = Bvh::new(triangles);
        let corners: Vec<Vec3> = icosahedron_mesh(1.)
            .chunks(3)
            .map(|p| Vec3 {
                x: p[0] as f64,
                y: p[1] as f64,
                z: p[2] as f64,
            })
            .collect();
        let (mut checked, mut worst) = (0, 0f64);
        for x in 0..grid.dims[0] {
            for y in 0..grid.dims[1] {
                for z in 0..grid.dims[2] {
                    let p = Vec3 {
                        x: grid.origin[0] + x as f64 * grid.voxel,
                        y: grid.origin[1] + y as f64 * grid.voxel,
                        z: grid.origin[2] + z as f64 * grid.voxel,
                    };
                    // Outside both: beyond the ball, and beyond the plane of
                    // one of the icosahedron's faces.
                    let near = corners.iter().any(|&c| dot(p - c, p - c) < 0.1 * 0.1);
                    let outside = corners.chunks(3).any(|f| {
                        let n = cross(f[1] - f[0], f[2] - f[0]);
                        dot(p - f[0], n) > 1e-9
                    });
                    if !near || !outside || dot(p, p).sqrt() < 0.975 {
                        continue;
                    }
                    let value = grid.value(x, y, z) as f64;
                    if value >= grid.band as f64 {
                        continue;
                    }
                    checked += 1;
                    worst = worst.max(value - all.distance(p, 1.));
                }
            }
        }
        assert!(checked > 500, "{checked} nodes checked");
        assert!(
            worst < 1e-6,
            "a distance overstated by {worst} ({} voxels)",
            worst / 0.02
        );
    }

    #[test]
    fn nested_reversed_shell_is_a_cavity() {
        let outer = box_mesh();
        let mut inner: Vec<f32> = box_mesh().iter().map(|v| v * 0.5).collect();
        for triangle in inner.chunks_mut(9) {
            let (a, b) = triangle.split_at_mut(6);
            a[3..6].swap_with_slice(&mut b[0..3]);
        }
        let mesh = [outer, inner].concat();
        let bytes = grid_from_mesh(&mesh, 0.25, 4, 128 << 20, false).unwrap();
        let grid = Grid::read(&bytes).unwrap();
        assert!(grid.sample([0., 0., 0.]) > 0.);
        assert!(grid.sample([4., 0., 0.]) < 0.);
    }

    /// Times a dumped mesh's conversion by phase, for profiling:
    /// `ESPER_CONVERT=<file of f32 positions> cargo test --release
    /// time_a_dumped_conversion -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn time_a_dumped_conversion() {
        let Ok(path) = std::env::var("ESPER_CONVERT") else {
            return;
        };
        let bytes = std::fs::read(path).unwrap();
        let xyz: Vec<f32> = bytes
            .as_chunks::<4>()
            .0
            .iter()
            .map(|b| f32::from_le_bytes(*b))
            .collect();
        let clock = std::time::Instant::now();
        let (triangles, bounds) = read_mesh(&xyz).unwrap();
        let read = clock.elapsed();
        let all = Bvh::new(triangles.clone());
        let built = clock.elapsed() - read;
        let (_, outer) = external_parts(&all, &triangles, &bounds);
        let classified = clock.elapsed() - read - built;
        if let Some(index) = ScanIndex::new(&all) {
            let bins = index.counts[0] * index.counts[1];
            let leaves = all.nodes.iter().filter(|n| n.count > 0).count();
            let mut tested = 0usize;
            let mut reached = 0usize;
            let n = 20000;
            for k in 0..n {
                let t = &triangles[k * triangles.len() / n];
                let p = t.center();
                let bin = index.bin(p.x, 0) * index.counts[1] + index.bin(p.y, 1);
                for &id in &index.leaves[index.starts[bin] as usize..index.starts[bin + 1] as usize]
                {
                    tested += 1;
                    if !outside_xy(&all.nodes[id as usize].bounds, p.x, p.y) {
                        reached += all.nodes[id as usize].count as usize;
                    }
                }
            }
            eprintln!(
                "index: {}x{} bins for {leaves} leaves, {} entries; per ray {:.1} leaves read, {:.1} triangles tested",
                index.counts[0], index.counts[1], index.leaves.len(), tested as f64 / n as f64, reached as f64 / n as f64
            );
            let _ = bins;
        }
        let extent = bounds.max - bounds.min;
        let voxel = (extent.x.max(extent.y).max(extent.z) / 96.) as f32;
        release_shells();
        let started = std::time::Instant::now();
        grid_from_mesh(&xyz, voxel, 4, usize::MAX, true).unwrap();
        let cold = started.elapsed();
        let started = std::time::Instant::now();
        grid_from_mesh(&xyz, voxel, 4, usize::MAX, true).unwrap();
        let warm = started.elapsed();
        eprintln!(
            "{} triangles: read {read:?}, all-triangle BVH {built:?}, classified {classified:?} ({}), conversion cold {cold:?}, again {warm:?}",
            triangles.len(),
            outer.map_or("all external".to_string(), |o| format!("{} kept", o.len()))
        );
    }
}
