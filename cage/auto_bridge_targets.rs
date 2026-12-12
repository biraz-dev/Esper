//! Discover a complete receiving patch from the face under a surface drop.
use super::super::{face_adjacency, island_from, Across, PatchSurface};
use super::{Address, AutoBridgePlan, BoundaryFace, BridgeError, FaceFrame, HexCage, Point};
use crate::hexahedron::{dot, sub};
use std::collections::{BTreeMap, BTreeSet};

struct DragPath<'a> {
    base: &'a [Point],
    pose: Vec<Point>,
    shift: Point,
    length: f64,
    hits: Vec<Address>,
    expected: Option<&'a [Address]>,
    latched: Option<&'a [Address]>,
    frames: Vec<FaceFrame>,
    center: Point,
}
struct Trial {
    fraction: f64,
    weld: bool,
    seeds: BTreeSet<Address>,
}
fn same_faces(a: &[Address], b: &[Address]) -> bool {
    a.len() == b.len() && a.iter().all(|f| b.contains(f))
}
fn advance(p: Point, d: Point, f: f64) -> Point {
    std::array::from_fn(|k| p[k] + f * d[k])
}

// On a diagonal drag the cap may already have left the lateral capture
// band by the time the rounded receiver becomes visible. Keep the usual
// short span when it fits. Otherwise seek the last fitting pose on the
// same approach, without moving either face sideways to force a match.
fn span_fraction(a: FaceFrame, b: FaceFrame, shift: Point, height: f64, closing: f64) -> f64 {
    let edge = a.edge.min(b.edge);
    let before = |gap: f64| (height - (gap * edge).min(0.5 * height)) / closing;
    let fits = |fraction| {
        FaceFrame {
            center: advance(a.center, shift, fraction),
            ..a
        }
        .near(&b, false)
    };
    let mut late = before(0.12);
    let mut early = before(0.24);
    if early >= late || fits(late) || !fits(early) {
        return late;
    }
    // Six refinements locate the transition within 0.002 edge lengths.
    for _ in 0..6 {
        let mid = (early + late) * 0.5;
        if fits(mid) {
            early = mid;
        } else {
            late = mid;
        }
    }
    early
}

fn add_trial(trials: &mut Vec<Trial>, fraction: f64, weld: bool, seed: Address) {
    if !(fraction > 0. && fraction <= 1.) {
        return;
    }
    if let Some(t) = trials
        .iter_mut()
        .find(|t| t.weld == weld && (t.fraction - fraction).abs() < 1e-9)
    {
        t.seeds.insert(seed);
    } else {
        trials.push(Trial {
            fraction,
            weld,
            seeds: BTreeSet::from([seed]),
        });
    }
}

/// Topology captured when dragging one connected patch onto the surface.
/// Screen picking supplies candidate receiver faces at the pointer.
pub struct AutoBridgeSearch {
    vertices: usize,
    cells: Vec<[u32; 8]>,
    faces: Vec<BoundaryFace>,
    by_side: BTreeMap<Address, usize>,
    adjacent: Vec<[Across; 4]>,
    source: Vec<usize>,
    source_mask: Vec<bool>,
    excluded: Vec<bool>,
    controls: Vec<usize>,
    receiver: Option<(Vec<Address>, AutoBridgePlan)>,
}

/// The receiving patch and the fraction of the original move to preview.
#[derive(Debug, PartialEq)]
pub struct BridgeDrop {
    pub target: Vec<Address>,
    pub fraction: f64,
}

impl HexCage {
    pub fn auto_bridge_search(&self, source: &[Address]) -> Result<AutoBridgeSearch, BridgeError> {
        AutoBridgeSearch::new(
            self.subdivision().control_vertex_count(),
            self.cells(),
            self.faces(),
            source,
        )
    }
}

impl AutoBridgeSearch {
    pub(super) fn new(
        vertices: usize,
        cells: &[[u32; 8]],
        faces: &[BoundaryFace],
        selected: &[Address],
    ) -> Result<Self, BridgeError> {
        let by_side: BTreeMap<_, _> = faces
            .iter()
            .enumerate()
            .map(|(i, f)| ((f.quad.cell as usize, f.side), i))
            .collect();
        let mut source = Vec::with_capacity(selected.len());
        let mut source_mask = vec![false; faces.len()];
        let mut corners = vec![false; vertices];
        let mut owners = BTreeSet::new();
        for side in selected {
            let &i = by_side.get(side).ok_or(BridgeError::Selection)?;
            if source_mask[i] {
                return Err(BridgeError::Selection);
            }
            source_mask[i] = true;
            owners.insert(faces[i].quad.cell);
            for v in faces[i].quad.vertices {
                corners[v as usize] = true;
            }
            source.push(i);
        }
        let &first = source.first().ok_or(BridgeError::Selection)?;
        let adjacent = face_adjacency(faces);
        let island = island_from(first, &adjacent, &mut vec![false; faces.len()], |i| {
            source_mask[i]
        });
        if island.len() != source.len() {
            return Err(BridgeError::Islands);
        }
        let excluded = faces
            .iter()
            .map(|f| {
                owners.contains(&f.quad.cell)
                    || f.quad.vertices.iter().any(|&v| corners[v as usize])
            })
            .collect();
        Ok(Self {
            vertices,
            cells: cells.to_vec(),
            faces: faces.to_vec(),
            by_side,
            adjacent,
            source,
            source_mask,
            excluded,
            controls: corners
                .iter()
                .enumerate()
                .filter_map(|(i, &selected)| selected.then_some(i))
                .collect(),
            receiver: None,
        })
    }

    /// Return the receiving faces in moving-face order. A seed can land on
    /// any face of the receiving patch. Conflicting face pairings decline
    /// the drop; equivalent corner rotations give the same receiving patch.
    pub fn target(&self, points: &[Point], seeds: &[Address]) -> Option<Vec<Address>> {
        if points.len() != self.vertices || seeds.is_empty() {
            return None;
        }
        let seeds: BTreeSet<_> = seeds
            .iter()
            .filter_map(|side| self.by_side.get(side).copied())
            .filter(|&i| !self.excluded[i])
            .collect();
        if seeds.is_empty() {
            return None;
        }
        let origin = points[self.faces[self.source[0]].quad.vertices[0] as usize];
        let mut frames = vec![None; self.faces.len()];
        let mut frame = |i: usize| {
            *frames[i].get_or_insert_with(|| {
                FaceFrame::new(
                    self.faces[i]
                        .quad
                        .vertices
                        .map(|v| sub(points[v as usize], origin)),
                )
            })
        };
        // Compute geometry only for the selected patch, the cursor seeds,
        // and the faces reached across their edges. The wider release band
        // keeps an existing receiver available for the normal proximity test.
        let mut fits = |a: usize, b: usize| !self.excluded[b] && frame(a).near(&frame(b), true);
        let surface = PatchSurface {
            faces: &self.faces,
            adjacent: &self.adjacent,
            source: Some(&self.source_mask),
        };
        let mut match_ids = None;
        for seed in seeds {
            for &anchor in &self.source {
                if !fits(anchor, seed) {
                    continue;
                }
                for shift in 0..4 {
                    let Some(map) = surface.correspondence(anchor, seed, shift, &mut fits) else {
                        continue;
                    };
                    let receivers: Vec<_> = self
                        .source
                        .iter()
                        .map(|&i| map.faces[i].expect("complete drop correspondence").0)
                        .collect();
                    if let Some(ids) = &match_ids {
                        if *ids != receivers {
                            return None;
                        }
                    } else {
                        match_ids = Some(receivers);
                    }
                }
            }
        }
        Some(
            match_ids?
                .into_iter()
                .map(|i| {
                    let f = self.faces[i];
                    (f.quad.cell as usize, f.side)
                })
                .collect(),
        )
    }

    fn endpoints(&self, target: &[Address]) -> Vec<Address> {
        let mut ends = self
            .source
            .iter()
            .map(|&i| {
                let f = self.faces[i];
                (f.quad.cell as usize, f.side)
            })
            .collect::<Vec<_>>();
        ends.extend_from_slice(target);
        ends
    }
    fn at(
        &mut self,
        path: &mut DragPath,
        fraction: f64,
    ) -> Result<Option<BridgeDrop>, BridgeError> {
        for &id in &self.controls {
            path.pose[id] = advance(path.base[id], path.shift, fraction);
        }
        let target = match path.expected {
            Some(t) => t.to_vec(),
            None => match self.target(&path.pose, &path.hits) {
                Some(t) => t,
                None => return Ok(None),
            },
        };
        let center = std::array::from_fn(|k| {
            target
                .iter()
                .map(|side| path.frames[self.by_side[side]].center[k] / target.len() as f64)
                .sum()
        });
        // Ignore a retreat from an already nearby face. Sliding laterally
        // towards its center still counts as an approach.
        if 2. * dot(sub(center, path.center), path.shift) <= fraction * path.length.powi(2) {
            return Ok(None);
        }
        if self
            .receiver
            .as_ref()
            .is_none_or(|(old, _)| !same_faces(old, &target))
        {
            let ends = self.endpoints(&target);
            let Some(plan) = AutoBridgePlan::new(self.vertices, &self.cells, &self.faces, &ends)?
            else {
                return Ok(None);
            };
            self.receiver = Some((target.clone(), plan));
        }
        let (_, plan) = self.receiver.as_ref().expect("receiving patch prepared");
        let latched = path.latched.is_some_and(|old| same_faces(old, &target));
        Ok(plan
            .near(&path.pose, latched)
            .then_some(BridgeDrop { target, fraction }))
    }
    fn seats(&self, path: &DragPath, drop: &BridgeDrop) -> Result<bool, BridgeError> {
        let (_, plan) = self.receiver.as_ref().expect("receiving patch prepared");
        let edge = self
            .source
            .iter()
            .copied()
            .chain(drop.target.iter().map(|a| self.by_side[a]))
            .map(|i| path.frames[i].edge)
            .fold(f64::INFINITY, f64::min);
        let back = drop.fraction.min(0.15 * edge / path.length);
        let f = self.faces[self.source[0]];
        Ok(plan
            .dock_after(
                &path.pose,
                (f.quad.cell as usize, f.side),
                path.shift.map(|d| d * back),
            )?
            .is_some())
    }
    fn span(&self, path: &DragPath, drop: &BridgeDrop, freeform: bool) -> Result<(), BridgeError> {
        super::super::plan_region(
            &path.pose,
            &self.cells,
            &self.faces,
            &self.endpoints(&drop.target),
            freeform,
        )
        .map(|_| ())
    }

    /// Resolve a cursor-directed drop on the supplied straight motion. When
    /// skin rounding delays the visible hit, recover a pose the moving cage
    /// actually passed through. Both patches use the original grab frame.
    pub fn drop_target(
        &mut self,
        base: &[Point],
        seeds: &[Address],
        shift: Point,
        expected: Option<&[Address]>,
        latched: Option<&[Address]>,
    ) -> Result<Option<BridgeDrop>, BridgeError> {
        self.drop_target_for_pose(base, seeds, shift, expected, latched, false)
    }
    pub(crate) fn drop_target_for_pose(
        &mut self,
        base: &[Point],
        seeds: &[Address],
        shift: Point,
        expected: Option<&[Address]>,
        latched: Option<&[Address]>,
        freeform: bool,
    ) -> Result<Option<BridgeDrop>, BridgeError> {
        if base.len() != self.vertices {
            return Err(BridgeError::Source);
        }
        let length = dot(shift, shift).sqrt();
        if length == 0. || !length.is_finite() {
            return Ok(None);
        }
        if let Some(t) = expected {
            if t.len() != self.source.len() || t.iter().any(|s| !self.by_side.contains_key(s)) {
                return Err(BridgeError::Selection);
            }
        }
        let hits: Vec<_> = seeds
            .iter()
            .copied()
            .filter(|s| {
                self.by_side.get(s).is_some_and(|&i| !self.excluded[i])
                    && expected.is_none_or(|t| t.contains(s))
            })
            .collect::<BTreeSet<_>>()
            .into_iter()
            .collect();
        if hits.is_empty() {
            return Ok(None);
        }
        let origin = base[self.controls[0]];
        let frames: Vec<_> = self
            .faces
            .iter()
            .map(|f| FaceFrame::new(f.quad.vertices.map(|id| sub(base[id as usize], origin))))
            .collect();
        let center = std::array::from_fn(|k| {
            self.source
                .iter()
                .map(|&i| frames[i].center[k] / self.source.len() as f64)
                .sum()
        });
        let mut path = DragPath {
            base,
            pose: base.to_vec(),
            shift,
            length,
            hits,
            expected,
            latched,
            frames,
            center,
        };
        let mut thin_endpoint = false;
        if let Some(drop) = self.at(&mut path, 1.)? {
            match self.seats(&path, &drop) {
                Ok(true) => return Ok(Some(drop)),
                Err(BridgeError::Occupied) => return Ok(None),
                Err(e) => return Err(e),
                Ok(false) => (),
            }
            match self.span(&path, &drop, freeform) {
                Ok(()) => return Ok(Some(drop)),
                Err(BridgeError::Geometry | BridgeError::Source) => thin_endpoint = true,
                Err(_) => return Ok(None),
            }
        }

        // Only a recently crossed seeded face can catch the drop. A strictly
        // positive span stays on the approach side if corners cannot seat.
        let mut trials = Vec::new();
        for &hit in &path.hits {
            let b = path.frames[self.by_side[&hit]];
            let closing = -dot(shift, b.normal);
            if closing <= 0.04 * length {
                continue;
            }
            for &i in &self.source {
                let a = path.frames[i];
                if !a.opposes(&b) || dot(shift, a.normal) <= 0. {
                    continue;
                }
                let edge = a.edge.min(b.edge);
                let start = sub(a.center, b.center);
                let height = dot(start, b.normal);
                let crossing = height / closing;
                if crossing <= 0. || (1. - crossing) * length > 0.7 * edge {
                    continue;
                }
                if crossing > 1. {
                    // A thin sliver can fail before the plane crossing. An
                    // oblique drag can also leave the lateral capture band
                    // between the last good span and that crossing. Keep the
                    // same approach-side span through this short interval.
                    let remaining = height - closing;
                    let end = FaceFrame {
                        center: advance(a.center, shift, 1.),
                        ..a
                    };
                    if !(thin_endpoint && remaining <= 0.02 * edge
                        || remaining <= 0.12 * edge && end.near(&b, true))
                    {
                        continue;
                    }
                }
                let contact = advance(start, shift, crossing);
                if dot(contact, contact) > (0.4 * edge).powi(2) {
                    continue;
                }
                add_trial(&mut trials, crossing, true, hit);
                add_trial(
                    &mut trials,
                    span_fraction(a, b, shift, height, closing),
                    false,
                    hit,
                );
                if trials.len() > 16 {
                    return Ok(None);
                }
            }
        }
        let mut best: Option<(BridgeDrop, bool)> = None;
        for trial in trials {
            let Some(drop) = self.at(&mut path, trial.fraction)? else {
                continue;
            };
            if !drop.target.iter().any(|s| trial.seeds.contains(s)) {
                continue;
            }
            if trial.weld {
                match self.seats(&path, &drop) {
                    Ok(false) => continue,
                    Err(BridgeError::Occupied) => return Ok(None),
                    Err(e) => return Err(e),
                    Ok(true) => (),
                }
            } else {
                match self.span(&path, &drop, freeform) {
                    Ok(()) => (),
                    Err(BridgeError::Occupied) => return Ok(None),
                    Err(_) => continue,
                }
            }
            if best
                .as_ref()
                .is_some_and(|(b, _)| !same_faces(&b.target, &drop.target))
            {
                return Ok(None);
            }
            if best.as_ref().is_none_or(|(b, w)| {
                trial.weld && !*w || trial.weld == *w && drop.fraction > b.fraction
            }) {
                best = Some((drop, trial.weld));
            }
        }
        Ok(best.map(|(drop, _)| drop))
    }
}
