//! Translation between double-precision editable geometry and a float32 surface.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct SurfaceFrame {
    pub origin: [f64; 3],
}

impl SurfaceFrame {
    /// Center distant coordinates on a power-of-two grid near the cage.
    /// Snapping avoids shifting the frame on every edit. Ordinary cages
    /// keep the zero origin and their original float32 representation.
    pub fn for_positions(points: &[[f64; 3]]) -> Self {
        let mut lo = [f64::INFINITY; 3];
        let mut hi = [f64::NEG_INFINITY; 3];
        for p in points {
            for i in 0..3 {
                lo[i] = lo[i].min(p[i]);
                hi[i] = hi[i].max(p[i]);
            }
        }
        let extent = (0..3).map(|i| hi[i] - lo[i]).fold(0., f64::max);
        if extent <= 0. || !extent.is_finite() {
            return Self::default();
        }
        let center: [f64; 3] = std::array::from_fn(|i| lo[i] + 0.5 * (hi[i] - lo[i]));
        if center.iter().all(|x| x.abs() <= 1024. * extent) {
            return Self::default();
        }
        let step = 2f64.powi(extent.log2().ceil() as i32);
        Self {
            origin: center.map(|x| (x / step + 0.5).floor() * step),
        }
    }
    pub fn to_local(self, world: [f64; 3]) -> [f32; 3] {
        std::array::from_fn(|i| (world[i] - self.origin[i]) as f32)
    }
    pub fn to_world(self, local: [f32; 3]) -> [f64; 3] {
        std::array::from_fn(|i| self.origin[i] + f64::from(local[i]))
    }
}
