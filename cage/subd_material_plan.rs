//! Compile the immutable quad neighborhoods, subdivision masks and patch samples.
use super::{
    smooth, GuideFans, Id, LimitSample, ParentVertex, PatchLayout, PatchVertex, Plan,
    RefinementPoint, Row, SmoothMask, INVALID,
};
use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};
use std::ops::Deref;

pub(super) fn compile(fans: &GuideFans, rows: &[Row]) -> Plan {
    TopologyBuilder::new(fans, rows).compile()
}

#[derive(Clone, Copy, Default)]
struct Sector {
    right: Id,
    across: Id,
    left: Id,
    face: Id,
}
// Borrowing the builder while expanding a ring would also borrow its
// memoized operations. At most twelve sectors fit around a supported fan.
#[derive(Default)]
struct Ring {
    sectors: [Sector; 12],
    len: usize,
}
impl Deref for Ring {
    type Target = [Sector];
    fn deref(&self) -> &[Sector] {
        &self.sectors[..self.len]
    }
}
#[derive(Clone, Copy)]
struct ParentQuad {
    verts: [Id; 4],
    mids: [Id; 4],
    center: Id,
}
fn edge_key(a: Id, b: Id) -> [Id; 2] {
    [a.min(b), a.max(b)]
}
struct TopologyBuilder<'a> {
    fans: &'a GuideFans,
    rows: &'a [Row],
    plan: Plan,
    rings: HashMap<Id, std::ops::Range<usize>>,
    sectors: Vec<Sector>,
    parents: HashMap<Id, Option<ParentQuad>>,
    raw: HashMap<Id, Id>,
    vertex: HashMap<Id, Id>,
    edge: HashMap<[Id; 2], Id>,
    face: HashMap<Id, Id>,
    corner_limits: HashMap<Id, Id>,
    edge_limits: HashMap<[Id; 2], Id>,
    face_limits: HashMap<Id, Id>,
    old: HashMap<Id, Id>,
    cert: HashMap<Id, Id>,
}
impl<'a> TopologyBuilder<'a> {
    fn new(fans: &'a GuideFans, rows: &'a [Row]) -> Self {
        Self {
            fans,
            rows,
            plan: Plan::default(),
            rings: Default::default(),
            sectors: Vec::new(),
            parents: Default::default(),
            raw: Default::default(),
            vertex: Default::default(),
            edge: Default::default(),
            face: Default::default(),
            corner_limits: Default::default(),
            edge_limits: Default::default(),
            face_limits: Default::default(),
            old: Default::default(),
            cert: Default::default(),
        }
    }
    // The subdivision writer emits (a,b,c), (a,c,d) for each quad and four
    // child quads in corner order per refinement. Reject other triangle soups.
    fn quad(&self, face: Id) -> Option<[Id; 4]> {
        let a = self.fans.facets.get(2 * face)?.fans;
        let b = self.fans.facets.get(2 * face + 1)?.fans;
        if a[0] != b[0] || a[2] != b[1] || self.rows[2 * face][0] != self.rows[2 * face + 1][0] {
            return None;
        }
        Some([a[0], a[1], a[2], b[2]])
    }

    fn ring(&mut self, v: Id) -> Option<Ring> {
        if let Some(range) = self.rings.get(&v) {
            if range.is_empty() {
                return None;
            }
            let mut ring = Ring {
                len: range.len(),
                ..Ring::default()
            };
            ring.sectors[..ring.len].copy_from_slice(&self.sectors[range.clone()]);
            return Some(ring);
        }
        let ring = self.ordered_ring(v);
        let start = self.sectors.len();
        if let Some(ring) = &ring {
            self.sectors.extend_from_slice(ring);
        }
        self.rings.insert(v, start..self.sectors.len());
        ring
    }
    fn ordered_ring(&self, v: Id) -> Option<Ring> {
        let mut result = Ring::default();
        for &corner in &self.fans.corners[v] {
            let row = corner / 3;
            let j = if row.is_multiple_of(2) {
                corner % 3
            } else if corner % 3 == 2 {
                3
            } else {
                continue;
            };
            let face = row / 2;
            let q = self.quad(face)?;
            *result.sectors.get_mut(result.len)? = Sector {
                right: q[(j + 1) % 4],
                across: q[(j + 2) % 4],
                left: q[(j + 3) % 4],
                face,
            };
            result.len += 1;
        }
        let ring = &mut result.sectors[..result.len];
        // Invalid or coincident fans keep the ordinary material.
        if !(3..=12).contains(&ring.len()) {
            return None;
        }
        for i in 1..ring.len() {
            let mut matches = ring[i..]
                .iter()
                .enumerate()
                .filter(|(_, s)| s.right == ring[i - 1].left);
            let next = matches.next()?.0;
            if matches.next().is_some() {
                return None;
            }
            ring.swap(i, i + next);
        }
        (ring.last()?.left == ring[0].right).then_some(result)
    }

    fn parent(&mut self, face: Id) -> Option<ParentQuad> {
        if let Some(p) = self.parents.get(&face) {
            return *p;
        }
        let result = (|| {
            let mut verts = [0; 4];
            let mut mids = [0; 4];
            let center = self.quad(4 * face)?[2];
            for j in 0..4 {
                let q = self.quad(4 * face + j)?;
                if q[2] != center || q[3] != self.quad(4 * face + (j + 3) % 4)?[1] {
                    return None;
                }
                verts[j] = q[0];
                mids[j] = q[1];
            }
            Some(ParentQuad {
                verts,
                mids,
                center,
            })
        })();
        self.parents.insert(face, result);
        result
    }

    fn input(&mut self, vertex: Id) -> Id {
        if let Some(&i) = self.raw.get(&vertex) {
            return i;
        }
        let id = self.push(RefinementPoint::Sample(self.fans.corners[vertex][0]));
        self.raw.insert(vertex, id);
        id
    }
    fn push(&mut self, op: RefinementPoint) -> Id {
        let id = self.plan.positions.len();
        self.plan.positions.push(op);
        id
    }
    fn push_limit(&mut self, op: LimitSample) -> Id {
        let id = self.plan.limits.len();
        self.plan.limits.push(op);
        id
    }
    fn center(&mut self, face: Id) -> Option<Id> {
        if let Some(&i) = self.face.get(&face) {
            return Some(i);
        }
        let q = self.quad(face)?.map(|v| self.input(v));
        let i = self.push(RefinementPoint::Mean(q));
        self.face.insert(face, i);
        Some(i)
    }
    fn vertex_point(&mut self, v: Id) -> Option<Id> {
        if let Some(&i) = self.vertex.get(&v) {
            return Some(i);
        }
        let ring = self.ring(v)?;
        let p = self.input(v);
        let start = self.plan.smooth_neighbors.len();
        for s in ring.iter() {
            let pair = [self.input(s.right), self.center(s.face)?];
            self.plan.smooth_neighbors.push(pair);
        }
        let scale = 1. / (ring.len() * ring.len()) as f32;
        let i = self.push(RefinementPoint::Smooth {
            p,
            neighbors: start..self.plan.smooth_neighbors.len(),
            scale,
        });
        self.vertex.insert(v, i);
        Some(i)
    }
    fn edge_faces(&mut self, a: Id, b: Id) -> Option<[Id; 2]> {
        let r = self.ring(a)?;
        let i = r.iter().position(|s| s.right == b)?;
        Some([r[i].face, r[(i + r.len() - 1) % r.len()].face])
    }
    fn edge_point(&mut self, a: Id, b: Id) -> Option<Id> {
        let key = edge_key(a, b);
        if let Some(&i) = self.edge.get(&key) {
            return Some(i);
        }
        let [l, r] = self.edge_faces(a, b)?;
        let inputs = [
            self.input(a),
            self.input(b),
            self.center(l)?,
            self.center(r)?,
        ];
        let i = self.push(RefinementPoint::Mean(inputs));
        self.edge.insert(key, i);
        Some(i)
    }
    fn corner_limit(&mut self, a: Id) -> Option<Id> {
        if let Some(&i) = self.corner_limits.get(&a) {
            return Some(i);
        }
        let r = self.ring(a)?;
        let p = self.input(a);
        let op = if r.len() == 4 {
            let e = std::array::from_fn(|i| self.input(r[i].right));
            let d = std::array::from_fn(|i| self.input(r[i].across));
            LimitSample::Regular { p, e, d }
        } else {
            // The first Fourier mode of the subdivision matrix gives its two
            // subdominant tangent eigenvectors for this closed valence.
            let n = r.len() as f64;
            let theta = std::f64::consts::TAU / n;
            let c = theta.cos();
            let lambda = (5. + c + ((9. + c) * (1. + c)).sqrt()) / 16.;
            let diagonal = (0.5 * theta).cos() / (8. * lambda - 2.);
            let basis = r
                .iter()
                .enumerate()
                .map(|(i, s)| {
                    let (es, ec) = (i as f64 * theta).sin_cos();
                    let (ds, dc) = ((i as f64 + 0.5) * theta).sin_cos();
                    (
                        self.input(s.right),
                        self.input(s.across),
                        [
                            ec as f32,
                            es as f32,
                            (diagonal * dc) as f32,
                            (diagonal * ds) as f32,
                        ],
                    )
                })
                .collect();
            LimitSample::Extraordinary {
                p,
                basis,
                scale: (1. / (n * (n + 5.))) as f32,
            }
        };
        let i = self.push_limit(op);
        self.corner_limits.insert(a, i);
        Some(i)
    }
    fn edge_limit(&mut self, a: Id, b: Id) -> Option<Id> {
        let key = edge_key(a, b);
        if let Some(&i) = self.edge_limits.get(&key) {
            return Some(i);
        }
        let [l, r] = self.edge_faces(a, b)?;
        let q = self.quad(l)?;
        let j = q.iter().position(|v| *v == a)?;
        let c = q[(j + 2) % 4];
        let d = q[(j + 3) % 4];
        let q = self.quad(r)?;
        let j = q.iter().position(|v| *v == b)?;
        let e = q[(j + 2) % 4];
        let f = q[(j + 3) % 4];
        let p = self.edge_point(a, b)?;
        let edges = [
            self.vertex_point(b)?,
            self.center(l)?,
            self.vertex_point(a)?,
            self.center(r)?,
        ];
        let diagonals = [
            self.edge_point(b, c)?,
            self.edge_point(d, a)?,
            self.edge_point(a, e)?,
            self.edge_point(f, b)?,
        ];
        let i = self.push_limit(LimitSample::Regular {
            p,
            e: edges,
            d: diagonals,
        });
        self.edge_limits.insert(key, i);
        Some(i)
    }
    fn face_limit(&mut self, face: Id) -> Option<Id> {
        if let Some(&i) = self.face_limits.get(&face) {
            return Some(i);
        }
        let [a, b, c, d] = self.quad(face)?;
        let p = self.center(face)?;
        let e = [
            self.edge_point(a, b)?,
            self.edge_point(b, c)?,
            self.edge_point(c, d)?,
            self.edge_point(d, a)?,
        ];
        let d = [
            self.vertex_point(b)?,
            self.vertex_point(c)?,
            self.vertex_point(d)?,
            self.vertex_point(a)?,
        ];
        let i = self.push_limit(LimitSample::Regular { p, e, d });
        self.face_limits.insert(face, i);
        Some(i)
    }
    fn parent_ring(&mut self, v: Id) -> Option<Vec<(Sector, ParentQuad)>> {
        let ring = self.ring(v)?;
        ring.iter()
            .map(|&s| {
                let p = self.parent(s.face / 4)?;
                (p.verts[s.face % 4] == v).then_some((s, p))
            })
            .collect()
    }
    fn old_point(&mut self, v: Id, three: bool) -> Option<Id> {
        if let Some(&i) = self.old.get(&v) {
            return Some(i);
        }
        let r = self.parent_ring(v)?;
        let n = r.len();
        let op = if n == 3 {
            if !three {
                return None;
            }
            let mut known = None;
            for (j, (s, p)) in r.iter().enumerate() {
                if let Some(other) = self.old_point(p.verts[(s.face + 1) % 4], false) {
                    known = Some((
                        other,
                        self.input(p.mids[s.face % 4]),
                        [
                            self.input(p.center),
                            self.input(r[(j + n - 1) % n].1.center),
                        ],
                    ));
                    break;
                }
            }
            let (other, mid, centers) = known?;
            ParentVertex::Borrow {
                other,
                mid,
                centers,
            }
        } else {
            let start = self.plan.previous_terms.len();
            for (s, p) in &r {
                let pair = [self.input(p.mids[s.face % 4]), self.input(p.center)];
                self.plan.previous_terms.push(pair);
            }
            ParentVertex::Solve {
                p: self.input(v),
                terms: start..self.plan.previous_terms.len(),
                scale: 1. / (n as f64 * (n as f64 - 3.)),
            }
        };
        let i = self.plan.old.len();
        self.plan.old.push(op);
        self.old.insert(v, i);
        Some(i)
    }
    fn certificate(&mut self, face: Id) -> Option<Id> {
        if let Some(&i) = self.cert.get(&face) {
            return Some(i);
        }
        let p = self.parent(face)?;
        let mut old = [0; 4];
        let mut neighbor = [0; 4];
        for j in 0..4 {
            old[j] = self.old_point(p.verts[j], true)?;
            let r = self.ring(p.verts[j])?;
            let h = r.iter().position(|s| s.face == 4 * face + j)?;
            let adj = self.parent(r[(h + r.len() - 1) % r.len()].face / 4)?;
            neighbor[j] = self.input(adj.center);
        }
        let c = SmoothMask {
            old,
            mid: p.mids.map(|v| self.input(v)),
            center: self.input(p.center),
            neighbor,
        };
        let i = self.plan.certificates.len();
        self.plan.certificates.push(c);
        self.cert.insert(face, i);
        Some(i)
    }
    fn compile(mut self) -> Plan {
        let mut vertex_ids = BTreeMap::new();
        let mut selected = Vec::new();
        for &seed in &self.fans.extraordinary {
            let Some(r) = self.ring(seed) else {
                continue;
            };
            if r.len() <= 4 {
                continue;
            }
            if r.iter().any(|s| self.certificate(s.face / 4).is_none()) {
                continue;
            }
            let mut seen = HashSet::from([seed]);
            let mut queue = VecDeque::from([(seed, 0)]);
            let mut influence = Vec::new();
            while let Some((v, dist)) = queue.pop_front() {
                let Some(ring) = self.ring(v) else {
                    continue;
                };
                let id = if let Some(&id) = vertex_ids.get(&v) {
                    id
                } else {
                    let start = self.plan.vertex_parents.len();
                    for sector in ring.iter() {
                        let parent = self.certificate(sector.face / 4).unwrap_or(INVALID);
                        if !self.plan.vertex_parents[start..].contains(&parent) {
                            self.plan.vertex_parents.push(parent);
                        }
                    }
                    let id = self.plan.vertices.len();
                    self.plan.vertices.push(PatchVertex {
                        parents: start..self.plan.vertex_parents.len(),
                        fan: v,
                    });
                    vertex_ids.insert(v, id);
                    for &c in &self.fans.corners[v] {
                        selected.push(c / 6);
                    }
                    id
                };
                // Two rings have full influence. The fifth ring uses the ordinary material.
                influence.push((id, 1. - smooth((dist as f32 - 2.) / 3.)));
                if dist < 4 {
                    for s in ring.iter() {
                        for next in [s.right, s.across] {
                            if seen.insert(next) {
                                queue.push_back((next, dist + 1));
                            }
                        }
                    }
                }
            }
            self.plan.neighborhoods.push(influence);
        }
        selected.sort_unstable();
        selected.dedup();
        for face in selected {
            if let Some(p) = self.program(face, &vertex_ids) {
                self.plan.patches.push(p);
            }
        }
        self.plan
    }
    fn program(&mut self, face: Id, vertices: &BTreeMap<Id, Id>) -> Option<PatchLayout> {
        let [a, b, c, d] = self.quad(face)?;
        let parent = self.certificate(face / 4)?;
        let samples = [
            self.corner_limit(a)?,
            self.edge_limit(a, b)?,
            self.corner_limit(b)?,
            self.edge_limit(d, a)?,
            self.face_limit(face)?,
            self.edge_limit(b, c)?,
            self.corner_limit(d)?,
            self.edge_limit(c, d)?,
            self.corner_limit(c)?,
        ];
        Some(PatchLayout {
            face,
            parent,
            samples,
            weights: [a, b, c, d].map(|v| vertices.get(&v).copied().unwrap_or(INVALID)),
        })
    }
}
