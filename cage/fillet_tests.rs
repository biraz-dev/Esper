//! The join, on forms built here from rounded bars that pass through each other. Each test names
//! the wrong versions it was seen to fail on.
use super::super::crumbs::{tests::pieces, tidy};
use super::super::ScanBins;
use super::*;
use crate::junction::Binding;
use crate::{CageSurface, EdgeCrease, HexCage, SurfaceTriangle};

type D = [f64; 3];

#[derive(Default)]
struct Form {
    points: Vec<D>,
    cells: Vec<[u32; 8]>,
    creases: Vec<EdgeCrease>,
}
impl Form {
    /// Adds a bar of `count` cells about `middle` along `axis`: `half` its half length, and
    /// `wide` its half width from one end (-1) to the other (1).
    fn bar(
        mut self,
        middle: D,
        axis: usize,
        half: f64,
        count: u32,
        wide: impl Fn(f64) -> f64,
    ) -> Self {
        let mut counts = [1; 3];
        counts[axis] = count;
        let first = self.points.len() as u32;
        let id = |v: [u32; 3]| first + v[0] + (counts[0] + 1) * (v[1] + (counts[1] + 1) * v[2]);
        let steps = |to: [u32; 3]| {
            (0..to[2])
                .flat_map(move |z| (0..to[1]).flat_map(move |y| (0..to[0]).map(move |x| [x, y, z])))
        };
        for v in steps(counts.map(|c| c + 1)) {
            let t = 2. * f64::from(v[axis]) / f64::from(count) - 1.;
            self.points.push(std::array::from_fn(|a| {
                let side = 2. * f64::from(v[a]) - 1.;
                middle[a] + if a == axis { half * t } else { wide(t) * side }
            }));
        }
        for v in steps(counts) {
            self.cells.push(std::array::from_fn(|i| {
                let i = i as u32;
                id([v[0] + (i & 1), v[1] + (i >> 1 & 1), v[2] + (i >> 2)])
            }));
        }
        self
    }
    /// Adds a block of flat faces and sharp edges about `middle`, `half` its half lengths, turned
    /// by `lean` degrees about x.
    fn block(mut self, middle: D, half: D, lean: f64) -> Self {
        let first = self.points.len() as u32;
        let (sin, cos) = lean.to_radians().sin_cos();
        for i in 0..8 {
            let [x, y, z] =
                std::array::from_fn(|a| if i >> a & 1 == 1 { half[a] } else { -half[a] });
            let turned = [x, cos * y - sin * z, sin * y + cos * z];
            self.points
                .push(std::array::from_fn(|a| middle[a] + turned[a]));
        }
        self.cells.push(std::array::from_fn(|i| first + i as u32));
        for i in 0..8u32 {
            for a in (0..3).filter(|a| i >> a & 1 == 0) {
                self.creases.push(EdgeCrease {
                    vertices: [first + i, first + (i | 1 << a)],
                    weight: 1.,
                });
            }
        }
        self
    }
    /// Adds one part of flat faces and sharp edges, made of boxes that meet in whole faces: each
    /// by its lowest and its highest corner.
    fn boxes(mut self, boxes: &[[D; 2]]) -> Self {
        let first = self.points.len();
        let (from, edges) = (self.cells.len(), self.creases.len());
        for ends in boxes {
            let cell = std::array::from_fn(|i| {
                let p: D = std::array::from_fn(|a| ends[i >> a & 1][a]);
                let known = self.points[first..].iter().position(|q| *q == p);
                let known = known.unwrap_or_else(|| {
                    self.points.push(p);
                    self.points.len() - 1 - first
                });
                (first + known) as u32
            });
            self.cells.push(cell);
        }
        for cell in &self.cells[from..] {
            for i in 0..8 {
                for a in (0..3).filter(|a| i >> a & 1 == 0) {
                    let vertices = [cell[i], cell[i | 1 << a]];
                    let known = |c: &EdgeCrease| {
                        c.vertices == vertices || c.vertices == [vertices[1], vertices[0]]
                    };
                    if !self.creases[edges..].iter().any(known) {
                        self.creases.push(EdgeCrease {
                            vertices,
                            weight: 1.,
                        });
                    }
                }
            }
        }
        self
    }
    /// The whole form turned about the origin, by so many degrees about x, then y, then z.
    fn turned(mut self, by: D) -> Self {
        for p in &mut self.points {
            for (a, by) in by.into_iter().enumerate() {
                let (sin, cos) = by.to_radians().sin_cos();
                let (i, j) = ((a + 1) % 3, (a + 2) % 3);
                (p[i], p[j]) = (cos * p[i] - sin * p[j], sin * p[i] + cos * p[j]);
            }
        }
        self
    }
    fn triangles(&self) -> Vec<SurfaceTriangle> {
        let cage = HexCage::new(self.points.len(), &self.cells).unwrap();
        let framed = cage
            .subdivision()
            .framed_triangles(&self.points, &self.creases);
        framed.unwrap().1
    }
    fn surface(&self, blend: f32) -> CageSurface {
        CageSurface::from_boundary_auto(&self.triangles(), blend).unwrap()
    }
    /// The same with one crossing given a width of its own: one that `which` picks by its middle.
    fn with_own(&self, blend: f32, width: f32, which: impl Fn(V) -> bool) -> CageSurface {
        let seams = crossings(self);
        let middle = |ends: [V; 2]| std::array::from_fn(|a| 0.5 * (ends[0][a] + ends[1][a]));
        let (owners, at) = seams
            .iter()
            .flat_map(|(&(a, b), rows)| rows.iter().map(move |s| ([a, b], middle(s.ends))))
            .find(|&(_, at)| which(at))
            .unwrap();
        let own = Binding {
            owners,
            points: [at; 2],
            reach: 0.5,
            width,
            frozen: false,
        };
        CageSurface::build(&self.triangles(), None, blend, &[], &[own]).unwrap()
    }
}
/// The clay of a form where `which` says, by the share of each cell of the grid that it fills.
fn clay(surface: &CageSurface, which: impl Fn(V) -> bool) -> f32 {
    let grid = surface.grid();
    let [nx, ny, _] = grid.dimensions;
    let h = grid.spacing;
    let node = |i: usize| -> V {
        let at = [i % nx, i / nx % ny, i / (nx * ny)];
        std::array::from_fn(|a| grid.origin[a] + h * at[a] as f32)
    };
    let share = |d: f32| (0.5 - d / h).clamp(0., 1.);
    let held = |(i, &d): (usize, &f32)| if which(node(i)) { share(d) } else { 0. };
    grid.distances.iter().enumerate().map(held).sum::<f32>() * h.powi(3)
}
/// The distance at a place, between the grid's nodes as the display and the mesher read it.
fn at(surface: &CageSurface, p: V) -> f32 {
    let grid = surface.grid();
    let [nx, ny, _] = grid.dimensions;
    let q: V = std::array::from_fn(|a| (p[a] - grid.origin[a]) / grid.spacing);
    let low = q.map(|v| v.floor() as usize);
    let part: V = std::array::from_fn(|a| q[a] - low[a] as f32);
    (0..8)
        .map(|i| {
            let up = [i & 1, i >> 1 & 1, i >> 2];
            let weight: f32 = (0..3)
                .map(|a| if up[a] == 1 { part[a] } else { 1. - part[a] })
                .product();
            let node = low[0] + up[0] + nx * (low[1] + up[1] + ny * (low[2] + up[2]));
            weight * grid.distances[node]
        })
        .sum()
}
/// How far from `from`, in the clay, the clay ends on the way `way`.
fn reach(surface: &CageSurface, from: V, way: V) -> f32 {
    let along = |t: f32| at(surface, add(from, way, t));
    let mut lo = 0.2;
    let step = 0.25 * surface.grid().spacing;
    while along(lo + step) < 0. {
        lo += step;
    }
    let mut hi = lo + step;
    for _ in 0..20 {
        let middle = 0.5 * (lo + hi);
        if along(middle) < 0. {
            lo = middle;
        } else {
            hi = middle;
        }
    }
    lo
}
/// How far nine heights, `gap` apart, stray from the smooth curve (the cubic) that fits them
/// best, square to it.
fn stray(run: &[f32], gap: f32) -> f32 {
    // By the cubic's four parts that do not touch each other.
    let part = |f: fn(f32) -> f32| {
        let shape: Vec<f32> = (0..9).map(|i| f(i as f32 - 4.)).collect();
        let size: f32 = shape.iter().map(|v| v * v).sum();
        let share = shape.iter().zip(run).map(|(s, r)| s * r).sum::<f32>() / size;
        shape.into_iter().map(|v| v * share).collect::<Vec<_>>()
    };
    let parts = [
        part(|_| 1.),
        part(|t| t),
        part(|t| t * t - 20. / 3.),
        part(|t| t * t * t - 11.8 * t),
    ];
    let far = |i: usize| (run[i] - parts.iter().map(|p| p[i]).sum::<f32>()).powi(2);
    let slope = (run[5] - run[3]) / (2. * gap);
    ((0..9).map(far).sum::<f32>() / 9. / (1. + slope * slope)).sqrt()
}
/// How far the hollow between two bars, along x and along y through the middle, strays from a
/// smooth curve through it, in steps of the grid: over runs of nine places half a step apart,
/// across the hollow at one height after another.
fn rough(surface: &CageSurface, heights: impl Iterator<Item = f32>) -> f32 {
    let h = surface.grid().spacing;
    let mut worst = 0f32;
    for height in heights {
        for quarter in 0..4 {
            let turn = 0.5 * h / 0.42;
            let radii: Vec<f32> = (0..)
                .map(|i| 0.42 + turn * i as f32)
                .take_while(|&angle| angle < 1.16)
                .map(|angle| {
                    let (y, x) = angle.sin_cos();
                    let [x, y] = [[x, y], [-y, x], [-x, -y], [y, -x]][quarter];
                    reach(surface, [0.; 3], [x, y, height])
                })
                .collect();
            for run in radii.windows(9) {
                worst = worst.max(stray(run, turn * run[4]));
            }
        }
    }
    worst / h
}

// Two bars that cross squarely, then one of them with a waist at the crossing: 0.015 and 0.026 of
// a step off a smooth curve. The engine's first join, made pair of cells by pair of cells, reads
// 0.186 here. Seen failing on a fillet whose width goes by the hollow's angle along its curve
// (0.053), on sheets that end 0.7 of a blend from the curve (0.397), and on ones with a hole where
// the level of a facet could not be read (0.396).
#[test]
fn a_fillet_is_smooth_across_cells_and_triangles_and_where_a_sheet_bends_inwards() {
    let square = Form::default()
        .bar([0.; 3], 0, 1.2, 3, |_| 0.3)
        .bar([0.; 3], 1, 1.2, 3, |_| 0.42);
    let waist = Form::default()
        .bar(
            [0.; 3],
            0,
            1.4,
            8,
            |t| if t.abs() < 0.3 { 0.27 } else { 0.35 },
        )
        .bar([0.; 3], 1, 1.2, 3, |_| 0.3);
    for (name, form, blend) in [("square", &square, 0.24), ("waist", &waist, 0.4)] {
        let surface = form.surface(blend);
        let worst = rough(&surface, (-4..=4).map(|i| 0.045 * i as f32));
        println!("{name}: {worst:.3} of a step off a smooth curve");
        assert!(
            worst < 0.04,
            "{name}: {worst:.3} of a step off a smooth curve"
        );
    }
}

// One bar let down into another in steps of 0.005, a sixth of a step of the grid: beside what the
// plain form itself does, the joined one moves by 0.54 of a step at most. Seen failing on a fillet
// that has its whole width as soon as the bars touch (2.47 steps), on one that may be six times as
// wide as the overlap is deep (.75), and on an overlap looked for straight ahead, not along the
// sheets themselves (.65).
#[test]
fn a_fillet_grows_from_nothing_as_two_parts_meet_and_only_adds_clay() {
    let mut before: Option<Vec<[f32; 2]>> = None;
    let (mut met, mut most) = (false, 0f32);
    let mut greatest = (0f32, 0.);
    for step in 0..36 {
        let gap = 0.56 - 0.005 * f64::from(step);
        let form =
            Form::default()
                .bar([0.; 3], 0, 1.2, 3, |_| 0.3)
                .bar([0., 0., gap], 1, 1.2, 3, |_| 0.3);
        let (plain, joined) = (form.surface(0.), form.surface(0.24));
        let (a, b) = (plain.grid(), joined.grid());
        assert!(
            a.distances.iter().zip(b.distances).all(|(a, b)| b <= a),
            "clay taken away at {gap:.3}"
        );
        let same = a
            .distances
            .iter()
            .zip(b.distances)
            .all(|(a, b)| a.to_bits() == b.to_bits());
        let touching = !crossings(&form).is_empty();
        assert!(
            touching || same,
            "something was joined across the gap at {gap:.3}"
        );
        met |= touching;
        // The joined form at places about the hollow, and what the fillet adds there in the air.
        let read: Vec<[f32; 2]> = (0..3_200)
            .map(|i| {
                let p = [i % 20, i / 20 % 20, i / 400].map(|v| v as f32);
                let p = [0.03 * p[0] - 0.285, 0.03 * p[1] - 0.285, 0.035 * p[2] + 0.1];
                [at(&plain, p), at(&joined, p)].map(|d| d / a.spacing)
            })
            .collect();
        let gained = |&[own, joined]: &[f32; 2]| if own > 0. { own - joined } else { 0. };
        most = read.iter().map(gained).fold(most, f32::max);
        if let Some(before) = &before {
            for (now, then) in read.iter().zip(before) {
                // (Deep in the clay the reading passes from one buried skin to another.)
                let jump = (now[1] - then[1]).abs() - (now[0] - then[0]).abs();
                if now[1].max(then[1]) > 0. && jump > greatest.0 {
                    greatest = (jump, gap);
                }
            }
        }
        before = Some(read);
    }
    println!(
        "met {met}, most {most:.2}, greatest jump {:.3} at {:.3}",
        greatest.0, greatest.1
    );
    assert!(
        met && most > 1.2,
        "the fillet reaches its width: {most:.2} steps"
    );
    assert!(
        greatest.0 < 0.6,
        "it jumps by {:.3} of a step at {:.3}",
        greatest.0,
        greatest.1
    );
}
fn crossings(form: &Form) -> crate::contact::Seams {
    crate::contact::find(&rows(form), None)
}
fn rows(form: &Form) -> Vec<f32> {
    let row =
        |t: &SurfaceTriangle| std::iter::once(t.cell as f32).chain(t.points.into_iter().flatten());
    form.triangles().iter().flat_map(row).collect()
}

// Along a thick bar, beside a thinner one that goes through it off its middle: a line of the clay
// there at one angle about the thick bar after another, from the bare bar in to the fillet. It is
// 0.006 of a step off a smooth curve at most. Seen failing on sheets carried on from each of their
// facets as a flat plane, with the normal of the smooth surface at its foot (0.018) and with that
// of the facet (0.029): such a fillet has ribs, one to a facet.
#[test]
fn a_wide_fillet_shows_no_facets() {
    for (thick, thin, blend) in [(0.45, 0.25, 0.48), (0.5, 0.3, 0.64)] {
        let form = Form::default().bar([0.; 3], 0, 1.4, 4, |_| thick).bar(
            [0., 0., 0.1],
            1,
            1.3,
            4,
            |_| thin,
        );
        let surface = form.surface(blend);
        let h = surface.grid().spacing;
        let mut worst = (0f32, 0);
        for angle in (0..10).map(|k| 10 * k) {
            let (up, out) = (angle as f32).to_radians().sin_cos();
            let heights: Vec<f32> = (0..70)
                .map(|i| reach(&surface, [-0.9 + 0.5 * h * i as f32, 0., 0.], [0., out, up]))
                .collect();
            // (As far as the line runs along the thick bar, not up the thin one.)
            let level = |run: &&[f32]| (run[5] - run[3]).abs() < h;
            for run in heights.windows(9).filter(level) {
                let off = stray(run, 0.5 * h) / h;
                if off > worst.0 {
                    worst = (off, angle);
                }
            }
        }
        println!(
            "width {blend}: {:.4} of a step at {} degrees",
            worst.0, worst.1
        );
        assert!(
            worst.0 < 0.012,
            "width {blend}: {:.4} at {}",
            worst.0,
            worst.1
        );
    }
}

// Blocks of flat faces and sharp edges let into each other, and one of them moved by a
// ten-thousandth of a unit, three thousandths of a step of the grid: the join moves by no more
// than the plain form does. Seen failing on the nearest facet's plane carried on past a sharp edge
// (1.27 steps), on the way round the edge taken as the distance but not as the normal (1.83), on
// an edge taken for the open end of a sheet (.90; behind it alone, .56), and on an overlap
// measured by the depth of the clay that lies in both parts (.19).
#[test]
fn a_hairs_move_moves_a_join_past_sharp_edges_by_a_hair() {
    let mut worst = (0f32, 0.);
    for lean in [0., 8., 22., 40.] {
        let form = |by: f64| {
            Form::default().block([0.; 3], [1., 1., 0.3], 0.).block(
                [by, 0.05 + by, 0.3],
                [0.4, 0.5, 0.2],
                lean,
            )
        };
        let moved = |blend: f32| {
            let [a, b] = [0., 1e-4].map(|by| form(by).surface(blend));
            let (a, b) = (a.grid(), b.grid());
            assert_eq!((a.origin, a.dimensions), (b.origin, b.dimensions));
            let near = |(d, e): (&f32, &f32)| {
                if d.abs().min(e.abs()) < 0.5 * a.spacing {
                    (d - e).abs() / a.spacing
                } else {
                    0.
                }
            };
            a.distances
                .iter()
                .zip(b.distances)
                .map(near)
                .fold(0., f32::max)
        };
        let [plain, joined] = [0., 0.24].map(moved);
        println!("leaning {lean}: the plain form moves by {plain:.3}, the joined by {joined:.3}");
        if joined - plain > worst.0 {
            worst = (joined - plain, lean);
        }
    }
    assert!(worst.0 < 0.1, "{:.3} of a step at {}", worst.0, worst.1);
}

/// The most that the surface moves from one form to another on the same grid (but for a hair), in
/// steps: read at the nodes next to it.
fn moved(one: &CageSurface, other: &CageSurface) -> f32 {
    let (a, b) = (one.grid(), other.grid());
    let aside = sq(sub(a.origin, b.origin)).sqrt();
    assert!(a.dimensions == b.dimensions && aside < 0.02 * a.spacing);
    let [nx, ny, _] = a.dimensions;
    let beside = |d: &[f32], i: usize| {
        let other = |j: Option<usize>| {
            j.and_then(|j| d.get(j))
                .is_some_and(|&e| (e < 0.) != (d[i] < 0.))
        };
        [1, nx, nx * ny]
            .iter()
            .any(|&on| other(i.checked_sub(on)) || other(Some(i + on)))
    };
    (0..a.distances.len())
        .filter(|&i| beside(a.distances, i) || beside(b.distances, i))
        .map(|i| (a.distances[i] - b.distances[i]).abs() / a.spacing)
        .fold(0., f32::max)
}

// Blocks set out on round numbers, so that faces of theirs lie level, their edges fall on each
// other, and the way to two of them is as short: found by a search of 480 pairs and among the
// examination's scenes. The second of them moved by a ten-thousandth (.0024 to .006 of a step)
// moves the form by 0.06 of a step at the most where nothing is filled, and by 0.19 under a wide
// fillet. Seen failing, for the join,
// - on a place that asks the first of two triangles as near to it, not the one it stands more
//   squarely before (the post, 1.60);
// - on a depth measured every few steps along a curve and not closing in on the greatest (the
//   bars, 1.06);
// - on a crossing lost where both have an edge on it, which parts one ring into several (the two
//   alike, 0.77);
// - on three sheets with no roof of their own (the three blocks, 2.17) or without the one that all
//   three share (1.28);
// and for the crisp edges, which each move whole lengths of an edge by a fifth of a step,
// - on the two sides of an edge asked at the edge itself, or past it, where another part's face
//   lies level with it (the bars, the two alike and the four blocks), and on one side seen being
//   enough (the four blocks);
// - on the word of the nearest edge alone, a hidden one, where another part's lies in one line with
//   it (the three blocks), or of the next stretch of the same edge, where it goes under (the bars);
// - on an edge that a fillet puts out at the first touch, or leaves whole (the post, 0.13).
#[test]
fn a_hairs_move_moves_level_parts_by_a_hair() {
    type Blocks = &'static [(D, D)];
    // (Each with a wide blend, how far it may move at none and at that, and how it is turned.)
    let forms: [(&str, f32, [f32; 2], D, Blocks); 5] = [
        (
            "a post through a board",
            0.24,
            [0.05, 0.08],
            [69., 70., 73.],
            &[
                ([-0.1, 0., 0.], [1.2, 0.2, 0.4]),
                ([0., -0.2, 0.], [0.2, 1.1, 0.2]),
            ],
        ),
        (
            "two bars",
            0.65,
            [0.05, 0.05],
            [0.; 3],
            &[
                ([-0.3, 0., 0.], [1.1, 0.2, 0.2]),
                ([0., -0.1, 0.], [0.2, 0.8, 0.2]),
            ],
        ),
        (
            "two alike",
            0.5,
            [0.08, 0.16],
            [83., 18., 38.],
            &[
                ([0.1, 0., 0.], [0.6, 0.4, 0.4]),
                ([0., -0.1, 0.], [0.4, 0.8, 0.4]),
            ],
        ),
        (
            "three blocks",
            0.65,
            [0.1, 0.1],
            [26., 3., 73.],
            &[
                ([0.; 3], [0.6, 0.4, 0.4]),
                ([-0.2, -0.3, 0.1], [0.4, 0.7, 0.5]),
                ([0., 0.2, 0.3], [0.6, 0.2, 0.7]),
            ],
        ),
        (
            "four blocks",
            0.5,
            [0.05, 0.25],
            [70., 58., 56.],
            &[
                ([-0.2, -0.1, 0.], [1.2, 0.2, 0.3]),
                ([0.3, 0.2, 0.1], [0.2, 0.9, 0.2]),
                ([0.3, 0.1, 0.3], [0.2, 0.4, 1.]),
                ([0.1, -0.3, 0.], [1.2, 0.4, 0.5]),
            ],
        ),
    ];
    let mut wrong = Vec::new();
    for (name, wide, limits, turn, blocks) in forms {
        for (blend, limit) in [0., wide].into_iter().zip(limits) {
            let [still, aside] = [0., 1e-4].map(|by| {
                let all = blocks.iter().enumerate();
                let form = all.fold(Form::default(), |form, (i, &([x, y, z], half))| {
                    let by = if i == 1 { by } else { 0. };
                    form.block([x + by, y + 0.7 * by, z - 0.4 * by], half, 0.)
                });
                form.turned(turn).surface(blend)
            });
            let most = moved(&still, &aside);
            println!("{name}, {blend}: moves by {most:.3} of a step");
            if most > limit {
                wrong.push((name, blend, most));
            }
        }
    }
    assert!(wrong.is_empty(), "{wrong:?}");
}

// A blend of next to nothing, down to the least number there is, is none, and is told so at once.
// Seen failing (it never ended) on a depth looked for at places closing in on a width that small.
#[test]
fn a_blend_of_next_to_nothing_is_none() {
    let (told, tells) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let form = Form::default().block([0.; 3], [1., 1., 0.3], 0.);
        let form = form.bar([0.1, 0., 0.], 2, 1., 3, |_| 0.3);
        let plain = form.surface(0.);
        for blend in [f32::from_bits(1), 1e-40, 1e-30, 1e-7] {
            told.send(moved(&plain, &form.surface(blend))).unwrap();
        }
    });
    for _ in 0..4 {
        let moved = tells.recv_timeout(std::time::Duration::from_secs(60));
        assert!(moved.expect("an answer within the minute") < 1e-3);
    }
}

// A bar whose long edges are creased about half way, and a round one through it at random, under a
// wide fillet: a hair's move of the one moves the form by no more than .14 of a step. From half
// crisp on each face about an edge has a normal of its own there, 16 to 30 degrees from the other's.
// Seen failing on a sheet carried on past such an edge partly by the normal of the face that happens
// to be the nearer one (.75 in the worst, .49 to .75 in five of the ten): one place then has two
// answers.
#[test]
fn a_hairs_move_moves_a_join_past_a_half_crisp_edge_by_a_hair() {
    let mut state = 0x2468_1357u32;
    let mut next = || {
        state ^= state << 13;
        state ^= state >> 17;
        state ^= state << 5;
        f64::from(state >> 8) / f64::from(1 << 24)
    };
    let mut most = Vec::new();
    for pair in 0..10 {
        let weight = [0.58, 0.61, 0.64, 0.67][pair % 4];
        let blend = [0.36, 0.5, 0.65][pair / 3 % 3];
        let by = [(); 3].map(|()| 90. * next());
        let [x, y, z] = [0.5, 0.25, 0.5].map(|far| far * (next() - 0.5));
        let (wide, thick) = (0.25 + 0.15 * next(), 0.14 + 0.16 * next());
        let long = 0.8 * (1. + next());
        let form = |hair: u8| {
            let hair = 1e-4 * f64::from(hair);
            let mut form = Form::default().bar([0.; 3], 0, 1.1, 3, |_| wide);
            for (cell, edge) in (0..3).flat_map(|cell| (0..4).map(move |edge| (cell, edge))) {
                let first = cell + 4 * edge;
                let vertices = [first, first + 1];
                form.creases.push(EdgeCrease { vertices, weight });
            }
            let middle = [x + hair, y + 0.7 * hair, z - 0.4 * hair];
            let form = form.bar(middle, 1, long, 2, |_| thick);
            form.turned(by).surface(blend)
        };
        let poses = [0, 1, 2, 3].map(form);
        let moves = poses.windows(2).map(|w| moved(&w[0], &w[1]));
        most.push(moves.fold(0., f32::max));
    }
    println!("for a hair's move, in steps: {most:.3?}");
    assert!(most.iter().all(|&m| m < 0.2), "{most:?}");
}

/// How evenly a form runs where over a step of it was filled in: the most that a value from a step
/// above the surface to two below it (the light is read as deep) lies off the middle of the two on
/// either side of it, in steps of the grid.
fn uneven(form: &Form, blend: f32) -> f32 {
    let (plain, joined) = (form.surface(0.), form.surface(blend));
    let (was, now) = (plain.grid(), joined.grid());
    assert!(now.dimensions == was.dimensions && now.origin == was.origin);
    let ([nx, ny, _], h) = (now.dimensions, now.spacing);
    let filled = |i: usize| was.distances[i] - now.distances[i] > h;
    let mut worst = 0f32;
    for (i, &d) in now.distances.iter().enumerate() {
        if !(-2. * h..=h).contains(&d) || !filled(i) {
            continue;
        }
        for on in [1, nx, nx * ny] {
            if filled(i - on) && filled(i + on) {
                let middle = 0.5 * (now.distances[i - on] + now.distances[i + on]);
                worst = worst.max((middle - d).abs() / h);
            }
        }
    }
    worst
}

/// At how many nodes near the surface, in the air of the plain form, a hollow is not known of that
/// would bring the clay nearer there: one that is known of at a node beside it, or that lies
/// between two sheets known of here with none known of between them.
fn lacking(vol: &Volume, roofs: &Roofs, curves: &[Curve], touches: &[Touch]) -> usize {
    let ([nx, ny, _], h) = (vol.dims, vol.h);
    let mut known = std::collections::BTreeMap::<usize, Vec<Touch>>::new();
    for touch in touches {
        known.entry(touch.node as usize).or_default().push(*touch);
    }
    let at = |i: usize| known.get(&i).map_or(&[][..], |there| there);
    let beside = |i: usize| [i - 1, i + 1, i - nx, i + nx, i - nx * ny, i + nx * ny];
    let lacks = |i: usize| {
        let here = at(i);
        let (sheets, pairs) = sheets_of(here, h);
        let next = |curve: u32| {
            let mut next = beside(i).into_iter().flat_map(at);
            next.any(|t| t.curve == curve)
        };
        let unknown = |c: &&Curve| here.iter().all(|t| t.curve != c.index);
        let found = curves.iter().filter(|c| c.blend > 0.).filter(unknown);
        let found = found.filter_map(|curve| {
            let touch = curve.lapping(vol, roofs, i as u32, [NONE; 2])?;
            let known = |s: &Stand| sheets.iter().position(|o| o.same(s, h));
            let [a, b] = touch.stands.each_ref().map(known);
            let lies = match (a, b) {
                (Some(a), Some(b)) => pairs.iter().all(|&p| !alike(p, [a, b])),
                _ => next(curve.index),
            };
            lies.then_some(touch)
        });
        let found: Vec<Touch> = found.collect();
        let comes_to = |here: &[Touch]| match here {
            [] => vol.dist[i],
            _ => {
                let p = vol.world(i % nx, i / nx % ny, i / (nx * ny));
                About::new(roofs, p, here).distance().min(vol.dist[i])
            }
        };
        let whole = comes_to(&[here, &found].concat());
        (-2. * h..1.2 * h).contains(&whole) && comes_to(here) - whole > 0.05 * h
    };
    let nodes = known.keys().flat_map(|&i| beside(i).into_iter().chain([i]));
    let nodes: std::collections::BTreeSet<usize> = nodes.collect();
    let air = nodes.into_iter().filter(|&i| vol.dist[i] >= 0.);
    air.filter(|&i| lacks(i)).count()
}
/// Three blocks with their faces square to the grid, whose hollows meet at the end of a low ledge.
fn blocks() -> Form {
    Form::default()
        .block([0.; 3], [0.6, 0.4, 0.4], 0.)
        .block([-0.2, -0.3, 0.1], [0.4, 0.7, 0.5], 0.)
        .block([0., 0.2, 0.3], [0.6, 0.2, 0.7], 0.)
}

/// Those three blocks, and five heaps of bars and blocks that a random search threw together, each
/// with its width of blend.
fn heaps() -> [(f32, Form); 6] {
    let form = Form::default;
    [
        (0.65, blocks()),
        (
            0.45,
            form()
                .bar([0.25, 0.05, 0.1], 1, 1.15, 1, |_| 0.25)
                .block([-0.1, -0.1, 0.4], [0.55, 0.6, 0.8], 40.)
                .bar([-0.25, -0.1, -0.15], 0, 0.85, 1, |_| 0.25)
                .block([-0.35, 0.4, 0.1], [0.3, 0.55, 0.5], 12.),
        ),
        (
            0.65,
            form()
                .block([0., 0.05, 0.35], [0.65, 0.75, 0.55], 31.)
                .block([0.1, 0.25, -0.25], [0.45, 0.45, 0.8], 14.)
                .block([0.4, -0.3, 0.05], [0.3, 0.3, 0.4], 1.)
                .bar([-0.35, 0.05, -0.3], 0, 0.75, 1, |_| 0.35),
        ),
        (
            0.65,
            form()
                .block([0.35, -0.35, 0.35], [0.7, 0.5, 0.7], 23.)
                .block([0.2, 0.25, 0.3], [0.35, 0.75, 0.65], 39.)
                .block([0., 0.3, -0.3], [0.55, 0.3, 0.4], 16.)
                .bar([0.1, -0.05, 0.2], 0, 1.15, 1, |_| 0.45),
        ),
        (
            0.45,
            form()
                .bar([0., -0.35, -0.3], 1, 0.85, 1, |_| 0.45)
                .block([-0.3, -0.3, 0.05], [0.45, 0.4, 0.6], 22.)
                .bar([-0.35, -0.3, 0.15], 1, 0.95, 1, |_| 0.4),
        ),
        (
            0.65,
            form()
                .block([-0.25, 0.35, 0.35], [0.7, 0.7, 0.35], 14.)
                .bar([0.05, -0.05, -0.15], 1, 1.1, 1, |_| 0.45)
                .block([0.05, -0.15, -0.1], [0.35, 0.6, 0.7], 13.)
                .block([-0.25, 0.15, -0.1], [0.35, 0.55, 0.5], 2.),
        ),
    ]
}

// Those heaps, and a seventh that the same search threw together. (Its parts stand in another
// order than they were drawn in: as drawn, a curve's sheets asked for one way round only leave
// nothing lacking in it.) In all but the second heap a hollow counts at 67 to 409 nodes that it did
// not come to by itself. In the second none does, since what a third sheet adds to two keeps under
// a roof (without that roof, at 64 nodes). Once the hollows are carried on, none is lacking
// anywhere. Seen failing
// - on no asking for the hollow that lies between two others' further sheets, buried in their clay
//   (at 173 nodes), and on asking only where two have come by themselves (71), only the first
//   curve that holds both sheets (137), or a curve's two sheets one way round only (121);
// - on hollows carried on for one node and no more (64), no further than the surface (145),
//   through the air alone (7), or from the clay only deeper into it (16);
// - on counting a hollow by what it does alone (404) or only by what it does with another two
//   (81), and on what three of them add without the roofs of each two (108).
#[test]
fn a_hollow_that_counts_beside_another_is_known_of() {
    let seventh = Form::default()
        .block([0.35, -0.1, -0.3], [0.4, 0.65, 0.5], 36.)
        .block([0., 0.25, 0.05], [0.45, 0.75, 0.4], 38.)
        .bar([0.35, -0.3, -0.1], 0, 0.9, 1, |_| 0.4)
        .block([-0.3, 0.15, 0.05], [0.5, 0.7, 0.65], 18.);
    let mut found = Vec::new();
    for (blend, form) in heaps().iter().chain(&[(0.65, seventh)]) {
        let rows = rows(form);
        let seams = crate::contact::find(&rows, None);
        let tris: Vec<Triangle> = rows.as_chunks::<10>().0.iter().map(Triangle::new).collect();
        let guides = GuideTriangle::from_samples(&rows);
        let mut vol = Volume::new([-1.8; 3], 0.045, [81; 3]);
        for (i, tri) in tris.iter().enumerate() {
            vol.seed(tri, i as u32 + 1);
        }
        vol.extend();
        let mut bins = ScanBins::new(&vol, &tris);
        for i in 0..vol.dist.len() {
            let p = vol.world(i % 81, i / 81 % 81, i / (81 * 81));
            if bins.winding(&vol, &tris, p) > 0 {
                vol.dist[i] = -vol.dist[i];
            }
        }
        let skins = Skins::new(&vol, &tris, &guides, &seams, |_| *blend, &mut bins);
        let skin = Skin::new(&tris, &guides, &skins, vol.h);
        let mut far = [0, 1].map(|_| vec![f32::MAX; skin.around.start.len()]);
        let curves = curves(&skin, &skins.creases, &skins.links, *blend, &mut far);
        let mut marks = vec![0; vol.dist.len().div_ceil(64)];
        let mut touches = Vec::new();
        let seen = Sheet::seen(&skin);
        let roofs = Roofs::new(&skin, &seen);
        for curve in &curves {
            flood(&vol, &roofs, curve, &mut marks, &mut touches);
        }
        touches.sort_by_key(|t| t.node);
        let by_themselves = lacking(&vol, &roofs, &curves, &touches);
        meet(&vol, &roofs, &curves, &mut touches);
        found.push([by_themselves, lacking(&vol, &roofs, &curves, &touches)]);
    }
    println!("nodes at which a hollow is lacking, before and after they are carried on: {found:?}");
    let lacked = found.iter().filter(|&&[before, _]| before > 40).count();
    let left = found.iter().filter(|&&[_, after]| after > 0).count();
    assert!(lacked >= 6 && left == 0, "{found:?}");
}

// Where a fillet ends at once, as at a crisp edge that lies almost level with another part, the
// clay beside the air would read as deep as the fillet is thick, and a Shell's wall open there. In
// five of the heaps it did, at up to 295 nodes and by up to 2.6 steps. A node of the clay lies no
// deeper than the nearest air among the 26 about it lies far. (Beside a crisp edge up to 0.41 of a
// step deeper: crease.rs draws the edge so.) Seen failing on clay left so, held only where the air
// lies along one of the grid's own lines, or held to a cell's diagonal wherever the air is; and on
// all that the fillets change held to it.
#[test]
fn no_clay_beside_the_air_reads_deeper_than_that_air_lies() {
    let mut found = Vec::new();
    for (blend, form) in heaps() {
        let surface = form.surface(blend);
        let grid = surface.grid();
        let [nx, ny, _] = grid.dimensions;
        let deep = |i: usize| -grid.distances[i] / grid.spacing;
        // How far off the nearest air about a node lies, in steps.
        let air = |i: usize| {
            let first = i - 1 - nx * (1 + ny);
            let about =
                (0..27).filter(|k| deep(first + k % 3 + nx * (k / 3 % 3 + ny * (k / 9))) <= 0.);
            let off = about.map(|k| [k % 3, k / 3 % 3, k / 9].map(|a| f32::from(a != 1)));
            off.map(|[a, b, c]| (a + b + c).sqrt()).fold(FAR, f32::min)
        };
        let clay = (0..grid.distances.len()).filter(|&i| deep(i) > 1.001);
        let (at_the_air, inside): (Vec<_>, Vec<_>) =
            clay.map(|i| (deep(i), air(i))).partition(|c| c.1 < FAR);
        let over = at_the_air.iter().map(|c| c.0 - c.1);
        let too_deep = over.clone().filter(|&o| o > 0.5).count();
        let most = over.fold(0., f32::max);
        // (And clay further in keeps its own depth.)
        let bounds = [1f32, 2., 3.].map(f32::sqrt);
        let held = inside
            .iter()
            .filter(|c| bounds.iter().any(|b| (c.0 - b).abs() < 1e-5));
        found.push((too_deep, most, held.count()));
    }
    println!("beside the air too deep, by how much; and further in as deep as that: {found:.3?}");
    assert!(found.iter().all(|f| f.0 == 0 && f.2 < 5), "{found:?}");
}

// Three round bars about one place, whose hollows meet in six places and whose fillets, at the
// width where the slider ends, go over the bars' round ends: they run evenly to 0.085 of a step at
// a blend of 0.24 and to 0.137 at that width. And the three blocks: 0.492, at the sharp edges where
// the fillets end level with a face. Seen failing
// - on hollows that each go on by themselves (0.21, 0.56 and 1.16: a ragged star wherever three of
//   them meet), or together only where two have come by themselves (0.16, 0.32, 1.64), for one node
//   further (0.35, 1.32) or through the air alone (0.21);
// - on a facet of a tight curl taken for a flat one (0.36 and 1.48: a ledge three steps high round
//   the end of a bar);
// - on three sheets that count together only where each has a share in the mix (0.63 at the ledge),
//   and on three with no roof (3.46).
#[test]
fn hollows_that_meet_run_on_as_one_and_so_does_a_fillet_over_a_round_end() {
    let bars = Form::default()
        .bar([0.2, 0.1, -0.2], 0, 1.2, 1, |_| 0.4)
        .bar([0., 0.2, 0.], 1, 0.9, 1, |_| 0.3)
        .bar([0.; 3], 0, 1., 1, |_| 0.3);
    let blocks = blocks();
    let mut wrong = Vec::new();
    for (name, form, blend, limit) in [
        ("three round bars", &bars, 0.24, 0.12),
        ("three round bars", &bars, 0.65, 0.18),
        ("three blocks", &blocks, 0.65, 0.55),
    ] {
        let most = uneven(form, blend);
        println!("{name}, {blend}: uneven by {most:.3} of a step");
        if most > limit {
            wrong.push((name, blend, most));
        }
    }
    assert!(wrong.is_empty(), "{wrong:?}");
}

// A thin bar through a thick one, off its middle: from the thin bar's flank round to the front of
// the thick one, where the two run side by side and the fillet ends though it still lies deep.
// How sharply does the line of the clay there bend inwards at most, times the fillet's width? And
// is the front itself left as it was? Seen failing on a width that is cut off over the last few
// steps before the two run side by side (1.70: it shows as an arc on the thick bar), on one that
// goes by the cosine of their angle itself (1.60), and on one that does not go by the angle there
// at all (the front is raised by half a step).
#[test]
fn a_fillet_bends_evenly_and_ends_without_a_mark() {
    for off in [0.15, 0.22] {
        let form =
            Form::default()
                .bar([0.; 3], 0, 1.4, 4, |_| 0.55)
                .bar([0., 0., off], 1, 1.3, 4, |_| 0.16);
        for blend in [0.48, 0.64] {
            let surface = form.surface(blend);
            let h = surface.grid().spacing;
            let line: Vec<[f32; 2]> = (0..=300)
                .map(|i| {
                    let (up, out) = (30. + 0.2 * i as f32).to_radians().sin_cos();
                    let far = reach(&surface, [0.; 3], [0., out, up]);
                    [far * out, far * up]
                })
                .collect();
            // Over places two and a half steps apart along the line.
            let gap = |a: [f32; 2], b: [f32; 2]| (b[0] - a[0]).hypot(b[1] - a[1]);
            let on =
                |from: usize| (from..line.len()).find(|&j| gap(line[from], line[j]) >= 2.5 * h);
            let bends = (0..line.len()).filter_map(|i| {
                let j = on(i)?;
                let [a, b, c] = [line[i], line[j], line[on(j)?]];
                let turn = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
                Some(-2. * turn / (gap(a, b) * gap(b, c) * gap(a, c)))
            });
            let sharpest = blend * bends.fold(0., f32::max);
            let raised = |s: &CageSurface| reach(s, [0.; 3], [0., 0., 1.]) / h;
            let raised = raised(&surface) - raised(&form.surface(0.));
            println!(
                "{off} off the middle, width {blend}: bends by {sharpest:.2}, raised {raised:.2}"
            );
            assert!(
                raised < 0.1,
                "{off}, width {blend}: raised by {raised:.2} steps"
            );
            assert!(
                sharpest < 1.3,
                "{off}, width {blend}: bends by {sharpest:.2}"
            );
        }
    }
}

/// A bar bent by `turn` degrees about z, its middle line round a circle of a sixth of its half
/// width: on the inner side it folds through itself. Its cells stand a little aslant.
fn elbow(turn: f64) -> Form {
    let mut form = Form::default().bar([0.; 3], 0, 1.8, 12, |_| 0.6);
    let (round, most) = (0.1, 0.5 * turn.to_radians());
    for p in &mut form.points {
        let [x, y, z] = *p;
        let x = x + 0.3 * z;
        let angle = (x / round).clamp(-most, most);
        let on = x - angle * round;
        let (sin, cos) = angle.sin_cos();
        let line = [round * sin + on * cos, round * (1. - cos) + on * sin];
        *p = [line[0] - y * sin, line[1] + y * cos, z];
    }
    form
}

// A bar bent more tightly than it is thick: the crease of its fold comes to an end on the bar's
// sides, where the hollow's two sheets run on into each other and are one skin. Going round the
// bar from the inner side of the bend, the fillet is there to near that end (0.67 of a step and
// more), and past it nothing is left of it. Seen failing on a fillet closed along the crease only,
// by half the way round the fold's end (up to 0.27 is left, a ragged trail along the line where
// the skin is shared out between the two sheets), on one that nothing closes (up to 1.1), on one
// that fades out over a sixth of that way (it ends in an edge of a whole step), and on one that
// fades out over four times as much (bare well before the end).
#[test]
fn a_fillet_ends_where_a_fold_does() {
    for (turn, there, end) in [(100., 48, 72), (80., 42, 60)] {
        let form = elbow(turn);
        let (plain, joined) = (form.surface(0.), form.surface(0.24));
        let h = plain.grid().spacing;
        // The most it adds in a strip of a few steps to either side of the bend's middle.
        let added = |degrees: i32| {
            let (sin, cos) = (degrees as f32).to_radians().sin_cos();
            let ways = (-6..=6).map(|aside| norm([h * aside as f32 / 0.8, cos, sin]));
            let far = |s: &CageSurface, way| reach(s, add([0., 0.1, 0.], way, -0.19), way) / h;
            ways.map(|way| far(&joined, way) - far(&plain, way))
                .fold(0., f32::max)
        };
        let least = (0..=there).step_by(6).map(added).fold(FAR, f32::min);
        let past = (end + 6..=150).step_by(6).map(added).fold(0., f32::max);
        let last = added(end);
        println!("bent by {turn}: {least:.2} and more, at the end {last:.2}, past it {past:.3}");
        assert!(least > 0.5, "bent by {turn}: {least:.2} of a step");
        assert!(
            last < 0.15 && past < 0.02,
            "bent by {turn}: {last:.2}, {past:.3}"
        );
    }
}

// Two parts joined ever wider: the clay goes on growing to the widest that can be asked for, round
// a thin bar right through a thick one and round a post through a thin plate; and in the corners of
// two bars that cross level to twice as wide as they are thick. Not so round a wire, which takes a
// fillet of a few times its own breadth. Seen failing on an overlap measured by the depth of the
// clay that lies in both parts (round the bar no more clay from .48 on), on one that goes by the
// shallower sheet (from .36 on), on one that goes by the deeper sheet alone (12 times as much clay
// round the wire), on a depth measured to any side of the other part, such as the far face of the
// plate, once the blend is wide enough to reach it (at .65 a third of the clay at .48), and on one
// that counts the way up to the level bars' faces like the way across the corner (1.1 times the
// clay at .48 that there is at .36).
#[test]
fn the_clay_grows_with_the_width_asked_for_to_its_end() {
    let added = |form: Form| {
        let everywhere = |blend: f32| clay(&form.surface(blend), |_| true);
        let plain = everywhere(0.);
        [0.12, 0.24, 0.36, 0.48, 0.65].map(|blend| everywhere(blend) - plain)
    };
    let through = |thin: f64| {
        Form::default()
            .bar([0.; 3], 0, 1.4, 4, |_| 0.55)
            .bar([0.; 3], 1, 1.3, 4, |_| thin)
    };
    let plate = Form::default().block([0.; 3], [1.1, 1.1, 0.09], 0.);
    let level =
        Form::default()
            .block([0.; 3], [1.1, 0.35, 0.2], 0.)
            .block([0.; 3], [0.35, 1.1, 0.2], 0.);
    let forms = [
        ("the bar", through(0.16), 4),
        (
            "the post",
            plate.bar([0.05, 0.03, 0.], 2, 0.9, 4, |_| 0.2),
            4,
        ),
        ("in the corners", level, 3),
    ];
    for (name, form, growing) in forms {
        let clay = added(form);
        println!("added round {name} {clay:.4?}");
        for (k, pair) in clay.windows(2).take(growing).enumerate() {
            assert!(pair[1] > 1.25 * pair[0], "{name}, at the {k}th: {clay:.4?}");
        }
    }
    let wire = added(through(0.05));
    println!("round the wire {wire:.4?}");
    assert!(wire[4] < 2. * wire[1], "round the wire: {wire:.4?}");
}

// A post through a bar, near its flank, and one through a thin plate: each crosses above and
// below, and the upper crossing is given a width of its own, none at all or less or more than the
// rest. The clay above follows it, and that below stays as it was (but for a sliver: the wide
// fillet above runs round the bar's sides to where the other one lies, and adds 4% to it); and
// about another post the grid is the same to the bit. Seen failing on the widest of the curves'
// widths at every node (3.7 times the clay below), on every sheet held for the widest width on the
// form (1.10 below, and the other post's air changed), on a say that only grows less with the way
// and never ends (1.09 below), on the nearest curve's alone (a seam of .063 of a step), and on a
// curve that has its say only as far as its own fillet runs (with no width above, .25 of the clay
// left there).
#[test]
fn a_width_of_its_own_stays_with_its_crossing() {
    let bar =
        Form::default()
            .bar([0.; 3], 0, 1.2, 4, |_| 0.36)
            .bar([0.02, 0.1, 0.], 2, 1.1, 3, |_| 0.23);
    let plate = Form::default().block([0.; 3], [1.15, 0.77, 0.11], 0.).bar(
        [0.02, 0.01, 0.],
        2,
        1.1,
        3,
        |_| 0.16,
    );
    for (name, form) in [("bar", &bar), ("plate", &plate)] {
        let halves =
            |surface: &CageSurface| [clay(surface, |p| p[2] > 0.), clay(surface, |p| p[2] <= 0.)];
        let plain = halves(&form.surface(0.));
        let added = |surface: &CageSurface| {
            let now = halves(surface);
            [now[0] - plain[0], now[1] - plain[1]]
        };
        let usual = added(&form.surface(0.24));
        for (width, follows) in [(0., 0f32..0.1), (0.06, 0.02..0.4), (0.5, 2.0..9.)] {
            let own = added(&form.with_own(0.24, width, |at| at[2] > 0.));
            let [above, below] = [own[0] / usual[0], own[1] / usual[1]];
            println!("{name}, {width} above: {above:.3} of the clay there, {below:.3} below");
            assert!(
                follows.contains(&above),
                "{name}, {width}: {above:.3} above"
            );
            assert!(
                (below - 1.).abs() < 0.05,
                "{name}, {width}: {below:.3} below"
            );
        }
    }
    // Halfway round the bar's side, close by the post, the one width passes over into the other
    // without a seam.
    let own = bar.with_own(0.24, 0.5, |at| at[2] > 0.);
    let turn = 0.5 * own.grid().spacing / 0.36;
    let seam = [0.27, 0.3, 0.33, 0.36, 0.4].map(|x| {
        let heights: Vec<f32> = (-60..=60)
            .map(|i| (turn * i as f32).sin_cos())
            .map(|(z, y)| reach(&own, [x, 0., 0.], [0., y, z]))
            .collect();
        let far = heights.windows(9).map(|run| stray(run, turn * run[4]));
        far.fold(0., f32::max) / own.grid().spacing
    });
    let seam = seam.into_iter().fold(0., f32::max);
    println!("halfway {seam:.3} of a step off a smooth curve");
    assert!(
        seam < 0.02,
        "a seam: {seam:.3} of a step off a smooth curve"
    );
    // Two posts through one bar: about the one the grid stays the same to the bit, out in the
    // air too, whatever the other is given.
    let posts = [-0.75, 0.75].into_iter().fold(
        Form::default().bar([0.; 3], 0, 1.6, 5, |_| 0.36),
        |form, x| form.bar([x, 0.1, 0.], 2, 1.1, 3, |_| 0.23),
    );
    let usual = posts.surface(0.24);
    let usual = usual.grid();
    for width in [0., 0.5] {
        let own = posts.with_own(0.24, width, |at| at[0] < 0. && at[2] > 0.);
        let own = own.grid();
        assert_eq!(own.dimensions, usual.dimensions);
        let x = |i: usize| usual.origin[0] + usual.spacing * (i % usual.dimensions[0]) as f32;
        let unlike = |i: &usize| own.distances[*i].to_bits() != usual.distances[*i].to_bits();
        let changed = (0..own.distances.len()).filter(unlike);
        let (here, there): (Vec<_>, Vec<_>) = changed.partition(|&i| x(i) < 0.3);
        println!(
            "{width}: {} nodes changed, {} about the other post",
            here.len(),
            there.len()
        );
        assert!(
            here.len() > 500 && there.is_empty(),
            "{width}: {}",
            there.len()
        );
    }
}

// Two bars that cross, and a solid turned inside out that stands across the one: skins that are
// seen, buried and turned inside out, many of them cut by a crossing or by several. What the pass
// holds of each, at ten places on every triangle, is the winding read just outside it there. And
// a node just under a buried skin is never taken for one whose skin is seen, though its winding
// be turned from two to one, as a node's is that lies between a flat facet and the smooth surface
// over it. Of 43,511 places, seen failing on the node's winding taken alone (16,663), on a
// crossed triangle that takes the level of its first crossing, not of the nearest (162), and on
// one reading for the whole of a crossing that a third part cuts (6).
#[test]
fn every_place_of_every_skin_is_known_for_seen_or_buried() {
    let mut form = Form::default()
        .bar([0.; 3], 0, 1.2, 3, |_| 0.3)
        .bar([0.02, 0.01, 0.13], 1, 1.1, 3, |_| 0.36)
        .bar([0.6, 0.05, 0.], 2, 0.6, 1, |_| 0.55);
    for i in form.cells.last_mut().unwrap().chunks_mut(2) {
        i.swap(0, 1);
    }
    let rows = rows(&form);
    let seams = crate::contact::find(&rows, None);
    let tris: Vec<Triangle> = rows.as_chunks::<10>().0.iter().map(Triangle::new).collect();
    let guides = GuideTriangle::from_samples(&rows);
    let mut vol = Volume::new([-1.5; 3], 0.03, [101; 3]);
    let mut bins = ScanBins::new(&vol, &tris);
    let skins = Skins::new(&vol, &tris, &guides, &seams, |_| 0.24, &mut bins);
    let skin = Skin::new(&tris, &guides, &skins, vol.h);
    let mut found = std::collections::BTreeMap::<i32, usize>::new();
    let (mut wrong, mut taken) = (0, 0);
    for (t, tri) in tris.iter().enumerate() {
        for place in 0..10 {
            let [u, v] = [
                [1, 1],
                [1, 4],
                [1, 7],
                [1, 10],
                [4, 1],
                [4, 4],
                [4, 7],
                [7, 1],
                [7, 4],
                [10, 1],
            ][place]
                .map(|k| k as f32 / 12.);
            let on = add(
                add(tri.p[0], sub(tri.p[1], tri.p[0]), u),
                sub(tri.p[2], tri.p[0]),
                v,
            );
            let step = 0.004 * vol.h;
            let [outside, inside] =
                [step, -step].map(|step| bins.winding(&vol, &tris, add(on, tri.n, step)));
            if inside - outside != 1 {
                // (Nearer to a crossing than that.)
                continue;
            }
            *found.entry(outside).or_default() += 1;
            wrong += usize::from(skin.level(t, on) != outside);
            vol.guide[0] = t as u32 + 1;
            let told = tells(&vol, &skin, &[1], 0, add(on, tri.n, -step));
            taken += usize::from(told != (outside == 0));
        }
    }
    println!("places by the winding outside them {found:?}, wrong {wrong}, taken wrongly {taken}");
    assert!(
        [-1, 0, 1].iter().all(|k| found.get(k) > Some(&100)),
        "{found:?}"
    );
    assert_eq!((wrong, taken), (0, 0), "of {found:?}");
}

// Clay new in the air that does not touch the form's own, a pit with its mouth closed, and a pit
// left open, in a slab of clay below z = 4. Seen failing on a pass that leaves the crumb, on one
// that leaves the shut pit, and on one that fills the open pit as well.
#[test]
fn no_loose_crumb_and_no_shut_pocket_is_left() {
    let dims = [12, 12, 12];
    let node = |x: usize, y: usize, z: usize| x + 12 * (y + 12 * z);
    let mut vol = Volume::new([0.; 3], 1., dims);
    for i in 0..12 * 12 * 12 {
        vol.dist[i] = (i / 144) as f32 - 4.5;
    }
    for (x, y) in [(3, 3), (8, 8)] {
        for z in 2..5 {
            vol.dist[node(x, y, z)] = 0.4;
        }
    }
    let mut changed = Vec::new();
    for (i, new) in [
        (node(3, 3, 4), -0.2),
        (node(8, 7, 5), -0.3),
        (node(5, 9, 9), -0.1),
        (node(5, 9, 10), -0.1),
    ] {
        changed.push((i, vol.dist[i]));
        vol.dist[i] = new;
    }
    let mut marks = vec![0; vol.dist.len().div_ceil(64)];
    tidy(&mut vol, &changed, &mut marks);
    assert!(
        marks.iter().all(|&m| m == 0),
        "every mark is taken off again"
    );
    let is = |x, y, z| vol.dist[node(x, y, z)];
    assert_eq!(
        [is(3, 3, 2), is(3, 3, 3), is(3, 3, 4)],
        [-0.4, -0.4, -0.2],
        "the shut pit"
    );
    assert_eq!(
        [is(8, 8, 2), is(8, 8, 3), is(8, 7, 5)],
        [0.4, 0.4, -0.3],
        "the open pit"
    );
    assert_eq!([is(5, 9, 9), is(5, 9, 10)], [4.5, 5.5], "the crumb");
}

// A board with a low step on it and a wall behind that, and a block across the board, its top at
// half the step's height. Before the step's side the fillet leaves a slot of air, less than a step
// of the grid wide, and the step's edge, kept crisp, closes the slot at its mouth. Seen failing
// (all three, with 31 nodes shut in) without a second look for such air once the crisp edges are
// made.
#[test]
fn a_crisp_edge_shuts_no_air_in_beside_a_fillet() {
    let found = [-0.8626, -0.8616, -0.8606].map(|step| {
        let board = |from, to| [[-0.275, -0.3, from], [0.275, 0.3, to]];
        let on = |from, to, high| [[-0.275, 0.3, from], [0.275, 0.3 + high, to]];
        let form = Form::default().boxes(&[
            board(-1.3, step),
            board(step, -0.45),
            board(-0.45, 0.2),
            board(0.2, 0.6),
            on(step, -0.45, 0.06),
            on(-0.45, 0.2, 0.4),
        ]);
        let form = form.block([-0.094, 0.065, -0.4], [0.674, 0.265, 0.243], 0.);
        let surface = form.surface(0.65);
        let grid = surface.grid();
        let clay: Vec<_> = grid.distances.iter().map(|&d| d < 0.).collect();
        pieces(grid.dimensions, &clay)
    });
    assert_eq!(found, [[1, 1]; 3], "pieces of clay and of air");
}

/// A run of places along a curve, each so far on from the one before.
fn along(steps: impl Iterator<Item = f32>, closed: bool) -> Run {
    let mut far = 0.;
    let on = |(n, step): (usize, f32)| {
        far += step;
        (n, far)
    };
    let places = std::iter::once(0.).chain(steps).enumerate().map(on);
    Run {
        places: places.collect(),
        closed,
    }
}

// The widths along a curve 60 steps long, of places a third of a step apart and more: of one whose
// width goes up to a peak and down again, straight on either side, as over the middle of a bar's
// breadth. Wherever along the curve the measuring begins, every width comes out within half a
// step, for a fifth of the measures that every place would take. And of one place that measures
// twice the width of those about it nothing is left. Seen failing on places measured every few
// steps alone (2.39 of a step off), on closing in on the greatest by one half alone (1.18), on each
// place taking the width of the last one measured (1.94), on every place measured (all of them),
// and on a width counted whether or not a neighbour has it (the one place keeps its 8 steps).
#[test]
fn widths_do_not_hang_on_where_along_the_curve_the_measuring_begins() {
    let (mut off, mut asked, mut places, mut left) = (0f32, 0, 0, 0f32);
    for start in 0..40 {
        let steps = (0..150).map(|n| 0.35 + 0.1 * (n % 3) as f32);
        let curve = along(steps, false);
        let peak = 24. + 0.07 * start as f32;
        let width = |far: f32| 12. - 0.9 * (far - peak).abs().min(11.);
        let count = std::cell::Cell::new(0);
        let measured = |n: usize| {
            count.set(count.get() + 1);
            width(curve.places[n].1)
        };
        let widths = curve.widths(1., measured);
        asked += count.get();
        places += widths.len();
        for (&(_, far), &found) in curve.places.iter().zip(&widths) {
            // (Where the slope begins, between two places measured, it is off by up to a step.)
            if (far - peak).abs() < 9. {
                off = off.max((found - width(far)).abs());
            }
        }
        let odd = 60 + start;
        let one = |n: usize| if n == odd { 8. } else { 4. };
        left = curve.widths(1., one).into_iter().fold(left, f32::max);
    }
    let share = asked as f32 / places as f32;
    println!("{off:.3} of a step off, {share:.2} of the places asked, the odd one leaves {left}");
    assert!(off < 0.45, "{off:.3} of a step off");
    assert!(share < 0.35, "{share:.2} of the places measured");
    assert!(left <= 4., "the odd one leaves {left}");
}

// The crossings of a curve, in whatever order they are numbered: a line from end to end, a ring
// once round, and a ring with a tail on it, all of it once.
#[test]
fn a_curves_crossings_come_in_the_order_in_which_it_runs() {
    let runs = |count: usize, joints: &[(usize, usize)]| {
        // (Numbered from 100 on, every seventh next.)
        let id = |n: usize| (100 + 7 * n % 31) as u32;
        let pieces: Vec<_> = (0..count).map(|n| (id(n), false)).collect();
        let middles: Vec<V> = (0..count).map(|n| [n as f32, 0., 0.]).collect();
        let joints: Vec<_> = joints.iter().map(|&(a, b)| (id(a), id(b))).collect();
        runs(&pieces, &middles, &joints)
    };
    let order = |run: &Run| run.places.iter().map(|p| p.0).collect::<Vec<_>>();
    let line = [(3, 2), (0, 1), (4, 3), (1, 2)];
    let [run] = &runs(5, &line)[..] else {
        panic!("a line is one run")
    };
    assert!(!run.closed && order(run) == [0, 1, 2, 3, 4]);
    assert_eq!(run.places[4].1, 4.);
    let ring = [(3, 2), (0, 1), (4, 0), (4, 3), (1, 2)];
    let [run] = &runs(5, &ring)[..] else {
        panic!("a ring is one run")
    };
    assert!(run.closed && [1, 4].contains(&order(run)[1]) && run.places.len() == 5);
    let mut tailed = ring.to_vec();
    tailed.extend([(2, 5), (5, 6)]);
    let mut all: Vec<_> = runs(7, &tailed).iter().flat_map(order).collect();
    all.sort_unstable();
    assert_eq!(all, [0, 1, 2, 3, 4, 5, 6]);
}

// Two parts that pass right through each other, 300 pairs at random: plates and blocks with edges
// round, creased or crisp, and round bars. Every hollow between them closes on itself: each of its
// crossings has one before it and one after. Broken, its fillet loses up to a tenth of its clay, and
// has it back for a hair's move. Seen failing
// - with its gaps left (31 broken), with only those of up to half a step closed (6), and with only
//   those of which every crossing's own triangles tell of a hollow (22);
// - on no link across a piece too short to be kept (6), on links between any two ends that lie
//   nearly as near (33: a short crossing passed over), and on crossings kept that are shorter than
//   what counts as one place (54: the same).
#[test]
fn a_hollow_between_two_parts_has_no_end() {
    let mut state = 0x1234_5677u32;
    let mut next = || {
        state ^= state << 13;
        state ^= state >> 17;
        state ^= state << 5;
        f64::from(state >> 8) / f64::from(1 << 24)
    };
    let mut broken = Vec::new();
    for pair in 0..300u32 {
        let plate = |t: f64| if t < 0.5 { 0.03 + 0.2 * t } else { 0.32 };
        let [one, two] = [plate(next()), plate(next())];
        let creased = [(); 2].map(|()| [0., 0.3, 0.6, 1.][(4. * next()) as usize]);
        let (mut form, first) = if pair % 2 == 0 {
            let blocks = Form::default().block([0.; 3], [1.1, one, 0.8], 0.);
            (blocks.block([0.; 3], [0.9, two, 0.6], 0.), 8)
        } else {
            let (one, two) = (0.15 + 0.2 * one, 0.12 + 0.3 * two);
            let count = 2 + pair % 3;
            let bars = Form::default().bar([0.; 3], 0, 1.1, count, |_| one);
            let bars = bars.bar([0.; 3], 1, 1., 1 + pair % 5, |_| two);
            (bars, 4 * (count as usize + 1))
        };
        for (k, crease) in form.creases.iter_mut().enumerate() {
            crease.weight = creased[k / 12];
        }
        // The second part, turned and moved.
        let by = [(); 3].map(|()| 30. + 55. * next());
        let to = [(); 3].map(|()| 0.3 * next() - 0.15);
        let part = Form {
            points: form.points.split_off(first),
            ..Form::default()
        };
        let part = part.turned(by).points;
        form.points
            .extend(part.iter().map(|p| std::array::from_fn(|a| p[a] + to[a])));
        let rows = rows(&form);
        let seams = crate::contact::find(&rows, None);
        let tris: Vec<Triangle> = rows.as_chunks::<10>().0.iter().map(Triangle::new).collect();
        let guides = GuideTriangle::from_samples(&rows);
        let vol = Volume::new([-1.8; 3], 0.025, [145; 3]);
        let mut bins = ScanBins::new(&vol, &tris);
        let skins = Skins::new(&vol, &tris, &guides, &seams, |_| 0.24, &mut bins);
        let hollow = |i: u32| skins.creases[i as usize].outside == Some(0);
        let mut beside = vec![0; skins.creases.len()];
        for &(i, j) in skins.links.iter().filter(|&&(i, j)| hollow(i) && hollow(j)) {
            beside[i as usize] += 1;
            beside[j as usize] += 1;
        }
        assert!(beside.len() > 20, "pair {pair}: {} crossings", beside.len());
        if beside.iter().any(|&count| count != 2) {
            broken.push(pair);
        }
    }
    println!("{} broken: {broken:?}", broken.len());
    assert!(broken.is_empty(), "{broken:?}");
}

// Behind a sheet, in the air, another part of the form lies between, and the hollow is on its far
// side: a face there is not lifted. One of these four blocks shows a long narrow strip of itself
// between two others, and all along it the clay stays within a third of a step of where it was.
// Seen failing without that rule (three quarters of a step).
#[test]
fn a_fillet_lifts_no_face_behind_its_sheets() {
    let form = Form::default()
        .block([-0.4, -0.45, 0.5], [0.054_225, 0.7, 0.75], 13.1)
        .block([-0.55, 0.25, 0.25], [0.15, 0.8, 0.55], 62.4)
        .block([0., -0.4, 0.], [0.7, 0.8, 0.3], 33.5)
        .block([0.55, 0.2, -0.6], [0.110_545, 0.55, 0.65], 46.8);
    let [round, plain] = [0.45, 0.].map(|blend| form.surface(blend));
    let lifted = (0..=17).map(|i| {
        let p = [0.45 + 0.01 * i as f32, -0.595, -0.516];
        (at(&plain, p) - at(&round, p)) / plain.grid().spacing
    });
    let most = lifted.fold(0., f32::max);
    println!("lifted by {most:.2} of a step");
    assert!(most < 0.4, "{most}");
}

/// A bar folded square over eight short cells: its middle line goes round a circle of two thirds
/// of its half width, so that on the inner side all eight run through each other.
fn sharp_fold() -> Form {
    let mut form = Form::default().bar([0.; 3], 0, 7., 14, |_| 0.3);
    for p in &mut form.points {
        let [x, y, z] = *p;
        let on = 0.43 * (x - x.clamp(-4., 4.));
        let angle = (x.clamp(-4., 4.) + 4.) / 8. * std::f64::consts::FRAC_PI_2;
        let (sin, cos) = angle.sin_cos();
        let line = [0.2 * sin + on * cos, 0.2 * (1. - cos) + on * sin];
        *p = [line[0] - y * sin, line[1] + y * cos, z];
    }
    form
}

// Where very many facets stand over each other and very many hollows meet, only what counts is
// looked at: such a fold is laid in seconds, where it took minutes. The winding there is still the
// one that all the facets tell together. And a few short hollows are laid like any other: six bars
// through one place meet in some of less than half a step, and are laid the same with that fold in
// the same form. Seen failing with every short hollow laid (621 curves for 1 at the fold), with none
// laid at all (64 for 88 at the bars), with the fold's counted against the bars' (65 for 89 in one
// form), with each end told of all that lie in its place (817 links a crossing for 91), and with a
// facet's bounds read along the wrong axis, a tenth too narrow, or as if its corners lay past them.
#[test]
fn a_crowd_of_facets_and_hollows_is_dealt_with_by_what_counts() {
    let bars = (0..6).fold(Form::default(), |form, _| {
        let turned = form.turned([3., 5., 30.]);
        turned.bar([0.; 3], 0, 1.2, 4, |_| 0.18)
    });
    let mut both = sharp_fold();
    let first = both.points.len() as u32;
    let up = bars.points.iter().map(|&[x, y, z]| [x, y, z + 2.7]);
    both.points.extend(up);
    let cells = bars.cells.iter().map(|cell| cell.map(|v| v + first));
    both.cells.extend(cells);
    let mut found = Vec::new();
    for (form, high) in [(sharp_fold(), 81), (bars, 81), (both, 141)] {
        let rows = rows(&form);
        let seams = crate::contact::find(&rows, None);
        let tris: Vec<Triangle> = rows.as_chunks::<10>().0.iter().map(Triangle::new).collect();
        let guides = GuideTriangle::from_samples(&rows);
        let mut vol = Volume::new([-1.8; 3], 0.045, [81, 81, high]);
        for (i, tri) in tris.iter().enumerate() {
            vol.seed(tri, i as u32 + 1);
        }
        vol.extend();
        let mut bins = ScanBins::new(&vol, &tris);
        for i in 0..4000 {
            let part = |by: f32| (i as f32 * by).fract() - 0.5;
            let mut p = [0.618_034, 0.754_877_7, 0.569_840_3].map(part);
            // (Half of them exactly over a corner, where one facet about it alone is crossed.)
            let [x, y, _] = tris[i * 7 % tris.len()].p[i % 3];
            if i % 2 == 1 && x.abs().max(y.abs()) < 1.7 {
                (p[0], p[1]) = (x, y);
            }
            let over = |t: &Triangle| {
                let crossed = t.crossing(p[0], p[1]).filter(|&z| z < p[2]);
                crossed.map_or(0, |_| i32::from(t.winding_step()))
            };
            let told: i32 = tris.iter().map(over).sum();
            assert_eq!(bins.winding_at(&vol, &tris, p), told, "at {p:?}");
        }
        for i in 0..vol.dist.len() {
            let p = vol.world(i % 81, i / 81 % 81, i / (81 * 81));
            if bins.winding(&vol, &tris, p) > 0 {
                vol.dist[i] = -vol.dist[i];
            }
        }
        let skins = Skins::new(&vol, &tris, &guides, &seams, |_| 0.24, &mut bins);
        let skin = Skin::new(&tris, &guides, &skins, vol.h);
        let mut far = [0, 1].map(|_| vec![f32::MAX; skin.around.start.len()]);
        let curves = curves(&skin, &skins.creases, &skins.links, 0.24, &mut far);
        let long = |c: &Curve| {
            c.ends
                .iter()
                .map(|[a, b]| sq(sub(*b, *a)).sqrt())
                .sum::<f32>()
        };
        let short = curves.iter().filter(|c| long(c) < 0.5 * vol.h).count();
        let links = skins.links.len() / skins.creases.len();
        found.push([curves.len(), short, links]);
    }
    println!("curves laid, short ones among them, and links for each crossing: {found:?}");
    let [fold, bars, both] = [found[0], found[1], found[2]];
    assert!(fold[0] < 8 && fold[1] == 0 && fold[2] < 128, "{found:?}");
    assert!(bars[1] > 10, "{found:?}");
    assert_eq!(both[..2], [fold[0] + bars[0], bars[1]], "{found:?}");
}

// The parts of a rounding that three sheets share: the same in whatever order they come, and
// for two the usual smooth union. Seen failing on sheets rounded one after another (whose order
// then tells), and on the three pairs without what all three hold together.
#[test]
fn several_sheets_at_one_place_round_the_same_in_any_order() {
    let widths = [[0., 0.24, 0.2], [0.24, 0., 0.16], [0.2, 0.16, 0.]];
    let distances = [0.05, 0.07, 0.03];
    let whole = rounded(&distances, |i, j| widths[i][j]);
    for order in [[0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]] {
        let turned = rounded(&order.map(|i| distances[i]), |i, j| {
            widths[order[i]][order[j]]
        });
        assert!(
            (turned - whole).abs() < 1e-7,
            "{order:?}: {turned} against {whole}"
        );
    }
    let pair = |a: f32, b: f32, k: f32| a.min(b) - (k - (a - b).abs()).max(0.).powi(2) / (4. * k);
    for (i, j) in [(0, 1), (0, 2), (1, 2)] {
        let (a, b, k) = (distances[i], distances[j], widths[i][j]);
        assert_eq!(rounded(&[a, b], |_, _| k), pair(a, b, k));
        assert!(
            whole < pair(a, b, k),
            "three sheets hold more clay than any two"
        );
    }
}

// Three sheets at one place, two of which share a roof there: the three come to that roof rounded
// with the third, as a post's fillet on the one flat face of two blocks; and where the roof is one
// of all three, to that roof. Seen failing on no roof for the three, on the lowest of the pairs'
// roofs and on the highest, and without the roof that all three share.
#[test]
fn three_sheets_keep_below_a_roof_that_two_of_them_share() {
    let (width, roof, sheets) = (0.3f32, 0.05, [0.06, 0.07, 0.08]);
    let pair = |a: f32, b: f32| {
        let lap = (width - (a - b).abs()).max(0.);
        a.min(b) - lap * lap / (4. * width)
    };
    let mixed = rounded(&sheets, |_, _| width);
    let due = pair(roof, sheets[2]);
    assert!(mixed < due - 0.015, "the roof has nothing to hold");
    for order in [[0, 1, 2], [0, 2, 1], [2, 0, 1]] {
        let distances = order.map(|i| sheets[i]);
        let two = |of: &[usize]| of.iter().all(|&i| order[i] < 2);
        let one = |of: &[usize], least: f32| if two(of) { roof.max(least) } else { least };
        let held = roofed(&distances, |_, _| width, one);
        assert!((held - due).abs() < 1e-6, "{order:?}: {held} for {due}");
        let held = roofed(&distances, |_, _| width, |_, least| roof.max(least));
        assert!((held - roof).abs() < 1e-6, "{order:?}: {held} for {roof}");
    }
}

// However wide the fillets between them and whatever roofs they share, three sheets at one place
// come to a distance that moves no further than any one of them does: so the clay ends nowhere in
// a step. Seen failing on sheets that count together only where each has a share in the mix (103
// times as far). What the roofs have to be, the test before this one says.
#[test]
fn no_sheet_moves_the_clay_further_than_it_moves_itself() {
    let mut seed = 7u32;
    let mut draw = || {
        seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        (seed >> 8) as f32 / (1 << 24) as f32
    };
    let step = 1. / 1024.;
    let mut most = 0f32;
    for _ in 0..4000 {
        // Each two have a hollow between them, with a roof or without, or none.
        let pairs: [(f32, f32); 3] = std::array::from_fn(|_| match draw() {
            kind if kind < 0.15 => (0., FAR),
            kind if kind < 0.6 => (0.05 + 0.35 * draw(), -FAR),
            _ => (0.05 + 0.35 * draw(), 0.2 * draw() - 0.1),
        });
        let sheets: [f32; 3] = std::array::from_fn(|_| 0.3 * draw() - 0.02);
        let come_to = |sheets: [f32; 3]| {
            let pair = |i: usize, j: usize| pairs[i + j - 1];
            let all = pairs.iter().map(|p| p.1).fold(FAR, f32::min);
            let floor = |of: &[usize], least: f32| match *of {
                [i, j] => pair(i, j).1.max(least),
                _ => all.max(least),
            };
            roofed(&sheets, |i, j| pair(i, j).0, floor)
        };
        for moving in 0..3 {
            let along = |n: usize| {
                let mut sheets = sheets;
                sheets[moving] = 0.4 * n as f32 * step;
                come_to(sheets)
            };
            for n in 0..1024 {
                most = most.max((along(n + 1) - along(n)).abs() / (0.4 * step));
            }
        }
    }
    println!("a sheet moves the clay by up to {most:.3} of its own way");
    assert!(
        most < 1.01,
        "a sheet moves the clay {most:.3} times as far as itself"
    );
}

// Two blocks that cross with their faces level, and a post through one of them close by the corner.
// The fillet in the corner keeps below the faces the blocks share, and the post, which has no such
// face in common with them, lifts nothing but where its own fillet lies: the three together are
// what each two leave. (Beside a sharp edge the pass that keeps it sharp moves a node by up to 0.2
// of a step.) Seen failing on no roof at all (1.17 steps over it), and on one roof for all that
// meet at a node, the lowest (1.07 steps more than the pairs) or the highest (1.25 less).
// And on three sheets mixed as one though two of them have no hollow between them, here the
// post and the block that it does not pass through (0.186 of a step more than the pairs).
#[test]
fn a_roof_holds_for_its_own_two_sheets() {
    // (Two small blocks far off, so that every form here has the same grid.)
    let frame = || {
        Form::default()
            .block([-1.5; 3], [0.06; 3], 0.)
            .block([1.5; 3], [0.06; 3], 0.)
            .block([0.; 3], [1.2, 0.3, 0.25], 0.)
    };
    let across = |form: Form| form.block([0.; 3], [0.3, 1.2, 0.25], 0.);
    let post = |form: Form| form.bar([0.56, 0.16, 0.], 2, 0.8, 6, |_| 0.12);
    let [all, level, posted] = [post(across(frame())), across(frame()), post(frame())]
        .map(|form| [form.surface(0.), form.surface(0.24)]);
    let grid = all[1].grid();
    let ([nx, ny, _], h) = (grid.dimensions, grid.spacing);
    let (mut more, mut less, mut over, mut both) = (0f32, 0f32, 0f32, 0);
    for (i, &d) in grid.distances.iter().enumerate() {
        // What the join of either pair leaves here, where it changed anything.
        let [plain, a, b] = [&all, &level, &posted].map(|f| {
            let [plain, joined] = [0, 1].map(|k| f[k].grid().distances[i]);
            (plain, joined, joined != plain)
        });
        let due = match (a.2, b.2) {
            (true, true) => a.1.min(b.1),
            (true, false) => a.1,
            (false, true) => b.1,
            (false, false) => plain.0,
        };
        both += usize::from(a.2 && b.2);
        if due > h || d > h {
            continue;
        }
        more = more.max((due - d) / h);
        less = less.max((d - due) / h);
        if a.2 {
            let z = grid.origin[2] + h * (i / (nx * ny)) as f32;
            over = over.max((z.abs() - 0.25 - a.1) / h);
        }
    }
    println!("{more:.3} of a step more than the pairs, {less:.3} less, {over:.3} over the roof");
    assert!(
        both > 100,
        "both joins reach only {both} nodes: a scene that tells nothing"
    );
    assert!(more < 0.05, "{more:.3} of a step more than the pairs");
    assert!(less < 0.3, "{less:.3} of a step less than the pairs");
    assert!(over < 0.3, "{over:.3} of a step over the roof");
}

// The same two blocks, and one leans a little, so that an end of it stands over the other's level
// face. The fillets in the corners between them stand no higher than the two blocks do anywhere, and
// a hair's lean moves them by a hair. Seen failing on a face that holds a fillet down only while
// nothing of either sheet stands over it.
#[test]
fn a_fillet_stands_no_higher_than_its_two_sheets() {
    let mut found = Vec::new();
    for lean in [0f64, 0.25, 1.5] {
        let [still, aside] = [lean, lean + 0.03].map(|lean| {
            // (Two small blocks far off, so that every form here has the same grid.)
            let form = Form::default().block([-1.5; 3], [0.06; 3], 0.);
            let form = form.block([1.5; 3], [0.06; 3], 0.);
            let form = form.block([0.; 3], [1.2, 0.3, 0.25], 0.);
            form.block([0.; 3], [0.3, 1.2, 0.25], lean).surface(0.24)
        });
        let grid = still.grid();
        let ([nx, ny, _], h) = (grid.dimensions, grid.spacing);
        let (sin, cos) = lean.to_radians().sin_cos();
        let top = (1.2 * sin + 0.25 * cos) as f32;
        let over = |(i, &d): (usize, &f32)| {
            let at = [i % nx, i / nx % ny, i / (nx * ny)];
            let [x, y, z] = [0, 1, 2].map(|k| grid.origin[k] + h * at[k] as f32);
            // (The small blocks lie past this, and stand higher.)
            let beside = d < h && x.abs().max(y.abs()) < 1.;
            if beside {
                (z.abs() - top - d) / h
            } else {
                0.
            }
        };
        let over = grid.distances.iter().enumerate().map(over);
        found.push([over.fold(0., f32::max), moved(&still, &aside)]);
    }
    println!("steps over the blocks, and moved by a hair's lean: {found:.2?}");
    let most = found
        .iter()
        .fold([0f32; 2], |m, f| [m[0].max(f[0]), m[1].max(f[1])]);
    assert!(most[0] < 0.3 && most[1] < 0.3, "{found:.2?}");
}

// A bar through a plate: it stands out in front, and behind it ends level with the plate's face, two
// blends from the corners in front. The sheets of the fillets there run on round the plate, but no
// clay rises from the level face behind. Seen failing, by two and a half steps, on faces that hold a
// fillet down only within two blends of its curve.
#[test]
fn a_fillet_lifts_no_level_face_behind_a_part() {
    let plate = Form::default().block([0.; 3], [0.9, 0.5, 0.3], 0.);
    let form = plate.block([0., -0.2, 0.], [0.3, 0.7, 0.3], 0.);
    let surface = form.surface(0.48);
    let grid = surface.grid();
    let ([nx, ny, _], h) = (grid.dimensions, grid.spacing);
    let over = |(i, &d): (usize, &f32)| {
        let at = [i % nx, i / nx % ny, i / (nx * ny)];
        let [x, y, z] = [0, 1, 2].map(|k| grid.origin[k] + h * at[k] as f32);
        let out = [x.abs() - 0.9, y - 0.5, -0.9 - y, z.abs() - 0.3];
        if d < h {
            (out.into_iter().fold(f32::MIN, f32::max) - d) / h
        } else {
            0.
        }
    };
    let over = grid.distances.iter().enumerate().map(over);
    let over = over.fold(0., f32::max);
    println!("{over:.2} steps out of the box round both");
    assert!(over < 0.3, "{over:.2} steps");
}

/// A board with a wall across it, as wide as the board, from x = `wall` on; and a block across the
/// board, its top level with the board's at y = 0.3 and its side at x = 0.3.
fn walled(wall: f64) -> Form {
    let end = wall + 0.35;
    let board = |from, to| [[from, -0.3, -0.35], [to, 0.3, 0.35]];
    let up = [[wall, 0.3, -0.35], [end, 0.8, 0.35]];
    let form = Form::default().boxes(&[board(-1.2, wall), board(wall, end), board(end, 1.8), up]);
    form.boxes(&[[[-0.3, -0.5, -1.], [0.3, 0.3, 1.]]])
}

// Two parts share their top face, and a wall of the one stands on it, a blend and more from the
// other: the fillets in the corners between the two keep below that face all the same. Seen failing
// by 2.6 steps on faces that hold a fillet down only as high as anything in its two sheets goes, or
// as high as all of a flat face goes, for the board's sides run up into the wall's.
#[test]
fn a_wall_on_a_shared_face_lifts_nothing_off_it() {
    let over = [0.85, 1.3].map(|wall| {
        let surface = walled(wall).surface(0.48);
        let h = surface.grid().spacing;
        let steps = |from: f32, to: f32| {
            let count = ((to - from) / h) as usize;
            (0..=count).map(move |i| from + h * i as f32)
        };
        let places = steps(-1.1, wall as f32 - 3. * h)
            .flat_map(|x| steps(-0.9, 0.9).map(move |z| [x, 0.3, z]))
            .filter(|[x, _, z]| x.abs() < 0.28 || z.abs() < 0.33);
        places.map(|p| -at(&surface, p) / h).fold(0., f32::max)
    });
    println!("steps of clay over the shared face: {over:.2?}");
    assert!(over.iter().all(|&over| over < 0.3), "{over:.2?}");
}

// The same board with its wall close by the other part: there the fillet runs from the block to the
// wall over the face they share, and on into the wall. Seen failing
// - on roofs that go by the nearest places alone, which cut the fillet off over the face (a step of
//   air there);
// - on a roof just in the wall's own face, which leaves the clay next to no depth where the fillet
//   meets the wall (0.03 of a step).
#[test]
fn a_fillet_fills_the_hollow_to_a_wall_close_by() {
    let surface = walled(0.4).surface(0.48);
    let h = surface.grid().spacing;
    let across = || (-8..=8).map(|i| 0.03 * i as f32);
    let most = |x: f32, y: f32| {
        let reads = across().map(|z| at(&surface, [x, 0.3 + y * h, z]) / h);
        reads.fold(f32::MIN, f32::max)
    };
    let between = [0.34, 0.36, 0.38].map(|x| most(x, 1.));
    let within = [-0.5, 0., 0.5].map(|x| [0.5, 1., 1.5].map(|y| most(0.4 + x * h, y)));
    println!("a step over the face {between:.2?}, about the wall's foot {within:.2?}");
    assert!(between.iter().all(|&d| d < -0.5), "{between:.2?}");
    assert!(within.iter().flatten().all(|&d| d < -0.5), "{within:.2?}");
}

// A post through a round bar, its flat top only a little above that. The wide fillet there stands
// no higher than the post does, though round its other end the post has a narrow one, which has its
// say in how wide the fillet between the two is, and none in how high. Seen failing on a
// curve that says, beyond its own sheets, that it knows of no roof (0.6 of a step).
#[test]
fn a_narrow_fillet_lifts_no_wider_one_over_the_part() {
    let form = Form::default().bar([0.; 3], 2, 1.2, 6, |_| 0.2);
    let form = form.block([0., -0.2, 0.], [0.1, 0.4, 0.1], 0.);
    let surface = form.with_own(0.48, 0.1, |p| p[1] < 0.);
    let h = surface.grid().spacing;
    let along = || (-20..=20).map(|i| 0.03 * i as f32);
    let places = along().flat_map(|x| along().map(move |z| [x, 0.2, z]));
    let over = places.map(|p| -at(&surface, p) / h).fold(0., f32::max);
    println!("{over:.2} steps over the post's top");
    assert!(over < 0.3, "{over:.2} steps");
}

// A block across a board, its lower side all but level with the board's and leaning by half a
// degree, so that one edge of it dips just under. There lies a scrap of a hollow, between the same
// two sheets as the wide one beside it. A ten-thousandth to the side moves the form by 0.02 of a
// step. Seen failing (1.7) on a hollow that leaves out a roof because its own narrow fillet does
// not come up to that, though the wide one's would.
#[test]
fn a_narrow_hollow_keeps_the_roof_of_a_wide_one_beside_it() {
    let [still, aside] = [0., 1e-4].map(|by| {
        let form = Form::default().block([0.; 3], [0.5, 0.3, 1.2], 0.);
        let middle = [0.1 + by, 0.032 + 0.7 * by, -0.4 * by];
        form.block(middle, [0.8, 0.33, 0.25], 0.5).surface(0.24)
    });
    let most = moved(&still, &aside);
    println!("moves by {most:.3} of a step");
    assert!(most < 0.1, "{most:.3} of a step");
}

// Two bars that cross inside a solid turned inside out: there the clay is only what lies in both,
// so the edges where they cross stand out, and stay sharp. Seen failing on a join that fills
// every crossing, whatever lies about it.
#[test]
fn a_lip_stays_sharp() {
    let mut form = Form::default()
        .bar([0.; 3], 0, 1.2, 3, |_| 0.3)
        .bar([0.; 3], 1, 1.2, 3, |_| 0.3)
        .bar([0.; 3], 2, 0.6, 1, |_| 0.6);
    for i in form.cells.last_mut().unwrap().chunks_mut(2) {
        i.swap(0, 1);
    }
    assert!(!crossings(&form).is_empty());
    let (plain, joined) = (form.surface(0.), form.surface(0.24));
    let pairs = || plain.grid().distances.iter().zip(joined.grid().distances);
    let changed = pairs().filter(|(a, b)| a.to_bits() != b.to_bits()).count();
    let reads = [[0., 0., 0.], [0.36, 0., 0.], [0., 0.36, 0.]].map(|p| at(&plain, p));
    println!("at the middle and in either bar {reads:?}, changed {changed}");
    assert!(
        reads[0] < -0.1 && reads[1] > 0.02 && reads[2] > 0.02,
        "only what lies in both is clay: {reads:?}"
    );
    assert_eq!(changed, 0, "a lip took a fillet");
}

// From a node that a fillet has lowered the distance is carried on to all six sides, a step at a
// time. Seen failing on one that is not carried on downwards.
#[test]
fn distances_are_carried_on_to_all_sides() {
    let mut vol = Volume::new([0.; 3], 0.5, [7; 3]);
    vol.dist.fill(100.);
    let middle = 3 + 7 * (3 + 7 * 3);
    vol.dist[middle] = 0.25;
    spread(&mut vol, vec![middle]);
    for (i, d) in vol.dist.iter().enumerate() {
        let at = [i % 7, i / 7 % 7, i / 49];
        let steps: usize = at.iter().map(|a| a.abs_diff(3)).sum();
        let own = 0.25 + 0.5 * steps as f32;
        assert!((d - own).abs() < 1e-5, "at {at:?}: {d}, not {own}");
    }
}

// Behind a tight bend, close to the place where its normals meet and past it, a sheet still lies
// as far off as it is deep, and faces as it does at the nearest place. Seen failing on a bend that
// is carried on however deep: there it would turn right round, and be anywhere.
#[test]
fn a_bend_is_not_carried_past_the_place_where_its_normals_meet() {
    // A ball of 80 facets, a step from its middle to its skin.
    let golden = 0.5 * (1. + 5f32.sqrt());
    let corners: Vec<V> = (0..12)
        .map(|i| {
            let [a, b] = [1, 2].map(|bit| if (i / 3) & bit == 0 { 1. } else { -1. });
            let mut p = [0.; 3];
            p[i % 3] = a;
            p[(i + 1) % 3] = b * golden;
            norm(p)
        })
        .collect();
    let near = |a: usize, b: usize| dot(corners[a], corners[b]) > 0.4;
    let mut rows = Vec::new();
    let mut facet = |mut p: [V; 3]| {
        if dot(cross(sub(p[1], p[0]), sub(p[2], p[0])), p[0]) < 0. {
            p.swap(1, 2);
        }
        rows.push(0.);
        rows.extend(p.as_flattened());
    };
    for a in 0..12 {
        for b in a + 1..12 {
            for c in b + 1..12 {
                if near(a, b) && near(b, c) && near(c, a) {
                    let p = [a, b, c].map(|i| corners[i]);
                    let half = [0, 1, 2].map(|i| norm(add(p[i], p[(i + 1) % 3], 1.)));
                    facet(half);
                    for i in 0..3 {
                        facet([p[i], half[i], half[(i + 2) % 3]]);
                    }
                }
            }
        }
    }
    assert_eq!(rows.len(), 800);
    let tris: Vec<Triangle> = rows.as_chunks::<10>().0.iter().map(Triangle::new).collect();
    let guides = GuideTriangle::from_samples(&rows);
    let (mut off, mut turned) = (0f32, 1f32);
    for (t, guide) in tris.iter().zip(&guides) {
        let middle = mixed(t.p, [1. / 3.; 3]);
        let aside = norm(sub(t.p[1], t.p[0]));
        for depth in (10..30).map(|i| 0.05 * i as f32) {
            for way in [-0.06, 0.02, 0.1] {
                let p = add(add(middle, t.n, -depth), aside, way);
                let (weights, foot) = foot(p, t, guide);
                let (distance, normal, _) = carried(p, foot, weights, t, guide, 1.);
                off = off.max((distance + depth).abs());
                turned = turned.min(dot(normal, t.n));
                assert!(distance.is_finite() && turned.is_finite());
            }
        }
    }
    println!("at most {off} off, and turned to {turned}");
    assert!(off < 0.1 && turned > 0.8, "{off} off, turned to {turned}");
}

/// The touches of a form's hollows as the join has them once they are carried on, with all that
/// they are asked about: shown to `then`.
fn with_touches<R>(
    form: &Form,
    blend: f32,
    then: impl FnOnce(&Volume, &Roofs, &[Curve], &[Touch]) -> R,
) -> R {
    let rows = rows(form);
    let seams = crate::contact::find(&rows, None);
    let tris: Vec<Triangle> = rows.as_chunks::<10>().0.iter().map(Triangle::new).collect();
    let guides = GuideTriangle::from_samples(&rows);
    let mut vol = Volume::new([-1.8; 3], 0.045, [81; 3]);
    for (i, tri) in tris.iter().enumerate() {
        vol.seed(tri, i as u32 + 1);
    }
    vol.extend();
    let mut bins = ScanBins::new(&vol, &tris);
    for i in 0..vol.dist.len() {
        let p = vol.world(i % 81, i / 81 % 81, i / (81 * 81));
        if bins.winding(&vol, &tris, p) > 0 {
            vol.dist[i] = -vol.dist[i];
        }
    }
    let skins = Skins::new(&vol, &tris, &guides, &seams, |_| blend, &mut bins);
    let skin = Skin::new(&tris, &guides, &skins, vol.h);
    let mut far = [0, 1].map(|_| vec![f32::MAX; skin.around.start.len()]);
    let curves = curves(&skin, &skins.creases, &skins.links, blend, &mut far);
    let mut marks = vec![0; vol.dist.len().div_ceil(64)];
    let mut touches = Vec::new();
    let seen = Sheet::seen(&skin);
    let roofs = Roofs::new(&skin, &seen);
    for curve in &curves {
        flood(&vol, &roofs, curve, &mut marks, &mut touches);
    }
    touches.sort_by_key(|t| t.node);
    meet(&vol, &roofs, &curves, &mut touches);
    then(&vol, &roofs, &curves, &touches)
}

/// A slab of so many cells each way, the corners of its top on three levels, and two long slabs
/// across it that are parts of their own: many small flat faces, most of them at a slant.
fn terrain(cells: usize) -> Form {
    let wide = 2.4 / cells as f64;
    let at = |i: usize| -1.2 + wide * i as f64;
    let each = (0..cells * cells).map(|i| {
        let (x, z) = (i % cells, i / cells);
        [[at(x), -0.3, at(z)], [at(x + 1), 0.3, at(z + 1)]]
    });
    let mut form = Form::default().boxes(&each.collect::<Vec<_>>());
    for (i, p) in form.points.iter_mut().enumerate() {
        if p[1] > 0. {
            p[1] += 0.1 * (i * 7 % 3) as f64;
        }
    }
    for turn in [0.1f64, 1.67] {
        let first = form.points.len();
        form = form.boxes(&[[[-0.15, -0.5, -1.5], [0.15, 0.35, 1.5]]]);
        let (sin, cos) = turn.sin_cos();
        for p in &mut form.points[first..] {
            (p[0], p[2]) = (cos * p[0] + sin * p[2], cos * p[2] - sin * p[0]);
        }
    }
    form
}

// Where a form has many small flat faces, a node asks of dozens of them whether something stands
// over each, and the nearest triangle seldom stands high enough: so the search is most of what the
// roofs cost. On this terrain it looks at 5.9 triangles for each node, and goes through a part's
// boxes about once. Seen failing
// - on a search that tries none of the triangles that stood high enough of late (4 times through
//   the boxes for each node, and 13 triangles);
// - on boxes gone into whether or not anything in them can stand over the face (about 38 triangles
//   for each node), and on a reach that takes no account of what is found already (over 100).
#[test]
fn what_stands_over_a_face_is_found_without_looking_at_much() {
    let work = with_touches(&terrain(6), 0.48, |vol, roofs, _, touches| {
        roofs.work.set([0; 2]);
        let mut nodes = 0;
        for here in touches.chunk_by(|a, b| a.node == b.node) {
            let i = here[0].node as usize;
            let p = vol.world(i % 81, i / 81 % 81, i / (81 * 81));
            About::new(roofs, p, here).distance();
            nodes += 1;
        }
        let work = roofs.work.get();
        println!("{nodes} nodes, {} faces: {work:?}", roofs.faces.len());
        work.map(|work| work as f32 / nodes as f32)
    });
    println!("triangles looked at, and times through a part's boxes, for each node: {work:.2?}");
    assert!(work[0] < 20. && work[1] < 2., "{work:.2?}");
}

// The three blocks of the first heap: a low step, a higher step beside it and a wall across both.
// The top of the higher step is a roof for the fillet between the two steps, past its edge too.
// Where that fillet comes to the wall the three fill the corner together, and the roof, which is
// that of two of them alone, cuts nothing off: on lines beside the higher step the clay rises
// towards the wall no more than 0.010 of a step off a smooth curve, and close by the step's side,
// just under the level of its top, it lies 1.89 steps deeper than a cut at that level would leave
// it. Seen failing
// - on three sheets held down to the roof of every way of taking them, two first and then the
//   third: the clay cut off at the level of the step's top (0.00 deeper), with a sharp line where
//   the cut ends (0.103 of a step off the curve);
// - on three held down half way to that from the way that holds them least: smooth still (0.013),
//   but only 0.95 of a step deeper;
// - on three held down to every way's roof, but by no more than 0.94 of a step: a fainter line
//   where the cut ends (0.061 off the curve), and 0.95 of a step deeper.
#[test]
fn three_sheets_fill_their_corner_smoothly_beside_a_roof_of_two() {
    let surface = blocks().surface(0.65);
    let h = surface.grid().spacing;
    // (The higher step's side is x = 0.2 and its top z = 0.6; the wall's side is y = 0.) How high
    // the clay stands on lines beside the step, at places half a step apart on the way to the wall.
    let count = (0.29 / (0.5 * h)) as usize;
    let rough = [0.23, 0.24, 0.25, 0.26].map(|x| {
        let up = |i: usize| reach(&surface, [x, -0.39 + 0.5 * h * i as f32, 0.1], [0., 0., 1.]);
        let high: Vec<f32> = (0..=count).map(up).collect();
        let strays = high.windows(9).map(|run| stray(run, 0.5 * h));
        strays.fold(0., f32::max) / h
    });
    // The clay close by the step's side, just under the level of its top.
    let place = [0.228, -0.225, 0.585];
    let deeper = (place[2] - 0.6 - at(&surface, place)) / h;
    println!("{rough:.3?} of a step off a smooth curve, and {deeper:.2} steps deeper than a cut");
    assert!(rough.iter().all(|&rough| rough < 0.03), "{rough:.3?}");
    assert!(deeper > 1.4, "{deeper:.2} steps");
}

// Three sheets at one place and a roof over two of them, which holds the three as well where those
// two are taken first and the third is rounded with them. Taken another way, two first and then
// the third, nothing holds them: so they are held down no further, and come to that roof rounded
// with the third, in whatever order the sheets come. And so they do where another two of them
// share such a roof as well, and one way alone of the three is free. Seen failing
// - on three held down to the roof of every way of taking them, or half way to it (0.0054 short
//   of that, where the fillets are 0.3 wide, and 0.0107 with the second roof: no deeper than their
//   pairs leave them), and to the roof of the first way alone (as far short: in the two orders of
//   six that begin with the roofed two, and in four with the second roof);
// - with the second roof only: on three held down to the middle one of their three ways (0.0107
//   short in every order), and to the least of two ways, the third never asked (in two orders of
//   six, whichever way is left out).
#[test]
fn three_sheets_are_held_down_no_further_than_the_way_that_holds_them_least() {
    let (width, roof, sheets) = (0.3f32, 0.05f32, [0.06f32, 0.07, 0.08]);
    let pair = |a: f32, b: f32| {
        let lap = (width - (a - b).abs()).max(0.);
        a.min(b) - lap * lap / (4. * width)
    };
    let due = pair(roof, sheets[2]);
    let mixed = rounded(&sheets, |_, _| width);
    assert!(mixed < due - 0.015, "the roof has nothing to hold");
    let orders = [
        [0, 1, 2],
        [0, 2, 1],
        [1, 0, 2],
        [1, 2, 0],
        [2, 0, 1],
        [2, 1, 0],
    ];
    // Which two share a roof: the first two alone, then the first and the third as well. A roof is
    // its two sheets', and that of the way that takes those two first.
    let shared: [&[[usize; 2]]; 2] = [&[[0, 1]], &[[0, 1], [0, 2]]];
    let off = shared.map(|shared| {
        orders.map(|order| {
            let floor = |of: &[usize], least: f32| {
                let two = [order[of[0]], order[of[1]]];
                let under = |held: &[usize; 2]| held.iter().all(|sheet| two.contains(sheet));
                if shared.iter().any(under) {
                    roof.max(least)
                } else {
                    least
                }
            };
            roofed(&order.map(|i| sheets[i]), |_, _| width, floor) - due
        })
    });
    println!("three sheets come to {off:.5?} from their roof rounded with the third");
    assert!(off.iter().flatten().all(|off| off.abs() < 1e-6), "{off:?}");
}

// Three sheets at one place, of which two have no hollow between them, as a post has none with the
// block beside it that it does not pass through: the three are their pairs and no more. They come
// to the least of what each two come to by themselves, one pair under its roof, whichever two lack
// the hollow and in whatever order the sheets come. Seen failing on three that are mixed as one all
// the same, by 0.007 to 0.015 where the fillets are 0.3 wide: with the rest of the rule as it is,
// and with three held down to the roof of every way of taking them. And by as much on three left
// alone only where the first two of them lack the hollow, or only where no two of them have one.
#[test]
fn three_sheets_of_which_two_have_no_hollow_are_their_pairs_and_no_more() {
    let (width, roof, sheets) = (0.3f32, 0.05f32, [0.06f32, 0.07, 0.2]);
    let same = |a: [usize; 2], b: [usize; 2]| a == b || a == [b[1], b[0]];
    let mut apart = Vec::new();
    // Which two have no hollow between them, and which two share a roof.
    for (none, held) in [([0, 1], [0, 2]), ([0, 2], [0, 1]), ([1, 2], [0, 1])] {
        let wide = |two: [usize; 2]| if same(two, none) { 0. } else { width };
        let under = |two: [usize; 2], least: f32| {
            if same(two, held) {
                roof.max(least)
            } else {
                least
            }
        };
        // What each two come to by themselves, and the least of that.
        let alone = |two: [usize; 2]| {
            let pair = two.map(|i| sheets[i]);
            roofed(&pair, |_, _| wide(two), |_, least| under(two, least))
        };
        let due = [[0, 1], [0, 2], [1, 2]].map(alone);
        let due = due.into_iter().fold(FAR, f32::min);
        // (With a hollow between those two as well, the three would hold more.)
        let all = |of: &[usize], least: f32| match *of {
            [i, j] => under([i, j], least),
            _ => least,
        };
        let mixed = roofed(&sheets, |_, _| width, all);
        assert!(mixed < due - 0.005, "{none:?}: nothing for a hollow to add");
        let orders = [
            [0, 1, 2],
            [0, 2, 1],
            [1, 0, 2],
            [1, 2, 0],
            [2, 0, 1],
            [2, 1, 0],
        ];
        let off = orders.map(|order| {
            let floor = |of: &[usize], least: f32| match *of {
                [i, j] => under([order[i], order[j]], least),
                _ => least,
            };
            let three = order.map(|i| sheets[i]);
            (roofed(&three, |i, j| wide([order[i], order[j]]), floor) - due).abs()
        });
        apart.push(off.into_iter().fold(0., f32::max));
    }
    println!("three sheets come to {apart:.5?} from the least of their pairs");
    assert!(apart.iter().all(|&apart| apart < 1e-6), "{apart:?}");
}

/// Three level bars of one height that cross at one place: one along x and one along y, each `wide`
/// to either side, and one on the diagonal between them, `narrow` to either side.
fn level_bars(wide: f64, narrow: f64) -> Form {
    let diagonal = Form::default().block([0.; 3], [1.6, narrow, 0.3], 0.);
    let form = diagonal.turned([0., 0., 45.]);
    let form = form.block([0.; 3], [1.6, wide, 0.3], 0.);
    form.block([0.; 3], [wide, 1.6, 0.3], 0.)
}
/// While this lives, a grid built on this thread is so many times as fine as the lab's own rule
/// makes it; after it, as that rule makes it.
struct Finer;
impl Finer {
    fn by(factor: f32) -> Self {
        super::super::set_detail(factor);
        Self
    }
}
impl Drop for Finer {
    fn drop(&mut self) {
        super::super::set_detail(1.);
    }
}

// Three level bars through each other at one place, the third on the diagonal between the other
// two, on a grid twice as fine as the lab's own. They share their top, and no fillet between them
// stands over it: with a blend of 0.48 at most 0.16 of a step of clay lies over the top's level,
// as in the plain form beside a sharp edge, and with one of 0.65 at most 0.20, nowhere over 0.3;
// and none lies on the middle of the diagonal bar. Seen failing
// - on the roofs before these, each curve's own for its two sheets: 0.52 of a step over the top,
//   over 0.3 at 268 places, and 0.51 on the diagonal bar; with the wider blend 0.82, at 612 places,
//   and 0.69;
// - on no roof between two sheets and a third that they are rounded with: 6.5 steps, at 10737
//   places, and 4.5 on the diagonal bar; with the wider blend 8.6, at 30478 places, and 5.9.
#[test]
fn three_level_bars_lift_nothing_off_the_top_they_share() {
    let _finer = Finer::by(2.);
    let form = level_bars(0.45, 0.3);
    let mut found = Vec::new();
    for blend in [0.48, 0.65] {
        let surface = form.surface(blend);
        let h = surface.grid().spacing;
        // The clay over the level of the top (z = 0.3), at places half a step apart.
        let count = (3. / (0.5 * h)) as usize;
        let along = || (0..count).map(|i| -1.5 + 0.5 * h * i as f32);
        let places = along().flat_map(|x| along().map(move |y| [x, y, 0.3]));
        let over = places.map(|p| -at(&surface, p) / h);
        let (most, many) = over.fold((0f32, 0), |(most, many), over| {
            (most.max(over), many + usize::from(over > 0.3))
        });
        // And how high the clay stands along the middle of the diagonal bar, out from the crossing.
        let high = |far: f32| {
            let x = far * std::f32::consts::FRAC_1_SQRT_2;
            (reach(&surface, [x, x, 0.], [0., 0., 1.]) - 0.3) / h
        };
        let peak = (0..=100).map(|i| high(0.5 + 0.01 * i as f32));
        let peak = peak.fold(f32::MIN, f32::max);
        found.push((most, many, peak));
    }
    println!("steps over the top, places over 0.3 of one, steps on the diagonal bar: {found:.3?}");
    assert!(
        found.iter().all(|f| f.0 < 0.35 && f.1 < 20 && f.2 < 0.2),
        "{found:.3?}"
    );
}

/// How much clay stands over the level y = 0.3, in steps `h` of the grid: at places half a step
/// apart, from the first to the second of `x` and of `z`, where `which` says.
fn standing(
    surface: &CageSurface,
    h: f32,
    x: [f32; 2],
    z: [f32; 2],
    which: impl Fn(f32, f32) -> bool,
) -> Vec<f32> {
    let along = |[from, to]: [f32; 2]| {
        let count = ((to - from) / (0.5 * h)) as usize;
        (0..=count).map(move |i| from + 0.5 * h * i as f32)
    };
    let places = along(x).flat_map(|x| along(z).map(move |z| [x, z]));
    let places = places.filter(|&[x, z]| which(x, z));
    places.map(|[x, z]| -at(surface, [x, 0.3, z]) / h).collect()
}
/// The most of that, and at how many of the places it is over 0.3 of a step.
fn highest(over: &[f32]) -> (f32, usize) {
    let most = over.iter().copied().fold(0., f32::max);
    (most, over.iter().filter(|&&up| up > 0.3).count())
}

// A board with a wall on it, a blend and more from the block that lies across the board, and a
// second board beside the first, a slot of 0.1 between them: the second crosses the block only, and
// its top lies level with theirs. The first board has no hollow with the second, and its wall lifts
// nothing over that one's top or its own: 0.16 of a step of clay over the three tops, whether the
// block is put into the form after the first board, as `walled` does it, or before. (Three sheets
// meet in the slot by the block, and which of them come first at a node goes by that order.) Seen
// failing
// - on three sheets of which two have no hollow between them taken together like any three (1.36
//   steps either way: over the second board's top on the wall's side of the block, and 0.67 over
//   the first's; with no wall there 0.14, with no second board 0.16);
// - on three left to their pairs only where it is the first and the third of them that have no
//   hollow between them (1.36 with the block put in first, 0.16 with it after the board), and only
//   where it is the second and the third (1.22 with the block after the board, 0.16 with it first);
// - on a fillet held down only as high as anything of its parts stands over the face, however far
//   off (3.70 steps, and 3.56 with the block first).
#[test]
fn a_part_lifts_nothing_over_another_that_it_has_no_hollow_with() {
    let wall = 1.;
    let found = [false, true].map(|block_first| {
        // (`walled` puts the block in last.)
        let mut form = walled(wall);
        if block_first {
            form.cells.rotate_right(1);
        }
        let form = form.boxes(&[[[-1.2, -0.3, 0.45], [1.8, 0.3, 0.8]]]);
        let surface = form.surface(0.65);
        let h = surface.grid().spacing;
        let tops = |x: f32, z: f32| x.abs() < 0.28 || z.abs() < 0.33 || (0.47..0.78).contains(&z);
        let to = wall as f32 - 3. * h;
        highest(&standing(&surface, h, [-1.1, to], [-0.9, 0.9], tops))
    });
    println!(
        "steps of clay over the three tops, and at how many places over 0.3 of a step, with the \
         block after the board and before it: {found:.2?}"
    );
    assert!(found.iter().all(|over| over.0 < 0.4), "{found:.2?}");
}

// A board with a riser on its end, and an arm of its own that reaches back over it from there, 0.6
// above the top face that the board shares with a block across it. The fillets in the corners
// between board and block keep below that face all the same: 0.15 of a step of clay at its level,
// on the face or beside it. Seen failing
// - on the earlier roofs, which held a fillet down only as high as a flat face goes straight up
//   from there, and the arm's sides lie in the planes of the board's, right over the corners (2.87
//   steps, over 0.3 of a step at 901 places; with riser and arm 0.05 narrower on either side,
//   0.15);
// - on a fillet held down only as high as anything of its parts stands over the face, however far
//   off (2.90 steps, at 3493 places).
#[test]
fn an_arm_high_over_a_shared_face_lifts_nothing_off_it() {
    let form = Form::default().boxes(&[
        [[-1.2, -0.3, -0.35], [0.7, 0.3, 0.35]],
        [[0.7, -0.3, -0.35], [1., 0.3, 0.35]],
        [[0.7, 0.3, -0.35], [1., 0.9, 0.35]],
        [[0.7, 0.9, -0.35], [1., 1.05, 0.35]],
        [[-1., 0.9, -0.35], [0.7, 1.05, 0.35]],
    ]);
    let form = form.boxes(&[[[-0.25, -0.5, -1.], [0.25, 0.3, 1.]]]);
    let surface = form.surface(0.48);
    let h = surface.grid().spacing;
    // (All but the middle, where the one part lies in the other.)
    let beside = |x: f32, z: f32| z.abs() > 0.35 || x.abs() > 0.25;
    let (over, places) = highest(&standing(&surface, h, [-0.9, 0.25], [-0.9, 0.9], beside));
    println!(
        "{over:.2} of a step of clay at the level of the shared face, over 0.3 at {places} places"
    );
    assert!(over < 0.4, "{over:.2} of a step, at {places} places");
}

// A board with a wall 0.1 from the block across it, and a third part set into the board's far end,
// 1.45 from the block: the crossing there is given a width of its own, 0.3 or 0.65. The fillet
// about the far part follows it, and at the level of the top face that board and block share
// nothing changes: 0.99 of a step of clay stands there, at the block's edge next to the wall,
// whichever it is, and no place differs. Seen failing on roofs that go by the widest width asked
// for anywhere on the form (places differ by 0.553 of a step with the 0.3 and by 1.101 with the
// 0.65), as the earlier roofs did (by 0.195 and 0.535: 0.28 of a step stood there, then 0.47 and
// 0.82); and on a width of its own that is not taken (then the test would tell nothing).
#[test]
fn a_far_crossings_width_changes_nothing_over_a_shared_face() {
    let board = |from: f64, to: f64| [[from, -0.3, -0.35], [to, 0.3, 0.35]];
    let wall = [[0.35, 0.3, -0.35], [0.65, 0.8, 0.35]];
    let form = Form::default().boxes(&[
        board(-2.2, -1.6),
        board(-1.6, 0.35),
        board(0.35, 0.65),
        wall,
    ]);
    let form = form.boxes(&[[[-0.25, -0.5, -1.], [0.25, 0.3, 1.]]]);
    let form = form.boxes(&[[[-2., -0.7, -0.2], [-1.7, 0.1, 0.2]]]);
    let (plain, usual) = (form.surface(0.), form.surface(0.24));
    let (plain, h) = (clay(&plain, |p| p[0] < -1.3), usual.grid().spacing);
    // The clay at the level of the shared face, at the same places whatever the surface; and what
    // the fillet about the far part adds.
    let read = |surface: &CageSurface| {
        let beside = |x: f32, z: f32| z.abs() > 0.35 || x.abs() > 0.25;
        let over = standing(surface, h, [-0.9, 0.25], [-0.9, 0.9], beside);
        (over, clay(surface, |p| p[0] < -1.3) - plain)
    };
    let (usual, far) = read(&usual);
    let found = [0.3, 0.65].map(|width| {
        let (own, grown) = read(&form.with_own(0.24, width, |at| at[0] < -1.5));
        let differs = usual.iter().zip(&own).map(|(a, b)| (a - b).abs());
        [grown / far, highest(&own).0, differs.fold(0., f32::max)]
    });
    println!(
        "{:.2} of a step of clay at the level of the shared face; with 0.3 and with 0.65 at the \
         far part: of the clay there, steps at that level, the most that a place differs: \
         {found:.3?}",
        highest(&usual).0
    );
    assert!(
        found[0][0] > 1.2 && found[1][0] > 2.5,
        "the far fillet does not follow its width: {found:.3?}"
    );
    assert!(found.iter().all(|f| f[2] < 0.1), "{found:.3?}");
}

/// The hollows of a form on a grid of its own, as the pass knows of them when it comes to settle
/// the clay: all that come to each node, the nodes in their order.
fn hollows(
    form: &Form,
    blend: f32,
    (origin, h, dims): (V, f32, [usize; 3]),
    look: impl FnOnce(&Volume, &Roofs, &[Touch]),
) {
    let rows = rows(form);
    let seams = crate::contact::find(&rows, None);
    let tris: Vec<Triangle> = rows.as_chunks::<10>().0.iter().map(Triangle::new).collect();
    let guides = GuideTriangle::from_samples(&rows);
    let mut vol = Volume::new(origin, h, dims);
    for (i, tri) in tris.iter().enumerate() {
        vol.seed(tri, i as u32 + 1);
    }
    vol.extend();
    let mut bins = ScanBins::new(&vol, &tris);
    let [nx, ny, _] = dims;
    for i in 0..vol.dist.len() {
        let p = vol.world(i % nx, i / nx % ny, i / (nx * ny));
        if bins.winding(&vol, &tris, p) > 0 {
            vol.dist[i] = -vol.dist[i];
        }
    }
    let skins = Skins::new(&vol, &tris, &guides, &seams, |_| blend, &mut bins);
    let skin = Skin::new(&tris, &guides, &skins, vol.h);
    let mut far = [0, 1].map(|_| vec![f32::MAX; skin.around.start.len()]);
    let curves = curves(&skin, &skins.creases, &skins.links, blend, &mut far);
    let mut marks = vec![0; vol.dist.len().div_ceil(64)];
    let mut touches = Vec::new();
    let seen = Sheet::seen(&skin);
    let roofs = Roofs::new(&skin, &seen);
    for curve in &curves {
        flood(&vol, &roofs, curve, &mut marks, &mut touches);
    }
    touches.sort_by_key(|t| t.node);
    meet(&vol, &roofs, &curves, &mut touches);
    touches.sort_by_key(|t| t.node);
    look(&vol, &roofs, &touches);
}

// A plain fillet is the smooth union and nothing else. A box standing in a slab, a block leaning 25
// degrees in one, and a floor with two walls that cross on it (about the corner where the three
// meet): there no part lies level with a face of another or stands only a little over it, so the
// roofs have nothing to hold down. At every node that the hollows come to outside the plain form,
// where the union lies within two steps, the distance that the sheets come to is the union's: at
// some 4000 nodes of the fillets' clay and 10000 of the air beside it, to 0.0000 of a step. (Inside
// the plain form it is not: about the box the roofs hold some clay back at 372 of 3491 such nodes,
// by up to 0.54 of a step, each of them more than half a step deep in the plain form. Those are
// left out here.) Seen failing
// - on a roof to which a sheet's own triangle lifts only as far as it reaches, and not as far as
//   the two would be rounded there: the air beside the fillet reads 0.95 of a step off the union
//   about the box, and 1.16 about the leaning block and in the corner;
// - on a roof asked, where three sheets meet, for a fillet no wider than theirs is: 0.24 of a step
//   in the corner's clay and 0.39 in its air (the same with every roof asked so; with only those
//   of two sheets asked so, nothing);
// - on a roof of two sheets asked for a fillet 0.8 times as wide as theirs: 0.19 of a step about
//   the box and in the corner, 0.44 about the leaning block, in the clay and in the air;
// - on a search for what stands over a face that stops at half of what would be enough (1.37 and
//   1.48 steps in the clay about the box and the block, 0.98 in the corner).
#[test]
fn a_plain_fillet_and_the_air_beside_it_are_as_the_union_gives_them() {
    let slab = || Form::default().block([0., 0., -0.25], [0.9, 0.9, 0.5], 0.);
    let floor = Form::default().block([0., 0., -0.6], [0.9, 0.9, 0.4], 0.);
    let walls = floor.block([0., 0.45, 0.25], [0.9, 0.3, 0.75], 0.);
    let walls = walls.block([0.45, 0., 0.2], [0.3, 0.9, 0.7], 0.);
    // (Of the floor and its walls only about the corner: the walls' ends lie level with the floor's
    // sides, and at their tops the one stands only a little over the other.)
    let anywhere: fn(V) -> bool = |_| true;
    let corner: fn(V) -> bool =
        |p| p[0].min(p[1]) > -0.4 && p[0].max(p[1]) < 0.2 && (-0.3..0.4).contains(&p[2]);
    let forms = [
        (
            "a box standing in a slab",
            slab().block([0., 0., 0.25], [0.35, 0.3, 0.75], 0.),
            anywhere,
        ),
        (
            "a block leaning in a slab",
            slab().block([0., 0., 0.25], [0.4, 0.22, 0.7], 25.),
            anywhere,
        ),
        ("a floor and two walls", walls, corner),
    ];
    let grid = ([-1.2; 3], 0.03, [81; 3]);
    let mut found = Vec::new();
    for (name, form, within) in &forms {
        hollows(form, 0.36, grid, |vol, roofs, touches| {
            let (h, [nx, ny, _]) = (vol.h, vol.dims);
            // Of the fillet's clay, then of the air: the nodes, those of them with three sheets,
            // and how far off the union the worst is, in steps.
            let (mut nodes, mut threes, mut off) = ([0usize; 2], [0usize; 2], [0f32; 2]);
            for here in touches.chunk_by(|a, b| a.node == b.node) {
                let i = here[0].node as usize;
                let p = vol.world(i % nx, i / nx % ny, i / (nx * ny));
                if vol.dist[i] < 0. || !within(p) {
                    continue;
                }
                let about = About::new(roofs, p, here);
                let distances: Vec<f32> = about.sheets.iter().map(|s| s.distance).collect();
                let width = |i: usize, j: usize| {
                    let between = about.hollows.iter().filter(|o| alike(o.pair, [i, j]));
                    between.map(|o| o.width).fold(0., f32::max)
                };
                let union = rounded(&distances, width);
                if union.abs() >= 2. * h {
                    continue;
                }
                let air = usize::from(union >= 0.);
                nodes[air] += 1;
                threes[air] += usize::from(distances.len() > 2);
                off[air] = off[air].max((about.distance() - union).abs() / h);
            }
            println!(
                "{name}: {} nodes of the fillet's clay ({} with three sheets) off the union by up \
                 to {:.4} of a step, {} of the air ({}) by up to {:.4}",
                nodes[0], threes[0], off[0], nodes[1], threes[1], off[1]
            );
            found.push((nodes, threes, off));
        });
    }
    for (nodes, _, off) in &found {
        assert!(
            nodes[0] > 300 && nodes[1] > 600,
            "{nodes:?} nodes: a scene that tells nothing"
        );
        assert!(
            off[0] < 0.1 && off[1] < 0.1,
            "{off:.3?} of a step off the union"
        );
    }
    let threes = found[2].1;
    assert!(
        threes[0] > 100 && threes[1] > 100,
        "three sheets meet at only {threes:?} nodes"
    );
}

/// A slab whose top folds upwards at x = 0, crossed by a block that lies flush with its level half,
/// the block's side `d` short of the fold. (The top at y = 0.3; the slab's side at z = 0.35.)
fn valley(d: f64, up: f64) -> Form {
    let mut form = Form::default().boxes(&[
        [[-1., -0.3, -0.35], [0., 0.3, 0.35]],
        [[0., -0.3, -0.35], [1., 0.3, 0.35]],
    ]);
    for p in &mut form.points {
        if p[0] > 0.5 && p[1] > 0. {
            p[1] += up;
        }
    }
    form.boxes(&[[[-d - 0.4, -0.5, -1.], [-d, 0.3, 1.]]])
}
/// The same slab with a top that bends upwards smoothly, between x = 0 and x = 0.2, to a slope of
/// `slope`.
fn bent_valley(d: f64, slope: f64) -> Form {
    let ends = [-1., -0.2, -0.1, 0., 0.1, 0.2, 1.];
    let boxes: Vec<[D; 2]> = ends
        .windows(2)
        .map(|x| [[x[0], -0.3, -0.35], [x[1], 0.3, 0.35]])
        .collect();
    let mut form = Form::default().boxes(&boxes);
    for p in &mut form.points {
        if p[1] > 0. {
            p[1] += slope * (p[0] - 0.1).max(0.);
        }
    }
    // (No sharp edge where two of the slab's boxes meet: there the top bends as it likes.)
    let points = form.points.clone();
    form.creases.retain(|c| {
        let [a, b] = c.vertices.map(|v| points[v as usize]);
        !(a[0] == b[0] && a[0].abs() < 0.99)
    });
    form.boxes(&[[[-d - 0.4, -0.5, -1.], [-d, 0.3, 1.]]])
}
/// How high the clay stands at a place over a level, in steps of the grid: from above down to the
/// first clay, and no further than two steps under the level.
fn high(surface: &CageSurface, x: f32, z: f32, level: f32) -> f32 {
    let h = surface.grid().spacing;
    let mut y = level + 0.3;
    while y > level - 2. * h && at(surface, [x, y, z]) >= 0. {
        y -= h / 16.;
    }
    (y - level) / h
}
/// The deepest pit in the clay beside that slab where its top rises, in steps: along x from the
/// fold on, in rows from half a step outside the slab's side to eight steps out, rows and columns
/// a quarter of a step apart, how far a column stands under the lower of the highest on either
/// side of it. (No nearer the side: within a fifth of a step of it a column reads the slab's own
/// side now and then, and that as a pit of up to eight steps.)
fn pit(surface: &CageSurface) -> f32 {
    let h = surface.grid().spacing;
    let mut deepest = 0f32;
    for row in 0..32 {
        let z = 0.35 + 0.25 * h * (row + 2) as f32;
        let heights: Vec<f32> = (0..92)
            .map(|i| high(surface, 0.25 * h * i as f32, z, 0.3))
            .collect();
        for (i, &here) in heights.iter().enumerate() {
            let left = heights[..i].iter().copied().fold(f32::MIN, f32::max);
            let right = heights[i + 1..].iter().copied().fold(f32::MIN, f32::max);
            deepest = deepest.max(left.min(right) - here);
        }
    }
    deepest
}

// A slab whose top folds upwards, and a block across it that lies flush with the level half, its
// side a step short of the fold. The block stands out of the slab's side, and the fillet in the
// corner between the two comes up to their tops beside the half that rises. There its top has no
// pit in it: of the columns of clay beside the slab, from the fold on, none stands more than 0.06
// of a step under the lower of the highest on either side of it; so too where the top folds twice
// as far, where the fillet has the width at which the slider ends, and where the top bends upwards
// smoothly instead. And in the first of these the clay stands as high two steps out from the
// slab's edge as just inside it. Seen failing on the earlier rule (a fillet no higher over a flat
// face than the surface goes on from either of the two places that it fills between), which cut a
// pit about a step deep there (1.25, 1.19, 1.56, 0.94 and 1.31) and let the clay fall by 1.88
// steps from the slab's edge outwards.
#[test]
fn no_pit_is_cut_beside_a_flush_block_where_the_top_bends_upwards() {
    let forms = [
        (0.48, valley(0.02, 0.2)),
        (0.48, valley(0.02, 0.4)),
        (0.65, valley(0.02, 0.2)),
        (0.48, bent_valley(0.02, 0.4)),
        (0.65, bent_valley(0.02, 0.4)),
    ];
    let surfaces = forms.map(|(blend, form)| form.surface(blend));
    let pits = surfaces.each_ref().map(pit);
    // In the first of them, the fall over the slab's edge where the top has begun to rise: from
    // just inside the edge to two steps further out.
    let (surface, h) = (&surfaces[0], surfaces[0].grid().spacing);
    let falls = (0..=8).map(|i| {
        let x = 0.03 + 0.01 * i as f32;
        high(surface, x, 0.35 - 0.3 * h, 0.3) - high(surface, x, 0.35 + 1.7 * h, 0.3)
    });
    let fall = falls.fold(f32::MIN, f32::max);
    println!("the pits in steps: {pits:.2?}; the fall over the edge: {fall:.2}");
    assert!(pits.iter().all(|&pit| pit < 0.4), "{pits:.2?}");
    assert!(fall < 0.8, "{fall:.2}");
}

/// One asking of `rise`: the face, the three parts, the height that each begins from, the width,
/// and what the sheets' own triangles lift before anything is searched for.
type Asked<'a> = (&'a Face, [u32; 3], [f32; 3], f32, f32);
/// What `roof` asks of `rise` at a node for some of its sheets, two with a hollow between them or
/// two and a third (the last is the one side, the others the other): one asking over each flat
/// face of their parts that they stand on or that lies near by. (Over more faces than `roof` asks:
/// it leaves out one that lies too low or too far off to hold.)
fn asked_of_rise<'a>(roofs: &'a Roofs<'a>, about: &About<'a>, of: &[usize]) -> Vec<Asked<'a>> {
    let (ours, theirs) = of.split_at(of.len() - 1);
    let across = |o: &&Between| {
        let [a, b] = o.pair;
        ours.contains(&a) && theirs.contains(&b) || ours.contains(&b) && theirs.contains(&a)
    };
    let asked = about.hollows.iter().filter(across).map(|o| o.asked);
    let wide = OVER[of.len() - 2] * asked.fold(0., f32::max);
    if wide <= 0. {
        return Vec::new();
    }
    let three = [of[0], of[1], of[of.len() - 1]];
    let stands = three.map(|i| &about.sheets[i]);
    let parts = stands.map(|s| roofs.parts[s.tri as usize]);
    let first = [true, of.len() > 2, false];
    let joined = |a: usize, b: usize| about.hollows.iter().any(|o| alike(o.pair, [a, b]));
    // What the two of a way come to under their own roof.
    let held = if of.len() > 2 {
        let two = [of[0], of[1]];
        let between = about.hollows.iter().filter(|o| alike(o.pair, two));
        let width = between.map(|o| o.width).fold(0., f32::max);
        let lap = filled(stands[0].distance, stands[1].distance, width);
        about.roof(&of[..2], OVER[0], lap, FAR)
    } else {
        FAR
    };
    let other: [f32; 3] = std::array::from_fn(|k| {
        let mut least = FAR;
        for s in (0..3).filter(|&s| parts[s] == parts[k]) {
            for m in (0..3).filter(|&m| first[m] != first[s] && joined(three[s], three[m])) {
                let far = stands[m].distance;
                least = least.min(if first[m] { far.min(held) } else { far });
            }
        }
        least
    });
    let own = stands.map(|s| roofs.faces.get(roofs.within[s.tri as usize] as usize));
    let near = about.near();
    let mut faces: Vec<&'a Face> = Vec::new();
    for face in own.into_iter().flatten().chain(near.iter().map(|n| n.0)) {
        if parts.contains(&face.part) && !faces.iter().any(|known| std::ptr::eq(*known, face)) {
            faces.push(face);
        }
    }
    let root = wide.sqrt();
    let asked = faces.into_iter().map(|face| {
        let above = dot(face.way, sub(about.p, face.place));
        let from = other.map(|other| above - other);
        let mut found = 0f32;
        for k in (0..3).filter(|&k| other[k] < FAR) {
            let far = stands[k].distance;
            let lift = reaching(root, far).max(other[k] - filled(other[k], far, wide));
            found = found.max(roofs.over(stands[k].tri, face, wide).min(from[k] + lift));
        }
        (face, parts, from, wide, found)
    });
    asked.collect()
}
/// What a look at every triangle that is seen finds for `rise`: the most that a triangle of these
/// parts lifts that lies nearer than the width, and the most that any lifts however far off; and
/// whether the one that lifts most looks back at the face.
fn lifted(
    roofs: &Roofs,
    p: V,
    face: &Face,
    parts: [u32; 3],
    from: [f32; 3],
    wide: f32,
) -> ([f32; 2], bool) {
    let root = wide.sqrt();
    let (mut near, mut all, mut back) = (0f32, 0f32, false);
    for (k, &t) in roofs.seen.ids.iter().enumerate() {
        let of = roofs.parts[t as usize];
        let Some(which) = parts.iter().position(|&part| part == of) else {
            continue;
        };
        let over = roofs.over(t, face, wide);
        if over <= 0. {
            continue;
        }
        let far = roofs.seen.away(roofs.skin, k, p).sqrt();
        let there = over.min(from[which] + reaching(root, far));
        if there > all {
            all = there;
            back = -dot(face.way, roofs.skin.tris[t as usize].n) > 0.8;
        }
        if far < wide {
            near = near.max(there);
        }
    }
    ([near, all], back)
}

// How high over a flat face may a fillet stand at a place? `Roofs::rise` finds the triangle that
// lifts most in trees of boxes, with bounds that let it pass most of them by, and tries first those
// that answered of late. A look at every triangle that is seen finds the same. At every second node
// of a heap, and of a board with a wall close by the block across it, it is asked with what `roof`
// asks it there (some 38000 and 31000 askings; in 7800 and 4500 of them the sheets' own triangles
// leave something to find), and then with none of late, so that the trees are searched: the same
// again, from nothing, and with a most half way up to what there is to find. No answer is a
// thousandth of a step under what the triangles nearer than the width lift, nor over what any
// lifts. Seen failing (so many of the answers out, of the four to each asking)
// - on a search that reaches 0.7 times as far as a triangle can lift from: 13466 and 16603 too
//   low, by up to 1.08 and 6.40 steps;
// - on a box passed by unless its top itself is over the best yet, though a triangle that looks
//   back at the face counts for higher than it stands: 656 too low about the wall, by up to 9.39
//   steps (none in the heap, where no such triangle lifts most);
// - on a triangle taken to lie as far off as its box and its plane together: 9566 and 12504 too
//   low, by up to 0.95 and 1.01;
// - on those of late all begun from the height of the first part: 757 and 1195 too high, by up to
//   2.86 and 5.51;
// - on a search of the trees that stops at half of what would be enough: 5198 and 3130 too low, by
//   up to 2.52 and 2.70.
#[test]
fn the_quick_search_over_a_face_finds_what_a_look_at_every_triangle_finds() {
    let heap = heaps().into_iter().nth(1).unwrap();
    let grids = [
        ([-1.8; 3], 0.045, [81; 3]),
        ([-1.5, -0.8, -1.3], 0.045, [81, 40, 60]),
    ];
    let forms = [
        ("a heap", heap.1, heap.0, grids[0]),
        ("a wall close by", walled(0.4), 0.48, grids[1]),
    ];
    let mut found = Vec::new();
    for (name, form, blend, grid) in forms {
        hollows(&form, blend, grid, |vol, roofs, touches| {
            let (h, [nx, ny, _]) = (vol.h, vol.dims);
            // How many askings, and with a third sheet; in how many of them the sheets' own
            // triangles leave something to find; and in how many a search from nothing finds
            // something, and that on a triangle that looks back at the face.
            let (mut askings, mut threes, mut left, mut lifts, mut backs) = (0, 0, 0, 0, 0);
            // How often the search finds less than the triangles nearer than the width lift, and
            // by how much at most, in steps; and the same for more than any triangle lifts.
            let (mut less, mut more) = ((0usize, 0f32), (0usize, 0f32));
            // (And how often those of late change the answer; and how often a triangle further
            // off than the width lifts more than any nearer one, as `roof` asks and from nothing.)
            let (mut hangs, mut beyond) = ((0usize, 0f32), [0usize; 2]);
            for here in touches.chunk_by(|a, b| a.node == b.node).step_by(2) {
                let i = here[0].node as usize;
                let p = vol.world(i % nx, i / nx % ny, i / (nx * ny));
                let about = About::new(roofs, p, here);
                let count = about.sheets.len();
                let has = |i: usize, j: usize| about.hollows.iter().any(|o| alike(o.pair, [i, j]));
                // Every two with a hollow between them, and every three with all their hollows,
                // each two of them first.
                let mut ways: Vec<Vec<usize>> = Vec::new();
                for i in 0..count {
                    for j in (i + 1..count).filter(|&j| has(i, j)) {
                        ways.push(vec![i, j]);
                        for l in (j + 1..count).filter(|&l| has(i, l) && has(j, l)) {
                            ways.extend([vec![i, j, l], vec![i, l, j], vec![j, l, i]]);
                        }
                    }
                }
                for of in &ways {
                    for (face, parts, from, wide, own) in asked_of_rise(roofs, &about, of) {
                        let ([near, any], back) = lifted(roofs, p, face, parts, from, wide);
                        let little = 1e-3 * h;
                        askings += 1;
                        threes += usize::from(of.len() > 2);
                        left += usize::from(any > own + little);
                        lifts += usize::from(any > little);
                        backs += usize::from(any > little && back);
                        beyond[0] += usize::from(any > near.max(own) + little);
                        beyond[1] += usize::from(any > near + little);
                        // As the pass asks: begun from what the sheets' own triangles lift, and
                        // those of late tried first. Then with none of late, so that the tree is
                        // searched: the same; from nothing; and with a most, half way up to what
                        // there is to find.
                        let asked = roofs.rise(p, face, parts, from, [wide, own, FAR]);
                        let late = roofs.late.get();
                        let half = 0.5 * (own + near.max(own));
                        let mut answers = vec![(asked, own, FAR)];
                        for (begun, most) in [(own, FAR), (0., FAR), (own, half)] {
                            roofs.late.set([NONE; LATE]);
                            let quick = roofs.rise(p, face, parts, from, [wide, begun, most]);
                            answers.push((quick, begun, most));
                        }
                        roofs.late.set(late);
                        for (quick, begun, most) in &answers {
                            let [least, greatest] = [near, any].map(|l| l.max(*begun).min(*most));
                            if *quick < least - little {
                                less = (less.0 + 1, less.1.max((least - quick) / h));
                            }
                            if *quick > greatest + little {
                                more = (more.0 + 1, more.1.max((quick - greatest) / h));
                            }
                        }
                        let apart = (answers[0].0 - answers[1].0).abs();
                        if apart > little {
                            hangs = (hangs.0 + 1, hangs.1.max(apart / h));
                        }
                    }
                }
            }
            println!(
                "{name}: {askings} askings ({threes} with a third sheet); the sheets' own \
                 triangles leave something to find in {left}; from nothing there is something in \
                 {lifts} ({backs} times on a triangle that looks back). How often, and by how \
                 many steps at most, the search finds less than the near triangles lift \
                 {less:.3?}, more than any lifts {more:.3?}, another answer with those of late \
                 than without {hangs:.3?}. A triangle beyond the width lifts most in {beyond:?}"
            );
            found.push((askings, left, backs, [less, more]));
        });
    }
    for (askings, left, _, wrong) in &found {
        assert!(
            *askings > 3000 && *left > 1000,
            "{askings} askings, {left} with something to find: a scene that tells nothing"
        );
        assert!(wrong.iter().all(|w| w.0 == 0), "{wrong:?}");
    }
    let backs = found[1].2;
    assert!(
        backs > 100,
        "only {backs} lifts by a triangle that looks back"
    );
}

/// A place turned as `Form::turned` turns a form, or turned back from that.
fn turn(mut p: D, by: D, back: bool) -> D {
    let order = if back { [2, 1, 0] } else { [0, 1, 2] };
    for a in order {
        let angle = if back { -by[a] } else { by[a] };
        let (sin, cos) = angle.to_radians().sin_cos();
        let (i, j) = ((a + 1) % 3, (a + 2) % 3);
        (p[i], p[j]) = (cos * p[i] - sin * p[j], sin * p[i] + cos * p[j]);
    }
    p
}
/// A board with a wall of its own across it, `tall` high, from x = `foot[0]` on, the board's top at
/// y = `foot[1]`; and a block of another part across the board under the wall's foot, its top
/// `over` above the board's and turned about the foot's middle by `tilt` degrees: about x, which
/// lifts one end of it along the foot, and about z, which lifts it towards the wall. `first`:
/// whether the block is the first of the two parts.
fn footed(foot: [f64; 2], tall: f64, over: f64, tilt: [f64; 2], first: bool) -> Form {
    let [x, y] = foot;
    let board = |from, to| [[from, y - 0.6, -0.35], [to, y, 0.35]];
    let up = [[x, y, -0.35], [x + 0.5, y + tall, 0.35]];
    let walled = |form: Form| form.boxes(&[board(-1.2, x), board(x, x + 0.5), up]);
    // (The block's lower side stays where it is, and so does the grid.)
    let (low, high) = (-0.5 - y, over);
    let block = |form: Form| {
        let middle = [-0.05, 0.5 * (low + high), 0.];
        form.block(middle, [0.35, 0.5 * (high - low), 0.8], 0.)
    };
    let mut form = if first {
        walled(block(Form::default()))
    } else {
        block(walled(Form::default()))
    };
    let from = if first { 0 } else { form.points.len() - 8 };
    for p in &mut form.points[from..from + 8] {
        let [u, v, w] = turn(*p, [tilt[0], 0., tilt[1]], false);
        *p = [u + x, v + y, w];
    }
    form
}
/// Where a place lies from the middle of a wall's foot, in a form that was turned `by` after it
/// was made: how far out before the wall, how far up over the floor, and how far along the foot.
fn from_foot(p: V, foot: [f64; 2], by: D) -> V {
    let [x, y, z] = turn(p.map(f64::from), by, true);
    [foot[0] - x, y - foot[1], z].map(|v| v as f32)
}
/// The distance at a place told so, in steps.
fn at_foot(surface: &CageSurface, foot: [f64; 2], by: D, [out, up, along]: V) -> f32 {
    let p = [
        foot[0] - f64::from(out),
        foot[1] + f64::from(up),
        along.into(),
    ];
    at(surface, turn(p, by, false).map(|v| v as f32)) / surface.grid().spacing
}
/// The most that two neighbouring nodes with the surface between them differ, in steps, where
/// `which` says so of both. (A true distance changes by a step from one node to the next at most.)
fn cliff(surface: &CageSurface, which: impl Fn(V) -> bool) -> f32 {
    let grid = surface.grid();
    let (dims, h, d) = (grid.dimensions, grid.spacing, grid.distances);
    let place = |i: usize| [i % dims[0], i / dims[0] % dims[1], i / (dims[0] * dims[1])];
    let node = |i: usize| -> V { std::array::from_fn(|a| grid.origin[a] + h * place(i)[a] as f32) };
    let mut most = 0f32;
    for i in 0..d.len() {
        for (a, on) in [1, dims[0], dims[0] * dims[1]].into_iter().enumerate() {
            if place(i)[a] + 1 < dims[a]
                && (d[i] < 0.) != (d[i + on] < 0.)
                && (d[i] - d[i + on]).abs() > most * h
                && which(node(i))
                && which(node(i + on))
            {
                most = (d[i] - d[i + on]).abs() / h;
            }
        }
    }
    most
}
/// The clay in the corner at a wall's foot, under the corner's middle (`low`) or over it, a step
/// and more from wall and floor and from the middle: its cross-section in steps squared, read
/// between the nodes every half step, at three places along the foot.
fn corner(surface: &CageSurface, foot: [f64; 2], by: D, low: bool) -> f32 {
    let h = surface.grid().spacing;
    let mut sum = 0.;
    for along in [-4., 0., 4.] {
        for (far, near) in (4..=28).flat_map(|far| (2..=far - 2).map(move |near| (far, near))) {
            let [far, near] = [far, near].map(|v| 0.5 * h * v as f32);
            let (out, up) = if low { (far, near) } else { (near, far) };
            let d = at_foot(surface, foot, by, [out, up, along * h]);
            sum += (0.5 - d).clamp(0., 1.) * 0.25 / 3.;
        }
    }
    sum
}
/// As `moved`, at the nodes alone of which `which` says so.
fn moved_where(one: &CageSurface, other: &CageSurface, which: impl Fn(V) -> bool) -> f32 {
    let (a, b) = (one.grid(), other.grid());
    let aside = sq(sub(a.origin, b.origin)).sqrt();
    assert!(a.dimensions == b.dimensions && aside < 0.02 * a.spacing);
    let [nx, ny, _] = a.dimensions;
    let beside = |d: &[f32], i: usize| {
        let other = |j: Option<usize>| {
            j.and_then(|j| d.get(j))
                .is_some_and(|&e| (e < 0.) != (d[i] < 0.))
        };
        [1, nx, nx * ny]
            .iter()
            .any(|&on| other(i.checked_sub(on)) || other(Some(i + on)))
    };
    let node = |i: usize| -> V {
        let place = [i % nx, i / nx % ny, i / (nx * ny)];
        std::array::from_fn(|k| a.origin[k] + a.spacing * place[k] as f32)
    };
    (0..a.distances.len())
        .filter(|&i| (beside(a.distances, i) || beside(b.distances, i)) && which(node(i)))
        .map(|i| (a.distances[i] - b.distances[i]).abs() / a.spacing)
        .fold(0., f32::max)
}
/// Whether a place lies about the middle of a wall's foot: within 0.25 of it along the foot (the
/// walls here are 0.7 long), before the wall and over the floor (and two steps into either).
fn about_foot(p: V, foot: [f64; 2], by: D, h: f32) -> bool {
    let [out, up, along] = from_foot(p, foot, by);
    along.abs() < 0.25 && out > -2. * h && out < 0.36 && up > -2. * h && up < 0.45
}

// A wall of one part stands on that part's own floor, and another part's flat top lies in the
// floor right at the wall's foot: flush, about 0.3 of a step under it or over it, tilted by a degree
// and a half along the foot, up towards the wall or down towards it; on the grid's axes and shifted
// by parts of a step, and turned off the axes; with either part the first. The fillet between wall
// and top is whole: under the middle of the corner as over it (nine tenths as much clay under it as
// over it in the worst), and no cliff along the middle (no two neighbouring nodes across the
// surface over 1.07 steps apart). Seen failing
// - without the cure: in all ten no clay under the middle, and
//   cliffs of 3.77 to 4.94 steps;
// - on only one of the two sheets tried: the first in the five where the block
//   is the first part, the second in the other five, by the same figures;
// - on a floor before the other's top never counting, and on that with the
//   floor judged by its triangle's highest corner (a first form of the cure): with
//   the top under the floor (4.27 and 3.87), tilted along the foot (3.75; turned, 3.38 and 3.74)
//   and tilted up towards the wall (3.94).
#[test]
fn the_fillet_at_the_foot_of_a_wall_on_another_parts_top_is_whole() {
    // (Where the foot lies, the top over the floor, its tilt, the form's turn, which part is first.)
    type Case = (&'static str, [f64; 2], f64, [f64; 2], D, bool);
    let straight = [0.; 3];
    let cases: [Case; 10] = [
        ("flush", [0., 0.3], 0., [0., 0.], straight, true),
        (
            "flush, shifted",
            [0.0074, 0.3122],
            0.,
            [0., 0.],
            straight,
            false,
        ),
        (
            "under, shifted",
            [0.01, 0.305],
            -0.006,
            [0., 0.],
            straight,
            true,
        ),
        ("over", [0., 0.3], 0.006, [0., 0.], straight, false),
        (
            "tilted along the foot",
            [0., 0.3],
            0.,
            [1.5, 0.],
            straight,
            true,
        ),
        (
            "tilted up to the wall",
            [0., 0.3],
            0.,
            [0., 1.5],
            straight,
            false,
        ),
        (
            "tilted down to the wall",
            [0., 0.3],
            0.,
            [0., -1.5],
            straight,
            true,
        ),
        (
            "flush, turned",
            [0., 0.3],
            0.,
            [0., 0.],
            [20., 35., 50.],
            false,
        ),
        (
            "under, turned",
            [0., 0.3],
            -0.006,
            [0., 0.],
            [70., 10., 25.],
            true,
        ),
        (
            "tilted both ways, turned",
            [0., 0.3],
            0.,
            [1.5, -1.],
            [33., 71., 12.],
            false,
        ),
    ];
    let mut wrong = Vec::new();
    for (name, foot, over, tilt, by, first) in cases {
        let surface = footed(foot, 0.5, over, tilt, first)
            .turned(by)
            .surface(0.48);
        let h = surface.grid().spacing;
        let steep = cliff(&surface, |p| about_foot(p, foot, by, h));
        let top = [foot[0], foot[1] + over.max(0.)];
        let [low, high] = [true, false].map(|low| corner(&surface, top, by, low));
        println!(
            "{name}: {steep:.2} of a step between nodes; clay under the middle {low:.1}, over it {high:.1}"
        );
        if steep > 1.5 || high < 3. || low < 0.6 * high {
            wrong.push(name);
        }
    }
    assert!(wrong.is_empty(), "{wrong:?}");
}

// The same wall on the other part's flush top, turned off the grid's axes two ways and on the axes
// shifted by parts of a step, with either part the first: the other part moved by a ten-thousandth
// towards the wall and half as much upwards, twice, moves the fillet about the middle of the wall's
// foot by 0.004 of a step at the most. Seen failing
// - without the cure: 3.39, 3.79 and 0.20 steps. Where a node lies on the corner's middle it is as
//   near to the wall as to the floor, gets a fillet by the one and none by the other, and leaps by
//   steps; where none does, as on the axes, the half fillet still moves by a fifth of a step;
// - on only one of the two sheets tried: the first where the block is the first
//   part (3.39 and 0.20), the second where it is the second (3.79).
#[test]
fn a_hairs_move_moves_the_fillet_at_a_walls_foot_by_a_hair() {
    // (The form's turn, where the foot lies, which part is first.)
    let cases: [(D, [f64; 2], bool); 3] = [
        ([70., 10., 25.], [0., 0.3], true),
        ([33., 71., 12.], [0., 0.3], false),
        ([0.; 3], [0.0047, 0.3084], true),
    ];
    let most = cases.map(|(by, foot, first)| {
        let poses = [0., 1., 2.].map(|i| {
            let mut form = footed(foot, 0.5, 0., [0., 0.], first);
            let from = if first { 0 } else { form.points.len() - 8 };
            for p in &mut form.points[from..from + 8] {
                *p = [p[0] + 1e-4 * i, p[1] + 5e-5 * i, p[2]];
            }
            form.turned(by).surface(0.48)
        });
        let h = poses[0].grid().spacing;
        let moves = poses
            .windows(2)
            .map(|w| moved_where(&w[0], &w[1], |p| about_foot(p, foot, by, h)));
        moves.fold(0., f32::max)
    });
    println!("moves by {most:.3?} of a step");
    assert!(most.iter().all(|&m| m < 0.1), "{most:.3?}");
}

// The same again, and the other part's top sinks under the wall's floor by hundredths of a step.
// From 0.045 to 0.055 of a step under, the fillet about the middle of the foot moves by 0.03 of a
// step: a floor that lies a little before the other's top bounds no hollow over it either. From
// 0.03 to 0.04 under it moves by 0.68 and 0.69: there (between 0.035 and 0.036) the whole fillet
// grows narrower at once, with the cure and without it, but with the cure no cliff moves across the
// nodes as it does. Seen failing
// - without the cure and on only the first sheet tried: from 0.03 to 0.04
//   under, 2.37 and 3.70 steps;
// - on a floor before the other's top never counting, and on that with the
//   floor judged by its triangle's highest corner: from 0.045 to 0.055 under,
//   where the floor leaves what counts as level with the top, 3.89 and 3.65 steps.
#[test]
fn a_top_sinking_under_the_floor_at_a_walls_foot_moves_the_fillet_by_little() {
    let foot = [0., 0.3];
    let mut found = Vec::new();
    for by in [[70., 10., 25.], [33., 71., 12.]] {
        let pose = |under: f64| footed(foot, 0.5, -under, [0., 0.], true).turned(by);
        let h = pose(0.).surface(0.).grid().spacing;
        let moves = [[0.03, 0.04], [0.045, 0.055]].map(|pair| {
            let [a, b] = pair.map(|under| pose(under * f64::from(h)).surface(0.48));
            moved_where(&a, &b, |p| about_foot(p, foot, by, h))
        });
        found.push(moves);
    }
    println!("from 0.03 to 0.04 of a step under, and from 0.045 to 0.055: {found:.2?}");
    assert!(
        found.iter().all(|m| m[0] < 1.3 && m[1] < 0.3),
        "{found:.2?}"
    );
}

// What the cure leaves alone: the board of `walled` with its wall 0.15 from the block's top (nearly
// six steps), on the grid's axes and turned by 45 degrees about the wall's height. The corner at the
// wall's foot is the board's own there, and it reads as without the cure (its figures
// there: 3.1 and 2.7 steps squared of clay under the corner's middle, which is the fillet
// that runs from the block over the shared face to the wall; 1.82 and 2.00 steps of air at a place
// six steps before the wall and two over the floor). Seen failing
// - on every wall of another part taken for the side, whether or not it stands on the face
//   (a whole fillet across the gap, 9.9 and 8.7 of clay, and clay at that place, 0.13
//   deep, and 0.02 of air);
// - on how far a wall stands off a face measured between the boxes round their triangles: turned,
//   where the boxes overlap, 8.7 and 0.02 as the wider cure; on the axes it passes.
#[test]
fn a_wall_a_little_way_off_another_parts_top_keeps_the_corner_at_its_foot() {
    let foot = [0.45, 0.3];
    let found = [[0.; 3], [0., 45., 0.]].map(|by| {
        let surface = walled(foot[0]).turned(by).surface(0.48);
        let h = surface.grid().spacing;
        let under = corner(&surface, foot, by, true);
        let air = at_foot(&surface, foot, by, [6. * h, 2. * h, 0.]);
        let shared = over_shared(&surface, foot[0], by);
        println!("under the middle {under:.1} of clay, {air:.2} steps of air; shared {shared:.2}");
        [under, air]
    });
    assert!(
        found
            .iter()
            .all(|&[under, air]| under > 1.5 && under < 5. && air > 1.),
        "{found:.2?}"
    );
}
/// The most clay over the face that the board and the block of `walled` share, in steps, three
/// steps and more before the wall.
fn over_shared(surface: &CageSurface, wall: f64, by: D) -> f32 {
    let h = surface.grid().spacing;
    let steps = |from: f32, to: f32| {
        let count = ((to - from) / h) as usize;
        (0..=count).map(move |i| from + h * i as f32)
    };
    let places = steps(-1.1, wall as f32 - 3. * h)
        .flat_map(|x| steps(-0.9, 0.9).map(move |z| [x, 0.3, z]))
        .filter(|[x, _, z]| x.abs() < 0.28 || z.abs() < 0.33);
    let read = |p: V| at(surface, turn(p.map(f64::from), by, false).map(|v| v as f32));
    places.map(|p| -read(p) / h).fold(0., f32::max)
}

// Between the two: the same wall moved from the edge of the block's top to two and a quarter steps
// off it, a quarter of a step at a time. The fillet under the middle of the corner at its foot is
// whole on the edge (9.8 steps squared of clay), gone at two steps off (0.1), and goes evenly: no
// move takes more than 0.36 of it. And the fillets that the block has with the board lose nothing
// all the while (2.58 steps of clay over the shared face at the least). Seen failing
// - without the cure and on only the second sheet tried: no fillet under the
//   middle on the edge (0.0);
// - on every wall of another part taken for the side: whole at two and a quarter
//   steps off (9.7);
// - on a wall that counts in full up to a step off the face and not at all beyond,
//   and on one that is the side in full wherever it counts at all: one move
//   takes all of it (1.00 and 0.99);
// - on the wall taken for the side wherever there is one, deeper or not: the
//   block's own fillets go as the wall comes to count for little, 0.13 of a step of clay over the
//   shared face.
#[test]
fn the_fillet_at_a_walls_foot_fades_as_the_wall_leaves_the_other_parts_top() {
    let h = f64::from(walled(0.3).surface(0.).grid().spacing);
    let found: Vec<[f32; 2]> = (0..=9)
        .map(|i| {
            let wall = 0.3 + 0.25 * f64::from(i) * h;
            let surface = walled(wall).surface(0.48);
            let under = corner(&surface, [wall, 0.3], [0.; 3], true);
            [under, over_shared(&surface, wall, [0.; 3])]
        })
        .collect();
    let under: Vec<f32> = found.iter().map(|f| f[0]).collect();
    let falls = under.windows(2).map(|w| (w[0] - w[1]) / under[0]);
    let [most, least] = falls.fold([0f32; 2], |m, f| [m[0].max(f), m[1].min(f)]);
    let shared = found.iter().map(|f| f[1]).fold(f32::MAX, f32::min);
    println!("under the middle {under:.1?}: one move takes {most:.2} of it at the most");
    println!("over the shared face {shared:.2} of a step at the least");
    assert!(under[0] > 8. && under[9] < 1.5, "{under:.1?}");
    assert!(most < 0.6 && least > -0.1, "{most:.2} {least:.2}");
    assert!(shared > 2.2, "{shared:.2}");
}

// The fillet at the foot of a wall on another part's flush top runs out over the top evenly, to its
// end: read a third of a step over the top, at every step out from the wall, the depth of the clay
// bends by 0.07 of a step at the most from one place to the next, under a narrower blend and a
// wider, on the grid's axes and off them, with either part the first. Seen failing
// - on a wall looked for only half as far as a fillet reaches: the fillet stops
//   half way out in a step of its own, a bend of 0.34 to 0.64;
// - without the cure: no clay three steps before the wall (0.3 of air; with the cure 1.46 to
//   3.50 of clay), and so on only one sheet tried (the first in the three where the block is the
//   first part, the second in the one where it is the second).
#[test]
fn the_fillet_at_a_walls_foot_runs_out_evenly_over_the_other_parts_top() {
    // (The blend, how far out it is read in steps, where the foot lies, the turn, which is first.)
    type Case = (f32, usize, [f64; 2], D, bool);
    let cases: [Case; 4] = [
        (0.48, 17, [0., 0.3], [0.; 3], true),
        (0.48, 17, [0.008, 0.308], [0.; 3], false),
        (0.36, 16, [0.014, 0.314], [0.; 3], true),
        (0.36, 13, [0., 0.3], [20., 35., 50.], true),
    ];
    let found = cases.map(|(blend, far, foot, by, first)| {
        let surface = footed(foot, 0.5, 0., [0., 0.], first)
            .turned(by)
            .surface(blend);
        let h = surface.grid().spacing;
        let run: Vec<f32> = (3..=far)
            .map(|out| at_foot(&surface, foot, by, [out as f32 * h, 0.3 * h, 0.]))
            .collect();
        let bends = run.windows(3).map(|w| (w[0] - 2. * w[1] + w[2]).abs());
        [run[0], bends.fold(0., f32::max)]
    });
    println!("three steps before the wall, and the greatest bend: {found:.2?}");
    assert!(
        found.iter().all(|f| f[0] < -0.5 && f[1] < 0.15),
        "{found:.2?}"
    );
}

// Round the end of such a wall, where its foot comes to the board's side and the other part's top
// goes on past it, the fillet ends without a notch: with the top a little under the floor, tilted
// along the foot, tilted up towards the wall, and tilted both ways in a form turned off the axes, no
// two neighbouring nodes across the surface are over 1.51 steps apart there (1.64, with the forms
// shifted by parts of a step). Seen failing
// - on a face through the sheet's own nearest place taken for its other side (the
//   board's side under the floor's edge is taken for a wall, 3.08 to 3.63 steps; shifted, 2.57
//   at the least in the three forms on the axes);
// - without the cure, where the cliff along the foot runs out to the end (3.62 to 4.40), and so
//   on only one sheet tried (two of the four each) and on
//   a floor before the other's top never counting (3.62 to
//   4.27).
#[test]
fn the_fillet_at_a_walls_foot_ends_without_a_notch_at_the_walls_end() {
    type Case = (&'static str, [f64; 2], f64, [f64; 2], D, bool);
    let cases: [Case; 4] = [
        (
            "under, shifted",
            [0.01, 0.305],
            -0.006,
            [0., 0.],
            [0.; 3],
            true,
        ),
        (
            "tilted along the foot",
            [0., 0.3],
            0.,
            [1.5, 0.],
            [0.; 3],
            true,
        ),
        (
            "tilted up to the wall",
            [0., 0.3],
            0.,
            [0., 1.5],
            [0.; 3],
            false,
        ),
        (
            "tilted both ways, turned",
            [0., 0.3],
            0.,
            [1.5, -1.],
            [33., 71., 12.],
            false,
        ),
    ];
    let found = cases.map(|(name, foot, over, tilt, by, first)| {
        let surface = footed(foot, 0.5, over, tilt, first)
            .turned(by)
            .surface(0.48);
        let h = surface.grid().spacing;
        let steep = cliff(&surface, |p| {
            let [out, up, along] = from_foot(p, foot, by);
            let end = along.abs() > 0.25 && along.abs() < 0.6;
            end && out > -2. * h && out < 8. * h && up > 0.5 * h && up < 8. * h
        });
        println!("{name}: {steep:.2} of a step between nodes");
        steep
    });
    assert!(found.iter().all(|&steep| steep < 2.1), "{found:.2?}");
}

/// A board with a post in its middle, and a second part across the board, its top level with the
/// board's and reaching from x = `from` to x = `to`.
fn posted(from: f64, to: f64) -> Form {
    let (xs, zs) = ([-1.2, -0.15, 0.15, 1.2], [-0.5, -0.15, 0.15, 0.5]);
    let mut cells: Vec<[D; 2]> = Vec::new();
    for i in 0..3 {
        for k in 0..3 {
            cells.push([[xs[i], -0.3, zs[k]], [xs[i + 1], 0.3, zs[k + 1]]]);
        }
    }
    cells.push([[-0.15, 0.3, -0.15], [0.15, 0.8, 0.15]]);
    Form::default()
        .boxes(&cells)
        .boxes(&[[[from, -0.6, -0.9], [to, 0.3, 0.9]]])
}

// A post stands on its own board in the middle of another part's flush top. The fillet at its foot
// lies a little way from the hollow's curve, which runs along the top's edges, and over the level
// face between the two no fillet reaches: so the way from the curve to the foot is gone along that
// face. The post's two faces that look along the board are a mirror of each other and read alike,
// and all four have a fillet while the top's edge is near. Seen failing on fillets spread from the
// curve only through nodes that a fillet reaches: with the top's edges 0.475 to 0.485 from the
// middle the one face has its fillet (1.6 steps of clay at its foot) and the other is bare (1.3 of
// air), and from 0.49 on all four are bare where they have 1.5 to 1.7 steps of clay.
#[test]
fn a_post_on_another_parts_top_has_its_fillet_on_every_face() {
    let mut worst = (0f32, f32::MIN);
    for edge in [0.46, 0.47, 0.475, 0.48, 0.485, 0.49, 0.5] {
        let surface = posted(-edge, edge).surface(0.36);
        let h = surface.grid().spacing;
        let foot = |x: f32, z: f32| at(&surface, [x, 0.336, z]) / h;
        let feet = [
            foot(0.186, 0.),
            foot(-0.186, 0.),
            foot(0., 0.186),
            foot(0., -0.186),
        ];
        println!("edges at {edge}: {feet:.2?} steps at the four feet");
        worst.0 = worst.0.max((feet[0] - feet[1]).abs());
        worst.1 = feet.into_iter().fold(worst.1, f32::max);
    }
    assert!(
        worst.0 < 0.3,
        "the two mirrored faces differ by {} steps",
        worst.0
    );
    assert!(worst.1 < -1., "a foot with {} steps", worst.1);
}

/// While this lives, no fillet laid on this thread is narrower than so many steps of its grid;
/// after it, as narrow as is asked for.
struct Least;
impl Least {
    fn of(steps: f32) -> Self {
        super::super::set_least_round(steps);
        Self
    }
}
impl Drop for Least {
    fn drop(&mut self) {
        super::super::set_least_round(0.);
    }
}

// A host's least round (`set_least_round`), of 2.8 steps, on a post through a bar. A Junction
// blend of 0 and one of half the least round both make the grid that a blend of just 2.8 steps
// makes without it, to the bit, and so does a crossing's own width of 0 beside one of 2.8 steps; a
// blend well over it makes the grid it made; on a grid twice as fine the least round is 2.8 of
// that grid's steps; and once the host takes it back, a blend of 0 leaves the crease bare again.
// Seen failing with no least round at all and on one in the form's units and not in steps (a
// blend of 0), on one for a blend of 0 alone and on one added to the blend (half the least
// round), and on one that a crossing's own width escapes.
#[test]
fn a_least_round_is_the_narrowest_fillet_and_changes_no_wider_one() {
    let form =
        Form::default()
            .bar([0.; 3], 0, 1.2, 4, |_| 0.36)
            .bar([0.02, 0.1, 0.], 2, 1.1, 3, |_| 0.23);
    let values = |surface: &CageSurface| surface.grid().distances.to_vec();
    let upper = |at: V| at[2] > 0.;
    let bare = form.surface(0.);
    let h = bare.grid().spacing;
    let bare = values(&bare);
    let least = values(&form.surface(2.8 * h));
    let half = values(&form.surface(1.4 * h));
    let wide = values(&form.surface(0.24));
    let own = values(&form.with_own(0.24, 2.8 * h, upper));
    let fine = {
        let _finer = Finer::by(2.);
        let step = form.surface(0.).grid().spacing;
        assert!((step - 0.5 * h).abs() < 1e-6 * h, "{step} and {h}");
        values(&form.surface(2.8 * step))
    };
    // (The forms it is told apart by do differ, and the wider blend is well over the least.)
    assert!(0.24 > 2. * 2.8 * h && bare != least && half != least && own != wide);
    {
        let _least = Least::of(2.8);
        assert!(values(&form.surface(0.)) == least, "a blend of 0");
        assert!(
            values(&form.surface(1.4 * h)) == least,
            "half the least round"
        );
        assert!(values(&form.surface(0.24)) == wide, "a wider blend");
        assert!(
            values(&form.with_own(0.24, 0., upper)) == own,
            "a crossing's own width of 0"
        );
        let _finer = Finer::by(2.);
        assert!(values(&form.surface(0.)) == fine, "on a finer grid");
    }
    assert!(values(&form.surface(0.)) == bare, "taken back");
}
