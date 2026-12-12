//! The Hollower's core (src/hollower-panel.ts): a closed mesh made hollow,
//! its wall nowhere thinner than a chosen thickness, its inner surface as
//! true to the outer one's form or as much simpler as asked.
//!
//! Preparing samples the mesh's signed distance d (negative inside) on a
//! grid once (`distances`; inside and outside from oriented crossings along
//! Z, as conversions decide them, volume.rs). Any wall after that is quick.
//! For thickness t and simplicity radius r the cavity is where M < -t, with
//! M the distance smoothed above itself:
//!     M = d, then four times M = max(lowpass(M), d),
//! - the low-pass averages M (the four together about a Gaussian of width
//!   r / 2), so the cavity's surface keeps the outer surface's larger forms
//!   and leaves out details smaller than r: a ridge outside leaves the wall
//!   thicker under it rather than a ridge inside; a groove outside, a smooth
//!   swelling of the wall rather than a groove inside. It is made so that a
//!   smooth form keeps its size: a plain blur would shrink a round cavity;
//! - the max with d keeps M at or above d, so every point of the cavity lies
//!   at least t inside the outer surface: no wall is thinner than t,
//!   simplicity only ever takes from the cavity, and repeating it lets the
//!   smoothed surface meet the exact offset without a crease.
//!
//! Where the wall stays t thick (no simplicity, or a flat face) the cavity's
//! surface is the outer one offset by t. It is meshed by the SDF mesher's
//! marching tetrahedra (sdf.rs), closed and manifold, wound to face into the
//! cavity, on exact distances where it passes (`Hollow::refine`); pockets of
//! cavity too small to matter are left solid. The outer triangles as they
//! came and the inner surface make the hollow mesh, which the caller checks
//! for printing; one that does not pass can go through Mesh Master's
//! cleaning (meshmaster.rs).
//!
//! Measured (native, the test machine): a ball of 131k triangles on 3.9
//! million samples prepares in 1.8 s; an inner surface takes 0.2 s on the
//! coarse grid (while a slider moves) and 0.5 to 2 s on the full one (the
//! first at a new thickness makes its distances exact); the hollow mesh
//! 1.2 s, and it passes the print check (1.7 s) as it comes.
use crate::meshmaster;
use crate::sdf::{mesh_lattice_faces, Lattice};
use crate::volume::{clear_error, report_error, Error, Surface};
use std::cell::RefCell;

/// Inputs larger than this are refused (as Mesh Master refuses them).
pub const MAX_TRIANGLES: usize = 2_000_000;
/// Samples in the grid at most (the SDF mesher meshes up to 8 million cells).
pub const MAX_SAMPLES: usize = 8_000_000;
/// Samples outside the mesh's bounds on every side.
const PAD: usize = 3;
/// Grids larger than this also keep every other sample, for previews while
/// a slider moves.
const COARSE_ABOVE: usize = 400_000;
/// Samples less than this far (in steps) inside the cavity count as wall:
/// a crossing then never lands within about a twentieth of an edge of a
/// sample, where marching tetrahedra would leave a cluster of specks that
/// fold over each other in single precision. The wall only gains by it, by
/// at most this much. (In the tests crossings appear below 0.03.)
const MARGIN: f64 = 0.1;
/// Rounds of smoothing, each followed by the max with the exact distance.
const ROUNDS: usize = 4;

fn error(code: i32, message: &'static str) -> Error {
    Error { code, message }
}

/// Phase timings on stderr, for profiling natively (`HOLLOW_TIMING=1`).
#[cfg(not(target_arch = "wasm32"))]
fn phase(label: &str, since: &mut std::time::Instant) {
    if std::env::var_os("HOLLOW_TIMING").is_some() {
        eprintln!("    {label}: {:.1} ms", since.elapsed().as_secs_f64() * 1e3);
    }
    *since = std::time::Instant::now();
}
#[cfg(target_arch = "wasm32")]
fn phase(_: &str, _: &mut ()) {}
#[cfg(not(target_arch = "wasm32"))]
fn clock() -> std::time::Instant {
    std::time::Instant::now()
}
#[cfg(target_arch = "wasm32")]
fn clock() {}

/// One spacing of the grid: the full one, or every other sample.
struct Level {
    dims: [usize; 3],
    /// Steps of the full grid between samples (1 or 2).
    stride: usize,
    distance: Vec<f32>,
    /// Which distances are exact (the rest came from sweeps: never too
    /// short, rarely a little long). Kept for the full grid only.
    exact: Vec<bool>,
    /// The smoothed distance last made, with its radius (world units).
    smooth: Option<(f64, Vec<f32>)>,
    /// That field blurred a little more, for shading only (the full grid's,
    /// made from the coarse one's): see `Hollow::inner`.
    shade: Option<(f64, Vec<f32>)>,
}

impl Level {
    fn index(&self, x: usize, y: usize, z: usize) -> usize {
        (z * self.dims[1] + y) * self.dims[0] + x
    }
}

/// A prepared mesh: its surface, its triangles and the sampled distance.
pub struct Hollow {
    surface: Surface,
    /// The outer triangles, welded where positions are equal.
    outer: (Vec<f32>, Vec<u32>),
    /// Whether the outer triangles were cleaned (see `prepare`), and
    /// whether they pass the print check by themselves (None: not checked).
    cleaned: bool,
    passes: Option<bool>,
    origin: [f64; 3],
    step: f64,
    levels: Vec<Level>,
    /// The largest distance inside found at a sample.
    deepest: f64,
    /// The last full-detail inner surface (welded) and its cavities, with
    /// its thickness and radius: what `finish` hands out next.
    last: Option<(f64, f64, Welded, usize)>,
    /// What `warm` has listed to make exact, and how far it has got.
    warming: Option<Warming>,
}

struct Warming {
    thickness: f64,
    radius: f64,
    list: Vec<u32>,
    next: usize,
}

/// An inner surface: welded corners with their normals, each corner's wall
/// thickness (from the grid), three corners per triangle.
pub struct Inner {
    pub positions: Vec<f32>,
    pub normals: Vec<f32>,
    pub walls: Vec<f32>,
    pub index: Vec<u32>,
    /// The thinnest wall at a corner, from the grid (infinity without one).
    pub thinnest: f64,
    /// Cavities kept, and pockets too small to keep.
    pub cavities: usize,
    pub pockets: usize,
}

/// A hollow mesh ready to hand out: cleaned positions and triangles.
pub struct Finished {
    pub positions: Vec<f32>,
    pub index: Vec<u32>,
    /// Triangles of the inner surface (before any cleaning).
    pub inner: usize,
    /// Whether Mesh Master's cleaning ran, and the slivers under its angle
    /// and crossings it left.
    pub cleaned: bool,
    pub unfixed: u32,
    pub tangled: u32,
    /// The print check tolerance cleaning tested at (0 without cleaning:
    /// the mesh's own).
    pub tolerance: f64,
    /// The thinnest wall at a corner of the inner surface, measured exactly.
    pub thinnest: f64,
}

/// The thickness meshed for a wall `thickness` on samples `step` apart: a
/// little more, by the most linear interpolation can overstate a distance
/// near an inside corner of the outer surface (see `Hollow::cavity`).
fn effective(thickness: f64, step: f64) -> f64 {
    thickness + (3. * step * step / (8. * thickness)).min(step / 2.)
}

/// The grid step for `extent` within `samples`, and the samples per axis.
fn plan(extent: [f64; 3], samples: usize) -> Option<(f64, [usize; 3])> {
    let padding = (2 * PAD + 1) as f64;
    let count = |step: f64| extent.map(|e| (e / step).ceil() + padding);
    let fits = |step: f64| count(step).iter().product::<f64>() <= samples as f64;
    let largest = extent.iter().copied().fold(0., f64::max);
    let mut step = (extent.iter().product::<f64>() / samples as f64)
        .cbrt()
        .max(largest / 4096.);
    if !(step.is_finite() && step > 0.) {
        return None;
    }
    while !fits(step) {
        step *= 1.01;
    }
    Some((step, count(step).map(|n| n as usize)))
}

/// Exact distances from this far (in steps) from the surface; sweeps find
/// the rest.
const BAND: f64 = 1.5;
const NO_TRIANGLE: u32 = u32::MAX;

/// The signed distance at every sample (negative inside), and the deepest
/// inside. Inside is decided by oriented crossings along Z (one ray per
/// column). Samples near the surface find their nearest triangle exactly
/// (a BVH query), skipping blocks far from it; then sweeps along each axis,
/// both ways and twice over, offer each sample its neighbours' nearest
/// triangles, measured exactly from it, and it keeps the nearest. A query
/// from deep inside must rule out every triangle nearer than its answer,
/// which takes the longer the deeper it is; a sweep's offer costs one
/// triangle. Every distance found is to a real triangle, so none is too
/// short; one is long where a sample's nearest triangle is never offered to
/// it, as where triangles are smaller than the grid (by about a hundredth
/// of a step on average, at worst most of one). The full grid's samples
/// next to an inner surface are made exact before it is meshed
/// (`Hollow::refine`).
fn distances(
    surface: &Surface,
    origin: [f64; 3],
    step: f64,
    dims: [usize; 3],
) -> Result<(Vec<f32>, Vec<bool>, f64), Error> {
    let count = dims.iter().product::<usize>();
    let (nx, plane) = (dims[0], dims[0] * dims[1]);
    let point = |x: usize, y: usize, z: usize| {
        [
            origin[0] + x as f64 * step,
            origin[1] + y as f64 * step,
            origin[2] + z as f64 * step,
        ]
    };
    let memory = || error(2, "Not enough memory to hollow at this detail.");
    let mut inside: Vec<bool> = Vec::new();
    inside.try_reserve_exact(count).map_err(|_| memory())?;
    inside.resize(count, false);
    let mut hits = Vec::new();
    for y in 0..dims[1] {
        for x in 0..nx {
            let [px, py, _] = point(x, y, 0);
            // Irrational offsets keep the ray off edges without moving
            // samples, as conversions scan (volume.rs).
            if !surface.crossings(
                px + step * 1.414213562e-7,
                py + step * 1.732050808e-7,
                &mut hits,
            ) && !surface.crossings(
                px + step * 2.236067977e-7,
                py + step * 2.645751311e-7,
                &mut hits,
            ) {
                return Err(error(1, "The surface crosses itself or touches along a line, so its inside is unclear. Repair Mesh, or Convert to SDF, first."));
            }
            let (mut next, mut winding) = (0, 0);
            for z in 0..dims[2] {
                let pz = origin[2] + z as f64 * step;
                while next < hits.len() && hits[next].0 < pz {
                    winding += hits[next].1;
                    next += 1;
                }
                inside[z * plane + y * nx + x] = winding != 0;
            }
        }
    }
    let mut nearest: Vec<u32> = Vec::new();
    let mut distance: Vec<f32> = Vec::new();
    nearest.try_reserve_exact(count).map_err(|_| memory())?;
    distance.try_reserve_exact(count).map_err(|_| memory())?;
    nearest.resize(count, NO_TRIANGLE);
    distance.resize(count, f32::INFINITY);
    // The band: samples within BAND steps of a triangle. A block of 8^3
    // samples whose centre has no triangle within the band and its
    // half-diagonal has none.
    let band = BAND * step;
    let reach = band + 3.5 * step * 3f64.sqrt() + step * 1e-3;
    for bz in 0..dims[2].div_ceil(8) {
        for by in 0..dims[1].div_ceil(8) {
            for bx in 0..nx.div_ceil(8) {
                let centre =
                    [0, 1, 2].map(|a| origin[a] + ([bx, by, bz][a] as f64 * 8. + 3.5) * step);
                if surface.clear(centre, reach) {
                    continue;
                }
                for z in bz * 8..(bz * 8 + 8).min(dims[2]) {
                    for y in by * 8..(by * 8 + 8).min(dims[1]) {
                        for x in bx * 8..(bx * 8 + 8).min(nx) {
                            if let Some((t, d)) = surface.nearest(point(x, y, z), band) {
                                let i = z * plane + y * nx + x;
                                nearest[i] = t;
                                distance[i] = d as f32;
                            }
                        }
                    }
                }
            }
        }
    }
    // Sweeps: sample i is offered neighbour j's triangle.
    let mut offer = |i: usize, j: usize, p: [f64; 3]| {
        let t = nearest[j];
        if t != NO_TRIANGLE && t != nearest[i] {
            let d = surface.distance_to(p, t) as f32;
            if d < distance[i] {
                nearest[i] = t;
                distance[i] = d;
            }
        }
    };
    for _ in 0..2 {
        for z in 0..dims[2] {
            for y in 0..dims[1] {
                let row = z * plane + y * nx;
                for x in 1..nx {
                    offer(row + x, row + x - 1, point(x, y, z));
                }
                for x in (0..nx - 1).rev() {
                    offer(row + x, row + x + 1, point(x, y, z));
                }
            }
        }
        for z in 0..dims[2] {
            for y in 1..dims[1] {
                for x in 0..nx {
                    let i = z * plane + y * nx + x;
                    offer(i, i - nx, point(x, y, z));
                }
            }
            for y in (0..dims[1] - 1).rev() {
                for x in 0..nx {
                    let i = z * plane + y * nx + x;
                    offer(i, i + nx, point(x, y, z));
                }
            }
        }
        for z in 1..dims[2] {
            for y in 0..dims[1] {
                for x in 0..nx {
                    let i = z * plane + y * nx + x;
                    offer(i, i - plane, point(x, y, z));
                }
            }
        }
        for z in (0..dims[2] - 1).rev() {
            for y in 0..dims[1] {
                for x in 0..nx {
                    let i = z * plane + y * nx + x;
                    offer(i, i + plane, point(x, y, z));
                }
            }
        }
    }
    // The band's distances are exact.
    let exact: Vec<bool> = nearest
        .iter()
        .zip(&distance)
        .map(|(&t, &d)| t != NO_TRIANGLE && (d as f64) < band)
        .collect();
    drop(nearest);
    let mut deepest = 0f64;
    for z in 0..dims[2] {
        for y in 0..dims[1] {
            for x in 0..nx {
                let i = z * plane + y * nx + x;
                // A surface reaches every sample through the sweeps; ask the
                // BVH should one ever be missed.
                if !distance[i].is_finite() {
                    distance[i] = surface.distance(point(x, y, z), f64::INFINITY) as f32;
                }
                if inside[i] {
                    deepest = deepest.max(distance[i] as f64);
                    distance[i] = -distance[i];
                }
            }
        }
    }
    Ok((distance, exact, deepest))
}

/// Prepares `xyz` (nine floats per triangle, closed and consistently wound)
/// on a grid of at most `samples` samples. With `clean`, triangles that do
/// not pass the print check are cleaned as Mesh Master cleans (no angle
/// under it that it can fix) first, so the outer surface of every hollow
/// mesh made from them passes as it is; the distances are the cleaned
/// surface's.
pub fn prepare(xyz: &[f32], samples: usize, clean: Option<f64>) -> Result<Hollow, Error> {
    if xyz.is_empty() || !xyz.len().is_multiple_of(9) {
        return Err(error(
            1,
            "These triangles cannot be read: not whole triangles.",
        ));
    }
    if xyz.len() / 9 > MAX_TRIANGLES {
        return Err(error(
            2,
            "Too many triangles to hollow (2 million at most).",
        ));
    }
    let mut since = clock();
    let (mut cleaned, mut passes) = (None, None);
    if let Some(min_angle) = clean {
        let check = |xyz: &[f32]| {
            crate::printcheck::check(xyz, None, 1.).is_some_and(|report| report.passes())
        };
        passes = Some(check(xyz));
        if passes == Some(false) {
            // Kept only when cleaning undid every crossing; otherwise the
            // triangles stay as they came, and the print check says why.
            if let Ok(done) = meshmaster::cleaned(xyz, None, meshmaster::Options { min_angle }) {
                if done.tangled == 0 {
                    let (positions, index) = done.mesh(done.base);
                    let soup = index
                        .iter()
                        .flat_map(|&v| positions[v as usize * 3..v as usize * 3 + 3].to_vec())
                        .collect::<Vec<f32>>();
                    passes = Some(check(&soup));
                    cleaned = Some(soup);
                }
            }
        }
    }
    phase("prepare: check and clean the outer", &mut since);
    let outer = cleaned.as_deref().unwrap_or(xyz);
    let surface = Surface::new(outer)?;
    phase("prepare: surface (validate, BVH)", &mut since);
    let extent = [0, 1, 2].map(|a| surface.max[a] - surface.min[a]);
    let (step, dims) = plan(extent, samples.clamp(4096, MAX_SAMPLES))
        .ok_or(error(1, "These triangles have no size to hollow."))?;
    let origin = [0, 1, 2].map(|a| surface.min[a] - PAD as f64 * step);
    let count = dims.iter().product::<usize>();
    let (distance, exact, deepest) = distances(&surface, origin, step, dims)?;
    phase("prepare: distances", &mut since);
    let full = Level {
        dims,
        stride: 1,
        distance,
        exact,
        smooth: None,
        shade: None,
    };
    let mut levels = vec![full];
    if count > COARSE_ABOVE {
        let full = &levels[0];
        let dims = full.dims.map(|n| n.div_ceil(2));
        let mut distance = Vec::with_capacity(dims.iter().product());
        for z in 0..dims[2] {
            for y in 0..dims[1] {
                for x in 0..dims[0] {
                    distance.push(full.distance[full.index(2 * x, 2 * y, 2 * z)]);
                }
            }
        }
        levels.push(Level {
            dims,
            stride: 2,
            distance,
            exact: Vec::new(),
            smooth: None,
            shade: None,
        });
    }
    Ok(Hollow {
        surface,
        outer: weld(outer),
        cleaned: cleaned.is_some(),
        passes,
        origin,
        step,
        levels,
        deepest,
        last: None,
        warming: None,
    })
}

/// Variance of an extended box filter of radius `rho` samples: weight one
/// out to `floor(rho)`, then `rho - floor(rho)` (Gwosdek et al., 2012), so
/// the width changes continuously.
fn box_variance(rho: f64) -> f64 {
    let k = rho.floor();
    let a = rho - k;
    (k * (k + 1.) * (2. * k + 1.) / 3. + 2. * a * (k + 1.) * (k + 1.)) / (2. * k + 1. + 2. * a)
}

/// The box radius whose variance is `variance` (samples squared).
fn box_radius(variance: f64) -> f64 {
    let (mut low, mut high) = (0., variance.sqrt() * 2. + 2.);
    for _ in 0..60 {
        let middle = (low + high) / 2.;
        if box_variance(middle) < variance {
            low = middle;
        } else {
            high = middle;
        }
    }
    (low + high) / 2.
}

/// One extended box pass along `axis` from `from` into `to`. Past the
/// grid's ends a line continues straight (reflected through its end
/// sample), so a blur keeps a field that grows outward as it is; holding
/// the last sample instead would read a distance as levelling off there.
/// Lines along Y and Z run side by side over contiguous rows (`sums` holds a
/// running sum per row element), so every pass reads memory in order.
fn blur_axis(
    from: &[f32],
    to: &mut [f32],
    dims: [usize; 3],
    axis: usize,
    rho: f64,
    sums: &mut Vec<f64>,
) {
    let k = rho.floor() as usize;
    let a = rho - k as f64;
    let norm = 1. / (2. * k as f64 + 1. + 2. * a);
    let n = dims[axis];
    // (lines side by side, their stride, blocks of them, the blocks' stride)
    let (width, stride, blocks, apart) = match axis {
        0 => (1, 1, dims[1] * dims[2], dims[0]),
        1 => (dims[0], dims[0], dims[2], dims[0] * dims[1]),
        _ => (dims[0] * dims[1], dims[0] * dims[1], 1, 0),
    };
    let last = n as isize - 1;
    // Sample j of a line as w0 * row r0 + w1 * row r1 (rows along the line).
    let tap = |j: isize| -> (usize, f64, usize, f64) {
        if j < 0 {
            (0, 2., (-j).min(last) as usize, -1.)
        } else if j > last {
            (last as usize, 2., (2 * last - j).max(0) as usize, -1.)
        } else {
            (j as usize, 1., j as usize, 0.)
        }
    };
    for block in 0..blocks {
        let base = block * apart;
        let row = |r: usize| base + r * stride;
        let value = |(r0, w0, r1, w1): (usize, f64, usize, f64), e: usize| {
            w0 * from[row(r0) + e] as f64 + w1 * from[row(r1) + e] as f64
        };
        sums.clear();
        sums.resize(width, 0.);
        for j in -(k as isize)..=k as isize {
            let t = tap(j);
            for (e, sum) in sums.iter_mut().enumerate() {
                *sum += value(t, e);
            }
        }
        for i in 0..n as isize {
            let out = base + i as usize * stride;
            let (b, f, l) = (i - k as isize - 1, i + k as isize + 1, i - k as isize);
            if b >= 0 && f <= last {
                // Inside the line: plain reads.
                let (before, after, leaving) = (row(b as usize), row(f as usize), row(l as usize));
                let (from_before, from_after, from_leaving) = (
                    &from[before..before + width],
                    &from[after..after + width],
                    &from[leaving..leaving + width],
                );
                for (e, (o, sum)) in to[out..out + width]
                    .iter_mut()
                    .zip(sums.iter_mut())
                    .enumerate()
                {
                    let next = from_after[e] as f64;
                    *o = ((*sum + a * (from_before[e] as f64 + next)) * norm) as f32;
                    *sum += next - from_leaving[e] as f64;
                }
                continue;
            }
            let (before, after, leaving) = (tap(b), tap(f), tap(l));
            for e in 0..width {
                let sum = sums[e];
                let next = value(after, e);
                to[out + e] = ((sum + a * (value(before, e) + next)) * norm) as f32;
                sums[e] = sum + next - value(leaving, e);
            }
        }
    }
}

/// `field` blurred by two box passes along each axis (a tent, whose
/// frequency response never goes negative), through `spare`.
fn tent(field: &mut [f32], spare: &mut [f32], dims: [usize; 3], rho: f64, sums: &mut Vec<f64>) {
    for axis in 0..3 {
        if dims[axis] > 1 {
            blur_axis(field, spare, dims, axis, rho, sums);
            blur_axis(spare, field, dims, axis, rho, sums);
        }
    }
}

/// `distance` smoothed above itself at scale `radius` (world units), samples
/// `step` apart. Each round takes a low-pass of M, twice a tent less the
/// tent of that: a plain blur of a distance moves its level sets by their
/// curvature (a round cavity shrinks), and this cancels that to second order
/// while still removing details (its response, 1 - (1 - s)^2 for the tent's
/// s, runs from 1 to 0 and never past either). Then the max with the exact
/// distance.
fn smoothed(distance: &[f32], dims: [usize; 3], radius: f64, step: f64) -> Vec<f32> {
    // The rounds' widths add up (in variance) to radius / 2 where nothing
    // holds them back; split over rounds, each departs less from a curved
    // distance, so a round cavity keeps its size better.
    let sigma = radius / 2. / step / (ROUNDS as f64).sqrt();
    // A tent of two boxes has twice a box's variance.
    let rho = box_radius(sigma * sigma / 2.);
    let n = distance.len();
    let mut field = distance.to_vec();
    let (mut once, mut twice, mut spare) = (vec![0f32; n], vec![0f32; n], vec![0f32; n]);
    let mut sums = Vec::new();
    for _ in 0..ROUNDS {
        once.copy_from_slice(&field);
        tent(&mut once, &mut spare, dims, rho, &mut sums);
        twice.copy_from_slice(&once);
        tent(&mut twice, &mut spare, dims, rho, &mut sums);
        for i in 0..n {
            field[i] = (2. * once[i] - twice[i]).max(distance[i]);
        }
    }
    field
}

/// The coarse level's smoothed field at every sample of the full one
/// (trilinear between coarse samples, which sit on the full grid's even
/// ones), and never below the full level's distance there.
fn upsampled(coarse: &Level, full: &Level) -> Vec<f32> {
    let field = &coarse.smooth.as_ref().expect("a smoothed coarse field").1;
    let [cx, cy, cz] = coarse.dims;
    // Coarse samples either side of a full index, and the weight of the upper.
    let span = |i: usize, n: usize| {
        (
            i / 2,
            i.div_ceil(2).min(n - 1),
            if i % 2 == 1 { 0.5f32 } else { 0. },
        )
    };
    let mut out = Vec::with_capacity(full.distance.len());
    for z in 0..full.dims[2] {
        let (z0, z1, wz) = span(z, cz);
        for y in 0..full.dims[1] {
            let (y0, y1, wy) = span(y, cy);
            for x in 0..full.dims[0] {
                let (x0, x1, wx) = span(x, cx);
                let at = |x: usize, y: usize, z: usize| field[(z * cy + y) * cx + x];
                let lerp = |a: f32, b: f32, w: f32| a + (b - a) * w;
                let low = lerp(
                    lerp(at(x0, y0, z0), at(x1, y0, z0), wx),
                    lerp(at(x0, y1, z0), at(x1, y1, z0), wx),
                    wy,
                );
                let high = lerp(
                    lerp(at(x0, y0, z1), at(x1, y0, z1), wx),
                    lerp(at(x0, y1, z1), at(x1, y1, z1), wx),
                    wy,
                );
                let i = out.len();
                out.push(lerp(low, high, wz).max(full.distance[i]));
            }
        }
    }
    out
}

impl Hollow {
    /// Samples per axis, the step, the first sample and the deepest point.
    pub fn info(&self) -> ([usize; 3], f64, [f64; 3], f64) {
        (self.levels[0].dims, self.step, self.origin, self.deepest)
    }
    pub fn bounds(&self) -> ([f64; 3], [f64; 3]) {
        (self.surface.min, self.surface.max)
    }
    pub fn has_coarse(&self) -> bool {
        self.levels.len() > 1
    }
    /// `field` (samples of level `l`) at `p`, trilinear (outside the grid,
    /// the nearest sample's).
    fn sample(&self, l: usize, field: &[f32], p: [f64; 3]) -> f64 {
        let level = &self.levels[l];
        let step = self.step * level.stride as f64;
        let mut base = [0usize; 3];
        let mut t = [0f64; 3];
        for axis in 0..3 {
            let g = ((p[axis] - self.origin[axis]) / step).clamp(0., (level.dims[axis] - 1) as f64);
            let i = (g.floor() as usize).min(level.dims[axis].saturating_sub(2));
            base[axis] = i;
            t[axis] = (g - i as f64).clamp(0., 1.);
        }
        let mut sum = 0.;
        for corner in 0..8 {
            let o = [corner & 1, (corner >> 1) & 1, (corner >> 2) & 1];
            let mut weight = 1.;
            let mut at = [0usize; 3];
            for axis in 0..3 {
                let step_in = (level.dims[axis] > 1) as usize * o[axis];
                at[axis] = base[axis] + step_in;
                weight *= if o[axis] == 1 { t[axis] } else { 1. - t[axis] };
            }
            sum += weight * field[level.index(at[0], at[1], at[2])] as f64;
        }
        sum
    }
    /// The field level `l` meshes for `radius`: its smoothed distance, or
    /// the distance itself.
    fn field(&self, l: usize, radius: f64) -> &[f32] {
        let level = &self.levels[l];
        match &level.smooth {
            Some((r, field)) if *r == radius && radius >= self.step * level.stride as f64 * 0.5 => {
                field
            }
            _ => &level.distance,
        }
    }
    /// Makes exact the full grid's distances at every corner of every cell
    /// the cavity's surface crosses (where the field meshed, the smoothed
    /// one when `smooth`, is at most -`depth` - `floor` at some corners and
    /// not at others, as the mesher will see it), and keeps the smoothed
    /// field at or above every exact distance. Swept distances can be a
    /// little long, which would put the cavity a little too near the outer
    /// surface there; exact ones keep the wall's promise. A corner whose
    /// swept distance looks far from the surface can still be a crossed
    /// cell's (it was too long), so cells, not distances, decide.
    /// At most `budget` new exact distances; returns how many it made and
    /// whether that finished the job.
    fn refine(&mut self, smooth: bool, depth: f32, floor: f32, budget: usize) -> (usize, bool) {
        let step = self.step;
        let (surface, origin) = (&self.surface, self.origin);
        let level = &mut self.levels[0];
        let dims = level.dims;
        let Level {
            distance,
            exact,
            smooth: smoothed,
            ..
        } = level;
        let mut field = match (smooth, smoothed.as_mut()) {
            (true, Some((_, field))) => Some(field),
            _ => None,
        };
        // Distances made exact since the field was smoothed bound it too.
        if let Some(field) = field.as_deref_mut() {
            for ((m, &d), &e) in field.iter_mut().zip(distance.iter()).zip(exact.iter()) {
                if e {
                    *m = m.max(d);
                }
            }
        }
        let (nx, plane) = (dims[0], dims[0] * dims[1]);
        let corners = [
            0,
            1,
            nx,
            nx + 1,
            plane,
            plane + 1,
            plane + nx,
            plane + nx + 1,
        ];
        let mut queued = vec![false; distance.len()];
        let mut done = 0;
        loop {
            let mut near = Vec::new();
            {
                let values: &[f32] = field.as_deref().unwrap_or(distance);
                let cavity = |i: usize| values[i] + depth <= -floor;
                for z in 0..dims[2] - 1 {
                    for y in 0..dims[1] - 1 {
                        for x in 0..nx - 1 {
                            let i = z * plane + y * nx + x;
                            let first = cavity(i);
                            if corners[1..].iter().all(|&c| cavity(i + c) == first) {
                                continue;
                            }
                            for &c in &corners {
                                if !exact[i + c] && !queued[i + c] {
                                    queued[i + c] = true;
                                    near.push(i + c);
                                }
                            }
                        }
                    }
                }
            }
            if near.is_empty() {
                return (done, true);
            }
            for i in near {
                if done == budget {
                    return (done, false);
                }
                done += 1;
                let (x, y, z) = (i % nx, i / nx % dims[1], i / plane);
                let p = [
                    origin[0] + x as f64 * step,
                    origin[1] + y as f64 * step,
                    origin[2] + z as f64 * step,
                ];
                // The swept distance is never too short: a bound for the query.
                let swept = distance[i];
                let d = surface.distance(p, swept.abs() as f64 * (1. + 1e-6) + step * 1e-9) as f32;
                let signed = if swept < 0. { -d } else { d };
                distance[i] = signed;
                exact[i] = true;
                if let Some(field) = field.as_deref_mut() {
                    field[i] = field[i].max(signed);
                }
            }
        }
    }

    /// Makes distances exact ahead of a slider: the corners of the cells
    /// that walls up to four steps either side of `thickness` would cross
    /// (with `radius`'s smoothed field, once it is made), nearest walls
    /// first, at most `budget` of them. The first call lists them, in one
    /// pass over the grid; later ones work down the list. Returns how many
    /// it made: 0 when the list is done, or the field for `radius` is not
    /// made yet. Best effort: the refinement before meshing still checks
    /// every crossed cell (`refine`), so nothing depends on what this did.
    pub fn warm(&mut self, thickness: f64, radius: f64, budget: usize) -> usize {
        let step = self.step;
        let smooth = radius >= step * 0.5;
        if smooth
            && self.levels[0]
                .smooth
                .as_ref()
                .is_none_or(|(r, _)| *r != radius)
        {
            return 0;
        }
        if self
            .warming
            .as_ref()
            .is_none_or(|w| w.thickness != thickness || w.radius != radius)
        {
            let level = &self.levels[0];
            let values: &[f32] = match (&level.smooth, smooth) {
                (Some((_, field)), true) => field,
                _ => &level.distance,
            };
            let floor = MARGIN * step;
            // The cavity of a wall t is where values <= -(effective t) - floor.
            let level_of = |t: f64| (-(effective(t.max(step), step)) - floor) as f32;
            let (deep, shallow) = (
                level_of(thickness + 4. * step),
                level_of(thickness - 4. * step),
            );
            let here = level_of(thickness);
            let dims = level.dims;
            let (nx, plane) = (dims[0], dims[0] * dims[1]);
            let corners = [
                0,
                1,
                nx,
                nx + 1,
                plane,
                plane + 1,
                plane + nx,
                plane + nx + 1,
            ];
            let mut listed = vec![false; values.len()];
            let mut list = Vec::new();
            for z in 0..dims[2] - 1 {
                for y in 0..dims[1] - 1 {
                    for x in 0..nx - 1 {
                        let i = z * plane + y * nx + x;
                        let (mut low, mut high) = (f32::INFINITY, f32::NEG_INFINITY);
                        for &c in &corners {
                            low = low.min(values[i + c]);
                            high = high.max(values[i + c]);
                        }
                        // Some level in the window falls within the cell's range.
                        if high < deep || low > shallow {
                            continue;
                        }
                        for &c in &corners {
                            if !level.exact[i + c] && !listed[i + c] {
                                listed[i + c] = true;
                                list.push((i + c) as u32);
                            }
                        }
                    }
                }
            }
            // Nearest walls first, by bands of half a step; within a band in
            // grid order, so neighbouring queries share what the BVH holds.
            let band = |i: u32| ((values[i as usize] - here).abs() as f64 / (step * 0.5)) as u32;
            list.sort_by_key(|&i| (band(i), i));
            self.warming = Some(Warming {
                thickness,
                radius,
                list,
                next: 0,
            });
        }
        let (surface, origin) = (&self.surface, self.origin);
        let warming = self.warming.as_mut().expect("listed above");
        let Level {
            dims,
            distance,
            exact,
            smooth: smoothed,
            ..
        } = &mut self.levels[0];
        let mut field = match (smooth, smoothed.as_mut()) {
            (true, Some((_, field))) => Some(field),
            _ => None,
        };
        let (nx, plane) = (dims[0], dims[0] * dims[1]);
        let mut made = 0;
        while made < budget && warming.next < warming.list.len() {
            let i = warming.list[warming.next] as usize;
            warming.next += 1;
            if exact[i] {
                continue;
            }
            let (x, y, z) = (i % nx, i / nx % dims[1], i / plane);
            let p = [
                origin[0] + x as f64 * step,
                origin[1] + y as f64 * step,
                origin[2] + z as f64 * step,
            ];
            let swept = distance[i];
            let d = surface.distance(p, swept.abs() as f64 * (1. + 1e-6) + step * 1e-9) as f32;
            let signed = if swept < 0. { -d } else { d };
            distance[i] = signed;
            exact[i] = true;
            if let Some(field) = field.as_deref_mut() {
                field[i] = field[i].max(signed);
            }
            made += 1;
        }
        made
    }

    /// The cavity's surface, welded (marching tetrahedra; see `Welded`),
    /// for `thickness` and `radius` on level `l`, small pockets left out.
    fn cavity(
        &mut self,
        thickness: f64,
        radius: f64,
        l: usize,
    ) -> Result<(Welded, usize, usize), Error> {
        if !(thickness.is_finite() && thickness > 0.) || !(radius.is_finite() && radius >= 0.) {
            return Err(error(
                1,
                "Give a wall thickness above zero and a simplicity radius of zero or more.",
            ));
        }
        let step = self.step * self.levels[l].stride as f64;
        let mut since = clock();
        // Under half a sample of smoothing changes nothing worth the time.
        let smooth = radius >= step * 0.5;
        let stale = |level: &Level| level.smooth.as_ref().is_none_or(|(r, _)| *r != radius);
        if smooth && stale(&self.levels[l]) {
            if l == 0 && self.has_coarse() {
                // Smoothed on the coarse grid (an eighth of the samples)
                // and brought up: the smoothed field changes slowly by
                // design, and the max with the full grid's own distances
                // keeps it at or above them.
                if stale(&self.levels[1]) {
                    let coarse = &mut self.levels[1];
                    coarse.smooth = Some((
                        radius,
                        smoothed(&coarse.distance, coarse.dims, radius, step * 2.),
                    ));
                }
                let field = upsampled(&self.levels[1], &self.levels[0]);
                // Brought up linearly, its slope changes at every coarse
                // sample, and where it meets the exact distance it creases:
                // both far under a sample in the surface, both plain in its
                // shading. Normals come from a copy blurred over a sample.
                let mut shade = field.clone();
                let mut spare = vec![0f32; shade.len()];
                tent(
                    &mut shade,
                    &mut spare,
                    self.levels[0].dims,
                    box_radius(0.75),
                    &mut Vec::new(),
                );
                self.levels[0].smooth = Some((radius, field));
                self.levels[0].shade = Some((radius, shade));
            } else {
                let level = &mut self.levels[l];
                level.smooth = Some((radius, smoothed(&level.distance, level.dims, radius, step)));
            }
        }
        // Between samples the mesher interpolates the distance linearly,
        // which near an inside corner of the outer surface (where the
        // distance bends the other way) overstates it by up to l^2 / 8t
        // along an edge of length l (a tetrahedron's longest is a cube's
        // diagonal): the wall is made that much thicker, so no corner of
        // the inner surface lies nearer the outer one than asked.
        let thickness = effective(thickness, step);
        // Positive in the cavity: the mesher's outside, so the surface it
        // makes faces into the cavity, away from the wall.
        let floor = (MARGIN * step) as f32;
        // The full grid's surfaces stand on exact distances; previews on the
        // coarse one, while a slider moves, on the sweeps'.
        phase("cavity: smoothing", &mut since);
        if l == 0 {
            self.refine(smooth, thickness as f32, floor, usize::MAX);
        }
        phase("cavity: refine", &mut since);
        let level = &self.levels[l];
        let field: &[f32] = match (&level.smooth, smooth) {
            (Some((_, field)), true) => field,
            _ => &level.distance,
        };
        let mut values = Vec::new();
        values
            .try_reserve_exact(field.len())
            .map_err(|_| error(2, "Not enough memory to hollow at this detail."))?;
        values.extend(field.iter().map(|&m| {
            let v = -(m + thickness as f32);
            if v.abs() >= floor {
                v
            } else {
                -floor
            }
        }));
        let dims = level.dims;
        let lattice = Lattice {
            origin: [0; 3],
            offset: self.origin.map(|o| o / step),
            step,
        };
        let own = dims.map(|n| [0, n - 1]);
        phase("cavity: values", &mut since);
        // The mesher's normals would come from the values it meshes; the
        // caller finds better ones (`inner`), so each corner takes its face's.
        let corners = mesh_lattice_faces(&values, dims, lattice, own)
            .ok_or(error(2, "The cavity is too large to mesh at this detail."))?;
        drop(values);
        phase("cavity: marching tetrahedra", &mut since);
        // Shared crossings have identical coordinates: positions alone weld.
        let xyz: Vec<f32> = corners
            .as_chunks::<7>()
            .0
            .iter()
            .flat_map(|c| [c[0], c[1], c[2]])
            .collect();
        drop(corners);
        let (positions, index) = weld(&xyz);
        drop(xyz);
        let kept = keep_cavities(Welded { positions, index }, 8. * self.step.powi(3));
        phase("cavity: weld and pockets", &mut since);
        Ok(kept)
    }

    /// The inner surface for `thickness` and `radius`, on the coarse grid
    /// when there is one and `coarse` is set.
    pub fn inner(&mut self, thickness: f64, radius: f64, coarse: bool) -> Result<Inner, Error> {
        let l = if coarse && self.has_coarse() { 1 } else { 0 };
        let (surface, cavities, pockets) = self.cavity(thickness, radius, l)?;
        let mut since = clock();
        let vertices = surface.positions.len() / 3;
        let mut normals = Vec::with_capacity(vertices * 3);
        let mut walls = Vec::with_capacity(vertices);
        let mut thinnest = f64::INFINITY;
        // Normals from the field meshed, as it was before samples just inside
        // the cavity were counted as wall (the mesher's own would come from
        // the values it meshed, which that bends around every such sample):
        // it falls into the cavity, so the surface faces down its slope.
        let field = match &self.levels[0].shade {
            Some((r, shade))
                if l == 0
                    && *r == radius
                    && self.field(0, radius).len() == shade.len()
                    && radius > 0. =>
            {
                shade
            }
            _ => self.field(l, radius),
        };
        let h = self.step * self.levels[l].stride as f64 * 0.5;
        let full = &self.levels[0].distance;
        for v in surface.positions.as_chunks::<3>().0 {
            let p = [v[0] as f64, v[1] as f64, v[2] as f64];
            let slope = [0, 1, 2].map(|a| {
                let (mut low, mut high) = (p, p);
                low[a] -= h;
                high[a] += h;
                self.sample(l, field, high) - self.sample(l, field, low)
            });
            let norm = (slope[0] * slope[0] + slope[1] * slope[1] + slope[2] * slope[2]).sqrt();
            normals.extend(if norm > 0. {
                slope.map(|g| (-g / norm) as f32)
            } else {
                [0., 0., 1.]
            });
            let wall = -self.sample(0, full, p);
            thinnest = thinnest.min(wall);
            walls.push(wall as f32);
        }
        phase("inner: normals and walls", &mut since);
        let Welded { positions, index } = surface;
        if l == 0 {
            let kept = Welded {
                positions: positions.clone(),
                index: index.clone(),
            };
            self.last = Some((thickness, radius, kept, cavities));
        }
        Ok(Inner {
            positions,
            normals,
            walls,
            index,
            thinnest,
            cavities,
            pockets,
        })
    }

    /// The hollow mesh for `thickness` and `radius` at full detail: the
    /// outer triangles as they came and the inner surface, welded where
    /// positions are equal (none are shared: the wall is between). With
    /// `clean`, cleaned as Mesh Master cleans (no angle under it that it can
    /// fix), for a mesh that did not pass the print check as it was.
    pub fn finish(
        &mut self,
        thickness: f64,
        radius: f64,
        clean: Option<f64>,
    ) -> Result<Finished, Error> {
        let mut since = clock();
        // The surface last shown at full detail, when it is this one.
        let (inside, cavities) = match self.last.take() {
            Some((t, r, surface, cavities)) if t == thickness && r == radius => (surface, cavities),
            _ => {
                let (surface, cavities, _) = self.cavity(thickness, radius, 0)?;
                (surface, cavities)
            }
        };
        if cavities == 0 {
            return Err(error(
                1,
                "No cavity at this thickness and simplicity: the wall fills the whole form.",
            ));
        }
        let inner = inside.index.len() / 3;
        // Every corner of the inner surface, measured exactly. Each query
        // stops at the grid's wall there plus a cell's diagonal, which no
        // exact distance exceeds (distance changes no faster than position,
        // and a corner's swept depth is never short), or a hair beyond the
        // thinnest wall so far, when that is nearer: only a thinner wall
        // can change the answer, and it is found exactly.
        let mut thinnest = f64::INFINITY;
        let full = &self.levels[0].distance;
        let diagonal = 3f64.sqrt() * self.step;
        for v in inside.positions.as_chunks::<3>().0 {
            let p = [v[0] as f64, v[1] as f64, v[2] as f64];
            let bound = (-self.sample(0, full, p)).max(0.) + diagonal;
            let limit = bound * (1. + 1e-6) + self.step * 1e-6;
            let reach = limit.min(thinnest * (1. + 1e-9));
            match self.surface.distance_below(p, reach) {
                Some(wall) => thinnest = thinnest.min(wall),
                // Nothing within the limit: the limit, as `distance` says.
                None if reach == limit => thinnest = thinnest.min((limit * limit).sqrt()),
                None => {}
            }
        }
        phase("finish: measure the walls", &mut since);
        let (outer, outer_index) = &self.outer;
        let offset = (outer.len() / 3) as u32;
        let mut positions = Vec::with_capacity(outer.len() + inside.positions.len());
        positions.extend_from_slice(outer);
        positions.extend_from_slice(&inside.positions);
        let mut index = Vec::with_capacity(outer_index.len() + inside.index.len());
        index.extend_from_slice(outer_index);
        index.extend(inside.index.iter().map(|&v| v + offset));
        self.last = Some((thickness, radius, inside, cavities));
        phase("finish: join", &mut since);
        let Some(min_angle) = clean else {
            return Ok(Finished {
                positions,
                index,
                inner,
                cleaned: false,
                unfixed: 0,
                tangled: 0,
                tolerance: 0.,
                thinnest,
            });
        };
        let xyz: Vec<f32> = index
            .iter()
            .flat_map(|&v| positions[v as usize * 3..v as usize * 3 + 3].to_vec())
            .collect();
        let cleaned = meshmaster::cleaned(&xyz, None, meshmaster::Options { min_angle })
            .map_err(|refusal| match refusal {
                meshmaster::Refusal::Pinched => error(3, "The inner surface pinches at a point, so it cannot be cleaned. Try another thickness or simplicity."),
                _ => error(3, "The hollow mesh is not closed, so it cannot be cleaned. Try another thickness or simplicity."),
            })?;
        let (positions, index) = cleaned.mesh(cleaned.base);
        Ok(Finished {
            positions,
            index,
            inner,
            cleaned: true,
            unfixed: cleaned.unfixed,
            tangled: cleaned.tangled,
            tolerance: cleaned.tolerance,
            thinnest,
        })
    }

    pub fn bytes(&self) -> usize {
        self.surface.bytes()
            + (self.outer.0.capacity() + self.outer.1.capacity()) * 4
            + self
                .levels
                .iter()
                .map(|l| {
                    (l.distance.capacity()
                        + l.smooth.as_ref().map_or(0, |(_, f)| f.capacity())
                        + l.shade.as_ref().map_or(0, |(_, f)| f.capacity()))
                        * 4
                        + l.exact.capacity()
                })
                .sum::<usize>()
    }
}

/// A surface welded where positions are equal: xyz per vertex, three
/// corners per triangle.
pub struct Welded {
    positions: Vec<f32>,
    index: Vec<u32>,
}

/// `surface` without its closed pieces enclosing less than `smallest`: the
/// rest, and how many pieces were kept and left out.
fn keep_cavities(surface: Welded, smallest: f64) -> (Welded, usize, usize) {
    let Welded { positions, index } = surface;
    let (triangles, vertices) = (index.len() / 3, positions.len() / 3);
    if triangles == 0 {
        return (Welded { positions, index }, 0, 0);
    }
    let mut parent: Vec<u32> = (0..vertices as u32).collect();
    fn root(parent: &mut [u32], mut v: u32) -> u32 {
        while parent[v as usize] != v {
            parent[v as usize] = parent[parent[v as usize] as usize];
            v = parent[v as usize];
        }
        v
    }
    for t in index.as_chunks::<3>().0 {
        let a = root(&mut parent, t[0]);
        for &v in &t[1..] {
            let b = root(&mut parent, v);
            if a != b {
                parent[b as usize] = a;
            }
        }
    }
    // Each piece's enclosed volume, about its first corner (any point works
    // for a closed piece; a near one keeps the sum precise).
    let point = |v: u32| {
        let at = v as usize * 3;
        [
            positions[at] as f64,
            positions[at + 1] as f64,
            positions[at + 2] as f64,
        ]
    };
    let mut volume = vec![(0f64, u32::MAX); vertices];
    for t in index.as_chunks::<3>().0 {
        let piece = root(&mut parent, t[0]) as usize;
        if volume[piece].1 == u32::MAX {
            volume[piece].1 = t[0];
        }
        let o = point(volume[piece].1);
        let (a, b, c) = (
            sub(point(t[0]), o),
            sub(point(t[1]), o),
            sub(point(t[2]), o),
        );
        volume[piece].0 += (a[0] * (b[1] * c[2] - b[2] * c[1])
            - a[1] * (b[0] * c[2] - b[2] * c[0])
            + a[2] * (b[0] * c[1] - b[1] * c[0]))
            / 6.;
    }
    let pieces = volume
        .iter()
        .filter(|(_, first)| *first != u32::MAX)
        .count();
    let small = |piece: usize| volume[piece].1 != u32::MAX && volume[piece].0.abs() < smallest;
    let pockets = (0..vertices).filter(|&piece| small(piece)).count();
    if pockets == 0 {
        return (Welded { positions, index }, pieces, 0);
    }
    // Drop the pockets' triangles, then the vertices no triangle uses.
    let mut renumber = vec![u32::MAX; vertices];
    let (mut kept_positions, mut kept_index) = (
        Vec::with_capacity(positions.len()),
        Vec::with_capacity(index.len()),
    );
    for t in index.as_chunks::<3>().0 {
        if small(root(&mut parent, t[0]) as usize) {
            continue;
        }
        for &v in t {
            if renumber[v as usize] == u32::MAX {
                renumber[v as usize] = (kept_positions.len() / 3) as u32;
                kept_positions.extend_from_slice(&positions[v as usize * 3..v as usize * 3 + 3]);
            }
            kept_index.push(renumber[v as usize]);
        }
    }
    (
        Welded {
            positions: kept_positions,
            index: kept_index,
        },
        pieces - pockets,
        pockets,
    )
}

/// Positions welded where equal (0 and -0 alike): unique positions and a
/// corner per position, as the print check reads triangles without an index.
fn weld(xyz: &[f32]) -> (Vec<f32>, Vec<u32>) {
    let mut ids: crate::fasthash::FastMap<[u32; 3], u32> = Default::default();
    let mut positions = Vec::with_capacity(xyz.len() / 5);
    let mut index = Vec::with_capacity(xyz.len() / 3);
    for p in xyz.as_chunks::<3>().0 {
        let key = p.map(|v| if v == 0. { 0 } else { v.to_bits() });
        let next = (positions.len() / 3) as u32;
        index.push(*ids.entry(key).or_insert_with(|| {
            positions.extend_from_slice(p);
            next
        }));
    }
    (positions, index)
}

fn sub(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

// --------------------------------------------------------------------------
// C ABI: one hollow at a time, and its latest results until taken.

thread_local! {
    static HELD: RefCell<Option<Hollow>> = const { RefCell::new(None) };
    static INNER: RefCell<Option<Inner>> = const { RefCell::new(None) };
    static FINISHED: RefCell<Option<Finished>> = const { RefCell::new(None) };
}

/// Prepares `count` floats of triangles (nine each) on at most `samples`
/// samples, dropping any hollow held before; triangles that do not pass the
/// print check are cleaned first when `min_angle` is above zero (see
/// `prepare`). Returns 0, or the error code (message from `nv_error`).
///
/// # Safety
/// `xyz` must hold `count` floats.
#[no_mangle]
pub unsafe extern "C" fn nv_hollow_prepare(
    xyz: *const f32,
    count: usize,
    samples: usize,
    min_angle: f64,
) -> i32 {
    nv_hollow_release();
    if xyz.is_null() || count == 0 {
        return report_error(error(
            1,
            "These triangles cannot be read: not whole triangles.",
        ));
    }
    let clean = (min_angle > 0.).then_some(min_angle);
    match prepare(std::slice::from_raw_parts(xyz, count), samples, clean) {
        Ok(hollow) => {
            HELD.with(|held| *held.borrow_mut() = Some(hollow));
            clear_error();
            0
        }
        Err(e) => report_error(e),
    }
}

/// Writes 20 numbers about the held hollow: samples per axis (3), step,
/// first sample (3), deepest inside, bounds min (3) and max (3), whether
/// it has a coarse grid, its bytes, whether the outer triangles were
/// cleaned, how many there are, whether they pass the print check (1, 0,
/// or -1 unchecked) and whether some lie inside other shells. Returns -1
/// without one.
///
/// # Safety
/// `out` must have room for 20 doubles.
#[no_mangle]
pub unsafe extern "C" fn nv_hollow_info(out: *mut f64) -> i32 {
    HELD.with(|held| {
        let held = held.borrow();
        let Some(hollow) = held.as_ref() else {
            return -1;
        };
        let (dims, step, origin, deepest) = hollow.info();
        let (min, max) = hollow.bounds();
        let numbers = [
            dims[0] as f64,
            dims[1] as f64,
            dims[2] as f64,
            step,
            origin[0],
            origin[1],
            origin[2],
            deepest,
            min[0],
            min[1],
            min[2],
            max[0],
            max[1],
            max[2],
            hollow.has_coarse() as u8 as f64,
            hollow.bytes() as f64,
            hollow.cleaned as u8 as f64,
            (hollow.outer.1.len() / 3) as f64,
            hollow.passes.map_or(-1., |p| p as u8 as f64),
            hollow.surface.buried() as u8 as f64,
        ];
        std::slice::from_raw_parts_mut(out, 20).copy_from_slice(&numbers);
        0
    })
}

/// Makes the inner surface for `thickness` and simplicity `radius` (world
/// units), on the coarse grid when `coarse` is nonzero. Returns its vertex
/// count, or -1 (message from `nv_error`); take it with `nv_hollow_inner_take`.
#[no_mangle]
pub extern "C" fn nv_hollow_inner(thickness: f64, radius: f64, coarse: u32) -> i32 {
    INNER.with(|inner| *inner.borrow_mut() = None);
    let result = HELD.with(|held| match held.borrow_mut().as_mut() {
        Some(hollow) => hollow.inner(thickness, radius, coarse != 0),
        None => Err(error(1, "The Hollower holds no mesh.")),
    });
    match result {
        Ok(surface) => {
            let vertices = (surface.positions.len() / 3) as i32;
            INNER.with(|inner| *inner.borrow_mut() = Some(surface));
            clear_error();
            vertices
        }
        Err(e) => {
            report_error(e);
            -1
        }
    }
}

/// Writes the inner surface's sizes: vertices, corners, thinnest wall,
/// cavities, pockets left solid (5 doubles). Returns -1 without one.
///
/// # Safety
/// `out` must have room for 5 doubles.
#[no_mangle]
pub unsafe extern "C" fn nv_hollow_inner_sizes(out: *mut f64) -> i32 {
    INNER.with(|inner| {
        let inner = inner.borrow();
        let Some(s) = inner.as_ref() else { return -1 };
        let numbers = [
            (s.positions.len() / 3) as f64,
            s.index.len() as f64,
            s.thinnest,
            s.cavities as f64,
            s.pockets as f64,
        ];
        std::slice::from_raw_parts_mut(out, 5).copy_from_slice(&numbers);
        0
    })
}

/// Copies the inner surface out (positions and normals xyz per vertex, a
/// wall thickness per vertex, an index per corner) and lets it go; null
/// pointers only let it go.
///
/// # Safety
/// Non-null pointers must have room for the sizes `nv_hollow_inner_sizes` gave.
#[no_mangle]
pub unsafe extern "C" fn nv_hollow_inner_take(
    positions: *mut f32,
    normals: *mut f32,
    walls: *mut f32,
    index: *mut u32,
) {
    let Some(s) = INNER.with(|inner| inner.borrow_mut().take()) else {
        return;
    };
    if positions.is_null() || normals.is_null() || walls.is_null() || index.is_null() {
        return;
    }
    std::slice::from_raw_parts_mut(positions, s.positions.len()).copy_from_slice(&s.positions);
    std::slice::from_raw_parts_mut(normals, s.normals.len()).copy_from_slice(&s.normals);
    std::slice::from_raw_parts_mut(walls, s.walls.len()).copy_from_slice(&s.walls);
    std::slice::from_raw_parts_mut(index, s.index.len()).copy_from_slice(&s.index);
}

/// Makes up to `budget` distances exact around `thickness` (see
/// `Hollow::warm`). Returns how many, or -1 without a hollow.
#[no_mangle]
pub extern "C" fn nv_hollow_warm(thickness: f64, radius: f64, budget: u32) -> i32 {
    HELD.with(|held| match held.borrow_mut().as_mut() {
        Some(hollow) => hollow.warm(thickness, radius, budget as usize) as i32,
        None => -1,
    })
}

/// Makes the hollow mesh to hand out (see `Hollow::finish`), cleaned when
/// `min_angle` is above zero. Returns its vertex count, or -1 (message from
/// `nv_error`).
#[no_mangle]
pub extern "C" fn nv_hollow_finish(thickness: f64, radius: f64, min_angle: f64) -> i32 {
    FINISHED.with(|finished| *finished.borrow_mut() = None);
    let clean = (min_angle > 0.).then_some(min_angle);
    let result = HELD.with(|held| match held.borrow_mut().as_mut() {
        Some(hollow) => hollow.finish(thickness, radius, clean),
        None => Err(error(1, "The Hollower holds no mesh.")),
    });
    match result {
        Ok(done) => {
            let vertices = (done.positions.len() / 3) as i32;
            FINISHED.with(|finished| *finished.borrow_mut() = Some(done));
            clear_error();
            vertices
        }
        Err(e) => {
            report_error(e);
            -1
        }
    }
}

/// Writes the finished mesh's numbers: vertices, corners, inner triangles,
/// slivers left, crossings left, tolerance, thinnest wall, whether it was
/// cleaned (8 doubles). Returns -1 without one.
///
/// # Safety
/// `out` must have room for 8 doubles.
#[no_mangle]
pub unsafe extern "C" fn nv_hollow_finished(out: *mut f64) -> i32 {
    FINISHED.with(|finished| {
        let finished = finished.borrow();
        let Some(f) = finished.as_ref() else {
            return -1;
        };
        let numbers = [
            (f.positions.len() / 3) as f64,
            f.index.len() as f64,
            f.inner as f64,
            f.unfixed as f64,
            f.tangled as f64,
            f.tolerance,
            f.thinnest,
            f.cleaned as u8 as f64,
        ];
        std::slice::from_raw_parts_mut(out, 8).copy_from_slice(&numbers);
        0
    })
}

/// Copies the finished mesh out (xyz per vertex, three corners a triangle)
/// and lets it go; null pointers only let it go.
///
/// # Safety
/// Non-null pointers must have room for the sizes `nv_hollow_finished` gave.
#[no_mangle]
pub unsafe extern "C" fn nv_hollow_finished_take(positions: *mut f32, index: *mut u32) {
    let Some(f) = FINISHED.with(|finished| finished.borrow_mut().take()) else {
        return;
    };
    if positions.is_null() || index.is_null() {
        return;
    }
    std::slice::from_raw_parts_mut(positions, f.positions.len()).copy_from_slice(&f.positions);
    std::slice::from_raw_parts_mut(index, f.index.len()).copy_from_slice(&f.index);
}

/// Lets the held hollow and its results go.
#[no_mangle]
pub extern "C" fn nv_hollow_release() {
    HELD.with(|held| *held.borrow_mut() = None);
    INNER.with(|inner| *inner.borrow_mut() = None);
    FINISHED.with(|finished| *finished.borrow_mut() = None);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::printcheck;
    use crate::sdf::mesh_lattice;

    /// A sphere of `radius` at `center` from a subdivided octahedron, its
    /// radius changed by `bump(direction)`: nine floats per triangle.
    fn ball(
        radius: f64,
        center: [f64; 3],
        levels: usize,
        bump: &dyn Fn([f64; 3]) -> f64,
    ) -> Vec<f32> {
        let mut triangles: Vec<[[f64; 3]; 3]> = Vec::new();
        let axes = [[1., 0., 0.], [0., 1., 0.], [0., 0., 1.]];
        for sx in [-1., 1.] {
            for sy in [-1., 1.] {
                for sz in [-1., 1.] {
                    let a = axes[0].map(|v| v * sx);
                    let b = axes[1].map(|v| v * sy);
                    let c = axes[2].map(|v| v * sz);
                    // Outward winding: flip when the octant mirrors an odd number of axes.
                    if sx * sy * sz > 0. {
                        triangles.push([a, b, c]);
                    } else {
                        triangles.push([a, c, b]);
                    }
                }
            }
        }
        let unit = |p: [f64; 3]| {
            let l = (p[0] * p[0] + p[1] * p[1] + p[2] * p[2]).sqrt();
            p.map(|v| v / l)
        };
        for _ in 0..levels {
            let mut next = Vec::with_capacity(triangles.len() * 4);
            for [a, b, c] in triangles {
                let mid = |p: [f64; 3], q: [f64; 3]| {
                    unit([(p[0] + q[0]) / 2., (p[1] + q[1]) / 2., (p[2] + q[2]) / 2.])
                };
                let (ab, bc, ca) = (mid(a, b), mid(b, c), mid(c, a));
                next.extend([[a, ab, ca], [ab, b, bc], [ca, bc, c], [ab, bc, ca]]);
            }
            triangles = next;
        }
        let mut xyz = Vec::with_capacity(triangles.len() * 9);
        for t in triangles {
            for p in t {
                let r = radius + bump(p);
                for axis in 0..3 {
                    xyz.push((center[axis] + p[axis] * r) as f32);
                }
            }
        }
        xyz
    }

    fn length(p: [f64; 3]) -> f64 {
        (p[0] * p[0] + p[1] * p[1] + p[2] * p[2]).sqrt()
    }

    #[test]
    fn a_ball_gets_a_wall_of_the_thickness_asked() {
        let xyz = ball(10., [1., 2., 3.], 5, &|_| 0.);
        let mut hollow = prepare(&xyz, 300_000, None).unwrap();
        let (_, step, _, deepest) = hollow.info();
        assert!(step < 0.4, "step {step}");
        // The facets lie just inside the sphere they approximate.
        assert!((deepest - 10.).abs() < step * 1.5, "deepest {deepest}");
        let inner = hollow.inner(2., 0., false).unwrap();
        assert_eq!((inner.cavities, inner.pockets), (1, 0));
        let mut radii = (f64::INFINITY, 0f64);
        for p in inner.positions.as_chunks::<3>().0 {
            let r = length([p[0] as f64 - 1., p[1] as f64 - 2., p[2] as f64 - 3.]);
            radii = (radii.0.min(r), radii.1.max(r));
        }
        // An offset of the facets, so within a few hundredths of 8.
        assert!(radii.0 > 7.9 && radii.1 < 8.05, "radii {radii:?}");
        assert!(
            inner.thinnest > 2. && inner.thinnest < 2.05,
            "thinnest {}",
            inner.thinnest
        );
        // Normals face into the cavity, toward the centre.
        let p = &inner.positions[..3];
        let n = &inner.normals[..3];
        let inward = (1. - p[0] as f64) * n[0] as f64
            + (2. - p[1] as f64) * n[1] as f64
            + (3. - p[2] as f64) * n[2] as f64;
        assert!(inward > 0.);
    }

    #[test]
    fn the_hollow_mesh_passes_the_print_check() {
        let xyz = ball(10., [0., 0., 0.], 4, &|_| 0.);
        let mut hollow = prepare(&xyz, 120_000, None).unwrap();
        let done = hollow.finish(2.5, 0., None).unwrap();
        assert!(
            done.thinnest >= 2.5 && done.thinnest < 2.55,
            "thinnest {}",
            done.thinnest
        );
        // As it comes, and cleaned.
        let report = printcheck::check(&done.positions, Some(&done.index), 1.).unwrap();
        assert!(report.passes(), "{report:?}");
        let cleaned = hollow.finish(2.5, 0., Some(10.)).unwrap();
        assert!(cleaned.cleaned && cleaned.index.len() <= done.index.len());
        let report = printcheck::check_at(
            &cleaned.positions,
            Some(&cleaned.index),
            1.,
            Some(cleaned.tolerance),
        )
        .unwrap();
        assert!(report.passes(), "{report:?}");
        assert_eq!(report.shells, 2);
        // About the shell between radii 10 and 7.5 (the facets are a little inside).
        let expected = 4. / 3. * std::f64::consts::PI * (1000. - 7.5f64.powi(3));
        assert!(
            (report.volume - expected).abs() < expected * 0.04,
            "volume {} vs {expected}",
            report.volume
        );
    }

    #[test]
    fn simplicity_keeps_the_wall_and_smooths_the_cavity() {
        // Six ridges two millimetres high around the equator, each about as
        // wide as the gaps between them.
        let bump = |p: [f64; 3]| 2. * (6. * p[1].atan2(p[0])).cos().max(0.) * (1. - p[2] * p[2]);
        let xyz = ball(10., [0., 0., 0.], 6, &bump);
        let mut hollow = prepare(&xyz, 400_000, None).unwrap();
        let (_, step, _, _) = hollow.info();
        let spread = |inner: &Inner| {
            // How far the cavity's equator strays from round.
            let (mut low, mut high) = (f64::INFINITY, 0f64);
            for p in inner.positions.as_chunks::<3>().0 {
                if (p[2] as f64).abs() < 0.3 {
                    let r = (p[0] as f64).hypot(p[1] as f64);
                    low = low.min(r);
                    high = high.max(r);
                }
            }
            high - low
        };
        let exact = hollow.inner(1.5, 0., false).unwrap();
        let simple = hollow.inner(1.5, 10., false).unwrap();
        // The exact offset follows the ridges; the simple one is nearly round.
        assert!(spread(&exact) > 1.5, "exact spread {}", spread(&exact));
        assert!(spread(&simple) < 0.4, "simple spread {}", spread(&simple));
        // No wall thinner than asked, measured exactly at every corner, and
        // where simplicity has nothing to smooth, hardly thicker.
        for inner in [&exact, &simple] {
            let mut thinnest = f64::INFINITY;
            for p in inner.positions.as_chunks::<3>().0 {
                thinnest = thinnest.min(
                    hollow
                        .surface
                        .distance([p[0] as f64, p[1] as f64, p[2] as f64], 10.),
                );
            }
            assert!(
                thinnest >= 1.5 && thinnest < 1.5 + step * 0.3,
                "thinnest wall {thinnest}"
            );
        }
        // The same field serves another thickness without smoothing again.
        let thicker = hollow.inner(2.5, 6., false).unwrap();
        assert!(thicker.thinnest > 2.4);
    }

    #[test]
    fn swept_distances_match_exact_ones() {
        let bump = |p: [f64; 3]| {
            1.5 * (5. * p[1].atan2(p[0])).cos() * (1. - p[2] * p[2]) + 0.8 * (7. * p[2]).sin()
        };
        let xyz = ball(10., [0.5, -0.25, 0.125], 5, &bump);
        let hollow = prepare(&xyz, 200_000, None).unwrap();
        let level = &hollow.levels[0];
        let (mut worst, mut sum, mut long) = (0f64, 0f64, 0usize);
        for z in 0..level.dims[2] {
            for y in 0..level.dims[1] {
                for x in 0..level.dims[0] {
                    let p = [x, y, z].map(|i| i as f64).map(|i| i);
                    let p = [0, 1, 2].map(|a| hollow.origin[a] + p[a] * hollow.step);
                    let exact = hollow.surface.distance(p, f64::INFINITY);
                    let swept = level.distance[level.index(x, y, z)].abs() as f64;
                    // Never shorter than the truth (to f32 rounding).
                    assert!(swept >= exact * (1. - 1e-6) - 1e-6, "{swept} < {exact}");
                    let error = swept - exact;
                    worst = worst.max(error);
                    sum += error;
                    long += (error > hollow.step * 1e-3) as usize;
                }
            }
        }
        let count = level.distance.len();
        eprintln!(
            "swept vs exact: worst {worst:.5}, mean {:.2e}, {long} of {count} long (step {:.3})",
            sum / count as f64,
            hollow.step
        );
        assert!(
            worst < hollow.step && sum / (count as f64) < hollow.step * 0.03,
            "worst {worst}, mean {}",
            sum / count as f64
        );
    }

    #[test]
    fn simplicity_leaves_a_round_cavity_round() {
        let xyz = ball(10., [0., 0., 0.], 5, &|_| 0.);
        let mut hollow = prepare(&xyz, 300_000, None).unwrap();
        let (_, step, _, _) = hollow.info();
        for radius in [0., 3., 6., 9.] {
            let inner = hollow.inner(2., radius, false).unwrap();
            let mean = inner
                .positions
                .as_chunks::<3>()
                .0
                .iter()
                .map(|p| length(p.map(|v| v as f64)))
                .sum::<f64>()
                / (inner.positions.len() / 3) as f64;
            eprintln!(
                "radius {radius}: mean cavity radius {mean} thinnest {}",
                inner.thinnest
            );
            assert!(
                (mean - 8.).abs() < step * 0.6,
                "radius {radius}: the cavity's radius {mean}"
            );
        }
    }

    /// Timings for a large mesh on a full grid (cargo test --release -- --ignored --nocapture).
    #[test]
    #[ignore]
    fn timings() {
        let bump = |p: [f64; 3]| 3. * (6. * p[1].atan2(p[0])).cos().max(0.) * (1. - p[2] * p[2]);
        let xyz = ball(50., [0., 0., 0.], 7, &bump);
        let clock = std::time::Instant::now();
        let mut hollow = prepare(&xyz, 4_000_000, Some(10.)).unwrap();
        let (dims, step, _, deepest) = hollow.info();
        eprintln!("{} triangles, {dims:?} samples, step {step:.3}, deepest {deepest:.2}: prepared in {:?}", xyz.len() / 9, clock.elapsed());
        for (radius, coarse) in [
            (0., true),
            (0., false),
            (8., true),
            (8., false),
            (8., false),
            (16., false),
        ] {
            let clock = std::time::Instant::now();
            let inner = hollow.inner(4., radius, coarse).unwrap();
            eprintln!(
                "inner radius {radius} coarse {coarse}: {} triangles in {:?}, thinnest {:.3}",
                inner.index.len() / 3,
                clock.elapsed(),
                inner.thinnest
            );
        }
        for clean in [None, Some(10.)] {
            let clock = std::time::Instant::now();
            let done = hollow.finish(4., 8., clean).unwrap();
            eprintln!("finished {} triangles ({} inner, cleaned {}) in {:?}, thinnest {:.4}, unfixed {}, tangled {}", done.index.len() / 3, done.inner, done.cleaned, clock.elapsed(), done.thinnest, done.unfixed, done.tangled);
            let clock = std::time::Instant::now();
            let report = printcheck::check_at(
                &done.positions,
                Some(&done.index),
                1.,
                (done.tolerance > 0.).then_some(done.tolerance),
            )
            .unwrap();
            eprintln!(
                "print check in {:?}: passes {} shells {}",
                clock.elapsed(),
                report.passes(),
                report.shells
            );
        }
    }

    #[test]
    fn slivers_in_the_outer_surface_are_cleaned_once_when_prepared() {
        // Split a triangle and its neighbour at a point just off their shared
        // corner: two slivers, the kind an exported surface can carry.
        let mut xyz = ball(10., [0., 0., 0.], 3, &|_| 0.);
        let point = |t: usize, k: usize| {
            [
                xyz[t * 9 + k * 3],
                xyz[t * 9 + k * 3 + 1],
                xyz[t * 9 + k * 3 + 2],
            ]
        };
        let (a, b, c) = (point(0, 0), point(0, 1), point(0, 2));
        let neighbour = (1..xyz.len() / 9)
            .find(|&t| {
                let corners = [point(t, 0), point(t, 1), point(t, 2)];
                corners.contains(&b) && corners.contains(&c)
            })
            .unwrap();
        let d = (0..3)
            .map(|k| point(neighbour, k))
            .find(|p| *p != b && *p != c)
            .unwrap();
        let m = [0, 1, 2].map(|k| b[k] + (c[k] - b[k]) * 1e-3);
        let mut out: Vec<f32> = Vec::new();
        for t in 0..xyz.len() / 9 {
            if t == 0 {
                out.extend([a, b, m, a, m, c].concat());
            } else if t == neighbour {
                // The neighbour runs the edge c to b.
                out.extend([c, m, d, m, b, d].concat());
            } else {
                out.extend_from_slice(&xyz[t * 9..t * 9 + 9]);
            }
        }
        xyz = out;
        assert!(!printcheck::check(&xyz, None, 1.).unwrap().passes());
        let mut hollow = prepare(&xyz, 100_000, Some(10.)).unwrap();
        assert!(hollow.cleaned);
        let done = hollow.finish(2., 0., None).unwrap();
        let report = printcheck::check(&done.positions, Some(&done.index), 1.).unwrap();
        assert!(report.passes(), "{report:?}");
        // Without asking, the slivers stay (and the check says so).
        let mut plain = prepare(&xyz, 100_000, None).unwrap();
        assert!(!plain.cleaned);
        let done = plain.finish(2., 0., None).unwrap();
        assert!(!printcheck::check(&done.positions, Some(&done.index), 1.)
            .unwrap()
            .passes());
    }

    #[test]
    fn overlapping_shells_are_hollowed_as_their_union() {
        // Two balls overlapping by half: the cavity follows the union's
        // outside, not the buried halves of each.
        let mut xyz = ball(10., [0., 0., 0.], 4, &|_| 0.);
        xyz.extend(ball(10., [10., 0., 0.], 4, &|_| 0.));
        let mut hollow = prepare(&xyz, 300_000, Some(10.)).unwrap();
        assert!(hollow.surface.buried());
        assert_eq!(hollow.passes, Some(false), "overlapping shells cross");
        let inner = hollow.inner(2., 0., false).unwrap();
        assert_eq!(inner.cavities, 1);
        // Where the balls meet the union is 20 deep in x; a wall followed
        // the buried surfaces would split the cavity there.
        let middle = inner
            .positions
            .as_chunks::<3>()
            .0
            .iter()
            .filter(|p| (p[0] - 5.).abs() < 0.5)
            .map(|p| (p[1] as f64).hypot(p[2] as f64))
            .fold(0f64, f64::max);
        assert!(middle > 5.5, "the cavity's waist {middle}");
    }

    /// A ball meshed as the SDF mesher meshes one: marching tetrahedra on
    /// samples `step` apart (faceted, with small inside corners).
    fn meshed_ball(radius: f64, step: f64) -> Vec<f32> {
        let n = (2. * radius / step).ceil() as usize + 5;
        let origin = -(n as f64 - 1.) * step / 2.;
        let mut values = Vec::with_capacity(n * n * n);
        for z in 0..n {
            for y in 0..n {
                for x in 0..n {
                    let p = [x, y, z].map(|i| origin + i as f64 * step);
                    values.push((length(p) - radius) as f32);
                }
            }
        }
        let lattice = Lattice {
            origin: [0; 3],
            offset: [origin / step; 3],
            step,
        };
        let corners = mesh_lattice(&values, [n; 3], lattice, [[0, n - 1]; 3]).unwrap();
        corners
            .as_chunks::<7>()
            .0
            .iter()
            .flat_map(|c| [c[0], c[1], c[2]])
            .collect()
    }

    #[test]
    fn walls_hold_on_a_meshed_ball_with_simplicity() {
        let xyz = meshed_ball(1., 0.02);
        let mut hollow = prepare(&xyz, 3_000_000, Some(10.)).unwrap();
        let (_, step, _, deepest) = hollow.info();
        for (t, share) in [(0.25, 0.5), (0.25, 0.), (0.1, 0.3)] {
            let radius = share * share * deepest;
            hollow.inner(t, radius, false).unwrap();
            let done = hollow.finish(t, radius, None).unwrap();
            eprintln!(
                "t {t} radius {radius:.4}: thinnest {:.7} (step {step:.5}), cleaned outer {}",
                done.thinnest, hollow.cleaned
            );
            assert!(
                done.thinnest >= t,
                "t {t} radius {radius}: thinnest {}",
                done.thinnest
            );
        }
    }

    /// Phase timings on the app's exported sphere, when saved at $HOLLOW_STL
    /// (HOLLOW_TIMING=1 cargo test --release profile_an_export -- --ignored --nocapture).
    #[test]
    #[ignore]
    fn profile_an_export() {
        let Some(path) = std::env::var_os("HOLLOW_STL") else {
            return;
        };
        let bytes = std::fs::read(path).unwrap();
        let count = u32::from_le_bytes(bytes[80..84].try_into().unwrap()) as usize;
        let mut xyz = Vec::with_capacity(count * 9);
        for t in 0..count {
            for k in 0..9 {
                let at = 84 + 50 * t + 12 + 4 * k;
                xyz.push(f32::from_le_bytes(bytes[at..at + 4].try_into().unwrap()));
            }
        }
        let clock = std::time::Instant::now();
        let mut hollow = prepare(&xyz, 3_000_000, Some(10.)).unwrap();
        eprintln!("prepare {:?}", clock.elapsed());
        let deepest = hollow.info().3;
        for (t, share, coarse) in [
            (0.1, 0., true),
            (0.1, 0., false),
            (0.14, 0., false),
            (0.14, 0., false),
            (0.14, 0.5, true),
            (0.14, 0.5, false),
        ] {
            let clock = std::time::Instant::now();
            let inner = hollow.inner(t, share * share * deepest, coarse).unwrap();
            eprintln!(
                "inner t {t} simplicity {share} coarse {coarse}: {:?}, {} triangles",
                clock.elapsed(),
                inner.index.len() / 3
            );
        }
        let clock = std::time::Instant::now();
        let done = hollow.finish(0.14, 0.25 * deepest, None).unwrap();
        eprintln!(
            "finish {:?}, {} triangles",
            clock.elapsed(),
            done.index.len() / 3
        );
        let clock = std::time::Instant::now();
        let report = printcheck::check(&done.positions, Some(&done.index), 1.).unwrap();
        eprintln!(
            "print check {:?}: passes {}",
            clock.elapsed(),
            report.passes()
        );
    }

    /// What converting a hollow mesh to a volume costs (cargo test --release -- --ignored --nocapture).
    #[test]
    #[ignore]
    fn volume_conversion_timings() {
        let xyz = meshed_ball(1., 0.02);
        let mut hollow = prepare(&xyz, 3_000_000, Some(10.)).unwrap();
        hollow.inner(0.15, 0., false).unwrap();
        let done = hollow.finish(0.15, 0., None).unwrap();
        let soup: Vec<f32> = done
            .index
            .iter()
            .flat_map(|&v| done.positions[v as usize * 3..v as usize * 3 + 3].to_vec())
            .collect();
        eprintln!(
            "hollow mesh: {} triangles ({} inner)",
            soup.len() / 9,
            done.inner
        );
        for external in [true, false] {
            let clock = std::time::Instant::now();
            let grid = crate::volume::grid_from_mesh(&soup, 0.021, 4, 1 << 30, external).unwrap();
            eprintln!(
                "grid_from_mesh external={external}: {:?}, {} bytes",
                clock.elapsed(),
                grid.len()
            );
        }
    }

    #[test]
    fn warming_ahead_changes_nothing_but_the_wait() {
        let xyz = ball(10., [0., 0., 0.], 5, &|_| 0.);
        let mut warmed = prepare(&xyz, 300_000, None).unwrap();
        let mut cold = prepare(&xyz, 300_000, None).unwrap();
        let (_, step, _, _) = warmed.info();
        warmed.inner(2., 0., false).unwrap();
        let mut total = 0;
        loop {
            let made = warmed.warm(2., 0., 5_000);
            assert!(made <= 5_000);
            if made == 0 {
                break;
            }
            total += made;
        }
        assert!(total > 0);
        // Two steps thicker: already exact, and the very surface a cold
        // start makes.
        let t = 2. + 2. * step;
        let floor = (MARGIN * step) as f32;
        assert_eq!(
            warmed
                .refine(false, effective(t, step) as f32, floor, usize::MAX)
                .0,
            0
        );
        let (a, b) = (
            warmed.inner(t, 0., false).unwrap(),
            cold.inner(t, 0., false).unwrap(),
        );
        assert_eq!((a.positions, a.index), (b.positions, b.index));
    }

    #[test]
    fn coarse_previews_and_thin_forms() {
        let xyz = ball(10., [0., 0., 0.], 4, &|_| 0.);
        let mut hollow = prepare(&xyz, 1_000_000, None).unwrap();
        assert!(hollow.has_coarse());
        let coarse = hollow.inner(2., 0., true).unwrap();
        let full = hollow.inner(2., 0., false).unwrap();
        assert!(coarse.index.len() * 3 < full.index.len());
        // A wall as thick as the ball is deep leaves no cavity.
        let none = hollow.inner(10.5, 0., false).unwrap();
        assert_eq!((none.index.len(), none.cavities), (0, 0));
        assert!(hollow.finish(10.5, 0., None).is_err());
    }

    #[test]
    fn open_or_unreadable_meshes_are_refused() {
        let mut xyz = ball(10., [0., 0., 0.], 2, &|_| 0.);
        xyz.truncate(xyz.len() - 9);
        assert_eq!(prepare(&xyz, 10_000, None).err().map(|e| e.code), Some(3));
        assert!(prepare(&[0.; 8], 10_000, None).is_err());
    }

    #[test]
    fn extended_boxes_have_the_variance_asked() {
        for variance in [0.01, 0.3, 1., 2.7, 10., 55.] {
            let rho = box_radius(variance);
            assert!((box_variance(rho) - variance).abs() < 1e-9 * variance.max(1.));
        }
        // A blur keeps a linear ramp along any axis, ends included.
        let dims = [40, 30, 20];
        let n = dims.iter().product::<usize>();
        let mut sums = Vec::new();
        for axis in 0..3 {
            let ramp: Vec<f32> = (0..n)
                .map(|i| [i % 40, i / 40 % 30, i / 1200][axis] as f32)
                .collect();
            let mut out = vec![0f32; n];
            blur_axis(&ramp, &mut out, dims, axis, 2.6, &mut sums);
            for i in 0..n {
                let c = [i % 40, i / 40 % 30, i / 1200][axis];
                let _ = c;
                assert!(
                    (out[i] - ramp[i]).abs() < 1e-4,
                    "axis {axis} at {i}: {}",
                    out[i]
                );
            }
        }
    }
}
