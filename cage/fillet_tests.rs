//! The join, on forms built here from rounded bars that pass through each other. Each test names
//! the wrong versions it was seen to fail on.
use super::super::{crumbs::tidy, ScanBins};
use super::*;
use crate::{CageSurface, HexCage};

type D = [f64; 3];

#[derive(Default)]
struct Form {
    points: Vec<D>,
    cells: Vec<[u32; 8]>,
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
    fn surface(&self, blend: f32) -> CageSurface {
        let cage = HexCage::new(self.points.len(), &self.cells).unwrap();
        let framed = cage.subdivision().framed_triangles(&self.points, &[]);
        CageSurface::from_boundary_auto(&framed.unwrap().1, blend).unwrap()
    }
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
/// How far out from the middle, on the way `way`, the clay ends.
fn reach(surface: &CageSurface, way: V) -> f32 {
    let along = |t: f32| at(surface, way.map(|v| v * t));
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
                    reach(surface, [x, y, height])
                })
                .collect();
            for run in radii.windows(9) {
                // The cubic that fits nine even places best, by its four parts that do not touch
                // each other.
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
                // (Square to the surface, not along the way out from the middle.)
                let slope = (run[5] - run[3]) / (2. * turn * run[4]);
                let off = ((0..9).map(far).sum::<f32>() / 9. / (1. + slope * slope)).sqrt();
                worst = worst.max(off);
            }
        }
    }
    worst / h
}

// Two bars that cross squarely, then one of them with a waist at the crossing. The engine's first
// join, made pair of cells by pair of cells, reads 0.186 of a step off a smooth curve here and
// this one 0.061. Seen failing too on a fillet as wide as the two sheets' normals at each node
// say, not the hollow's own (0.087), and on sheets that end 0.7 of a blend from the curve (0.397).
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
            worst < 0.075,
            "{name}: {worst:.3} of a step off a smooth curve"
        );
    }
}

// One bar let down into another in steps of 0.005, a sixth of a step of the grid: beside what the
// plain form itself does, the joined one moves by 0.39 of a step at most. Seen failing on a fillet
// that has its whole width as soon as the bars touch (2.47 steps).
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
    let cage = HexCage::new(form.points.len(), &form.cells).unwrap();
    let framed = cage
        .subdivision()
        .framed_triangles(&form.points, &[])
        .unwrap();
    let row = |t: &crate::SurfaceTriangle| {
        std::iter::once(t.cell as f32).chain(t.points.into_iter().flatten())
    };
    framed.1.iter().flat_map(row).collect()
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
