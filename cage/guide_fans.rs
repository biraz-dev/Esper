//! Evaluate corner-angle-weighted guide normals. Input corners with identical
//! sampled positions share a fan, including across the cage owners of one part;
//! where several parts lie in one place, each has a fan of its own there.
use super::{add, cross, dot, norm, GuideTriangle, V};
use std::collections::HashMap;

#[path = "subd_material.rs"]
pub(crate) mod material;

type Row = [f32; 10];
type Key = [u32; 3];

fn position(row: &Row, corner: usize) -> V {
    row[1 + 3 * corner..4 + 3 * corner].try_into().unwrap()
}
fn key(p: V) -> Key {
    p.map(|x| if x == 0. { 0 } else { x.to_bits() })
}
fn marked(flags: &[bool]) -> Vec<usize> {
    let marked = flags.iter().enumerate().filter(|(_, &flag)| flag);
    marked.map(|(i, _)| i).collect()
}
fn root(parents: &mut [usize], mut id: usize) -> usize {
    while parents[id] != id {
        parents[id] = parents[parents[id]];
        id = parents[id];
    }
    id
}

struct Facet {
    fans: [usize; 3],
    normal: V,
    angles: V,
    // How far the facet leans from the middle of the fan at each corner: 1 less
    // the cosine of the angle.
    lean: V,
    // How far the smooth surface stands from the facet on average (bent.rs),
    // and the part of it that is not held by a sharp edge.
    swell: [f32; 2],
}
impl Facet {
    fn update(row: &Row, guide: &mut GuideTriangle, fans: [usize; 3]) -> Self {
        let p: [V; 3] = std::array::from_fn(|a| position(row, a));
        let ab = add(p[1], p[0], -1.);
        let ac = add(p[2], p[0], -1.);
        let area = cross(ab, ac);
        let length = dot(area, area).sqrt().max(f32::MIN_POSITIVE);
        let normal = area.map(|x| x / length);
        let angles = std::array::from_fn(|i| {
            let e = add(p[(i + 1) % 3], p[i], -1.);
            let f = add(p[(i + 2) % 3], p[i], -1.);
            // libm can round a single-precision atan2 differently across
            // targets. Round once from f64 before weighting the normal fan.
            f64::from(length).atan2(f64::from(dot(e, f))) as f32
        });
        guide.origin = p[0];
        guide.du = cross(ac, normal).map(|x| x / length);
        guide.dv = cross(normal, ab).map(|x| x / length);
        Self {
            fans,
            normal,
            angles,
            lean: [0.; 3],
            swell: [0.; 2],
        }
    }
}

// Where the surface is sharp, the facets on either side are bent apart. An edge
// is sharp when it turns by three times as much as the surface does just beyond
// it: the creases of a cage turn by 3 to 60 times that, whatever their angle, and
// the edges of a smooth surface by less than twice that, though they turn by up to
// 43 degrees at the tightest curls. Under 4 to 8 degrees no edge is.
const SMOOTH_RATIO: f32 = 2. * 2.;
const SHARP_RATIO: f32 = 3. * 3.;
const FAINT_TURN: [f32; 2] = [0.002_435_95, 0.009_731_93];
// And a corner is, as a cone's point, when its facets lean from any one normal
// by 25 to 40 degrees. (At the tightest curls they lean by 22.)
const SHARP_LEAN: [f32; 2] = [0.093_692_2, 0.233_955_6];
// From 0 at `from` to 1 at `to`.
fn fade(value: f32, from: f32, to: f32) -> f32 {
    let t = ((value - from) / (to - from)).clamp(0., 1.);
    t * t * (3. - 2. * t)
}

// A settled field releases the triangle and fan workspaces. Retain just a
// compiled material layout and its exact corner identities for the first drag.
struct SettledPlan {
    fans: Vec<[usize; 3]>,
    plan: material::Plan,
}
#[derive(Default)]
pub(super) struct GuideFans {
    rows: Vec<Row>,
    facets: Vec<Facet>,
    guides: Vec<GuideTriangle>,
    corners: Vec<Vec<usize>>,
    // The fans past one to each place, at the end of the list: which fan each
    // of them shares its place with.
    beside: Vec<usize>,
    // The normal in the middle of each fan, sharp edges and all.
    middles: Vec<V>,
    index: HashMap<Key, usize>,
    extraordinary: Vec<usize>,
    material_plan: std::sync::OnceLock<material::Plan>,
    settled_plan: Option<SettledPlan>,
}
impl GuideFans {
    fn build(rows: &[Row]) -> Self {
        let mut result = Self::default();
        let mut owners = HashMap::new();
        let mut shared = Vec::new();
        result.guides.reserve(rows.len());
        result.facets.reserve(rows.len());
        for (i, row) in rows.iter().enumerate() {
            let count = owners.len();
            let owner = *owners.entry(row[0] as usize).or_insert(count);
            let fans = std::array::from_fn(|j| {
                let fan = *result
                    .index
                    .entry(key(position(row, j)))
                    .or_insert_with(|| {
                        result.corners.push(Vec::new());
                        result.corners.len() - 1
                    });
                let corners = &mut result.corners[fan];
                if corners
                    .first()
                    .is_some_and(|&c| rows[c / 3][0] as usize != row[0] as usize)
                {
                    shared.push(fan);
                }
                corners.push(i * 3 + j);
                fan
            });
            let mut guide = GuideTriangle {
                component: owner,
                ..Default::default()
            };
            result.facets.push(Facet::update(row, &mut guide, fans));
            result.guides.push(guide);
        }
        shared.sort_unstable();
        shared.dedup();
        result.part(&shared, owners.len());
        result.extraordinary = result
            .corners
            .iter()
            .enumerate()
            .filter_map(|(i, c)| (c.len() > 8).then_some(i))
            .collect();
        for i in 0..rows.len() {
            result.guides[i].corners = result.facets[i].fans.map(|fan| fan as u32);
            result.smooth(i);
        }
        result.middles = vec![[0.; 3]; result.corners.len()];
        for fan in 0..result.corners.len() {
            result.middle(fan);
        }
        for i in 0..rows.len() {
            result.lean(i);
        }
        for fan in 0..result.corners.len() {
            result.round(fan);
        }
        for (i, row) in rows.iter().enumerate() {
            result.swell(i, row);
        }
        for fan in 0..result.corners.len() {
            result.inset(fan);
        }
        result
    }
    // Tells the parts of the surface from each other: at first each guide's
    // component is its owner, then its part, and each part has its own fans.
    //
    // Two owners are of one part where the surface runs on from one to the
    // other: where they share an edge. A corner alone does not join them, nor an
    // edge of one part that lies along another's. There four facets or more meet
    // in one place, and two of them that are of one owner, or are known from
    // elsewhere to be of one part, belong to each other. (The rest, as where a
    // part lies in the very place of another, cannot be told apart.)
    fn part(&mut self, shared: &[usize], owners: usize) {
        let mut parents: Vec<usize> = (0..owners).collect();
        // Those of an edge's owners that have no other of their own beside them.
        let odd = |ids: &mut dyn Iterator<Item = usize>| {
            let mut odd = Vec::new();
            for id in ids {
                match odd.iter().position(|&other| other == id) {
                    Some(k) => drop(odd.remove(k)),
                    None => odd.push(id),
                }
            }
            odd
        };
        let mut unsure = Vec::new();
        let mut edges = Vec::new();
        for &fan in shared {
            edges.clear();
            for &c in &self.corners[fan] {
                let fans = self.facets[c / 3].fans;
                let owner = self.guides[c / 3].component;
                let ends = [fans[(c + 1) % 3], fans[(c + 2) % 3]];
                // (Each edge once, from its lower end.)
                edges.extend(
                    ends.into_iter()
                        .filter(|&end| end > fan)
                        .map(|end| (end, owner)),
                );
            }
            edges.sort_unstable();
            for edge in edges.chunk_by(|a, b| a.0 == b.0) {
                match odd(&mut edge.iter().map(|&(_, owner)| owner))[..] {
                    [] => {}
                    [a, b] => {
                        let (a, b) = (root(&mut parents, a), root(&mut parents, b));
                        parents[a.max(b)] = a.min(b);
                    }
                    ref several => unsure.push(several.to_vec()),
                }
            }
        }
        for owners in unsure {
            let left = odd(&mut owners.into_iter().map(|owner| root(&mut parents, owner)));
            for pair in left.windows(2) {
                let (a, b) = (root(&mut parents, pair[0]), root(&mut parents, pair[1]));
                parents[a.max(b)] = a.min(b);
            }
        }
        for guide in &mut self.guides {
            guide.component = root(&mut parents, guide.component);
        }
        let mut found = Vec::new();
        for &fan in shared {
            let part = |c: usize| self.guides[c / 3].component;
            let first = part(self.corners[fan][0]);
            if self.corners[fan].iter().all(|&c| part(c) == first) {
                continue;
            }
            found.clear();
            found.push((first, fan));
            for c in std::mem::take(&mut self.corners[fan]) {
                let part = self.guides[c / 3].component;
                let known = found.iter().find(|(other, _)| *other == part);
                let own = known.map_or(self.corners.len(), |&(_, own)| own);
                if own == self.corners.len() {
                    found.push((part, own));
                    self.corners.push(Vec::new());
                    self.beside.push(fan);
                }
                self.corners[own].push(c);
                self.facets[c / 3].fans[c % 3] = own;
            }
        }
    }
    fn middle(&mut self, fan: usize) {
        let corners = &self.corners[fan];
        self.middles[fan] = norm(corners.iter().fold([0.; 3], |n, &c| self.gather(n, c)));
    }
    fn gather(&self, n: V, corner: usize) -> V {
        let facet = &self.facets[corner / 3];
        add(n, facet.normal, facet.angles[corner % 3])
    }
    fn lean(&mut self, i: usize) {
        let facet = &self.facets[i];
        self.facets[i].lean = facet
            .fans
            .map(|fan| 1. - dot(facet.normal, self.middles[fan]));
    }
    // How sharp the edge is that two of a fan's facets share, if they share one.
    // A collapsed facet has no normal, and its neighbours share its edge.
    fn sharpness(&self, a: usize, b: usize) -> Option<f32> {
        let [p, q] = [a, b].map(|c| &self.facets[c / 3]);
        let ends = |f: &Facet, c: usize| [f.fans[(c + 1) % 3], f.fans[(c + 2) % 3]];
        let ([p1, p2], [q1, q2]) = (ends(p, a), ends(q, b));
        // The corner of each across from the edge.
        let (over_a, over_b) = match () {
            () if p1 == q2 => (a + 2, b + 1),
            () if p2 == q1 => (a + 1, b + 2),
            () if p1 == q1 => (a + 2, b + 2),
            () if p2 == q2 => (a + 1, b + 1),
            () => return None,
        };
        if p.normal == [0.; 3] || q.normal == [0.; 3] {
            return None;
        }
        // Squares of angles: twice these. The facets beyond an edge turn by
        // twice as much as the facet leans from their middle.
        let turn = 1. - dot(p.normal, q.normal);
        let beyond = 4. * p.lean[over_a % 3].max(q.lean[over_b % 3]);
        let ratio = turn / beyond.max(f32::EPSILON);
        let [none, some] = FAINT_TURN;
        Some(fade(ratio, SMOOTH_RATIO, SHARP_RATIO) * fade(turn, none, some))
    }
    // The edges between facets of a fan, by where those are in it, and how sharp each is.
    fn edges<'a>(&'a self, corners: &'a [usize]) -> impl Iterator<Item = (usize, usize, f32)> + 'a {
        // Without the collapsed facets, thousands of which may lie in one place.
        let live = |&b: &usize| self.facets[corners[b] / 3].normal != [0.; 3];
        let pairs = (1..corners.len())
            .filter(live)
            .flat_map(|b| (0..b).map(move |a| (a, b)));
        pairs.filter_map(|(a, b)| Some((a, b, self.sharpness(corners[a], corners[b])?)))
    }
    // The smooth surface's normal at each corner of a fan that a sharp edge
    // meets: one to all the facets that follow each other round it across
    // smooth edges. (smooth() gathers a facet's own neighbours, by their turn
    // from it, so that at a tight curl facets of one fan disagree, and bent by
    // that they would part.)
    fn split(&self, corners: &[usize]) -> Vec<V> {
        let mut pieces: Vec<usize> = (0..corners.len()).collect();
        for (a, b, sharp) in self.edges(corners) {
            if sharp < 0.5 {
                let (a, b) = (root(&mut pieces, a), root(&mut pieces, b));
                pieces[a.max(b)] = a.min(b);
            }
        }
        let mut normals = vec![[0.; 3]; corners.len()];
        for (at, &c) in corners.iter().enumerate() {
            let piece = root(&mut pieces, at);
            normals[piece] = self.gather(normals[piece], c);
        }
        (0..corners.len())
            .map(|at| norm(normals[root(&mut pieces, at)]))
            .collect()
    }
    fn round(&mut self, fan: usize) {
        let corners = &self.corners[fan];
        let sharpest = self.edges(corners).map(|(_, _, sharp)| sharp);
        let crisp = sharpest.fold(0., f32::max);
        let split = (crisp >= 0.5).then(|| self.split(corners));
        let normal = |at: usize| split.as_ref().map_or(self.middles[fan], |n| n[at]);
        let own = |c: usize| self.facets[c / 3].normal;
        // A point, whose facets lean from any one normal, has none: each keeps its own.
        let leans = corners.iter().enumerate().map(|(at, &c)| match own(c) {
            [0., 0., 0.] => 0.,
            own => 1. - dot(own, normal(at)),
        });
        let [none, all] = SHARP_LEAN;
        let point = fade(leans.fold(0., f32::max), none, all);
        for (at, &c) in corners.iter().enumerate() {
            let guide = &mut self.guides[c / 3];
            guide.bend[c % 3] = if point < 0.5 { normal(at) } else { own(c) };
            guide.crisp[c % 3] = crisp.max(point);
        }
    }
    // How high the smooth surface rises over the facet, and on average.
    fn swell(&mut self, i: usize, row: &Row) {
        let guide = &mut self.guides[i];
        let facet = &mut self.facets[i];
        let corner: [V; 3] = std::array::from_fn(|c| position(row, c));
        guide.rise = corner.map(|over| {
            std::array::from_fn(|c| 0.5 * dot(add(corner[c], over, -1.), guide.bend[c]))
        });
        guide.flat = guide.bend.iter().all(|&n| dot(n, facet.normal) > 0.99999);
        // The mean over the facet of what bent() lifts it by, which dies away
        // towards a sharp corner.
        let soft = guide.crisp.map(|crisp| 1. - crisp);
        let all: f32 = soft.iter().sum();
        let mut sum = 0.;
        for c in 0..3 {
            let up = dot(guide.bend[c], facet.normal);
            for over in [(c + 1) % 3, (c + 2) % 3] {
                sum += guide.rise[over][c] * up * (all + soft[c] + soft[over]);
            }
        }
        facet.swell = [sum / 60., all / 3.];
    }
    // Less this at its corners, the smooth surface stands where the facets do on
    // the whole.
    fn inset(&mut self, fan: usize) {
        let corners = &self.corners[fan];
        let swells = corners.iter().map(|c| self.facets[c / 3].swell);
        let [sum, held] = swells.fold([0.; 2], |[a, b], [c, d]| [a + c, b + d]);
        let inset = if held > 0. { sum / held } else { 0. };
        for &c in corners {
            self.guides[c / 3].inset[c % 3] = inset;
        }
    }
    fn homogeneous_quads(rows: &[Row]) -> bool {
        let (quads, rest) = rows.as_chunks::<2>();
        rest.is_empty() && quads.iter().all(|[a, b]| a[0] == b[0])
    }
    fn rebuild_for_field(&mut self, rows: &[Row]) -> Self {
        let settled_plan = self.settled_plan.take();
        *self = Self::default();
        let mut fresh = Self::build(rows);
        if let Some(saved) = settled_plan {
            if saved.fans.len() == rows.len()
                && Self::homogeneous_quads(rows)
                && fresh.facets.iter().map(|f| f.fans).eq(saved.fans)
            {
                fresh.material_plan = std::sync::OnceLock::from(saved.plan);
            }
        }
        fresh
    }
    pub(super) fn fresh_material(
        rows: &[Row],
        tangents: &[f32],
    ) -> (Vec<GuideTriangle>, material::Patches) {
        let fresh = Self::build(rows);
        let material = material::Patches::build(&fresh, rows, tangents);
        (fresh.guides, material)
    }
    pub(super) fn for_field(
        &mut self,
        rows: &[Row],
        editing: bool,
        tangents: &[f32],
    ) -> (Vec<GuideTriangle>, material::Patches) {
        if editing {
            if !self.update(rows) {
                *self = self.rebuild_for_field(rows);
                self.rows.extend_from_slice(rows);
            }
        } else if !(self.rows.len() == rows.len()
            && self
                .rows
                .iter()
                .zip(rows)
                .all(|(a, b)| a.map(f32::to_bits) == b.map(f32::to_bits)))
        {
            let mut fresh = self.rebuild_for_field(rows);
            let material = material::Patches::build(&fresh, rows, tangents);
            if !material.is_empty() && Self::homogeneous_quads(rows) {
                self.settled_plan = fresh.material_plan.take().map(|plan| SettledPlan {
                    fans: fresh.facets.iter().map(|f| f.fans).collect(),
                    plan,
                });
            }
            return (fresh.guides, material);
        }
        (
            self.guides.clone(),
            material::Patches::build(self, rows, tangents),
        )
    }
    #[cfg(test)]
    pub(super) fn settled(&mut self, rows: &[Row]) -> Vec<GuideTriangle> {
        self.for_field(rows, false, &[]).0
    }
    pub(super) fn fresh(rows: &[Row]) -> Vec<GuideTriangle> {
        Self::build(rows).guides
    }
    fn smooth(&mut self, i: usize) {
        let f = &self.facets[i];
        let mut sharp = [0.; 3];
        let mut folded = false;
        let normals = std::array::from_fn(|j| {
            let mut sum = [0.; 3];
            for &corner in &self.corners[f.fans[j]] {
                let other = &self.facets[corner / 3];
                let cosine = dot(f.normal, other.normal);
                if cosine > 0.93 {
                    sum = add(sum, other.normal, other.angles[corner % 3]);
                } else {
                    sharp[j] = 1.;
                    folded |= cosine < -0.75;
                }
            }
            norm(sum)
        });
        let g = &mut self.guides[i];
        g.planar = normals.iter().all(|&v| dot(v, f.normal) > 0.99999);
        g.sharp = sharp;
        g.folded = folded;
        g.normals = normals;
    }
    fn update(&mut self, rows: &[Row]) -> bool {
        if rows.len() != self.rows.len() {
            return false;
        }
        let mut changed = Vec::new();
        for (i, (old, new)) in self.rows.iter().zip(rows).enumerate() {
            if old.map(f32::to_bits) != new.map(f32::to_bits) {
                if old[0] != new[0] {
                    return false;
                }
                changed.push(i);
            }
        }
        if changed.is_empty() {
            return true;
        }
        let mut touched = vec![false; self.corners.len()];
        let mut fans = Vec::new();
        for &i in &changed {
            for &fan in &self.facets[i].fans {
                if !std::mem::replace(&mut touched[fan], true) {
                    fans.push(fan);
                }
            }
        }
        // Check every occurrence, including stationary neighbors, before
        // reusing a weld. A split or merge rebuilds the owner components too.
        // A broad proportional transform often moves most keys. Clearing and
        // refilling the same table avoids growing it to accommodate tombstones.
        let places = self.corners.len() - self.beside.len();
        let place = |fan: usize| {
            let first = self.corners[fan][0];
            key(position(&rows[first / 3], first % 3))
        };
        for (fan, &other) in (places..).zip(&self.beside) {
            if place(fan) != place(other) {
                return false;
            }
        }
        let reindex = fans.len() > self.corners.len() / 2;
        let mut moved = Vec::new();
        for &fan in &fans {
            let corners = &self.corners[fan];
            let first = corners[0];
            let new = key(position(&rows[first / 3], first % 3));
            if corners
                .iter()
                .skip(1)
                .any(|&c| key(position(&rows[c / 3], c % 3)) != new)
            {
                return false;
            }
            if !reindex && fan < places {
                let old = key(position(&self.rows[first / 3], first % 3));
                if old != new {
                    self.index.remove(&old);
                    moved.push((fan, new));
                }
            }
        }
        if reindex {
            self.index.clear();
            for (fan, corners) in self.corners[..places].iter().enumerate() {
                let first = corners[0];
                let new = key(position(&rows[first / 3], first % 3));
                if self.index.insert(new, fan).is_some() {
                    return false;
                }
            }
        }
        for (fan, new) in moved {
            if self.index.insert(new, fan).is_some() {
                return false;
            }
        }
        for &i in &changed {
            self.rows[i] = rows[i];
            self.facets[i] = Facet::update(&rows[i], &mut self.guides[i], self.facets[i].fans);
        }
        let mut dirty = vec![false; rows.len()];
        for fan in fans {
            for &corner in &self.corners[fan] {
                dirty[corner / 3] = true;
            }
            self.middle(fan);
        }
        // How sharp an edge is follows the facets beyond it, a facet's swell all
        // three of its corners' normals, and a corner's inset the swell of every
        // facet round it: each reaches one facet further than the last.
        for i in marked(&dirty) {
            self.smooth(i);
            self.lean(i);
            for fan in self.facets[i].fans {
                touched[fan] = true;
            }
        }
        for fan in marked(&touched) {
            self.round(fan);
            for &corner in &self.corners[fan] {
                dirty[corner / 3] = true;
            }
        }
        for i in marked(&dirty) {
            self.swell(i, &rows[i]);
            for fan in self.facets[i].fans {
                touched[fan] = true;
            }
        }
        for fan in marked(&touched) {
            self.inset(fan);
        }
        true
    }
    #[cfg(test)]
    pub(super) fn evaluate(&mut self, rows: &[Row]) -> Vec<GuideTriangle> {
        self.for_field(rows, true, &[]).0
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn broad_deformations_reuse_the_fans_and_detect_an_accidental_weld() {
        let rows = [
            [0., 0., 0., 0., 1., 0., 0., 0., 1., 0.],
            [0., 1., 0., 0., 1., 1., 0., 0., 1., 0.],
            [1., 2., 0., 0., 3., 0., 0., 2., 1., 0.],
        ];
        let mut cache = GuideFans::default();
        cache.evaluate(&rows);
        let capacity = cache.index.capacity();
        // Every triangle moves, while shared corners continue to agree.
        let mut moved = rows;
        for row in &mut moved {
            for point in row[1..].as_chunks_mut::<3>().0 {
                point[2] += 0.2 * point[0] * point[1] + 0.1;
            }
        }
        assert!(cache.update(&moved));
        assert_eq!(cache.index.capacity(), capacity);
        assert!(cache.guides == GuideFans::fresh(&moved));
        let shared_corner: [f32; 3] = moved[1][1..4].try_into().unwrap();
        moved[2][1..4].copy_from_slice(&shared_corner);
        assert!(cache.evaluate(&moved) == GuideFans::fresh(&moved));
    }
    #[test]
    fn settlement_reuses_matching_guide_fans_and_releases_a_replaced_pose() {
        let mut rows = [[0., 0., 0., 0., 1., 0., 0., 0., 1., 0.]];
        let mut cache = GuideFans::default();
        let source = cache.evaluate(&rows);
        let mut settled = cache.settled(&rows);
        assert!(settled == source);
        settled[0].normals = [[1., 0., 0.]; 3];
        assert!(cache.guides == source);
        rows[0][3] = 0.125;
        assert!(cache.settled(&rows) == GuideFans::fresh(&rows));
        assert!(cache.rows.is_empty() && cache.guides.is_empty());
    }

    #[test]
    fn local_motion_can_split_and_merge_fans_across_owners() {
        let mut rows = [
            [0., 0., 0., 0., 1., 0., 0., 0., 1., 0.],
            [1., 1., 0., 0., 0., 0., 0., 0., 0., 1.],
            [2., 4., 0., 0., 5., 0., 0., 4., 1., 0.],
            [2., 5., 0., 0., 5., 1., 0., 4., 1., 0.],
        ];
        let mut cache = GuideFans::default();
        // First two owners share an edge, separate, then share one with the
        // third owner. Re-entering a former position must re-weld it. (An edge
        // and not a corner alone: parts that only touch at a corner stay two.)
        for x in [0., 0.25, 4., 4.25, 0.] {
            rows[1][1] = x + 1.;
            rows[1][4] = x;
            let guides = cache.evaluate(&rows);
            assert!(guides == GuideFans::fresh(&rows));
            assert_eq!(guides[0].component == guides[1].component, x == 0.);
            assert_eq!(guides[1].component == guides[2].component, x == 4.);
        }
    }

    /// A closed box in squares of half a unit, its two halves along x of two owners.
    fn block(lo: V, hi: V, owner: f32) -> Vec<Row> {
        let mut rows = Vec::new();
        for axis in 0..3 {
            let [u, v] = [(axis + 1) % 3, (axis + 2) % 3];
            for (side, out) in [(lo[axis], false), (hi[axis], true)] {
                let count = |k: usize| (2. * (hi[k] - lo[k])) as usize;
                for (i, j) in (0..count(u)).flat_map(|i| (0..count(v)).map(move |j| (i, j))) {
                    let at = |i: usize, j: usize| {
                        let mut p = [side; 3];
                        (p[u], p[v]) = (lo[u] + 0.5 * i as f32, lo[v] + 0.5 * j as f32);
                        p
                    };
                    let [a, b] = [at(i, j), at(i + 1, j + 1)];
                    let [c, d] = [at(i + 1, j), at(i, j + 1)];
                    let half = 0.5 * (lo[0] + hi[0]);
                    let far = [a, b, c, d].iter().all(|p| p[0] >= half) && a[0].max(b[0]) > half;
                    for [p, q, r] in [[a, c, b], [a, b, d]] {
                        let mut row = [owner + f32::from(u8::from(far)); 10];
                        let [q, r] = if out { [q, r] } else { [r, q] };
                        row[1..].copy_from_slice(&[p, q, r].concat());
                        rows.push(row);
                    }
                }
            }
        }
        rows
    }
    // Boxes that touch at a corner, along an edge or face to face, and that cross with their tops
    // level: corners of both lie in one place there, and each box is lit, bent and kept crisp as
    // it is alone. Seen failing on fans that belong to a place alone, and on parts that are joined
    // across any edge that both of them have.
    #[test]
    fn parts_that_touch_or_lie_level_keep_their_own_fans() {
        let body = ([0.; 3], [2., 1., 1.]);
        for (name, lo, hi) in [
            ("a corner", [2., 1., 1.], [3., 2., 2.]),
            ("an edge", [0., 1., 1.], [2., 2., 2.]),
            ("half an edge", [1., 1., 1.], [3., 2., 2.]),
            ("a face", [2., 0., 0.], [3., 1., 1.]),
            ("a face in the other's", [0.5, 1., 0.], [1.5, 2., 0.5]),
            ("a level top", [0.5, -1., 0.], [1.5, 0.5, 1.]),
            ("level all round", [-1., 0., 0.], [1., 1., 1.]),
        ] {
            let parts = [block(body.0, body.1, 0.), block(lo, hi, 2.)];
            let all = GuideFans::fresh(&parts.concat());
            let (first, second) = all.split_at(parts[0].len());
            for (own, there) in parts.iter().zip([first, second]) {
                let part = there[0].component;
                assert!(there.iter().all(|g| g.component == part), "{name}: in two");
                let differ = GuideFans::fresh(own)
                    .iter()
                    .zip(there)
                    .filter(|(own, there)| {
                        let same = GuideTriangle {
                            component: own.component,
                            corners: own.corners,
                            ..**there
                        };
                        **own != same
                    })
                    .count();
                assert_eq!(differ, 0, "{name}: facets that are not as alone");
            }
            assert_ne!(first[0].component, second[0].component, "{name}");
        }
    }
    // One box moved to another, along it and away again: what is kept from pose to pose is what a
    // first look at each pose gives, whether fans part there, come together or only move.
    #[test]
    fn a_drag_past_another_part_leaves_the_fans_of_a_first_look() {
        let body = block([0.; 3], [2., 1., 1.], 0.);
        let mut cache = GuideFans::default();
        for shift in [0.75, 0.25, 0., 0., -0.25, -0.5, -0.3, -0.5, 0., 1.] {
            let mut rows = body.clone();
            rows.extend(block([2., 0.5, 0.], [3., 1.5, 1.], 2.));
            for row in &mut rows[body.len()..] {
                for c in 0..3 {
                    row[1 + 3 * c] += shift;
                }
            }
            assert!(cache.evaluate(&rows) == GuideFans::fresh(&rows), "{shift}");
        }
    }

    /// A sheet of `across` by `along` squares, its corners placed by `at`.
    fn sheet(across: usize, along: usize, at: impl Fn(f32, f32) -> V) -> Vec<Row> {
        let mut rows = Vec::new();
        for i in 0..across {
            for j in 0..along {
                let [a, b, c, d] = [(i, j), (i + 1, j), (i + 1, j + 1), (i, j + 1)]
                    .map(|(i, j)| at(i as f32, j as f32));
                for [p, q, r] in [[a, b, c], [a, c, d]] {
                    let mut row = [0.; 10];
                    row[1..].copy_from_slice(&[p, q, r].concat());
                    rows.push(row);
                }
            }
        }
        rows
    }
    /// The guides of `rows` by the place of each corner: its normal and how sharp it is.
    fn corners(rows: &[Row]) -> HashMap<Key, Vec<(V, f32)>> {
        let mut found = HashMap::<_, Vec<_>>::new();
        for (row, guide) in rows.iter().zip(GuideFans::fresh(rows)) {
            for c in 0..3 {
                let at = found.entry(key(position(row, c))).or_default();
                at.push((guide.bend[c], guide.crisp[c]));
            }
        }
        found
    }

    #[test]
    fn an_edge_is_sharp_by_what_the_surface_does_beyond_it() {
        // A curl that turns by 36 degrees at every edge is smooth all over:
        // each place has one normal.
        let turn = |k: f32| (k * 36f32.to_radians()).sin_cos();
        let curl = sheet(6, 6, |i, j| [turn(i).0, j, turn(i).1]);
        for (at, facets) in corners(&curl) {
            let (normal, _) = facets[0];
            assert!(
                facets.iter().all(|&(n, sharp)| n == normal && sharp == 0.),
                "{at:?}"
            );
        }
        // The side of a twelve-sided pot turns by only 30, but all at once: four
        // flat squares, an edge, four more. (And by 12 at the last.)
        for degrees in [30f32, 12.] {
            let (sin, cos) = degrees.to_radians().sin_cos();
            let side = |i: f32, j| match i - 4. {
                past if past > 0. => [4. + past * cos, j, -past * sin],
                _ => [i, j, 0.],
            };
            let found = corners(&sheet(8, 6, side));
            for (at, facets) in &found {
                let edge = f32::from_bits(at[0]) == 4.;
                assert!(facets.iter().all(|&(_, sharp)| (sharp > 0.99) == edge));
                // Each side keeps its own normal up to the edge.
                let own = |n: V| n[0].abs() < 1e-6 || (n[0] - sin).abs() < 1e-6;
                assert!(facets.iter().all(|&(n, _)| own(n)), "{degrees}: {facets:?}");
            }
        }
    }

    #[test]
    fn a_moved_corner_refreshes_all_the_facets_it_reaches() {
        // A sheet with a curl on one side of it and an edge on the other.
        let place = |i: f32, j: f32| [i, j + 0.1 * i, 0.04 * i * i + 0.4 * (j - 6.).max(0.)];
        let still = sheet(12, 12, place);
        for (corner, lift) in [
            ([5., 3.], 0.3),
            ([5., 6.], 0.1),
            ([0., 0.], 0.2),
            ([9., 7.], -0.4),
        ] {
            let moved = sheet(12, 12, |i, j| {
                let up = if [i, j] == corner { lift } else { 0. };
                add(place(i, j), [0., 0., 1.], up)
            });
            let mut cache = GuideFans::default();
            cache.evaluate(&still);
            assert!(cache.update(&moved));
            let (kept, fresh) = (cache.guides.clone(), GuideFans::fresh(&moved));
            let differ = (0..kept.len()).filter(|&i| kept[i] != fresh[i]).count();
            assert_eq!(differ, 0, "facets left as they were, {corner:?} moved");
            // And back again.
            assert!(cache.evaluate(&still) == GuideFans::fresh(&still));
        }
    }

    #[test]
    fn a_smooth_surface_stands_where_its_facets_do_on_the_whole() {
        // Beside a sharp edge too, where the facets are bent less: none of what
        // is lifted is left over for the insets to take.
        let curl = sheet(16, 10, |i, j| {
            let (sin, cos) = (i * 12f32.to_radians()).sin_cos();
            [3. * sin, j, 3. * cos]
        });
        let guides = GuideFans::fresh(&curl);
        for (row, guide) in curl.iter().zip(&guides) {
            // Away from the sheet's own ends every facet is like the next.
            let x = (0..3).map(|c| position(row, c));
            if x.clone()
                .any(|p| p[2] > 2.8 || p[2] < -2.8 || p[1] < 2. || p[1] > 8.)
            {
                continue;
            }
            let lift = |w: V| -> f32 {
                let height = |c: usize| (0..3).map(|d| w[d] * guide.rise[d][c]).sum::<f32>();
                (0..3).map(|c| w[c] * (height(c) - guide.inset[c])).sum()
            };
            let mut sum = 0.;
            let steps = 24;
            let mut places = 0;
            for a in 0..steps {
                for b in 0..steps - a {
                    let [u, v] = [a, b].map(|k| (k as f32 + 1. / 3.) / steps as f32);
                    sum += lift([u, v, 1. - u - v]);
                    places += 1;
                }
            }
            let chord = 3. * (1. - 6f32.to_radians().cos());
            let mean = sum / places as f32;
            assert!(mean.abs() < 0.06 * chord, "{mean} of a chord's {chord}");
        }
    }
}
