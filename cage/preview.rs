//! Fast silhouette coverage from the closest SDF distance on existing rays.
//! The accurate settled pass supersamples the boundary. Interactive motion
//! uses adjacent samples and leaves the geometric hit depth unchanged.
pub(super) const HIT: u16 = 1 << 8;
pub(super) const MISS_DISTANCE: u16 = 1 << 11;
const SCALE: f32 = 128.;

pub(super) fn encode_miss(distance_in_pixels: f32) -> u16 {
    MISS_DISTANCE | (distance_in_pixels * SCALE).clamp(0., 255.).round() as u16
}
fn distance(sample: u16) -> f32 {
    f32::from(sample as u8) / SCALE
}

pub(super) fn resolve(samples: &[u16], pixels: &mut [u8], width: usize, height: usize) {
    if width < 3 || height < 3 {
        return;
    }
    let w = width as isize;
    let around = [
        (-w - 1, -1., -1.),
        (-w, 0., -1.),
        (-w + 1, 1., -1.),
        (-1, -1., 0.),
        (1, 1., 0.),
        (w - 1, -1., 1.),
        (w, 0., 1.),
        (w + 1, 1., 1.),
    ];
    for y in 1..height - 1 {
        for x in 1..width - 1 {
            let i = y * width + x;
            let s = samples[i];
            if s & HIT == 0 {
                if s & MISS_DISTANCE == 0 {
                    continue;
                }
                let alpha = 0.5 - distance(s);
                if alpha <= 0. {
                    continue;
                }
                // Borrow the straight surface color of the nearest hit. Keep
                // depth tied to genuine ray hits for accurate cage picking.
                let mut best = None;
                let mut step = 3.;
                for &(offset, dx, dy) in &around {
                    let j = (i as isize + offset) as usize;
                    let d = dx * dx + dy * dy;
                    if samples[j] & HIT != 0 && d < step {
                        step = d;
                        best = Some(j);
                    }
                }
                if let Some(j) = best {
                    pixels.copy_within(4 * j..4 * j + 3, 4 * i);
                    pixels[4 * i + 3] = (255. * alpha).round() as u8;
                }
                continue;
            }
            if [i - width, i + width, i - 1, i + 1]
                .iter()
                .all(|&j| samples[j] & HIT != 0)
            {
                continue;
            }
            // The distribution of nearby misses estimates the outward screen
            // normal. Transport their signed distances back to this hit.
            let (mut nx, mut ny) = (0.0f32, 0.0f32);
            for &(offset, dx, dy) in &around {
                let j = (i as isize + offset) as usize;
                if samples[j] & HIT == 0 {
                    let wt = 1. / (dx * dx + dy * dy);
                    nx += dx * wt;
                    ny += dy * wt;
                }
            }
            let length = nx.hypot(ny);
            if length < 0.1 {
                continue;
            }
            let mut sum = 0.;
            let mut weights = 0.;
            for &(offset, dx, dy) in &around {
                let neighbor = samples[(i as isize + offset) as usize];
                if neighbor & MISS_DISTANCE == 0 {
                    continue;
                }
                let projection = (nx * dx + ny * dy) / length;
                if projection <= 0. {
                    continue;
                }
                let weight = projection / (dx * dx + dy * dy);
                sum += (distance(neighbor) - projection) * weight;
                weights += weight;
            }
            if weights > 0. {
                pixels[4 * i + 3] = ((0.5 - sum / weights).clamp(0.5, 1.) * 255.).round() as u8;
            }
        }
    }
}
