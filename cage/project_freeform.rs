//! Match the editor's crossed-control smoothing and whole-shell orientation.
//! Both operate on evaluated samples. Saved cage indices and coordinates stay
//! exactly as authored, including at zero thickness.
use super::{cross, dot, mix, sub, CageQuad, Chart, EvaluatedBoundary, D};

pub(super) struct Shell {
    faces: Vec<usize>,
    corners: Vec<[u32; 4]>,
}

impl Shell {
    pub(super) fn collect(faces: &[CageQuad], count: usize) -> Vec<Self> {
        let mut incident = vec![Vec::new(); count];
        for (f, q) in faces.iter().enumerate() {
            for (k, &id) in q.vertices.iter().enumerate() {
                incident[id as usize].push((f, k));
            }
        }
        let mut seen = vec![false; faces.len()];
        let mut shells = Vec::new();
        for start in 0..faces.len() {
            if seen[start] {
                continue;
            }
            let mut connected = vec![start];
            seen[start] = true;
            let mut corners = Vec::new();
            let mut i = 0;
            while i < connected.len() {
                let face = faces[connected[i]];
                i += 1;
                for (k, &a) in face.vertices.iter().enumerate() {
                    let fan = &incident[a as usize];
                    for &(other, _) in fan {
                        if !seen[other] {
                            connected.push(other);
                            seen[other] = true;
                        }
                    }
                    // Skip corners whose third hex edge is entirely internal.
                    let third = fan.iter().find_map(|&(other, j)| {
                        let side = faces[other];
                        (side.cell == face.cell).then_some(())?;
                        [side.vertices[(j + 1) % 4], side.vertices[(j + 3) % 4]]
                            .into_iter()
                            .find(|id| !face.vertices.contains(id))
                    });
                    if let Some(x) = third {
                        corners.push([
                            a,
                            face.vertices[(k + 1) % 4],
                            face.vertices[(k + 3) % 4],
                            x,
                        ]);
                    }
                }
            }
            connected.sort_unstable();
            shells.push(Self {
                faces: connected,
                corners,
            });
        }
        shells
    }
    fn inverted<'a>(&'a self, positions: &'a [D]) -> impl Iterator<Item = bool> + 'a {
        self.corners.iter().map(|ids| {
            let [a, b, d, x] = ids.map(|id| positions[id as usize]);
            dot(cross(sub(b, a), sub(d, a)), sub(x, a)) > 0.
        })
    }
    fn mixed(&self, positions: &[D]) -> bool {
        let mut signs = self.inverted(positions);
        signs
            .next()
            .is_some_and(|first| signs.any(|sign| sign != first))
    }
}

impl Chart {
    /// Rest samples on a crossed corner are already the authored skin.
    /// Refitting them on load would silently smooth that area a second time.
    pub(super) fn repair_faces(&self, positions: &[D]) -> Vec<usize> {
        if !self.freeform {
            return self.all_faces();
        }
        let mut crossed = vec![false; positions.len()];
        for ids in self.shells.iter().flat_map(|shell| &shell.corners) {
            let [a, b, d, x] = ids.map(|id| positions[id as usize]);
            if dot(cross(sub(b, a), sub(d, a)), sub(x, a)) >= 0. {
                crossed[ids[0] as usize] = true;
            }
        }
        self.faces
            .iter()
            .enumerate()
            .filter_map(|(f, q)| {
                q.vertices
                    .iter()
                    .all(|&id| !crossed[id as usize])
                    .then_some(f)
            })
            .collect()
    }
    pub(super) fn soften_crossing(
        &self,
        positions: &[D],
        points: &mut [D],
        folded: &[usize],
    ) -> bool {
        if self.shells.is_empty()
            || self.shells.iter().any(|shell| {
                shell.faces.iter().any(|f| folded.contains(f)) && !shell.mixed(positions)
            })
        {
            return false;
        }
        let coarse = self.coarsen(points, folded, 2);
        for (p, target) in points.iter_mut().zip(coarse) {
            if let Some(v) = target {
                *p = mix(*p, v, 0.25);
            }
        }
        true
    }
    pub(super) fn orient_shells(
        &self,
        positions: &[D],
        points: &[D],
        boundary: &mut EvaluatedBoundary,
    ) {
        let size = self.plan.chart_resolution().pow(2);
        let quads = self.plan.quads();
        for shell in &self.shells {
            if shell.corners.is_empty() || !shell.inverted(positions).all(|sign| sign) {
                continue;
            }
            // Fitted detail can hold the visible surface in place even when
            // the controls are fully inverted. Require negative volume too.
            let origin = points[quads[shell.faces[0] * size].vertices[0] as usize];
            let mut volume = 0.;
            for &f in &shell.faces {
                for q in &quads[f * size..(f + 1) * size] {
                    let [a, b, c, d] = q.vertices.map(|i| points[i as usize]);
                    volume += dot(sub(a, origin), cross(sub(c, a), sub(d, b)));
                }
            }
            if volume >= 0. {
                continue;
            }
            for &f in &shell.faces {
                for t in 2 * f * size..2 * (f + 1) * size {
                    boundary.triangles[t].points.swap(0, 1);
                    if let Some(words) = boundary.tangents.get_mut(t) {
                        // Negate the signed second cosine in the reflected frame.
                        words.swap(0, 1);
                        for word in words {
                            *word = (*word & 4095) | (((*word >> 12).wrapping_neg() & 4095) << 12);
                        }
                    }
                }
            }
        }
    }
}
