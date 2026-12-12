//! Viewport-only coloring of the projected cage on the visible SDF surface.
use std::cell::RefCell;

const UNMAPPED: u16 = u16::MAX;
const SCALE: f32 = (UNMAPPED - 1) as f32;

type Sample = [f32; 4]; // pixel x, pixel y, camera depth, influence

#[derive(Default)]
struct HeatMap {
    coverage: CoverageCache,
    samples: Vec<Sample>,
    base: Vec<[u8; 4]>,
    depth: Vec<f32>,
    output: Vec<[u8; 4]>,
    nearest: Vec<f32>,
    weights: Vec<u16>,
}

// Both influence codes and color channels are nonnegative and bounded.
// Widen before adding the half step so values just below a rounding
// boundary retain the same result as f32::round.
#[inline]
fn quantize(value: f32) -> u16 {
    (f64::from(value) + 0.5) as u16
}

fn tint(base: [u8; 4], weight: f32) -> [u8; 4] {
    if weight <= 0. || base[3] == 0 {
        return base;
    }
    let w = weight.min(1.);
    // Keep the broad amber band readable even on the warm clay material.
    // Opacity fades to zero while hue moves from yellow through orange to red.
    let hue = ((w - 0.2) / 0.74).clamp(0., 1.);
    let green = 224. - 188. * hue * hue * (3. - 2. * hue);
    let light =
        0.27 + (0.26 * base[0] as f32 + 0.60 * base[1] as f32 + 0.14 * base[2] as f32) / 247.;
    let opacity = 0.94 * (w * 4.5).min(1.);
    let mut out = base;
    for (i, channel) in [255., green, 24.].into_iter().enumerate() {
        let original = base[i] as f32;
        out[i] = quantize(original + opacity * ((channel * light).min(255.) - original)) as u8;
    }
    out
}

#[derive(Clone, Copy)]
struct TriangleBasis {
    ux: f32,
    uy: f32,
    vx: f32,
    vy: f32,
    det: f32,
}

impl TriangleBasis {
    fn new(a: Sample, b: Sample, c: Sample) -> Self {
        let (ux, uy, vx, vy) = (b[0] - a[0], b[1] - a[1], c[0] - a[0], c[1] - a[1]);
        Self {
            ux,
            uy,
            vx,
            vy,
            det: ux * vy - uy * vx,
        }
    }
    #[inline]
    fn barycentric(self, dx: f32, dy: f32) -> [f32; 2] {
        [
            (dx * self.vy - dy * self.vx) / self.det,
            (self.ux * dy - self.uy * dx) / self.det,
        ]
    }
}

#[inline]
fn influence_code(a: Sample, b: Sample, c: Sample, u: f32, v: f32) -> u16 {
    quantize((a[3] + u * (b[3] - a[3]) + v * (c[3] - a[3])).clamp(0., 1.) * SCALE)
}

struct Frame<'a> {
    width: usize,
    height: usize,
    pixel: f32,
    base: &'a [[u8; 4]],
    depth: &'a [f32],
    weights: &'a mut [u16],
    nearest: &'a mut [f32],
}

impl Frame<'_> {
    fn triangle<const RECORD: bool>(
        &mut self,
        a: Sample,
        b: Sample,
        c: Sample,
        facet: u32,
        output: &mut [[u8; 4]],
    ) {
        if ![a[2], b[2], c[2]].iter().all(|v| v.is_finite()) {
            return;
        }
        let basis = TriangleBasis::new(a, b, c);
        if basis.det >= -1e-8 {
            return;
        }
        let (zu, zv) = (b[2] - a[2], c[2] - a[2]);
        let slope = ((zu * basis.vy - zv * basis.uy) / basis.det).abs()
            + ((zv * basis.ux - zu * basis.vx) / basis.det).abs();
        let tolerance = 2. * self.pixel + slope.min(self.pixel * self.height as f32 * 0.008);
        let left = (a[0].min(b[0]).min(c[0]).floor() as usize).min(self.width);
        let right = (a[0].max(b[0]).max(c[0]).ceil() as usize).min(self.width);
        let top = (a[1].min(b[1]).min(c[1]).floor() as usize).min(self.height);
        let bottom = (a[1].max(b[1]).max(c[1]).ceil() as usize).min(self.height);
        for y in top..bottom {
            let dy = y as f32 + 0.5 - a[1];
            for x in left..right {
                let i = y * self.width + x;
                if !self.depth[i].is_finite() || self.base[i][3] == 0 {
                    continue;
                }
                let dx = x as f32 + 0.5 - a[0];
                let [u, v] = basis.barycentric(dx, dy);
                if u < -1e-5 || v < -1e-5 || u + v > 1.00001 {
                    continue;
                }
                let z = a[2] + u * zu + v * zv;
                if z < self.depth[i] - tolerance || z <= self.nearest[i] {
                    continue;
                }
                self.nearest[i] = z;
                if RECORD {
                    output[i] = facet.to_le_bytes();
                }
                self.weights[i] = influence_code(a, b, c, u, v);
            }
        }
    }
    // The SDF silhouette and fused seams need not pass through a chart
    // triangle. Extend only through unassigned, visibly continuous surface
    // pixels. An explicitly zero-weight chart also forms a fixed boundary.
    fn complete(&mut self) {
        let missing: Vec<_> = self
            .weights
            .iter()
            .enumerate()
            .filter_map(|(i, &w)| (w == UNMAPPED && self.base[i][3] != 0).then_some(i))
            .collect();
        if missing.len() > 8192 && missing.len() > self.weights.len() / 20 {
            self.fill_wide_holes(missing);
        } else {
            self.complete_missing::<false>(missing, |_| {});
        }
    }
    // Buried contact charts can leave a wide region of visible surface
    // uncovered. Each weight depends only on earlier waves. After the
    // initial boundary scan, newly filled pixels find the entire next rim.
    fn fill_wide_holes(&mut self, mut queue: Vec<usize>) {
        let mut wave = Vec::new();
        for &i in &queue {
            self.nearest[i] = f32::NEG_INFINITY;
            if let Some((w, _)) = self.contribution::<false>(i) {
                wave.push((i, w));
            }
        }
        let wave_limit = 4 + self.height / 40;
        for step in 0..wave_limit {
            if wave.is_empty() {
                break;
            }
            for &(i, w) in &wave {
                self.weights[i] = w;
            }
            if step + 1 == wave_limit {
                break;
            }
            queue.clear();
            for &(i, _) in &wave {
                let depth = self.depth[i];
                if !depth.is_finite() {
                    continue;
                }
                for j in self.neighbors(i) {
                    if self.weights[j] != UNMAPPED
                        || self.base[j][3] == 0
                        || self.nearest[j] != f32::NEG_INFINITY
                    {
                        continue;
                    }
                    if self.depth[j].is_finite() && (self.depth[j] - depth).abs() > self.pixel * 5.
                    {
                        continue;
                    }
                    // Raster depth has served its purpose. Reuse it to visit
                    // an as-yet-unfilled neighbor just once on this wave.
                    self.nearest[j] = 0.;
                    queue.push(j);
                }
            }
            wave.clear();
            for &i in &queue {
                if let Some((w, _)) = self.contribution::<false>(i) {
                    wave.push((i, w));
                }
            }
        }
    }
    fn neighbors(&self, i: usize) -> [usize; 4] {
        let x = i % self.width;
        [
            i.checked_sub(self.width).unwrap_or(i),
            if i + self.width < self.weights.len() {
                i + self.width
            } else {
                i
            },
            if x > 0 { i - 1 } else { i },
            if x + 1 < self.width { i + 1 } else { i },
        ]
    }
    fn contribution<const RECORD: bool>(&self, i: usize) -> Option<(u16, u32)> {
        let mut sum = 0u32;
        let mut mask = 0u32;
        let mut count = 0;
        for (direction, j) in self.neighbors(i).into_iter().enumerate() {
            let depth = self.depth[j];
            if self.weights[j] == UNMAPPED || !depth.is_finite() {
                continue;
            }
            // Partially covered silhouette pixels without a center depth may
            // receive a weight. Only a finite visible surface can relay one.
            if self.depth[i].is_finite() && (depth - self.depth[i]).abs() > self.pixel * 5. {
                continue;
            }
            sum += u32::from(self.weights[j]);
            count += 1;
            if RECORD {
                mask |= 1 << direction;
            }
        }
        sum.checked_div(count).map(|w| (w as u16, mask))
    }
    fn complete_missing<const RECORD: bool>(
        &mut self,
        mut missing: Vec<usize>,
        mut record: impl FnMut(u32),
    ) {
        let mut wave = Vec::new();
        for _ in 0..(4 + self.height / 40) {
            if missing.is_empty() {
                break;
            }
            missing.retain(|&i| {
                if let Some((w, mask)) = self.contribution::<RECORD>(i) {
                    wave.push((i, w));
                    record(i as u32 | mask << 22);
                    false
                } else {
                    true
                }
            });
            if wave.is_empty() {
                break;
            }
            for (i, w) in wave.drain(..) {
                self.weights[i] = w;
            }
        }
        for i in missing {
            record(i as u32);
        }
    }
}

thread_local! { static MAP: RefCell<HeatMap> = RefCell::default(); }

#[no_mangle]
pub extern "C" fn heat_base(count: usize) -> *mut u8 {
    if count == 0 || count > 4 * 1024 * 1024 {
        return std::ptr::null_mut();
    }
    MAP.with_borrow_mut(|m| {
        m.coverage = CoverageCache::Cold;
        m.base.resize(count, [0; 4]);
        m.depth.resize(count, f32::NEG_INFINITY);
        m.base.as_mut_ptr().cast()
    })
}

#[no_mangle]
pub extern "C" fn heat_depth() -> *mut f32 {
    MAP.with_borrow_mut(|m| {
        m.coverage = CoverageCache::Cold;
        m.depth.as_mut_ptr()
    })
}

#[no_mangle]
pub extern "C" fn heat_charts(count: usize) -> *mut f32 {
    if count == 0 || count > 384 * 17 * 17 {
        return std::ptr::null_mut();
    }
    MAP.with_borrow_mut(|m| {
        if m.samples.len() != count {
            m.coverage = CoverageCache::Cold;
        }
        m.samples.resize(count, [0.; 4]);
        m.samples.as_mut_ptr().cast()
    })
}

// Only a second weight change on an unchanged projection pays for capture.
#[derive(Default)]
enum CoverageCache {
    #[default]
    Cold,
    Reweighted,
    TooLarge,
    Ready(Coverage),
}

struct Run {
    start: u32,
    len: u16,
    facet: u32,
}
struct Coverage {
    large_holes: bool,
    runs: Vec<Run>,
    missing: Vec<u32>,
    frame: (usize, usize, u32, usize),
}

enum CoveredSpan {
    Triangle(Run),
    Missing(u32),
}
impl Coverage {
    fn visit(
        frame: &Frame<'_>,
        ids: &[[u8; 4]],
        mut span: impl FnMut(CoveredSpan) -> Option<()>,
    ) -> Option<()> {
        for (y, row) in frame.weights.chunks_exact(frame.width).enumerate() {
            let mut x = 0;
            while x < row.len() {
                let i = y * frame.width + x;
                if row[x] == UNMAPPED {
                    if frame.base[i][3] != 0 {
                        span(CoveredSpan::Missing(i as u32))?;
                    }
                    x += 1;
                    continue;
                }
                let facet = ids[i];
                let first = x;
                x += 1;
                while x < row.len() && row[x] != UNMAPPED && ids[y * frame.width + x] == facet {
                    x += 1;
                }
                span(CoveredSpan::Triangle(Run {
                    start: i as u32,
                    len: (x - first) as u16,
                    facet: u32::from_le_bytes(facet),
                }))?;
            }
        }
        Some(())
    }
    fn capture(frame: &Frame<'_>, ids: &[[u8; 4]], n: usize) -> Option<Self> {
        // The same one-mebibyte cache can fit a sparse chart with a large
        // visible hole or a dense chart with a small silhouette. Count before
        // allocating, so growing a Vec never temporarily exceeds the budget.
        const BUDGET: usize = 1024 * 1024;
        let (mut bytes, mut nr, mut nm) = (0, 0, 0);
        Self::visit(frame, ids, |span| {
            match span {
                CoveredSpan::Triangle(_) => {
                    nr += 1;
                    bytes += std::mem::size_of::<Run>();
                }
                CoveredSpan::Missing(_) => {
                    nm += 1;
                    bytes += std::mem::size_of::<u32>();
                }
            }
            (nr * std::mem::size_of::<Run>() <= BUDGET).then_some(())
        })?;
        let large_holes = bytes > BUDGET;
        if large_holes && nr == 0 {
            return None;
        }
        let mut runs = Vec::with_capacity(nr);
        let mut missing = Vec::with_capacity(if large_holes { 0 } else { nm });
        Self::visit(frame, ids, |span| {
            match span {
                CoveredSpan::Triangle(r) => runs.push(r),
                CoveredSpan::Missing(i) => {
                    if !large_holes {
                        missing.push(i);
                    }
                }
            }
            Some(())
        })?;
        Some(Self {
            large_holes,
            runs,
            missing,
            frame: (frame.width, frame.height, frame.pixel.to_bits(), n),
        })
    }
    fn paint(&self, frame: &mut Frame<'_>, samples: &[Sample], stride: usize, out: &mut [[u8; 4]]) {
        if self.large_holes {
            frame.weights.fill(UNMAPPED);
        }
        for r in &self.runs {
            let j = (r.facet / 2) as usize;
            let a = samples[j];
            let (b, c) = if r.facet % 2 == 0 {
                (samples[j + 1], samples[j + stride + 1])
            } else {
                (samples[j + stride + 1], samples[j + stride])
            };
            let basis = TriangleBasis::new(a, b, c);
            let start = r.start as usize;
            let x = start % frame.width;
            let dy = (start / frame.width) as f32 + 0.5 - a[1];
            for lane in 0..r.len as usize {
                let dx = (x + lane) as f32 + 0.5 - a[0];
                let [u, v] = basis.barycentric(dx, dy);
                let code = influence_code(a, b, c, u, v);
                let i = start + lane;
                frame.weights[i] = code;
                if !self.large_holes {
                    out[i] = tint(frame.base[i], f32::from(code) / SCALE);
                }
            }
        }
        if self.large_holes {
            // The chart intervals alone fit the cache. They still avoid a
            // full geometry raster on every change of influence radius.
            frame.complete();
            for ((dst, &src), &w) in out.iter_mut().zip(frame.base).zip(frame.weights.iter()) {
                *dst = if w == UNMAPPED {
                    src
                } else {
                    tint(src, f32::from(w) / SCALE)
                };
            }
            return;
        }
        // Entries are ordered by propagation wave. A direction bit refers only
        // to a covered pixel or an earlier wave, so a single pass reproduces the
        // original integer averaging regardless of the current radius.
        for &entry in &self.missing {
            let i = (entry & ((1 << 22) - 1)) as usize;
            let mask = entry >> 22;
            if mask == 0 {
                frame.weights[i] = UNMAPPED;
                out[i] = frame.base[i];
                continue;
            }
            let mut sum = 0u32;
            if mask & 1 != 0 {
                sum += u32::from(frame.weights[i - frame.width]);
            }
            if mask & 2 != 0 {
                sum += u32::from(frame.weights[i + frame.width]);
            }
            if mask & 4 != 0 {
                sum += u32::from(frame.weights[i - 1]);
            }
            if mask & 8 != 0 {
                sum += u32::from(frame.weights[i + 1]);
            }
            let w = (sum / mask.count_ones()) as u16;
            frame.weights[i] = w;
            out[i] = tint(frame.base[i], f32::from(w) / SCALE);
        }
    }
}

fn raster<const RECORD: bool>(
    frame: &mut Frame,
    samples: &[Sample],
    n: usize,
    output: &mut [[u8; 4]],
) {
    let stride = n + 1;
    for (face, grid) in samples.chunks_exact(stride * stride).enumerate() {
        for y in 0..n {
            for x in 0..n {
                let j = y * stride + x;
                let (a, b, c, d) = (grid[j], grid[j + 1], grid[j + stride + 1], grid[j + stride]);
                // A facet stores its first chart sample and a diagonal selector.
                let facet = (2 * (face * stride * stride + j)) as u32;
                frame.triangle::<RECORD>(a, b, c, facet, output);
                frame.triangle::<RECORD>(a, c, d, facet + 1, output);
            }
        }
    }
}

#[no_mangle]
pub extern "C" fn shade_heat(w: usize, h: usize, pixel: f32, n: usize) -> *const u8 {
    shade(w, h, pixel, n, false)
}
/// Only chart influence values may have changed since the last shade pass.
#[no_mangle]
pub extern "C" fn reweight_heat(w: usize, h: usize, pixel: f32, n: usize) -> *const u8 {
    shade(w, h, pixel, n, true)
}
fn shade(w: usize, h: usize, pixel: f32, n: usize, reuse: bool) -> *const u8 {
    if !crate::supported_frame(w, h) || !matches!(n, 8 | 16) || !pixel.is_finite() || pixel <= 0. {
        return std::ptr::null();
    }
    MAP.with_borrow_mut(|map| {
        let HeatMap {
            samples,
            base,
            depth,
            output,
            nearest,
            weights,
            coverage,
        } = map;
        if !reuse || matches!(coverage,CoverageCache::Ready(c) if c.frame!=(w,h,pixel.to_bits(),n))
        {
            *coverage = CoverageCache::Cold;
        }
        let stride = n + 1;
        if base.len() != w * h || !samples.len().is_multiple_of(stride * stride) {
            return std::ptr::null();
        }
        output.resize(base.len(), [0; 4]);
        if let Some(first) = samples.first().map(|s| s[3]) {
            if samples.iter().all(|s| s[3] == first) {
                for (dst, &src) in output.iter_mut().zip(base.iter()) {
                    *dst = tint(src, first);
                }
                return output.as_ptr().cast();
            }
        }
        if !matches!(coverage, CoverageCache::Ready(_)) {
            weights.clear();
            weights.resize(w * h, UNMAPPED);
            nearest.clear();
            nearest.resize(w * h, f32::NEG_INFINITY);
        }
        let mut frame = Frame {
            width: w,
            height: h,
            pixel,
            base,
            depth,
            weights,
            nearest,
        };
        match coverage {
            CoverageCache::Ready(hit) => {
                hit.paint(&mut frame, samples, stride, output);
                return output.as_ptr().cast();
            }
            CoverageCache::Reweighted => {
                // The final color pass overwrites these temporary facet IDs.
                raster::<true>(&mut frame, samples, n, output);
                *coverage = Coverage::capture(&frame, output, n)
                    .map_or(CoverageCache::TooLarge, CoverageCache::Ready);
            }
            _ => {
                raster::<false>(&mut frame, samples, n, output);
                if reuse && matches!(coverage, CoverageCache::Cold) {
                    *coverage = CoverageCache::Reweighted;
                }
            }
        }
        match coverage {
            CoverageCache::Ready(hit) if !hit.large_holes => {
                // Four direction bits fit above the 22-bit index of a supported frame.
                let pending = hit.missing.iter().map(|&i| i as usize).collect();
                hit.missing.clear();
                frame.complete_missing::<true>(pending, |entry| hit.missing.push(entry));
            }
            _ => frame.complete(),
        }
        for ((dst, &src), &w) in output.iter_mut().zip(base.iter()).zip(weights.iter()) {
            *dst = if w == UNMAPPED {
                src
            } else {
                tint(src, f32::from(w) / SCALE)
            };
        }
        output.as_ptr().cast()
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn visible_surface_extends_to_the_rim_without_coloring_the_foreground_or_air() {
        let mut base = [[140, 140, 140, 255]; 8];
        base[7][3] = 0;
        let depth = [0., 0., 0., 0., 2., 2., 2., f32::NEG_INFINITY];
        let mut weights = [UNMAPPED; 8];
        let mut nearest = [f32::NEG_INFINITY; 8];
        let mut frame = Frame {
            width: 8,
            height: 1,
            pixel: 0.01,
            base: &base,
            depth: &depth,
            weights: &mut weights,
            nearest: &mut nearest,
        };
        frame.triangle::<false>(
            [0., 0., 0., 1.],
            [0., 2., 0., 1.],
            [9., 0., 0., 1.],
            0,
            &mut [],
        );
        assert_eq!(frame.weights[4], UNMAPPED);
        frame.weights[2] = UNMAPPED;
        frame.weights[3] = UNMAPPED;
        frame.weights[6] = 0;
        frame.complete();
        assert_eq!(
            frame.weights,
            &[65534, 65534, 65534, 65534, 0, 0, 0, UNMAPPED]
        );
    }

    #[test]
    fn stationary_weight_changes_match_a_fresh_depth_test() {
        let (w, h, n) = (63, 47, 8);
        let stride = n + 1;
        let samples = 2 * stride * stride;
        heat_base(w * h);
        heat_depth();
        heat_charts(samples);
        MAP.with_borrow_mut(|m| {
            for i in 0..w * h {
                m.base[i] = [
                    40 + (i % 120) as u8,
                    117,
                    180,
                    if i % 17 == 0 { 0 } else { 179 },
                ];
                m.depth[i] = if i % 19 == 0 { f32::NEG_INFINITY } else { 0. };
            }
            for (i, s) in m.samples.iter_mut().enumerate() {
                let face = i / (stride * stride);
                let x = (i % stride) as f32;
                let y = (i / stride % stride) as f32;
                // The front sheet overlaps the first; silhouettes and omitted
                // chart samples exercise the original depth-completion waves.
                *s = [
                    4. + 7. * x + face as f32 * 3.,
                    43. - 4.9 * y,
                    if face == 0 { 0. } else { 0.08 * (x - y) },
                    0.,
                ];
                if face == 1 && i % 7 == 0 {
                    s[2] = f32::NAN;
                }
            }
        });
        let render = |step, reuse| {
            MAP.with_borrow_mut(|m| {
                for (i, s) in m.samples.iter_mut().enumerate() {
                    s[3] = if step == 3 {
                        1.
                    } else {
                        ((i * 17 + step * 29) % 73) as f32 / 72.
                    };
                }
            });
            if reuse {
                reweight_heat(w, h, 0.03, n);
            } else {
                shade_heat(w, h, 0.03, n);
            }
            MAP.with_borrow(|m| m.output.clone())
        };
        let reference: Vec<_> = (0..7).map(|step| render(step, false)).collect();
        for (step, expected) in reference.iter().enumerate() {
            assert_eq!(&render(step, step != 0), expected);
        }
        MAP.with_borrow(|m| assert!(matches!(m.coverage, CoverageCache::Ready(_))));
        // Direct writers to the depth buffer must invalidate the previous winners.
        heat_depth();
        MAP.with_borrow_mut(|m| m.depth.fill(10.));
        let new = render(1, true);
        assert_ne!(new, reference[1]);
        assert_eq!(new, render(1, false));
        MAP.with_borrow(|m| assert!(matches!(m.coverage, CoverageCache::Cold)));
    }

    #[test]
    fn a_propagated_rim_matches_full_wave_scans_on_depth_steps_and_silhouettes() {
        for (width, height) in [(241, 139), (1, 517), (509, 1)] {
            let count = width * height;
            let mut base = vec![[146, 142, 131, 255]; count];
            let mut depth = vec![0.; count];
            let mut initial = vec![UNMAPPED; count];
            for i in 0..count {
                let x = i % width;
                let y = i / width;
                if (x * 17 + y * 19) % 83 == 0 {
                    base[i][3] = 0;
                } else if (x * 13 + y * 7) % 79 == 0 {
                    depth[i] = f32::NEG_INFINITY;
                    base[i][3] = 96;
                } else {
                    depth[i] = if x > width / 2 { 0.2 } else { 0. };
                    if (x * 29 + y * 31) % 137 == 0 || (x == 0 && y % 4 == 1) {
                        initial[i] = if i % 3 == 0 { 0 } else { (i % 65534) as u16 };
                    }
                }
            }
            let unresolved: Vec<usize> = (0..count)
                .filter(|&i| initial[i] == UNMAPPED && base[i][3] != 0)
                .collect();
            let mut expected = initial.clone();
            let mut nearest = vec![17.; count];
            Frame {
                width,
                height,
                pixel: 0.01,
                base: &base,
                depth: &depth,
                weights: &mut expected,
                nearest: &mut nearest,
            }
            .complete_missing::<false>(unresolved.clone(), |_| {});
            let mut actual = initial;
            Frame {
                width,
                height,
                pixel: 0.01,
                base: &base,
                depth: &depth,
                weights: &mut actual,
                nearest: &mut nearest,
            }
            .fill_wide_holes(unresolved);
            assert_eq!(actual, expected);
        }
    }

    #[test]
    fn coverage_can_share_its_byte_budget_between_runs_and_silhouette_samples() {
        let (width, height) = (500, 240);
        let count = width * height;
        let base = vec![[120, 140, 170, 255]; count];
        let depth = vec![0.; count];
        let mut weights = vec![UNMAPPED; count];
        let mut nearest = vec![0.; count];
        let ids = (0..count)
            .map(|i| (i as u32 % 210).to_le_bytes())
            .collect::<Vec<_>>();
        // More than 65,536 holes still fit alongside these 40,000 intervals.
        weights[..40_000].fill(42);
        let frame = Frame {
            width,
            height,
            pixel: 0.01,
            base: &base,
            depth: &depth,
            weights: &mut weights,
            nearest: &mut nearest,
        };
        let cached = Coverage::capture(&frame, &ids, 8).unwrap();
        assert_eq!((cached.runs.len(), cached.missing.len()), (40_000, 80_000));
        assert!(
            cached.runs.capacity() * std::mem::size_of::<Run>() + cached.missing.capacity() * 4
                <= 1024 * 1024
        );
    }

    #[test]
    fn oversize_silhouette_reuses_only_the_visible_chart_intervals() {
        let (w, h, n) = (700, 500, 8);
        let span = n + 1;
        heat_base(w * h);
        heat_depth();
        heat_charts(span * span);
        MAP.with_borrow_mut(|m| {
            for i in 0..w * h {
                m.depth[i] = if i % 233 == 0 {
                    f32::NEG_INFINITY
                } else if i % w > 340 {
                    0.37
                } else {
                    0.
                };
                m.base[i] = [90, 115, 124, if i % 147 == 0 { 0 } else { 225 }];
            }
            for (i, p) in m.samples.iter_mut().enumerate() {
                let x = (i % span) as f32;
                let y = (i / span) as f32;
                *p = [260. + 15. * x, 265. - 16. * y, 0., 0.];
            }
        });
        let paint = |step: usize, warm: bool| {
            MAP.with_borrow_mut(|m| {
                for (i, p) in m.samples.iter_mut().enumerate() {
                    p[3] = if step == 3 {
                        0.
                    } else {
                        ((i * 73 + step * 41) % 239) as f32 / 238.
                    };
                }
            });
            if warm {
                reweight_heat(w, h, 0.01, n);
            } else {
                shade_heat(w, h, 0.01, n);
            }
            MAP.with_borrow(|m| m.output.clone())
        };
        let expected: Vec<_> = (0..6).map(|i| paint(i, false)).collect();
        for (i, reference) in expected.iter().enumerate() {
            assert_eq!(&paint(i, i != 0), reference);
        }
        MAP.with_borrow(|m| match &m.coverage {
            CoverageCache::Ready(c) => {
                assert!(c.large_holes && !c.runs.is_empty());
                assert_eq!(c.missing.capacity(), 0);
                assert!(c.runs.capacity() * std::mem::size_of::<Run>() <= 1024 * 1024);
            }
            _ => panic!("the projected triangles should fit"),
        });
    }

    #[test]
    fn a_fragmented_frame_abandons_coverage_capture() {
        let count = 512 * 768;
        let base = vec![[127, 127, 127, 255]; count];
        let depth = vec![0.; count];
        let mut weights = vec![0; count];
        let mut nearest = vec![0.; count];
        let ids: Vec<_> = (0..count).map(|i| (i as u32 % 2).to_le_bytes()).collect();
        let frame = Frame {
            width: 512,
            height: 768,
            pixel: 0.1,
            base: &base,
            depth: &depth,
            weights: &mut weights,
            nearest: &mut nearest,
        };
        assert!(Coverage::capture(&frame, &ids, 8).is_none());
        frame.weights.fill(UNMAPPED);
        assert!(Coverage::capture(&frame, &ids, 8).is_none());
    }

    #[test]
    fn bounded_quantization_keeps_both_sides_of_each_half_step() {
        for i in 0..u16::MAX {
            let half = f32::from(i) + 0.5;
            for point in [half.next_down(), half, half.next_up()] {
                assert_eq!(quantize(point), point.round() as u16);
            }
        }
    }

    #[test]
    fn color_preserves_coverage_and_light_and_fades_to_material() {
        let base = [164, 151, 143, 127];
        assert_eq!(tint(base, 0.), base);
        let red = tint(base, 1.);
        let yellow = tint(base, 0.22);
        assert!(red[0] > red[1] * 3 && yellow[1] > red[1] + 90);
        assert_eq!(red[3], 127);
        assert!(tint([70, 60, 55, 127], 1.)[0] < red[0]);
    }
}
