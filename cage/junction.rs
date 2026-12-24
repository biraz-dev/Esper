//! A material binding follows one connected intersection curve. Each width
//! applies to every cell pair along that curve, including after it moves.
use crate::{add, contact::Seams, dot, V};
use std::collections::{BTreeMap, HashMap};

type Pair = (usize, usize);

#[derive(Clone, Copy, Debug)]
pub(crate) struct Binding {
    pub owners: [usize; 2],
    pub points: [V; 2],
    pub reach: f32,
    pub width: f32,
    pub frozen: bool,
}

#[derive(Clone, Copy)]
struct Segment {
    pair: Pair,
    ends: [V; 2],
    group: usize,
}

fn distance2(p: V, ends: [V; 2]) -> f32 {
    let offset = add(p, ends[0], -1.);
    let edge = add(ends[1], ends[0], -1.);
    let t = (dot(offset, edge) / dot(edge, edge).max(f32::MIN_POSITIVE)).clamp(0., 1.);
    let d = add(offset, edge, -t);
    dot(d, d)
}

fn root(parents: &mut [usize], mut i: usize) -> usize {
    while parents[i] != i {
        parents[i] = parents[parents[i]];
        i = parents[i];
    }
    i
}

pub(crate) struct Curves {
    segments: Vec<Segment>,
    rules: Vec<Option<usize>>,
}
impl Curves {
    pub fn new(seams: &Seams, bindings: &[Binding]) -> Self {
        let mut segments: Vec<_> = seams
            .iter()
            .flat_map(|(&pair, rows)| {
                rows.iter().map(move |s| Segment {
                    pair,
                    ends: s.ends,
                    group: 0,
                })
            })
            .collect();
        let mut lo = [f32::INFINITY; 3];
        let mut hi = [f32::NEG_INFINITY; 3];
        for p in segments.iter().flat_map(|s| s.ends) {
            for k in 0..3 {
                lo[k] = lo[k].min(p[k]);
                hi[k] = hi[k].max(p[k]);
            }
        }
        // Intersections of adjacent float32 triangles can round to opposite
        // sides of a bin. Resolve actual Euclidean distance in neighboring bins.
        let tolerance = (0..3).map(|k| hi[k] - lo[k]).fold(0., f32::max) * 3e-6;
        let tolerance = tolerance.max(1e-30);
        let mut endpoints: HashMap<[i32; 3], Vec<(V, usize)>> = HashMap::new();
        let mut parents: Vec<_> = (0..segments.len()).collect();
        for (i, s) in segments.iter().enumerate() {
            for p in s.ends {
                let key: [i32; 3] =
                    std::array::from_fn(|k| ((p[k] - lo[k]) / tolerance).floor() as i32);
                for z in -1..=1 {
                    for y in -1..=1 {
                        for x in -1..=1 {
                            if let Some(candidates) =
                                endpoints.get(&[key[0] + x, key[1] + y, key[2] + z])
                            {
                                for &(q, j) in candidates {
                                    let d = add(p, q, -1.);
                                    if dot(d, d) <= tolerance * tolerance {
                                        let a = root(&mut parents, i);
                                        let b = root(&mut parents, j);
                                        parents[a.max(b)] = a.min(b);
                                    }
                                }
                            }
                        }
                    }
                }
                endpoints.entry(key).or_default().push((p, i));
            }
        }
        let mut groups = BTreeMap::new();
        for (i, s) in segments.iter_mut().enumerate() {
            let next = groups.len();
            s.group = *groups.entry(root(&mut parents, i)).or_insert(next);
        }
        let mut nearest = vec![(f32::INFINITY, None); groups.len()];
        for (id, b) in bindings.iter().enumerate() {
            let pair = (b.owners[0].min(b.owners[1]), b.owners[0].max(b.owners[1]));
            let best = segments
                .iter()
                .filter_map(|s| {
                    let d = distance2(b.points[0], s.ends).max(distance2(b.points[1], s.ends));
                    // A frozen chart may still carry pre-split owner numbers.
                    // Only a close material match can rebind across such a change.
                    let same = s.pair == pair || (s.pair.1, s.pair.0) == pair;
                    if !same && !b.frozen {
                        return None;
                    }
                    let reach = if same { b.reach } else { 0.12 * b.reach };
                    (d <= reach * reach)
                        .then_some((if same { d } else { d + b.reach * b.reach }, s.group))
                })
                .min_by(|a, b| a.0.total_cmp(&b.0));
            if let Some((score, group)) = best {
                if score < nearest[group].0 {
                    nearest[group] = (score, Some(id));
                }
            }
        }
        Self {
            segments,
            rules: nearest.into_iter().map(|n| n.1).collect(),
        }
    }
    pub fn rows(&self) -> Vec<f32> {
        self.segments
            .iter()
            .flat_map(|s| {
                [
                    s.group as f32,
                    self.rules[s.group].map_or(-1., |r| r as f32),
                    s.pair.0 as f32,
                    s.pair.1 as f32,
                    s.ends[0][0],
                    s.ends[0][1],
                    s.ends[0][2],
                    s.ends[1][0],
                    s.ends[1][1],
                    s.ends[1][2],
                ]
            })
            .collect()
    }
    /// The width of each crossing, in the order the seams list them.
    pub fn each(&self, bindings: &[Binding], default: f32) -> Vec<f32> {
        let of = |s: &Segment| self.rules[s.group].map_or(default, |r| bindings[r].width);
        self.segments.iter().map(of).collect()
    }
    pub fn widths(&self, bindings: &[Binding], default: f32) -> BTreeMap<Pair, PairWidth> {
        let mut result: BTreeMap<Pair, Vec<([V; 2], f32)>> = BTreeMap::new();
        for s in &self.segments {
            let w = self.rules[s.group].map_or(default, |r| bindings[r].width);
            result.entry(s.pair).or_default().push((s.ends, w));
        }
        result
            .into_iter()
            .map(|(pair, arcs)| {
                let max = arcs.iter().fold(0f32, |a, r| a.max(r.1));
                let mixed = arcs.iter().any(|r| r.1 != max);
                (
                    pair,
                    PairWidth {
                        max,
                        arcs: if mixed { arcs } else { Vec::new() },
                    },
                )
            })
            .collect()
    }
}
pub(crate) struct PairWidth {
    pub max: f32,
    arcs: Vec<([V; 2], f32)>,
}
impl PairWidth {
    pub fn at(&self, p: V) -> f32 {
        self.arcs
            .iter()
            .map(|&(e, w)| (distance2(p, e), w))
            .min_by(|a, b| a.0.total_cmp(&b.0))
            .map_or(self.max, |p| p.1)
    }
}

thread_local! {
    static INPUT:std::cell::RefCell<Vec<f32>>=const{std::cell::RefCell::new(Vec::new())};
    static OUTPUT:std::cell::RefCell<Vec<f32>>=const{std::cell::RefCell::new(Vec::new())};
}
#[no_mangle]
pub extern "C" fn junction_input(count: usize) -> *mut f32 {
    INPUT.with_borrow_mut(|buf| {
        buf.clear();
        if count > 512 {
            return std::ptr::null_mut();
        }
        buf.resize(count * 10, 0.);
        buf.as_mut_ptr()
    })
}
pub fn take_bindings() -> Vec<Binding> {
    INPUT.with_borrow_mut(|v| {
        let bindings = v
            .as_chunks::<10>()
            .0
            .iter()
            .filter(|r| {
                r.iter().all(|x| x.is_finite())
                    && r[0] >= 0.
                    && r[1] >= 0.
                    && r[8] != 0.
                    && r[9] >= 0.
            })
            .map(|r| Binding {
                owners: [r[0] as usize, r[1] as usize],
                points: [[r[2], r[3], r[4]], [r[5], r[6], r[7]]],
                reach: r[8].abs(),
                width: r[9],
                frozen: r[8] < 0.,
            })
            .collect();
        v.clear();
        bindings
    })
}
#[no_mangle]
pub extern "C" fn inspect_junctions(count: usize, pairs: usize) -> usize {
    crate::INPUT.with_borrow(|data| {
        if count > data.len() / 10 || pairs > (data.len() - 10 * count) / 2 {
            return 0;
        }
        let (tri, rest) = data.split_at(count * 10);
        let pairs = &rest[..pairs * 2];
        crate::CONTACTS.with_borrow(|c| {
            let fresh;
            let seams = if c.samples == tri && c.pairs == pairs {
                &c.seams
            } else {
                fresh = crate::contact::find(tri, Some(pairs));
                &fresh
            };
            OUTPUT.with_borrow_mut(|out| {
                *out = Curves::new(seams, &take_bindings()).rows();
                out.len() / 10
            })
        })
    })
}
#[no_mangle]
pub extern "C" fn junction_segments_ptr() -> *const f32 {
    OUTPUT.with_borrow(|out| out.as_ptr())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn seam(x: f32, y: f32) -> crate::contact::Seam {
        crate::contact::Seam {
            ends: [[x, y, 0.], [x + 1., y, 0.]],
            inward: [0., 0., 1.],
            facing: 0.,
            triangles: [0; 2],
        }
    }
    fn binding(pair: [usize; 2], p: V) -> Binding {
        Binding {
            owners: pair,
            points: [p; 2],
            reach: 2.,
            width: 0.6,
            frozen: false,
        }
    }
    #[test]
    fn one_connected_seam_crosses_material_patches_but_a_second_seam_of_the_same_owners_keeps_its_width(
    ) {
        let seams = Seams::from([
            ((0, 1), vec![seam(0., 0.), seam(0., 4.)]),
            ((1, 3), vec![seam(1., 0.)]),
        ]);
        let bind = [binding([1, 0], [0.4, 0., 0.])];
        let curves = Curves::new(&seams, &bind);
        let widths = curves.widths(&bind, 0.2);
        assert_eq!(curves.rules.len(), 2);
        assert_eq!(widths[&(0, 1)].at([0.6, 0.2, 0.]), 0.6);
        assert_eq!(widths[&(1, 3)].at([1.5, 0.2, 0.]), 0.6);
        assert_eq!(widths[&(0, 1)].at([0.6, 3.8, 0.]), 0.2);
    }
    #[test]
    fn a_departed_strand_cannot_donate_its_width_to_an_unrelated_contact() {
        let seams = Seams::from([((2, 3), vec![seam(0., 0.)])]);
        let mut bind = [binding([1, 0], [0.4, 0., 0.])];
        assert_eq!(Curves::new(&seams, &bind).rules, [None]);
        bind[0].frozen = true;
        assert_eq!(Curves::new(&seams, &bind).rules, [Some(0)]);
        bind[0].points[1][1] = 0.5;
        assert_eq!(Curves::new(&seams, &bind).rules, [None]);
    }
}
