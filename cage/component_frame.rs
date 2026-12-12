//! Right-handed component orientation from evaluated surface derivatives.
use crate::hexahedron::{cross, dot};

type V = [f64; 3];
#[derive(Clone, Copy, Debug, Default)]
#[repr(C)]
pub struct FrameSample {
    /// Outward normal, optionally scaled by supported surface area.
    pub normal: V,
    /// A preferred direction along the active face, edge or vertex fan.
    pub tangent: V,
}
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ComponentFrame {
    pub x: V,
    pub y: V,
    pub z: V,
}
fn unit(v: V) -> Option<V> {
    let length = dot(v, v).sqrt();
    (length.is_finite() && length > 0.).then(|| v.map(|x| x / length))
}
impl ComponentFrame {
    /// Average the selected normals and use the active component's tangent.
    /// Opposing selections use the active component's outward normal when
    /// their resultant is too small to determine a reliable direction.
    pub fn from_samples(samples: &[FrameSample], active: usize) -> Option<Self> {
        let active = samples.get(active)?;
        let mut sum = [0.; 3];
        let mut weight = 0.;
        for s in samples {
            if !s.normal.iter().chain(&s.tangent).all(|x| x.is_finite()) {
                return None;
            }
            weight += dot(s.normal, s.normal).sqrt();
            for (dst, n) in sum.iter_mut().zip(s.normal) {
                *dst += n;
            }
        }
        // Projection onto a sampled distance field perturbs opposite chart
        // normals slightly. A nearly canceled sum amplifies that noise.
        let z = if dot(sum, sum).sqrt() > weight * 0.01 {
            unit(sum)
        } else {
            unit(active.normal)
        }?;
        let tangent = unit(active.tangent);
        let y = tangent
            .map(|t| cross(z, t))
            .filter(|v| dot(*v, *v) > 1e-12)
            .and_then(unit)
            .or_else(|| {
                // Pick the world axis with the longest projected tangent.
                let k = (0..3)
                    .min_by(|&a, &b| z[a].abs().total_cmp(&z[b].abs()))
                    .unwrap();
                let mut reference = [0.; 3];
                reference[k] = 1.;
                unit(cross(z, reference))
            })?;
        Some(Self {
            x: cross(y, z),
            y,
            z,
        })
    }
}

#[cfg(target_arch = "wasm32")]
mod wasm {
    use super::*;
    use std::cell::RefCell;
    thread_local! {
        static SAMPLES:RefCell<Vec<FrameSample>>=const{RefCell::new(Vec::new())};
        static AXES:RefCell<[V;3]>=const{RefCell::new([[0.;3];3])};
    }
    #[no_mangle]
    pub extern "C" fn orientation_samples(count: usize) -> *mut f64 {
        if !(1..=1536).contains(&count) {
            return std::ptr::null_mut();
        }
        SAMPLES.with_borrow_mut(|rows| {
            rows.resize(count, FrameSample::default());
            rows.as_mut_ptr().cast()
        })
    }
    #[no_mangle]
    pub extern "C" fn orientation_axes(active: usize) -> *const f64 {
        SAMPLES.with_borrow(|rows| match ComponentFrame::from_samples(rows, active) {
            None => std::ptr::null(),
            Some(frame) => AXES.with_borrow_mut(|out| {
                *out = [frame.x, frame.y, frame.z];
                out.as_ptr().cast()
            }),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn weighted_normals_and_active_chart_tangent() {
        let face = FrameSample {
            normal: [0., 0., 3.],
            tangent: [1., 0., 0.],
        };
        let wall = FrameSample {
            normal: [4., 0., 0.],
            tangent: [0., 1., 0.],
        };
        for active in 0..2 {
            let frame = ComponentFrame::from_samples(&[face, wall], active).unwrap();
            assert!((dot(frame.z, [0.8, 0., 0.6]) - 1.).abs() < 1e-12);
            let expected = if active == 0 {
                [0.6, 0., -0.8]
            } else {
                [0., 1., 0.]
            };
            assert!((dot(frame.x, expected) - 1.).abs() < 1e-12);
        }
        assert!(ComponentFrame::from_samples(&[face], 1).is_none());
        assert!(ComponentFrame::from_samples(&[FrameSample::default()], 0).is_none());
    }
    #[test]
    fn opposing_chart_samples_with_projection_noise_use_the_active_face() {
        let upper = FrameSample {
            normal: [0., 0., 1.],
            tangent: [1., 0., 0.],
        };
        let lower = FrameSample {
            normal: [0., 0.003, -1.],
            ..upper
        };
        let frame = ComponentFrame::from_samples(&[upper, lower], 1).unwrap();
        assert!(dot(frame.z, unit(lower.normal).unwrap()) > 1. - 1e-12);
    }
    #[test]
    fn oblique_tangent_opposing_fans_and_axial_fallback() {
        let first = FrameSample {
            normal: [1., 2., 3.],
            tangent: [1., 0., 1.],
        };
        let other = FrameSample {
            normal: first.normal.map(|v| -v),
            tangent: [0., 1., 0.],
        };
        for (rows, id) in [
            (&[first, other], 0),
            (&[first, other], 1),
            (
                &[
                    FrameSample {
                        tangent: first.normal,
                        ..first
                    },
                    first,
                ],
                0,
            ),
        ] {
            let frame = ComponentFrame::from_samples(rows, id).unwrap();
            assert!(dot(frame.z, rows[id].normal) > 0.);
            assert!((dot(frame.x, frame.x) - 1.).abs() < 1e-12);
            assert!(dot(frame.y, frame.z).abs() < 1e-12);
            assert!((dot(cross(frame.x, frame.y), frame.z) - 1.).abs() < 1e-12);
        }
    }
}
