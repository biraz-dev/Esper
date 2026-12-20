//! Mesh Master's decimator: fewer triangles, and still a solid a printer
//! can take (printcheck.rs).
//!
//! It takes a closed mesh whose edges each join two triangles wound
//! opposite ways and whose vertices each have one fan of triangles, as the
//! SDF mesher's surfaces are after export's seam stitching. It cleans the
//! mesh, then decimates it, and records every step:
//! - cleaning, in rounds until one changes nothing: collapse specks (edges a
//!   hundredth the size of those around them: meshing leaves clusters of
//!   them, which slivers hang from), then fix slivers worst first (collapse
//!   a needle's short edge, flip a cap's long one), moving the surface by
//!   at most a twentieth of the triangle's longest edge; then undo crossings
//!   the input came with (folded specks) the same way;
//! - decimating collapses edges in order of quadric error (Garland and
//!   Heckbert, 1997), each into the point nearest the planes of the
//!   triangles it stands for, or else into one of its ends, and flips edges
//!   around each new vertex where that makes better triangles.
//!
//! A step is taken only if the mesh stays closed and manifold (the link
//! condition), no triangle turns over or past 75° from the one it replaces
//! (a sliver's or speck's replacement from the normal of the triangles
//! around it), no new triangle has an angle under the smallest allowed
//! (unless the step leaves no more such slivers, none worse than the worst
//! it removes), and no new triangle crosses another, tested exactly as the
//! print check tests them, at its tolerance for the input. So the mesh after
//! any step is as legal as the cleaned one, and any triangle count is a step
//! away. Mesh Master still checks what it hands out, at that tolerance.
//!
//! The history keeps every vertex and triangle ever made, each triangle with
//! the steps that made and removed it: the mesh after a step is the
//! triangles alive then. Measured on the SDF mesher's surfaces (77k to 241k
//! triangles), WebAssembly in Node: 1.3 to 4.6 s to prepare, a few
//! milliseconds for the mesh at any step.
// `!(x > y)` is meant: a NaN fails the test.
#![allow(clippy::needless_range_loop, clippy::neg_cmp_op_on_partial_ord)]
use crate::printcheck::{add, bounds, cross, dot, intersects, length, overlaps, scale, sub, V3};
use std::cell::RefCell;
use std::cmp::{Ordering, Reverse};
use std::collections::BinaryHeap;

const DEAD: u32 = u32::MAX;
/// Meshes larger than this are refused (the history's memory).
pub const MAX_TRIANGLES: usize = 2_000_000;
/// A new triangle's normal may turn at most this far from the triangle it
/// replaces: cos 75.5°.
const TURN_COS: f64 = 0.25;
/// Below this quality (sin² of the smallest angle, about 0.6°) a
/// triangle's normal is noise; steps that replace it are held to the
/// normal of the triangles around it instead.
const SLIVER_NORMAL: f64 = 1e-4;
/// A triangle or edge this much smaller than those around it is a speck:
/// meshing noise, collapsed first while cleaning.
const SPECK: f64 = 0.01;
/// A step may leave slivers this much worse (in sin²) if it leaves no more.
const SHAPE_SLACK: f64 = 0.99;
/// While decimating, a flip must make the worse of its two triangles this
/// much better (in sin²), and move the surface at most half the error so far.
const FLIP_GAIN: f64 = 1.1;
/// Only edges beside a triangle under 30° are flipped while decimating
/// (sin² 30°).
const WORTH_FLIPPING: f64 = 0.25;
/// Flips tried after each collapse, around the new vertex.
const FLIPS_PER_COLLAPSE: usize = 12;
/// Rounds of cleaning (specks, then slivers) at most.
const CLEAN_ROUNDS: usize = 6;
/// Cleaning moves the surface by at most this much of the longest edge of
/// the triangle it fixes.
const CLEAN_TOLERANCE: f64 = 0.05;
/// How strongly a collapse's point is held to its edge's midpoint where the
/// planes leave it free (a flat or cylindrical patch), as a share of the
/// quadric's mean weight.
const REGULARIZE: f64 = 1e-3;
/// Orders collapses that change nothing (flat patches): shortest first, so
/// triangles grow evenly. In the quadric's units (area × distance²).
const LENGTH_WEIGHT: f64 = 1e-4;

#[inline]
fn next(c: u32) -> u32 {
    if c % 3 == 2 {
        c - 2
    } else {
        c + 1
    }
}
#[inline]
fn prev(c: u32) -> u32 {
    if c.is_multiple_of(3) {
        c + 2
    } else {
        c - 1
    }
}
fn normal(p: &[V3; 3]) -> V3 {
    cross(sub(p[1], p[0]), sub(p[2], p[0]))
}
/// A point as f32 holds it: every position Mesh Master makes is one, so the
/// mesh it hands out is the mesh it checked.
fn rounded(x: V3) -> V3 {
    x.map(|v| v as f32 as f64)
}

fn longest_edge(p: &[V3; 3]) -> f64 {
    let l = [sub(p[1], p[0]), sub(p[2], p[1]), sub(p[0], p[2])].map(|e| dot(e, e));
    l[0].max(l[1]).max(l[2]).sqrt()
}

/// sin² of a triangle's smallest angle, 0 without area: the smallest angle
/// lies between the two longest edges, and its sine is twice the area over
/// their product.
fn quality(p: &[V3; 3]) -> f64 {
    let l = [sub(p[1], p[0]), sub(p[2], p[1]), sub(p[0], p[2])].map(|e| dot(e, e));
    let n = normal(p);
    let longest_two = if l[0] <= l[1] && l[0] <= l[2] {
        l[1] * l[2]
    } else if l[1] <= l[2] {
        l[0] * l[2]
    } else {
        l[0] * l[1]
    };
    let q = dot(n, n) / longest_two;
    if q.is_finite() {
        q.min(1.)
    } else {
        0.
    }
}

// --------------------------------------------------------------------------
// Quadrics

/// The summed squared distance to a set of planes, each weighted by its
/// triangle's area: x·Ax + 2b·x + c, in coordinates about the mesh's centre.
#[derive(Clone, Copy, Default)]
struct Quadric {
    /// xx, xy, xz, yy, yz, zz.
    a: [f64; 6],
    b: V3,
    c: f64,
    area: f64,
}
impl Quadric {
    fn of(p: &[V3; 3]) -> Quadric {
        let n = normal(p);
        let l = length(n);
        if !(l > 0.) || !l.is_finite() {
            return Quadric::default();
        }
        let w = l / 2.;
        let n = scale(n, 1. / l);
        let d = -dot(n, p[0]);
        Quadric {
            a: [
                w * n[0] * n[0],
                w * n[0] * n[1],
                w * n[0] * n[2],
                w * n[1] * n[1],
                w * n[1] * n[2],
                w * n[2] * n[2],
            ],
            b: scale(n, w * d),
            c: w * d * d,
            area: w,
        }
    }
    fn plus(&self, o: &Quadric) -> Quadric {
        let mut a = self.a;
        for k in 0..6 {
            a[k] += o.a[k];
        }
        Quadric {
            a,
            b: add(self.b, o.b),
            c: self.c + o.c,
            area: self.area + o.area,
        }
    }
    fn at(&self, x: V3) -> f64 {
        let a = &self.a;
        let e = x[0] * (a[0] * x[0] + 2. * (a[1] * x[1] + a[2] * x[2]))
            + x[1] * (a[3] * x[1] + 2. * a[4] * x[2])
            + a[5] * x[2] * x[2]
            + 2. * dot(self.b, x)
            + self.c;
        e.max(0.)
    }
    /// The point nearest the planes, held toward `m` where they leave it free.
    fn best(&self, m: V3) -> Option<V3> {
        let a = &self.a;
        let lambda = REGULARIZE * (a[0] + a[3] + a[5]) / 3.;
        if !(lambda > 0.) {
            return None;
        }
        let (m00, m01, m02, m11, m12, m22) = (
            a[0] + lambda,
            a[1],
            a[2],
            a[3] + lambda,
            a[4],
            a[5] + lambda,
        );
        let r = [
            lambda * m[0] - self.b[0],
            lambda * m[1] - self.b[1],
            lambda * m[2] - self.b[2],
        ];
        let c00 = m11 * m22 - m12 * m12;
        let c01 = m02 * m12 - m01 * m22;
        let c02 = m01 * m12 - m02 * m11;
        let c11 = m00 * m22 - m02 * m02;
        let c12 = m01 * m02 - m00 * m12;
        let c22 = m00 * m11 - m01 * m01;
        let det = m00 * c00 + m01 * c01 + m02 * c02;
        if !(det > 0.) || !det.is_finite() {
            return None;
        }
        let x = [
            (c00 * r[0] + c01 * r[1] + c02 * r[2]) / det,
            (c01 * r[0] + c11 * r[1] + c12 * r[2]) / det,
            (c02 * r[0] + c12 * r[1] + c22 * r[2]) / det,
        ];
        x.iter().all(|v| v.is_finite()).then_some(x)
    }
}

// --------------------------------------------------------------------------
// A bounding-box tree over the live triangles. Built top down; a step puts
// its new triangles in the leaves of those it removes (their boxes are about
// the same) and lets the rest go; boxes above a leaf only ever grow, so they
// stay true, if looser. Mostly let-go, it is built again.

#[derive(Clone, Copy)]
struct Node {
    lo: V3,
    hi: V3,
    parent: u32,
    left: u32,
    right: u32,
    item: u32,
}
struct Tree {
    nodes: Vec<Node>,
    root: u32,
    /// Leaves let go (`kill`): still in the tree, holding nothing.
    dead: usize,
}
impl Tree {
    fn new() -> Tree {
        Tree {
            nodes: Vec::new(),
            root: DEAD,
            dead: 0,
        }
    }
    fn alloc(&mut self, node: Node) -> u32 {
        self.nodes.push(node);
        self.nodes.len() as u32 - 1
    }
    fn node(&self, n: u32) -> &Node {
        &self.nodes[n as usize]
    }
    /// A tree over `items` with their boxes, built top down by median
    /// splits; returns the leaf of each item, in order.
    fn build(items: &[(u32, V3, V3)]) -> (Tree, Vec<u32>) {
        let mut tree = Tree::new();
        let mut leaves = vec![DEAD; items.len()];
        if items.is_empty() {
            return (tree, leaves);
        }
        let mut order: Vec<u32> = (0..items.len() as u32).collect();
        // (parent, range of `order`), the root first.
        let mut work = vec![(DEAD, 0usize, items.len(), true)];
        while let Some((parent, first, last, left)) = work.pop() {
            let (mut lo, mut hi) = ([f64::INFINITY; 3], [f64::NEG_INFINITY; 3]);
            for &i in &order[first..last] {
                let (_, blo, bhi) = items[i as usize];
                for k in 0..3 {
                    lo[k] = lo[k].min(blo[k]);
                    hi[k] = hi[k].max(bhi[k]);
                }
            }
            let n = tree.alloc(Node {
                lo,
                hi,
                parent,
                left: DEAD,
                right: DEAD,
                item: DEAD,
            });
            if parent == DEAD {
                tree.root = n;
            } else if left {
                tree.nodes[parent as usize].left = n;
            } else {
                tree.nodes[parent as usize].right = n;
            }
            if last - first == 1 {
                let i = order[first] as usize;
                tree.nodes[n as usize].item = items[i].0;
                leaves[i] = n;
                continue;
            }
            let axis = (0..3)
                .max_by(|&a, &b| (hi[a] - lo[a]).total_cmp(&(hi[b] - lo[b])))
                .unwrap_or(0);
            let middle = (first + last) / 2;
            let centre = |i: u32| items[i as usize].1[axis] + items[i as usize].2[axis];
            order[first..last]
                .select_nth_unstable_by(middle - first, |&a, &b| centre(a).total_cmp(&centre(b)));
            work.push((n, middle, last, false));
            work.push((n, first, middle, true));
        }
        (tree, leaves)
    }
    /// Puts `item` in `leaf` with a new box. Boxes above it only grow (those
    /// that hold it already stop the walk), so they stay true, if looser.
    fn update(&mut self, leaf: u32, item: u32, lo: V3, hi: V3) {
        let node = &mut self.nodes[leaf as usize];
        node.item = item;
        node.lo = lo;
        node.hi = hi;
        let mut up = node.parent;
        while up != DEAD {
            let node = &mut self.nodes[up as usize];
            if (0..3).all(|k| node.lo[k] <= lo[k] && hi[k] <= node.hi[k]) {
                break;
            }
            for k in 0..3 {
                node.lo[k] = node.lo[k].min(lo[k]);
                node.hi[k] = node.hi[k].max(hi[k]);
            }
            up = node.parent;
        }
    }
    /// Lets a leaf go: it stays, holding nothing, until the tree is rebuilt.
    fn kill(&mut self, leaf: u32) {
        self.nodes[leaf as usize].item = DEAD;
        self.dead += 1;
    }
    /// Calls `visit` with each item whose box meets lo..hi, until it says stop.
    fn query(
        &self,
        lo: &V3,
        hi: &V3,
        stack: &mut Vec<u32>,
        mut visit: impl FnMut(u32) -> bool,
    ) -> bool {
        if self.root == DEAD {
            return false;
        }
        stack.clear();
        stack.push(self.root);
        while let Some(n) = stack.pop() {
            let node = self.node(n);
            if !overlaps(&node.lo, &node.hi, lo, hi) {
                continue;
            }
            if node.left == DEAD {
                if node.item != DEAD && visit(node.item) {
                    return true;
                }
            } else {
                stack.push(node.left);
                stack.push(node.right);
            }
        }
        false
    }
}

// --------------------------------------------------------------------------
// The mesh being simplified: a corner table (each corner's opposite corner
// across the edge it faces) over every triangle made so far.

/// Working lists, reused from step to step.
#[derive(Default)]
struct Scratch {
    fan_u: Vec<u32>,
    fan_v: Vec<u32>,
    /// The triangles a step replaces, and in each the corner it changes.
    olds: Vec<(u32, u32)>,
    /// Their replacements, in the same order.
    news: Vec<[u32; 3]>,
    /// Every triangle the step removes (`olds` and those it drops).
    gone: Vec<u32>,
    /// For a collapse: the two triangles on its edge.
    edge: [u32; 2],
    stack: Vec<u32>,
    /// The new triangles' corners and boxes, while testing crossings.
    boxes: Vec<([V3; 3], V3, V3)>,
    /// How far the step moves the surface (cleaning) or its quadric error.
    error: f64,
}

/// Why a mesh cannot be decimated.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Refusal {
    /// Not whole triangles, a corner out of range, a coordinate not a
    /// number, no triangles or too many.
    Unreadable = 1,
    /// A triangle repeats a corner.
    RepeatedCorner = 2,
    /// An edge without a triangle on each side, with more than two, or
    /// wound the same way by both.
    NotClosed = 3,
    /// A vertex whose triangles form more than one fan.
    Pinched = 4,
}

#[derive(Clone, Copy)]
pub struct Options {
    /// The smallest angle a triangle may have, in degrees.
    pub min_angle: f64,
}
impl Default for Options {
    fn default() -> Options {
        Options { min_angle: 10. }
    }
}

struct Mesh {
    origin: V3,
    p: Vec<V3>,
    q: Vec<Quadric>,
    /// A corner at each vertex, DEAD once the vertex is gone.
    vc: Vec<u32>,
    tri: Vec<[u32; 3]>,
    opp: Vec<u32>,
    born: Vec<u32>,
    died: Vec<u32>,
    leaf: Vec<u32>,
    tree: Tree,
    counts: Vec<u32>,
    errors: Vec<f32>,
    worst: f64,
    live: u32,
    near: f64,
    /// sin² of the smallest angle allowed.
    target: f64,
    /// Per vertex, the last of its edges found blocked (a list through `blocked`).
    blocked_head: Vec<u32>,
    /// (the other end, the next entry) per blocked edge end.
    blocked: Vec<(u32, u32)>,
    /// Why steps were refused (see `Refused`), while cleaning and decimating.
    refused: [[u32; 6]; 2],
}

/// Why a step was refused, for the counts in `Decimation::refused`.
#[derive(Clone, Copy)]
enum Refused {
    Missing = 0,
    Topology = 1,
    Shape = 2,
    Turn = 3,
    Moves = 4,
    Crosses = 5,
}

#[derive(PartialEq)]
struct Entry {
    cost: f64,
    a: u32,
    b: u32,
    /// 0: the quadric's point; 1, 2: the end with less error, the other.
    choice: u8,
}
impl Eq for Entry {}
impl Ord for Entry {
    fn cmp(&self, o: &Entry) -> Ordering {
        // Least cost first (BinaryHeap pops the greatest), ties in edge order.
        o.cost
            .total_cmp(&self.cost)
            .then_with(|| (o.a, o.b, o.choice).cmp(&(self.a, self.b, self.choice)))
    }
}
impl PartialOrd for Entry {
    fn partial_cmp(&self, o: &Entry) -> Option<Ordering> {
        Some(self.cmp(o))
    }
}

impl Mesh {
    fn vertex(&self, c: u32) -> u32 {
        self.tri[(c / 3) as usize][(c % 3) as usize]
    }
    fn points(&self, t: [u32; 3], w: u32, x: V3) -> [V3; 3] {
        t.map(|i| if i == w { x } else { self.p[i as usize] })
    }
    fn corners(&self, t: u32) -> [V3; 3] {
        self.tri[t as usize].map(|i| self.p[i as usize])
    }
    fn local(&self, x: V3) -> V3 {
        sub(x, self.origin)
    }
    /// The corners at `v`, one per triangle around it, in order.
    fn fan(&self, v: u32, out: &mut Vec<u32>) {
        out.clear();
        let start = self.vc[v as usize];
        if start == DEAD {
            return;
        }
        let mut c = start;
        loop {
            out.push(c);
            c = prev(self.opp[prev(c) as usize]);
            if c == start || out.len() > 65_536 {
                break;
            }
        }
    }
    fn valence(&self, v: u32, scratch: &mut Vec<u32>) -> usize {
        self.fan(v, scratch);
        scratch.len()
    }
    fn record(&mut self, error: f64) {
        if error > self.worst {
            self.worst = error;
        }
        self.counts.push(self.live);
        self.errors.push(self.worst as f32);
    }
    /// A new triangle, in the tree leaf of one the step removes (its box
    /// is about the same).
    fn add_triangle(&mut self, corners: [u32; 3], leaf: u32) -> u32 {
        let t = self.tri.len() as u32;
        let p = corners.map(|i| self.p[i as usize]);
        let (lo, hi) = bounds(&p, 0.);
        self.tri.push(corners);
        self.opp.extend([DEAD; 3]);
        self.born.push(self.counts.len() as u32);
        self.died.push(DEAD);
        self.tree.update(leaf, t, lo, hi);
        self.leaf.push(leaf);
        t
    }
    /// Removes the triangles a step replaces, `made` new ones having taken
    /// their first leaves; the rest of their leaves are let go.
    fn remove_triangles(&mut self, gone: &[u32], made: usize) {
        for (k, &t) in gone.iter().enumerate() {
            self.died[t as usize] = self.counts.len() as u32;
            if k >= made {
                self.tree.kill(self.leaf[t as usize]);
            }
            self.leaf[t as usize] = DEAD;
        }
        // A tree mostly of let-go leaves is rebuilt from the live triangles.
        if self.tree.dead > 1024 && self.tree.dead > self.live as usize {
            let items: Vec<(u32, V3, V3)> = (0..self.tri.len() as u32)
                .filter(|&t| self.died[t as usize] == DEAD)
                .map(|t| {
                    let (lo, hi) = bounds(&self.corners(t), 0.);
                    (t, lo, hi)
                })
                .collect();
            let (tree, leaves) = Tree::build(&items);
            for (k, &(t, _, _)) in items.iter().enumerate() {
                self.leaf[t as usize] = leaves[k];
            }
            self.tree = tree;
        }
    }

    /// Whether the new triangles in `s.news` (with `w` at `x`) cross any
    /// triangle that stays, or each other, at the print check's tolerance
    /// for the input (`near`; Mesh Master checks what it hands out with it).
    fn crosses(&self, s: &mut Scratch, w: u32, x: V3) -> bool {
        let near = self.near;
        let cross = |v: [u32; 3], p: [V3; 3], o: [u32; 3], q: [V3; 3]| intersects(v, p, o, q, near);
        // Pairs are tested when their boxes, each grown by the tolerance,
        // meet (as in the print check): the query reaches twice as far, the
        // tree's boxes being bare.
        let coarse = near;
        let (mut lo, mut hi) = ([f64::INFINITY; 3], [f64::NEG_INFINITY; 3]);
        let mut boxes = std::mem::take(&mut s.boxes);
        boxes.clear();
        for &t in &s.news {
            let p = self.points(t, w, x);
            let (blo, bhi) = bounds(&p, coarse);
            for k in 0..3 {
                lo[k] = lo[k].min(blo[k]);
                hi[k] = hi[k].max(bhi[k]);
            }
            boxes.push((p, blo, bhi));
        }
        let mut hit = false;
        'pairs: for i in 0..s.news.len() {
            for j in i + 1..s.news.len() {
                if overlaps(&boxes[i].1, &boxes[i].2, &boxes[j].1, &boxes[j].2)
                    && cross(s.news[i], boxes[i].0, s.news[j], boxes[j].0)
                {
                    hit = true;
                    break 'pairs;
                }
            }
        }
        if !hit {
            let mut stack = std::mem::take(&mut s.stack);
            let gone = &s.gone;
            let news = &s.news;
            let (lo, hi) = (lo.map(|v| v - near), hi.map(|v| v + near));
            hit = self.tree.query(&lo, &hi, &mut stack, |t| {
                if gone.contains(&t) {
                    return false;
                }
                let other = self.tri[t as usize];
                let q = self.corners(t);
                let (qlo, qhi) = bounds(&q, coarse);
                news.iter().zip(&boxes).any(|(&n, (p, blo, bhi))| {
                    overlaps(blo, bhi, &qlo, &qhi) && cross(n, *p, other, q)
                })
            });
            s.stack = stack;
        }
        s.boxes = boxes;
        hit
    }

    /// Whether collapsing the edge u–v into a new vertex at `x` keeps the
    /// mesh legal. `clean`: the most the surface may move, while cleaning.
    /// Leaves the step in `s` for `collapse`.
    fn check_collapse(
        &self,
        s: &mut Scratch,
        u: u32,
        v: u32,
        x: V3,
        clean: Option<f64>,
    ) -> Result<(), Refused> {
        let (mut fan_u, mut fan_v) = (std::mem::take(&mut s.fan_u), std::mem::take(&mut s.fan_v));
        self.fan(u, &mut fan_u);
        self.fan(v, &mut fan_v);
        let ok = self.check_collapse_fans(s, u, v, x, clean, &fan_u, &fan_v);
        s.fan_u = fan_u;
        s.fan_v = fan_v;
        ok
    }
    #[allow(clippy::too_many_arguments)]
    fn check_collapse_fans(
        &self,
        s: &mut Scratch,
        u: u32,
        v: u32,
        x: V3,
        clean: Option<f64>,
        fan_u: &[u32],
        fan_v: &[u32],
    ) -> Result<(), Refused> {
        let Some(&c1) = fan_u.iter().find(|&&c| self.vertex(next(c)) == v) else {
            return Err(Refused::Missing);
        };
        let (t1, a) = (c1 / 3, self.vertex(prev(c1)));
        let o2 = self.opp[prev(c1) as usize];
        let (t2, b) = (o2 / 3, self.vertex(o2));
        if a == b || (fan_u.len() == 3 && fan_v.len() == 3) {
            return Err(Refused::Topology);
        }
        // The link condition: u and v share no neighbour but a and b.
        for &cu in fan_u {
            let n = self.vertex(next(cu));
            if n != v && n != a && n != b && fan_v.iter().any(|&cv| self.vertex(next(cv)) == n) {
                return Err(Refused::Topology);
            }
        }
        let w = self.p.len() as u32;
        s.olds.clear();
        s.news.clear();
        s.gone.clear();
        s.edge = [t1, t2];
        for (&c, from) in fan_u
            .iter()
            .map(|c| (c, u))
            .chain(fan_v.iter().map(|c| (c, v)))
        {
            let t = c / 3;
            if t == t1 || t == t2 {
                continue;
            }
            let mut corners = self.tri[t as usize];
            debug_assert_eq!(corners[(c % 3) as usize], from);
            corners[(c % 3) as usize] = w;
            s.olds.push((t, c % 3));
            s.news.push(corners);
            s.gone.push(t);
        }
        s.gone.push(t1);
        s.gone.push(t2);
        // Shape: no triangle turned over or far; no new sliver, unless the
        // step leaves no more of them and none worse than the worst it removes.
        let (mut worst_old, mut bad_old) = (f64::INFINITY, 0);
        for &t in &s.gone {
            let q = quality(&self.corners(t));
            worst_old = worst_old.min(q);
            bad_old += (q < self.target) as usize;
        }
        // A sliver's own normal is noise, and a speck's (a triangle a
        // hundredth the size of those around it) says nothing of the
        // surface: the triangles that replace them are held to the fan's
        // normal instead (not to turn over).
        let mut fan_normal = [0.; 3];
        let mut fan_size = 0f64;
        for &t in &s.gone {
            let p = self.corners(t);
            fan_normal = add(fan_normal, normal(&p));
            fan_size = fan_size.max(longest_edge(&p));
        }
        let (mut worst_new, mut bad_new) = (f64::INFINITY, 0);
        for (k, &(t, _)) in s.olds.iter().enumerate() {
            let old = self.corners(t);
            let new = self.points(s.news[k], w, x);
            let q = quality(&new);
            worst_new = worst_new.min(q);
            bad_new += (q < self.target) as usize;
            let n1 = normal(&new);
            let (reference, limit) =
                if quality(&old) >= SLIVER_NORMAL && longest_edge(&old) >= SPECK * fan_size {
                    (normal(&old), TURN_COS)
                } else {
                    (fan_normal, 0.)
                };
            let (l0, l1) = (dot(reference, reference), dot(n1, n1));
            if l0 > 0. {
                let d = dot(reference, n1);
                if d <= 0. || d * d < limit * limit * l0 * l1 {
                    return Err(Refused::Turn);
                }
            }
        }
        // Slivers may stay, a hair worse at most, if no more are left.
        if bad_new > 0
            && !(worst_new >= SHAPE_SLACK * worst_old && worst_new > 0. && bad_new <= bad_old)
        {
            return Err(Refused::Shape);
        }
        // While cleaning: how far the new point stands off the replaced planes.
        let mut error = 0f64;
        if let Some(tolerance) = clean {
            for &t in &s.gone {
                let p = self.corners(t);
                let n = normal(&p);
                let l = length(n);
                if l > 0. {
                    error = error.max((dot(n, sub(x, p[0])) / l).abs());
                }
            }
            if error > tolerance {
                return Err(Refused::Moves);
            }
        }
        s.error = error;
        if self.crosses(s, w, x) {
            return Err(Refused::Crosses);
        }
        Ok(())
    }

    /// Collapses the edge checked last (`s`) into a new vertex at `x`.
    fn collapse(&mut self, s: &Scratch, u: u32, v: u32, x: V3, error: f64) -> u32 {
        let w = self.p.len() as u32;
        self.p.push(x);
        let q = self.q[u as usize].plus(&self.q[v as usize]);
        self.q.push(q);
        self.vc.push(DEAD);
        self.blocked_head.push(DEAD);
        let first = self.tri.len() as u32;
        for (k, &t) in s.news.iter().enumerate() {
            self.add_triangle(t, self.leaf[s.gone[k] as usize]);
        }
        let find = |t: u32| s.olds.iter().position(|&(o, _)| o == t);
        for (k, &(t, _)) in s.olds.iter().enumerate() {
            let tn = first + k as u32;
            for j in 0..3 {
                let o = self.opp[(t * 3 + j) as usize];
                let ot = o / 3;
                let linked = if ot == s.edge[0] || ot == s.edge[1] {
                    // Across a dropped triangle: to the one beyond its other side.
                    let end = |c: u32| {
                        let x = self.vertex(c);
                        x == u || x == v
                    };
                    let other = if end(next(o)) { next(o) } else { prev(o) };
                    let partner = self.opp[other as usize];
                    let m =
                        find(partner / 3).expect("a dropped triangle's neighbours are replaced");
                    (first + m as u32) * 3 + partner % 3
                } else if let Some(m) = find(ot) {
                    (first + m as u32) * 3 + o % 3
                } else {
                    self.opp[o as usize] = tn * 3 + j;
                    o
                };
                self.opp[(tn * 3 + j) as usize] = linked;
            }
        }
        self.remove_triangles(&s.gone, s.news.len());
        for k in 0..s.news.len() as u32 {
            let t = first + k;
            for j in 0..3 {
                let corner = t * 3 + j;
                let at = self.vertex(corner);
                self.vc[at as usize] = corner;
            }
        }
        self.vc[u as usize] = DEAD;
        self.vc[v as usize] = DEAD;
        self.live -= 2;
        self.record(error);
        w
    }

    /// Whether flipping the edge facing corner `c1` (to join the corners on
    /// either side of it) keeps the mesh legal: the worse of its new
    /// triangles must beat the worse of the two it replaces `gain` times
    /// over (in sin²), and the surface move at most `tolerance`.
    fn check_flip(
        &self,
        s: &mut Scratch,
        c1: u32,
        tolerance: f64,
        gain: f64,
    ) -> Result<(), Refused> {
        let o = self.opp[c1 as usize];
        let (t1, t2) = (c1 / 3, o / 3);
        let (c, a, b, d) = (
            self.vertex(c1),
            self.vertex(next(c1)),
            self.vertex(prev(c1)),
            self.vertex(o),
        );
        if c == d {
            return Err(Refused::Topology);
        }
        let news = [[c, a, d], [d, b, c]];
        let new = news.map(|t| self.points(t, DEAD, [0.; 3]));
        let (old1, old2) = (self.corners(t1), self.corners(t2));
        let (q_old, q_new) = (
            [quality(&old1), quality(&old2)],
            [quality(&new[0]), quality(&new[1])],
        );
        let worst_old = q_old[0].min(q_old[1]);
        let worst_new = q_new[0].min(q_new[1]);
        let bad = |q: [f64; 2]| q.iter().filter(|&&x| x < self.target).count();
        // Better by `gain`; and, as for collapses, no more slivers, none worse.
        if worst_new <= worst_old * gain
            || (bad(q_new) > 0
                && !(worst_new >= SHAPE_SLACK * worst_old
                    && worst_new > 0.
                    && bad(q_new) <= bad(q_old)))
        {
            return Err(Refused::Shape);
        }
        let mut fan = std::mem::take(&mut s.fan_u);
        self.fan(c, &mut fan);
        let joined = fan.iter().any(|&k| self.vertex(next(k)) == d);
        let thin = self.valence(a, &mut fan) <= 3 || self.valence(b, &mut fan) <= 3;
        s.fan_u = fan;
        if joined || thin {
            return Err(Refused::Topology);
        }
        // Each new triangle faces the way both old ones do, and not far from
        // their mean.
        let (m1, m2) = (normal(&old1), normal(&old2));
        let mean = add(m1, m2);
        for p in &new {
            let n = normal(p);
            if (dot(m1, m1) > 0. && dot(n, m1) <= 0.) || (dot(m2, m2) > 0. && dot(n, m2) <= 0.) {
                return Err(Refused::Turn);
            }
            let d = dot(n, mean);
            if d <= 0. || d * d < TURN_COS * TURN_COS * dot(n, n) * dot(mean, mean) {
                return Err(Refused::Turn);
            }
        }
        // The surface moves by the distance between the two diagonals.
        let (pa, pb, pc, pd) = (
            self.p[a as usize],
            self.p[b as usize],
            self.p[c as usize],
            self.p[d as usize],
        );
        let across = cross(sub(pb, pa), sub(pd, pc));
        let l = length(across);
        if !(l > 0.) {
            return Err(Refused::Moves);
        }
        let error = (dot(across, sub(pc, pa)) / l).abs();
        if error > tolerance {
            return Err(Refused::Moves);
        }
        s.olds.clear();
        s.news.clear();
        s.gone.clear();
        s.news.extend(news);
        s.gone.extend([t1, t2]);
        s.error = error;
        if self.crosses(s, DEAD, [0.; 3]) {
            return Err(Refused::Crosses);
        }
        Ok(())
    }

    /// Flips the edge checked last (corner `c1`).
    fn flip(&mut self, c1: u32, error: f64) {
        let o = self.opp[c1 as usize];
        let (c, a, b, d) = (
            self.vertex(c1),
            self.vertex(next(c1)),
            self.vertex(prev(c1)),
            self.vertex(o),
        );
        // Outer neighbours, across c–a, b–c (first triangle), a–d, d–b (second).
        let across_ca = self.opp[prev(c1) as usize];
        let across_bc = self.opp[next(c1) as usize];
        let across_ad = self.opp[next(o) as usize];
        let across_db = self.opp[prev(o) as usize];
        let (t1, t2) = (c1 / 3, o / 3);
        let first = self.add_triangle([c, a, d], self.leaf[t1 as usize]);
        let second = self.add_triangle([d, b, c], self.leaf[t2 as usize]);
        let (f, g) = (first * 3, second * 3);
        let links = [
            (f, across_ad),
            (f + 1, g + 1),
            (f + 2, across_ca),
            (g, across_bc),
            (g + 1, f + 1),
            (g + 2, across_db),
        ];
        for (corner, other) in links {
            self.opp[corner as usize] = other;
            self.opp[other as usize] = corner;
        }
        self.remove_triangles(&[t1, t2], 2);
        for corner in [f, f + 1, f + 2, g, g + 1, g + 2] {
            let at = self.vertex(corner);
            self.vc[at as usize] = corner;
        }
        self.record(error);
    }

    // ----------------------------------------------------------------------
    // Cleaning

    /// Collapses or flips an edge of triangle `t` so its worst angle gets
    /// better, moving the surface little. Whether it could.
    fn fix(&mut self, s: &mut Scratch, t: u32, gain: f64) -> bool {
        let p = self.corners(t);
        // Edges by the corner they face: shortest first.
        let mut edges: [(f64, u32); 3] = [0, 1, 2].map(|k| {
            let (a, b) = (p[(k + 1) % 3], p[(k + 2) % 3]);
            let e = sub(b, a);
            (dot(e, e), t * 3 + k as u32)
        });
        edges.sort_by(|x, y| x.0.total_cmp(&y.0));
        let longest = edges[2].0.sqrt();
        let tolerance = CLEAN_TOLERANCE * longest;
        // A needle (one short edge) collapses it; a cap flips its long edge.
        let needle = edges[0].0 < 0.25 * edges[1].0;
        let mut tries: Vec<(bool, u32)> = Vec::with_capacity(6);
        if needle {
            tries.extend([(true, edges[0].1), (false, edges[2].1)]);
        } else {
            tries.extend([(false, edges[2].1), (true, edges[0].1)]);
        }
        tries.extend([
            (true, edges[1].1),
            (false, edges[1].1),
            (true, edges[2].1),
            (false, edges[0].1),
        ]);
        for (collapse, corner) in tries {
            if collapse {
                let (u, v) = (self.vertex(next(corner)), self.vertex(prev(corner)));
                let (pu, pv) = (self.p[u as usize], self.p[v as usize]);
                let middle = scale(add(pu, pv), 0.5);
                let q = self.q[u as usize].plus(&self.q[v as usize]);
                let mut points = Vec::with_capacity(4);
                if let Some(x) = q.best(self.local(middle)) {
                    points.push(rounded(add(x, self.origin)));
                }
                points.extend([pu, pv, rounded(middle)]);
                for x in points {
                    match self.check_collapse(s, u, v, x, Some(tolerance)) {
                        Ok(()) => {
                            let error = s.error;
                            self.collapse(s, u, v, x, error);
                            return true;
                        }
                        Err(why) => self.refused[0][why as usize] += 1,
                    }
                }
            } else {
                match self.check_flip(s, corner, tolerance, gain) {
                    Ok(()) => {
                        let error = s.error;
                        self.flip(corner, error);
                        return true;
                    }
                    Err(why) => self.refused[0][why as usize] += 1,
                }
            }
        }
        false
    }

    /// Collapses specks: edges a hundredth as long as the longest edge of
    /// the triangles around their ends, shortest first, into an end or their
    /// middle. Meshing leaves clusters of them, which slivers hang from.
    fn collapse_specks(&mut self, s: &mut Scratch) {
        let mut fan = Vec::new();
        let mut reach = vec![0f64; self.p.len()];
        for v in 0..self.p.len() as u32 {
            self.fan(v, &mut fan);
            for &c in &fan {
                reach[v as usize] = reach[v as usize].max(longest_edge(&self.corners(c / 3)));
            }
        }
        let mut specks: Vec<(Ordered, u32, u32)> = Vec::new();
        for t in 0..self.tri.len() as u32 {
            if self.died[t as usize] != DEAD {
                continue;
            }
            for k in 0..3 {
                let c = t * 3 + k;
                let (u, v) = (self.vertex(next(c)), self.vertex(prev(c)));
                let l = length(sub(self.p[u as usize], self.p[v as usize]));
                if u < v && l < SPECK * reach[u as usize].max(reach[v as usize]) {
                    specks.push((Ordered(l), u, v));
                }
            }
        }
        specks.sort();
        for (Ordered(l), u, v) in specks {
            if self.vc[u as usize] == DEAD || self.vc[v as usize] == DEAD {
                continue;
            }
            let (pu, pv) = (self.p[u as usize], self.p[v as usize]);
            for x in [pu, pv, rounded(scale(add(pu, pv), 0.5))] {
                match self.check_collapse(s, u, v, x, Some(2. * l)) {
                    Ok(()) => {
                        let error = s.error;
                        self.collapse(s, u, v, x, error);
                        break;
                    }
                    Err(why) => {
                        self.refused[0][why as usize] += 1;
                        if matches!(why, Refused::Missing | Refused::Topology) {
                            break;
                        }
                    }
                }
            }
        }
    }

    /// Fixes slivers worst first until none is left or none can be fixed.
    /// Returns how many triangles still have an angle under the smallest.
    fn clean(&mut self, s: &mut Scratch) -> u32 {
        // Fixing slivers can gather new specks, and collapsing specks can
        // free slivers they held: rounds of both, until one changes nothing.
        let limit = 64 * self.tri.len();
        let mut steps = 0;
        for _ in 0..CLEAN_ROUNDS {
            let before = self.counts.len();
            self.collapse_specks(s);
            self.fix_slivers(s, limit, &mut steps);
            if self.counts.len() == before || steps > limit {
                break;
            }
        }
        (0..self.tri.len())
            .filter(|&t| self.died[t] == DEAD && quality(&self.corners(t as u32)) < self.target)
            .count() as u32
    }

    /// One round of fixing slivers, worst first.
    fn fix_slivers(&mut self, s: &mut Scratch, limit: usize, steps: &mut usize) {
        let mut bad: BinaryHeap<Reverse<(Ordered, u32)>> = BinaryHeap::new();
        for t in 0..self.tri.len() as u32 {
            let q = quality(&self.corners(t));
            if self.died[t as usize] == DEAD && q < self.target {
                bad.push(Reverse((Ordered(q), t)));
            }
        }
        let mut stuck: Vec<u32> = Vec::new();
        loop {
            let mut progress = false;
            while let Some(Reverse((_, t))) = bad.pop() {
                if self.died[t as usize] != DEAD || quality(&self.corners(t)) >= self.target {
                    continue;
                }
                *steps += 1;
                if *steps > limit {
                    return;
                }
                let made = self.tri.len() as u32;
                if self.fix(s, t, 1.) {
                    progress = true;
                    for n in made..self.tri.len() as u32 {
                        let q = quality(&self.corners(n));
                        if self.died[n as usize] == DEAD && q < self.target {
                            bad.push(Reverse((Ordered(q), n)));
                        }
                    }
                } else {
                    stuck.push(t);
                }
            }
            if !progress || stuck.is_empty() {
                return;
            }
            for t in stuck.drain(..) {
                bad.push(Reverse((Ordered(quality(&self.corners(t))), t)));
            }
        }
    }

    /// Pairs of live triangles that cross, as the print check finds them.
    fn crossings(&self, s: &mut Scratch) -> Vec<(u32, u32)> {
        let mut pairs = Vec::new();
        let mut stack = std::mem::take(&mut s.stack);
        for t in 0..self.tri.len() as u32 {
            if self.died[t as usize] != DEAD {
                continue;
            }
            let (v, p) = (self.tri[t as usize], self.corners(t));
            let (lo, hi) = bounds(&p, self.near);
            self.tree.query(&lo, &hi, &mut stack, |o| {
                if o > t {
                    let (w, q) = (self.tri[o as usize], self.corners(o));
                    if intersects(v, p, w, q, self.near) {
                        pairs.push((t, o));
                    }
                }
                false
            });
        }
        s.stack = stack;
        pairs
    }

    /// Undoes crossings the input came with (meshing leaves folded specks):
    /// collapses or flips an edge of one triangle of each pair, moving the
    /// surface little. Returns the pairs left.
    fn untangle(&mut self, s: &mut Scratch) -> u32 {
        for _ in 0..4 {
            let pairs = self.crossings(s);
            if pairs.is_empty() {
                return 0;
            }
            let mut progress = false;
            for (a, b) in pairs {
                if self.died[a as usize] != DEAD || self.died[b as usize] != DEAD {
                    continue;
                }
                // The smaller triangle first: it is usually the fold.
                let (a, b) = if longest_edge(&self.corners(a)) <= longest_edge(&self.corners(b)) {
                    (a, b)
                } else {
                    (b, a)
                };
                if self.fix(s, a, 0.) || self.fix(s, b, 0.) {
                    progress = true;
                }
            }
            if !progress {
                break;
            }
        }
        self.crossings(s).len() as u32
    }

    // ----------------------------------------------------------------------
    // Decimating

    /// The point a collapse of a–b would use (`choice`, see Entry) and the
    /// order it takes in the queue.
    fn plan(&self, a: u32, b: u32, choice: u8) -> (V3, f64) {
        let (pa, pb) = (self.p[a as usize], self.p[b as usize]);
        let q = self.q[a as usize].plus(&self.q[b as usize]);
        let middle = scale(add(pa, pb), 0.5);
        let x = match choice {
            0 => q
                .best(self.local(middle))
                .map(|x| rounded(add(x, self.origin)))
                .unwrap_or(rounded(middle)),
            _ => {
                let (ea, eb) = (q.at(self.local(pa)), q.at(self.local(pb)));
                if (ea <= eb) == (choice == 1) {
                    pa
                } else {
                    pb
                }
            }
        };
        let e = sub(pb, pa);
        let l = dot(e, e);
        (x, q.at(self.local(x)) + LENGTH_WEIGHT * l * l)
    }
    fn push(&self, heap: &mut BinaryHeap<Entry>, a: u32, b: u32, choice: u8) {
        let (a, b) = (a.min(b), a.max(b));
        let (_, cost) = self.plan(a, b, choice);
        heap.push(Entry { cost, a, b, choice });
    }
    /// Lists the edge a–b as blocked at both its ends, once at each. An end's
    /// list never holds an edge twice: an edge queued again from one end's
    /// list is still in the other's, and listed there a second time when it
    /// is blocked again it would be queued twice from there, then listed
    /// three times here, and so on, doubling at every change beside an edge
    /// that stays blocked (a small handle's edges did, and filled the memory).
    fn block(&mut self, a: u32, b: u32) {
        for (x, y) in [(a, b), (b, a)] {
            // (The list holds what was blocked since x's fan last changed:
            // edges of x, each once.)
            let mut entry = self.blocked_head[x as usize];
            while entry != DEAD && self.blocked[entry as usize].0 != y {
                entry = self.blocked[entry as usize].1;
            }
            if entry == DEAD {
                let entry = self.blocked.len() as u32;
                self.blocked.push((y, self.blocked_head[x as usize]));
                self.blocked_head[x as usize] = entry;
            }
        }
    }
    /// Queues again the edges at `x` found blocked (its fan has changed).
    fn unblock(&mut self, heap: &mut BinaryHeap<Entry>, x: u32) {
        let mut entry = std::mem::replace(&mut self.blocked_head[x as usize], DEAD);
        while entry != DEAD {
            let (y, following) = self.blocked[entry as usize];
            if self.vc[y as usize] != DEAD {
                self.push(heap, x, y, 0);
            }
            entry = following;
        }
    }
    /// Flips edges around `w` that make better triangles, moving the surface
    /// less than the decimation has so far; queues the edges they make.
    fn improve(&mut self, s: &mut Scratch, w: u32, heap: &mut BinaryHeap<Entry>) {
        #[cfg(test)]
        if std::env::var("MESH_MASTER_NO_FLIPS").is_ok() {
            return;
        }
        let tolerance = (0.5 * self.worst).max(4. * self.near);
        let mut fan = std::mem::take(&mut s.fan_v);
        for _ in 0..FLIPS_PER_COLLAPSE {
            self.fan(w, &mut fan);
            // Each spoke (facing the corner before w) and each far edge
            // (facing w), beside a triangle worth improving.
            let found = fan.iter().flat_map(|&c| [c, prev(c)]).find(|&c| {
                let o = self.opp[c as usize];
                let worth = quality(&self.corners(c / 3)).min(quality(&self.corners(o / 3)))
                    < WORTH_FLIPPING;
                worth && self.check_flip(s, c, tolerance, FLIP_GAIN).is_ok()
            });
            let Some(c1) = found else {
                break;
            };
            let o = self.opp[c1 as usize];
            let (c, a, b, d) = (
                self.vertex(c1),
                self.vertex(next(c1)),
                self.vertex(prev(c1)),
                self.vertex(o),
            );
            let error = s.error;
            self.flip(c1, error);
            self.push(heap, c, d, 0);
            for x in [a, b, c, d] {
                self.unblock(heap, x);
            }
        }
        s.fan_v = fan;
    }
    /// Every edge of the mesh, queued for `decimate_next`.
    fn queued(&self) -> BinaryHeap<Entry> {
        let mut heap = BinaryHeap::new();
        for t in 0..self.tri.len() as u32 {
            if self.died[t as usize] != DEAD {
                continue;
            }
            for k in 0..3 {
                let c = t * 3 + k;
                let (a, b) = (self.vertex(next(c)), self.vertex(prev(c)));
                if a < b {
                    self.push(&mut heap, a, b, 0);
                }
            }
        }
        heap
    }
    /// Takes the next edge from the queue and collapses it if that is legal.
    /// False once the queue is empty or four triangles are left.
    fn decimate_next(&mut self, s: &mut Scratch, heap: &mut BinaryHeap<Entry>) -> bool {
        let Some(Entry { a, b, choice, .. }) = heap.pop() else {
            return false;
        };
        if self.live <= 4 {
            return false;
        }
        if self.vc[a as usize] == DEAD || self.vc[b as usize] == DEAD {
            return true;
        }
        let (x, _) = self.plan(a, b, choice);
        let checked = self.check_collapse(s, a, b, x, None);
        if let Err(why) = checked {
            self.refused[1][why as usize] += 1;
        }
        if checked.is_ok() {
            let q = self.q[a as usize].plus(&self.q[b as usize]);
            let error = (q.at(self.local(x)) / q.area.max(1e-300)).sqrt();
            let w = self.collapse(s, a, b, x, error);
            self.improve(s, w, heap);
            let mut ring = std::mem::take(&mut s.fan_u);
            self.fan(w, &mut ring);
            for k in 0..ring.len() {
                let y = self.vertex(next(ring[k]));
                self.push(heap, w, y, 0);
                self.unblock(heap, y);
            }
            s.fan_u = ring;
        } else if matches!(checked, Err(Refused::Missing)) {
            return true;
        } else if choice < 2 && !matches!(checked, Err(Refused::Topology)) {
            self.push(heap, a, b, choice + 1);
        } else {
            self.block(a, b);
        }
        true
    }
    fn decimate(&mut self, s: &mut Scratch) {
        let mut heap = self.queued();
        while self.decimate_next(s, &mut heap) {}
    }
}

/// An f64 that sorts (for heaps of qualities).
#[derive(PartialEq, Clone, Copy)]
struct Ordered(f64);
impl Eq for Ordered {}
impl Ord for Ordered {
    fn cmp(&self, o: &Ordered) -> Ordering {
        self.0.total_cmp(&o.0)
    }
}
impl PartialOrd for Ordered {
    fn partial_cmp(&self, o: &Ordered) -> Option<Ordering> {
        Some(self.cmp(o))
    }
}

/// Every step of a mesh's simplification.
pub struct Decimation {
    points: Vec<V3>,
    corners: Vec<[u32; 3]>,
    born: Vec<u32>,
    died: Vec<u32>,
    /// Triangles after each step; `counts[0]` is the input's.
    pub counts: Vec<u32>,
    /// The largest error any step so far made, as a distance.
    pub errors: Vec<f32>,
    /// The step where cleaning ended and decimating began.
    pub base: u32,
    /// Triangles cleaning left with an angle under the smallest allowed.
    pub unfixed: u32,
    /// Crossing pairs cleaning could not undo (the input's own).
    pub tangled: u32,
    /// The print check's tolerance for the input: every step was tested at
    /// it, and what Mesh Master hands out is checked at it.
    pub tolerance: f64,
    /// Steps refused while cleaning and decimating: the edge was gone, the
    /// link condition, the shape rule, a triangle turned, the surface moved
    /// too far, a crossing (for tests and tuning).
    #[cfg_attr(not(test), allow(dead_code))]
    pub refused: [[u32; 6]; 2],
}

impl Decimation {
    /// The last step with at least `triangles` triangles, from the cleaned
    /// mesh on.
    pub fn step_for(&self, triangles: u32) -> u32 {
        let from = &self.counts[self.base as usize..];
        let kept = from.partition_point(|&c| c >= triangles);
        self.base + kept.saturating_sub(1) as u32
    }
    /// The mesh after `step`: xyz per vertex, three corners per triangle.
    pub fn mesh(&self, step: u32) -> (Vec<f32>, Vec<u32>) {
        let step = step.min(self.counts.len() as u32 - 1);
        let end = self.born.partition_point(|&b| b <= step);
        let mut ids = vec![DEAD; self.points.len()];
        let mut positions = Vec::new();
        let mut index = Vec::with_capacity(self.counts[step as usize] as usize * 3);
        for t in 0..end {
            if self.died[t] <= step {
                continue;
            }
            for &v in &self.corners[t] {
                if ids[v as usize] == DEAD {
                    ids[v as usize] = (positions.len() / 3) as u32;
                    positions.extend(self.points[v as usize].map(|x| x as f32));
                }
                index.push(ids[v as usize]);
            }
        }
        (positions, index)
    }
}

/// Positions welded by exact value: unique positions and a corner per input
/// position.
fn weld(positions: &[f32]) -> (Vec<f32>, Vec<u32>) {
    let mut ids: crate::fasthash::FastMap<[u32; 3], u32> = Default::default();
    let mut unique = Vec::new();
    let mut index = Vec::with_capacity(positions.len() / 3);
    for p in positions.as_chunks::<3>().0 {
        let key = [0, 1, 2].map(|k| if p[k] == 0. { 0 } else { p[k].to_bits() });
        let next = (unique.len() / 3) as u32;
        let id = *ids.entry(key).or_insert_with(|| {
            unique.extend_from_slice(p);
            next
        });
        index.push(id);
    }
    (unique, index)
}

/// Cleans and decimates `positions` (xyz per vertex) and `index` (three
/// corners per triangle; None: every three positions are one), recording
/// every step.
pub fn prepare(
    positions: &[f32],
    index: Option<&[u32]>,
    options: Options,
) -> Result<Decimation, Refusal> {
    prepared(positions, index, options, true)
}

/// Cleans as `prepare` does and stops there, for a mesh handed out at full
/// detail (the Hollower's, hollow.rs): the cleaned mesh is the last step.
pub fn cleaned(
    positions: &[f32],
    index: Option<&[u32]>,
    options: Options,
) -> Result<Decimation, Refusal> {
    prepared(positions, index, options, false)
}

fn prepared(
    positions: &[f32],
    index: Option<&[u32]>,
    options: Options,
    decimate: bool,
) -> Result<Decimation, Refusal> {
    let mut mesh = build(positions, index, options)?;
    let mut scratch = Scratch::default();
    let unfixed = mesh.clean(&mut scratch);
    let tangled = mesh.untangle(&mut scratch);
    let base = mesh.counts.len() as u32 - 1;
    if decimate {
        mesh.decimate(&mut scratch);
    }
    Ok(Decimation {
        points: mesh.p,
        corners: mesh.tri,
        born: mesh.born,
        died: mesh.died,
        counts: mesh.counts,
        errors: mesh.errors,
        base,
        unfixed,
        tangled,
        tolerance: mesh.near,
        refused: mesh.refused,
    })
}

/// The mesh, its corner table, tree and quadrics, ready to clean.
fn build(positions: &[f32], index: Option<&[u32]>, options: Options) -> Result<Mesh, Refusal> {
    // Without an index, every three positions are a triangle and equal
    // positions one vertex (exact bits; -0 and 0 alike), as in the print check.
    let welded;
    let (positions, index) = match index {
        Some(index) => (positions, index),
        None => {
            welded = weld(positions);
            (&welded.0[..], &welded.1[..])
        }
    };
    let triangles = index.len() / 3;
    let count = positions.len() / 3;
    if !positions.len().is_multiple_of(3)
        || !index.len().is_multiple_of(3)
        || triangles == 0
        || triangles > MAX_TRIANGLES
        || index.iter().any(|&i| i as usize >= count)
        || positions.iter().any(|v| !v.is_finite())
    {
        return Err(Refusal::Unreadable);
    }
    let tri: Vec<[u32; 3]> = index.as_chunks::<3>().0.to_vec();
    if tri
        .iter()
        .any(|t| t[0] == t[1] || t[1] == t[2] || t[0] == t[2])
    {
        return Err(Refusal::RepeatedCorner);
    }
    // Opposite corners: each edge's two half-edges, wound opposite ways.
    let vertex = |c: usize| tri[c / 3][c % 3];
    let mut half: Vec<(u64, u32)> = (0..triangles * 3)
        .map(|c| {
            let (a, b) = (
                vertex(next(c as u32) as usize),
                vertex(prev(c as u32) as usize),
            );
            (((a.min(b) as u64) << 32) | a.max(b) as u64, c as u32)
        })
        .collect();
    half.sort_unstable();
    let mut opp = vec![DEAD; triangles * 3];
    let mut i = 0;
    while i < half.len() {
        if i + 1 >= half.len()
            || half[i + 1].0 != half[i].0
            || (i + 2 < half.len() && half[i + 2].0 == half[i].0)
        {
            return Err(Refusal::NotClosed);
        }
        let (c, d) = (half[i].1, half[i + 1].1);
        if vertex(next(c) as usize) != vertex(prev(d) as usize) {
            return Err(Refusal::NotClosed);
        }
        opp[c as usize] = d;
        opp[d as usize] = c;
        i += 2;
    }
    drop(half);
    let p: Vec<V3> = positions
        .as_chunks::<3>()
        .0
        .iter()
        .map(|v| [v[0] as f64, v[1] as f64, v[2] as f64])
        .collect();
    let mut vc = vec![DEAD; count];
    let mut incident = vec![0u32; count];
    for c in 0..triangles * 3 {
        vc[vertex(c) as usize] = c as u32;
        incident[vertex(c) as usize] += 1;
    }
    let (mut lo, mut hi) = ([f64::INFINITY; 3], [f64::NEG_INFINITY; 3]);
    for t in &tri {
        for &v in t {
            for k in 0..3 {
                lo[k] = lo[k].min(p[v as usize][k]);
                hi[k] = hi[k].max(p[v as usize][k]);
            }
        }
    }
    let largest = (0..3).fold(0f64, |m, k| m.max(lo[k].abs()).max(hi[k].abs()));
    let origin = scale(add(lo, hi), 0.5);
    let items: Vec<(u32, V3, V3)> = tri
        .iter()
        .enumerate()
        .map(|(t, corners)| {
            let (blo, bhi) = bounds(&corners.map(|i| p[i as usize]), 0.);
            (t as u32, blo, bhi)
        })
        .collect();
    let (tree, mut leaf) = Tree::build(&items);
    drop(items);
    leaf.reserve(triangles * 3);
    let mut q = vec![Quadric::default(); count];
    for corners in &tri {
        let plane = Quadric::of(&corners.map(|i| sub(p[i as usize], origin)));
        for &v in corners {
            q[v as usize] = q[v as usize].plus(&plane);
        }
    }
    let mut born = Vec::with_capacity(triangles * 4);
    born.resize(triangles, 0);
    let mut died = Vec::with_capacity(triangles * 4);
    died.resize(triangles, DEAD);
    let mesh = Mesh {
        origin,
        p,
        q,
        vc,
        tri,
        opp,
        born,
        died,
        leaf,
        tree,
        counts: vec![triangles as u32],
        errors: vec![0.],
        worst: 0.,
        live: triangles as u32,
        near: crate::printcheck::tolerance(largest),
        target: options.min_angle.clamp(0., 50.).to_radians().sin().powi(2),
        blocked_head: vec![DEAD; count],
        blocked: Vec::new(),
        refused: [[0; 6]; 2],
    };
    // One fan per vertex.
    let mut fan = Vec::new();
    for v in 0..count {
        if incident[v] > 0 {
            mesh.fan(v as u32, &mut fan);
            if fan.len() != incident[v] as usize {
                return Err(Refusal::Pinched);
            }
        }
    }
    drop(incident);
    Ok(mesh)
}

// --------------------------------------------------------------------------
// C ABI: one decimation held at a time.

thread_local! {
    static HELD: RefCell<Option<Decimation>> = const { RefCell::new(None) };
    static MESH: RefCell<(Vec<f32>, Vec<u32>)> = const { RefCell::new((Vec::new(), Vec::new())) };
}

/// Prepares `positions` (`count` floats) and `index` (`index_count`
/// corners, or null: every three positions a triangle) for Mesh Master and
/// holds the result. Returns the number of steps, or minus a `Refusal`.
///
/// # Safety
/// The pointers must hold the counts given.
#[no_mangle]
pub unsafe extern "C" fn nv_mm_prepare(
    positions: *const f32,
    count: usize,
    index: *const u32,
    index_count: usize,
    min_angle: f64,
) -> i32 {
    hold(positions, count, index, index_count, min_angle, prepare)
}

/// As `nv_mm_prepare`, but cleans and stops there (`cleaned`): the held
/// result's last step is the cleaned mesh, the most Mesh Master offers.
/// Export STL asks Mesh Master's verdict on that mesh of every sliced solid
/// it sets back, and needs no decimation for it.
///
/// # Safety
/// The pointers must hold the counts given.
#[no_mangle]
pub unsafe extern "C" fn nv_mm_clean(
    positions: *const f32,
    count: usize,
    index: *const u32,
    index_count: usize,
    min_angle: f64,
) -> i32 {
    hold(positions, count, index, index_count, min_angle, cleaned)
}

/// How a held result is made: `prepare` or `cleaned`.
type Preparation = fn(&[f32], Option<&[u32]>, Options) -> Result<Decimation, Refusal>;

/// `nv_mm_prepare` and `nv_mm_clean`, holding what `make` gives.
///
/// # Safety
/// The pointers must hold the counts given.
unsafe fn hold(
    positions: *const f32,
    count: usize,
    index: *const u32,
    index_count: usize,
    min_angle: f64,
    make: Preparation,
) -> i32 {
    HELD.with(|held| *held.borrow_mut() = None);
    if positions.is_null() || count == 0 {
        return -(Refusal::Unreadable as i32);
    }
    let positions = std::slice::from_raw_parts(positions, count);
    let index = (!index.is_null()).then(|| std::slice::from_raw_parts(index, index_count));
    let options = Options {
        min_angle: if min_angle.is_finite() {
            min_angle
        } else {
            10.
        },
    };
    match make(positions, index, options) {
        Ok(decimation) => {
            let steps = decimation.counts.len() as i32;
            HELD.with(|held| *held.borrow_mut() = Some(decimation));
            steps
        }
        Err(refusal) => -(refusal as i32),
    }
}

/// Writes the held decimation's base step, unfixed slivers, tangled pairs
/// and tolerance (4 floats), then per step its triangle count and error
/// (2 × steps floats). Returns -1 when none is held.
///
/// # Safety
/// `output` must hold 4 + 2 × steps floats.
#[no_mangle]
pub unsafe extern "C" fn nv_mm_steps(output: *mut f64) -> i32 {
    HELD.with(|held| {
        let held = held.borrow();
        let Some(d) = held.as_ref() else {
            return -1;
        };
        if output.is_null() {
            return -1;
        }
        let n = d.counts.len();
        let out = std::slice::from_raw_parts_mut(output, 4 + 2 * n);
        out[0] = d.base as f64;
        out[1] = d.unfixed as f64;
        out[2] = d.tangled as f64;
        out[3] = d.tolerance;
        for i in 0..n {
            out[4 + i] = d.counts[i] as f64;
            out[4 + n + i] = d.errors[i] as f64;
        }
        0
    })
}

/// Makes the mesh after `step` (take it with `nv_mm_take`). Returns its
/// vertex count, or -1 when no decimation is held.
#[no_mangle]
pub extern "C" fn nv_mm_mesh(step: u32) -> i32 {
    HELD.with(|held| {
        let held = held.borrow();
        let Some(d) = held.as_ref() else {
            return -1;
        };
        let mesh = d.mesh(step);
        let vertices = (mesh.0.len() / 3) as i32;
        MESH.with(|stored| *stored.borrow_mut() = mesh);
        vertices
    })
}

/// Takes the mesh `nv_mm_mesh` made: xyz per vertex into `positions`, three
/// corners per triangle into `index`. Null outputs release it uncopied.
///
/// # Safety
/// The outputs must hold what `nv_mm_mesh` reported, or be null.
#[no_mangle]
pub unsafe extern "C" fn nv_mm_take(positions: *mut f32, index: *mut u32) {
    MESH.with(|stored| {
        let (p, i) = std::mem::take(&mut *stored.borrow_mut());
        if !positions.is_null() && !index.is_null() {
            std::ptr::copy_nonoverlapping(p.as_ptr(), positions, p.len());
            std::ptr::copy_nonoverlapping(i.as_ptr(), index, i.len());
        }
    });
}

/// The last step with at least `triangles` triangles (from the cleaned mesh
/// on), or -1 when no decimation is held.
#[no_mangle]
pub extern "C" fn nv_mm_step_for(triangles: u32) -> i32 {
    HELD.with(|held| {
        held.borrow()
            .as_ref()
            .map_or(-1, |d| d.step_for(triangles) as i32)
    })
}

/// Lets the held decimation go.
#[no_mangle]
pub extern "C" fn nv_mm_release() {
    HELD.with(|held| *held.borrow_mut() = None);
    MESH.with(|stored| *stored.borrow_mut() = Default::default());
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::printcheck;

    /// An icosahedron split `levels` times, on the unit sphere.
    fn icosphere(levels: usize) -> (Vec<f32>, Vec<u32>) {
        let t = (1. + 5f64.sqrt()) / 2.;
        let mut p: Vec<V3> = vec![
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
        let mut f: Vec<[u32; 3]> = vec![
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
        for _ in 0..levels {
            let mut middles = std::collections::HashMap::new();
            let mut middle = |a: u32, b: u32, p: &mut Vec<V3>| {
                *middles.entry((a.min(b), a.max(b))).or_insert_with(|| {
                    p.push(scale(add(p[a as usize], p[b as usize]), 0.5));
                    p.len() as u32 - 1
                })
            };
            let mut next_faces = Vec::new();
            for [a, b, c] in f {
                let (ab, bc, ca) = (
                    middle(a, b, &mut p),
                    middle(b, c, &mut p),
                    middle(c, a, &mut p),
                );
                next_faces.extend([[a, ab, ca], [b, bc, ab], [c, ca, bc], [ab, bc, ca]]);
            }
            f = next_faces;
        }
        let positions = p
            .iter()
            .flat_map(|v| scale(*v, 1. / length(*v)).map(|x| x as f32))
            .collect();
        (positions, f.into_iter().flatten().collect())
    }

    /// A box `size` across, each face an n × n grid.
    fn grid_box(size: [f64; 3], offset: [f64; 3], n: usize) -> (Vec<f32>, Vec<u32>) {
        let mut ids = std::collections::HashMap::new();
        let mut positions: Vec<f32> = Vec::new();
        let mut index = Vec::new();
        let mut id = |x: [i64; 3], positions: &mut Vec<f32>| {
            *ids.entry(x).or_insert_with(|| {
                for k in 0..3 {
                    positions.push((offset[k] + size[k] * (x[k] as f64 / n as f64 - 0.5)) as f32);
                }
                (positions.len() / 3 - 1) as u32
            })
        };
        let n = n as i64;
        for axis in 0..3 {
            for side in [0, n] {
                let (u, v) = ((axis + 1) % 3, (axis + 2) % 3);
                for i in 0..n {
                    for j in 0..n {
                        let corner = |di: i64, dj: i64| {
                            let mut x = [0i64; 3];
                            x[axis] = side;
                            x[u] = i + di;
                            x[v] = j + dj;
                            x
                        };
                        let q = [corner(0, 0), corner(1, 0), corner(1, 1), corner(0, 1)]
                            .map(|x| id(x, &mut positions));
                        if side == n {
                            index.extend([q[0], q[1], q[2], q[0], q[2], q[3]]);
                        } else {
                            index.extend([q[0], q[2], q[1], q[0], q[3], q[2]]);
                        }
                    }
                }
            }
        }
        (positions, index)
    }

    fn join(a: (Vec<f32>, Vec<u32>), b: (Vec<f32>, Vec<u32>)) -> (Vec<f32>, Vec<u32>) {
        let offset = (a.0.len() / 3) as u32;
        let mut p = a.0;
        p.extend(b.0);
        let mut i = a.1;
        i.extend(b.1.iter().map(|x| x + offset));
        (p, i)
    }

    /// A sphere with a small handle on it: one face is replaced by a torus
    /// three edges round each way (nine vertices), less the triangle it is
    /// joined by. A hole goes through the solid there, and no edge of the
    /// handle can be collapsed without pinching the surface.
    fn sphere_with_a_handle(levels: usize) -> (Vec<f32>, Vec<u32>) {
        let (mut p, index) = icosphere(levels);
        let at = |p: &[f32], v: u32| -> V3 { [0, 1, 2].map(|k| p[v as usize * 3 + k] as f64) };
        let (a, b, c) = (index[0], index[1], index[2]);
        let (pa, pb, pc) = (at(&p, a), at(&p, b), at(&p, c));
        let torus = |i: usize, j: usize| -> V3 {
            let (ring, tube) = (
                std::f64::consts::TAU * i as f64 / 3.,
                std::f64::consts::TAU * j as f64 / 3.,
            );
            let r = 2. + tube.cos();
            [r * ring.cos(), r * ring.sin(), tube.sin()]
        };
        // The torus's triangle (0,0), (1,0), (1,1) goes onto a, c, b (wound
        // against the sphere's face, so the two make one surface), and the
        // rest of the torus, all of it behind that triangle, to the outside
        // of the sphere: each point by its share of the triangle's two edges
        // and of its normal.
        let (t0, t1, t2) = (torus(0, 0), torus(1, 0), torus(1, 1));
        let (u, v) = (sub(t1, t0), sub(t2, t0));
        let w = cross(u, v);
        let w = scale(w, 1. / length(w));
        let det = dot(u, cross(v, w));
        let out = cross(sub(pb, pa), sub(pc, pa));
        let out = scale(out, 0.3 * length(sub(pb, pa)) / length(out));
        let mut ids = [[0u32; 3]; 3];
        for i in 0..3 {
            for j in 0..3 {
                ids[i][j] = match (i, j) {
                    (0, 0) => a,
                    (1, 0) => c,
                    (1, 1) => b,
                    _ => {
                        let d = sub(torus(i, j), t0);
                        let along =
                            [cross(v, w), cross(w, u), cross(u, v)].map(|n| dot(d, n) / det);
                        let x = add(
                            add(pa, scale(sub(pc, pa), along[0])),
                            add(scale(sub(pb, pa), along[1]), scale(out, -along[2])),
                        );
                        p.extend(x.map(|v| v as f32));
                        (p.len() / 3 - 1) as u32
                    }
                };
            }
        }
        let mut faces: Vec<u32> = Vec::new();
        for i in 0..3 {
            for j in 0..3 {
                let (i1, j1) = ((i + 1) % 3, (j + 1) % 3);
                if (i, j) != (0, 0) {
                    faces.extend([ids[i][j], ids[i1][j], ids[i1][j1]]);
                }
                faces.extend([ids[i][j], ids[i1][j1], ids[i][j1]]);
            }
        }
        faces.extend(&index[3..]);
        (p, faces)
    }

    /// Checks the mesh after `step` passes the print check.
    fn legal(d: &Decimation, step: u32, sliver: f64) -> printcheck::Report {
        let (p, i) = d.mesh(step);
        let report = printcheck::check_at(&p, Some(&i), sliver, Some(d.tolerance)).unwrap();
        assert!(
            report.passes(),
            "step {step} of {}: {:?}",
            d.counts.len(),
            report.counts
        );
        assert_eq!(report.triangles as u32, d.counts[step as usize]);
        report
    }

    #[test]
    fn the_tree_finds_what_brute_force_finds() {
        let mut seed = 7u64;
        let mut random = || {
            seed = seed
                .wrapping_mul(6364136223846793005)
                .wrapping_add(1442695040888963407);
            (seed >> 11) as f64 / (1u64 << 53) as f64
        };
        // Built top down from 2000 boxes, then changed one at a time as
        // steps change it: an item into another's leaf, a leaf let go.
        let start: Vec<(u32, V3, V3)> = (0..2000)
            .map(|i| {
                let lo = [random() * 10., random() * 10., random() * 10.];
                (i, lo, add(lo, [random(), random(), random()]))
            })
            .collect();
        let (mut tree, leaves) = Tree::build(&start);
        let mut boxes: Vec<Option<(V3, V3, u32)>> = start
            .iter()
            .zip(&leaves)
            .map(|(&(_, lo, hi), &leaf)| Some((lo, hi, leaf)))
            .collect();
        let mut stack = Vec::new();
        for round in 0..6000 {
            let live: Vec<usize> = (0..boxes.len()).filter(|&i| boxes[i].is_some()).collect();
            if live.is_empty() {
                break;
            }
            let i = live[(random() * live.len() as f64) as usize % live.len()];
            let (lo, hi, leaf) = boxes[i].unwrap();
            boxes[i] = None;
            if round % 3 == 0 {
                tree.kill(leaf);
            } else {
                let shift = [random() - 0.5, random() - 0.5, random() - 0.5];
                let (lo, hi) = (add(lo, shift), add(hi, scale(shift, 0.5)));
                let hi = [hi[0].max(lo[0]), hi[1].max(lo[1]), hi[2].max(lo[2])];
                tree.update(leaf, boxes.len() as u32, lo, hi);
                boxes.push(Some((lo, hi, leaf)));
            }
            if round % 50 == 0 {
                let lo = [random() * 10., random() * 10., random() * 10.];
                let hi = add(lo, [2., 2., 2.]);
                let mut found = Vec::new();
                tree.query(&lo, &hi, &mut stack, |i| {
                    found.push(i);
                    false
                });
                found.sort();
                let expected: Vec<u32> = (0..boxes.len())
                    .filter(|&i| matches!(boxes[i], Some((blo, bhi, _)) if overlaps(&blo, &bhi, &lo, &hi)))
                    .map(|i| i as u32)
                    .collect();
                assert_eq!(found, expected);
            }
        }
    }

    #[test]
    fn cleaning_alone_ends_where_the_decimation_begins() {
        // Mesh Master's first offer is the mesh after cleaning (its base
        // step); cleaning alone must give that very mesh, and stop there.
        for (p, i) in [icosphere(3), sphere_with_a_handle(2)] {
            let full = prepare(&p, Some(&i), Options::default()).unwrap();
            let clean = cleaned(&p, Some(&i), Options::default()).unwrap();
            assert_eq!(clean.base, full.base);
            assert_eq!(
                clean.counts.len() as u32,
                clean.base + 1,
                "nothing after cleaning"
            );
            assert!(
                full.counts.len() as u32 > full.base + 1,
                "the decimation goes on"
            );
            assert_eq!(clean.counts[..], full.counts[..=full.base as usize]);
            assert_eq!(
                (clean.unfixed, clean.tangled, clean.tolerance),
                (full.unfixed, full.tangled, full.tolerance)
            );
            assert!(clean.mesh(clean.base) == full.mesh(full.base));
        }
    }

    #[test]
    fn a_sphere_decimates_legally_at_every_step_looked_at() {
        let (p, i) = icosphere(4);
        let d = prepare(&p, Some(&i), Options::default()).unwrap();
        assert_eq!(d.counts[0], 5120);
        let last = d.counts.len() as u32 - 1;
        assert!(
            d.counts[last as usize] < 100,
            "{:?}",
            &d.counts[last as usize - 3..]
        );
        for w in d.counts[d.base as usize..].windows(2) {
            assert!(w[1] <= w[0]);
        }
        for step in [d.base, last / 4, last / 2, 3 * last / 4, last - 10, last] {
            legal(&d, step.max(d.base), 9.);
        }
        let half = d.step_for(2560);
        assert!(d.counts[half as usize] >= 2560 && d.counts[half as usize + 1] < 2560);
    }

    #[test]
    fn a_thin_plate_never_crosses_itself() {
        // Two big faces a hundredth apart: collapses on one must not pass
        // through the other.
        let plate = grid_box([2., 0.02, 2.], [0., 0., 0.], 24);
        let d = prepare(&plate.0, Some(&plate.1), Options::default()).unwrap();
        let last = d.counts.len() as u32 - 1;
        for k in 0..=20 {
            let report = legal(&d, d.base + (last - d.base) * k / 20, 9.);
            assert!(report.min_angle >= 10., "{}", report.min_angle);
        }
        // Its sides, a hundredth as tall as they are long, keep the
        // triangles a 10° angle needs.
        assert!(
            d.counts[last as usize] < d.counts[0] / 10,
            "{}",
            d.counts[last as usize]
        );
    }

    #[test]
    fn nested_and_touching_shells_stay_apart() {
        let outer = icosphere(3);
        let mut inner = icosphere(3);
        // A cavity: smaller, wound inward.
        for v in inner.0.iter_mut() {
            *v *= 0.97;
        }
        for t in inner.1.as_chunks_mut::<3>().0 {
            t.swap(1, 2);
        }
        let shell = join(outer, inner);
        let d = prepare(&shell.0, Some(&shell.1), Options::default()).unwrap();
        let last = d.counts.len() as u32 - 1;
        for k in 0..=10 {
            legal(&d, d.base + (last - d.base) * k / 10, 9.);
        }
    }

    #[test]
    fn every_step_of_a_small_scene_is_legal() {
        // A sphere with slivers, a thin plate over it and a cavity inside.
        let (mut p, i) = icosphere(2);
        for t in i.as_chunks::<3>().0.iter().step_by(5) {
            let (a, b) = (t[0] as usize, t[1] as usize);
            for k in 0..3 {
                p[a * 3 + k] = p[a * 3 + k] * 0.05 + p[b * 3 + k] * 0.95;
            }
        }
        let mut cavity = icosphere(1);
        for v in cavity.0.iter_mut() {
            *v *= 0.5;
        }
        for t in cavity.1.as_chunks_mut::<3>().0 {
            t.swap(1, 2);
        }
        let scene = join(
            join((p, i), cavity),
            grid_box([1.6, 0.03, 1.6], [0., 1.05, 0.], 8),
        );
        let d = prepare(&scene.0, Some(&scene.1), Options::default()).unwrap();
        // The plate's sides, 0.03 tall in columns 0.2 wide, cannot make 10°
        // without new vertices; their best is 8.5°.
        let base = legal(&d, d.base, 8.);
        assert!(
            d.unfixed > 0 && base.min_angle > 8.4,
            "{} {}",
            d.unfixed,
            base.min_angle
        );
        for step in d.base..d.counts.len() as u32 {
            let report = legal(&d, step, 8.);
            assert_eq!(report.shells, 3);
        }
    }

    #[test]
    fn slivers_are_cleaned_away() {
        // A sphere whose vertices are pushed toward a neighbour: needles and caps.
        let (mut p, i) = icosphere(3);
        let n = p.len() / 3;
        for t in i.as_chunks::<3>().0.iter().step_by(7) {
            let (a, b) = (t[0] as usize, t[1] as usize);
            if a < n && b < n {
                for k in 0..3 {
                    p[a * 3 + k] = p[a * 3 + k] * 0.02 + p[b * 3 + k] * 0.98;
                }
            }
        }
        let before = printcheck::check(&p, Some(&i), 10.).unwrap();
        assert!(
            before.counts[printcheck::SLIVER] > 20,
            "{:?}",
            before.counts
        );
        let d = prepare(&p, Some(&i), Options::default()).unwrap();
        assert_eq!(d.unfixed, 0);
        let report = legal(&d, d.base, 9.);
        assert!(report.min_angle >= 10., "{}", report.min_angle);
    }

    #[test]
    fn open_pinched_and_unreadable_meshes_are_refused() {
        let (p, i) = icosphere(1);
        let open = &i[..i.len() - 3];
        assert_eq!(
            prepare(&p, Some(open), Options::default()).err(),
            Some(Refusal::NotClosed)
        );
        // Two spheres sharing one vertex: a bowtie.
        let (q, j) = icosphere(1);
        let n = (p.len() / 3) as u32;
        let mut both = p.clone();
        both.extend(q.iter().map(|v| v + 2.));
        let mut index = i.clone();
        index.extend(j.iter().map(|&x| if x == 0 { 0 } else { x + n }));
        assert_eq!(
            prepare(&both, Some(&index), Options::default()).err(),
            Some(Refusal::Pinched)
        );
        assert_eq!(
            prepare(&p, Some(&[0, 0, 1]), Options::default()).err(),
            Some(Refusal::RepeatedCorner)
        );
        assert_eq!(
            prepare(&p, Some(&[0, 1, 99999]), Options::default()).err(),
            Some(Refusal::Unreadable)
        );
    }

    #[test]
    fn a_small_handle_does_not_fill_the_queue() {
        // Meshing can leave a handle a few triangles round (a pin-sized hole
        // through the surface, where a cut passes close by a hollow). No
        // collapse may close such a hole, so its edges stay blocked to the
        // end while the surface beside them goes on being decimated, and
        // every change there queues them again.
        // Listed once more at each end each time, an edge came back twice,
        // then four times: an export of 172,670 triangles held one edge 4.7
        // million times with 124 triangles left, and preparation ran out of
        // memory. The steps are taken one at a time here, within a budget.
        let (p, i) = sphere_with_a_handle(3);
        let mut mesh = build(&p, Some(&i), Options::default()).unwrap();
        let mut s = Scratch::default();
        mesh.clean(&mut s);
        mesh.untangle(&mut s);
        let triangles = mesh.live as usize;
        let mut queue = mesh.queued();
        let mut asked = 0;
        while mesh.decimate_next(&mut s, &mut queue) {
            asked += 1;
            let held = queue.len() + mesh.blocked.len();
            assert!(
                asked <= 20 * triangles && held <= 20 * triangles,
                "{asked} edges asked about and {held} held, for {triangles} triangles ({} left)",
                mesh.live
            );
        }
        // Decimated as far as a handle goes, and still a handle: as many
        // vertices as half its triangles (a sphere has two more).
        let vertices = mesh.vc.iter().filter(|&&c| c != DEAD).count();
        assert!((mesh.live as usize) < triangles / 4, "{}", mesh.live);
        assert_eq!(2 * vertices, mesh.live as usize);
        // The steps taken here are the steps `prepare` takes.
        let d = prepare(&p, Some(&i), Options::default()).unwrap();
        assert!(d.counts == mesh.counts && d.corners == mesh.tri);
    }

    #[test]
    fn a_blocked_edge_is_tried_again_when_the_surface_beside_it_changes() {
        // A plate two hundred times as wide as it is thick. Many collapses
        // are refused on the way down (a thin side would lose its shape, a
        // face would turn over, the surface would pinch), and some can go
        // once the surface beside them has been simplified: a refused edge
        // is listed at both its ends and queued again when either end's
        // surface changes. A list that loses an edge fails no other test
        // here (the mesh it gives is another one, not a broken one), so
        // where the plate ends and in how many steps is pinned as the
        // working lists give it, and then its whole history. With no edge
        // listed, or none queued again, or an edge listed at its first end
        // only, 26 triangles are left; with an edge listed at both ends
        // only when the first end's list lacks it, 12.
        // (A change made to decimating on purpose moves these numbers: see
        // that those four still fail before pinning the new ones.)
        let plate = grid_box([4., 0.02, 4.], [0.; 3], 20);
        let d = prepare(&plate.0, Some(&plate.1), Options::default()).unwrap();
        let last = d.counts.len() - 1;
        assert_eq!(
            (d.counts[d.base as usize], d.counts[last], d.counts.len()),
            (1604, 18, 3164),
            "cleaned to, left, steps"
        );
        // The whole history: every triangle made, and the steps at which
        // it came and went.
        let mut history = 0xcbf29ce484222325u64;
        for v in d.corners.iter().flatten().chain(&d.born).chain(&d.died) {
            for byte in v.to_le_bytes() {
                history = (history ^ byte as u64).wrapping_mul(0x100000001b3);
            }
        }
        assert_eq!(history, 0x1f6c3a872db97bc0, "{history:#018x}");
    }

    #[test]
    #[ignore]
    fn probe_dumped_meshes() {
        let Ok(dir) = std::env::var("MESH_MASTER_PROBE") else {
            return;
        };
        let only = std::env::var("MESH_MASTER_ONLY").unwrap_or_default();
        let mut names: Vec<_> = std::fs::read_dir(&dir)
            .unwrap()
            .filter_map(|e| e.ok().map(|e| e.path()))
            .filter(|p| p.extension().is_some_and(|x| x == "f32"))
            .filter(|p| p.to_string_lossy().contains(&only))
            .collect();
        names.sort();
        for path in names {
            let bytes = std::fs::read(&path).unwrap();
            let p: Vec<f32> = bytes
                .as_chunks::<4>()
                .0
                .iter()
                .map(|b| f32::from_le_bytes(*b))
                .collect();
            let started = std::time::Instant::now();
            let d = prepare(&p, None, Options::default()).unwrap();
            let took = started.elapsed().as_millis();
            let base = d.counts[d.base as usize];
            let (bp, bi) = d.mesh(d.base);
            let r = printcheck::check_at(&bp, Some(&bi), 1., Some(d.tolerance)).unwrap();
            let last = d.counts.len() as u32 - 1;
            let mut failing = Vec::new();
            for k in 0..=20 {
                let step = d.base + (last - d.base) * k / 20;
                let (sp, si) = d.mesh(step);
                let r = printcheck::check_at(&sp, Some(&si), 1., Some(d.tolerance)).unwrap();
                if !r.passes() {
                    failing.push((step, d.counts[step as usize], r.counts));
                }
            }
            if !failing.is_empty() {
                println!("   failing steps: {failing:?}");
            }
            println!(
                "{}: {} -> base {} ({} under 10°, {} tangled, min {:.2}°, {:?}) lowest {} in {} ms\n   refused cleaning {:?} decimating {:?}",
                path.file_stem().unwrap().to_string_lossy(),
                d.counts[0],
                base,
                d.unfixed,
                d.tangled,
                r.min_angle,
                r.counts,
                d.counts[d.counts.len() - 1],
                took,
                d.refused[0],
                d.refused[1]
            );
        }
    }

    #[test]
    #[ignore]
    fn time_the_phases() {
        let Ok(path) = std::env::var("MESH_MASTER_FILE") else {
            return;
        };
        let bytes = std::fs::read(&path).unwrap();
        let p: Vec<f32> = bytes
            .as_chunks::<4>()
            .0
            .iter()
            .map(|b| f32::from_le_bytes(*b))
            .collect();
        let t0 = std::time::Instant::now();
        let mut mesh = build(&p, None, Options::default()).unwrap();
        let t1 = std::time::Instant::now();
        let mut s = Scratch::default();
        mesh.clean(&mut s);
        let t2 = std::time::Instant::now();
        mesh.untangle(&mut s);
        let t3 = std::time::Instant::now();
        mesh.decimate(&mut s);
        let t4 = std::time::Instant::now();
        let ms = |a: std::time::Instant, b: std::time::Instant| (b - a).as_millis();
        println!(
            "build {} clean {} untangle {} decimate {} ms; {} steps, {} triangles made",
            ms(t0, t1),
            ms(t1, t2),
            ms(t2, t3),
            ms(t3, t4),
            mesh.counts.len(),
            mesh.tri.len()
        );
    }

    #[test]
    #[ignore]
    fn find_the_first_crossing_step() {
        let Ok(path) = std::env::var("MESH_MASTER_FILE") else {
            return;
        };
        let bytes = std::fs::read(&path).unwrap();
        let p: Vec<f32> = bytes
            .as_chunks::<4>()
            .0
            .iter()
            .map(|b| f32::from_le_bytes(*b))
            .collect();
        let d = prepare(&p, None, Options::default()).unwrap();
        let fails = |step: u32| {
            let (sp, si) = d.mesh(step);
            !printcheck::check_at(&sp, Some(&si), 1., Some(d.tolerance))
                .unwrap()
                .passes()
        };
        let last = d.counts.len() as u32 - 1;
        let Some(bad) = (0..=40)
            .map(|k| d.base + (last - d.base) * k / 40)
            .find(|&s| fails(s))
        else {
            println!("no failing step found");
            return;
        };
        let (mut lo, mut hi) = (d.base, bad);
        while hi - lo > 1 {
            let m = (lo + hi) / 2;
            if fails(m) {
                hi = m
            } else {
                lo = m
            }
        }
        let (sp, si) = d.mesh(hi);
        let r = printcheck::check_at(&sp, Some(&si), 1., Some(d.tolerance)).unwrap();
        let end = d.born.partition_point(|&b| b <= hi);
        let alive: Vec<usize> = (0..end).filter(|&t| d.died[t] > hi).collect();
        println!("first failing step {hi}: {:?}", r.counts);
        for &k in &r.samples[printcheck::INTERSECTING] {
            let t = alive[k as usize];
            println!(
                "  tri {t} born {} died {} corners {:?}",
                d.born[t], d.died[t], d.corners[t]
            );
            for &v in &d.corners[t] {
                println!("     {:?}", d.points[v as usize]);
            }
        }
    }
}
