//! Check the fitted float32 guide before accepting a bridge into the cage.
use super::SurfaceTriangle;
use crate::{add, cross, dot};

pub(super) fn valid_triangle(triangle: &SurfaceTriangle) -> bool {
    let [a, b, c] = triangle.points;
    let normal = cross(add(b, a, -1.), add(c, a, -1.));
    let squared_area = dot(normal, normal);
    triangle.cell <= 0x00ff_ffff
        && triangle.points.iter().flatten().all(|x| x.is_finite())
        && squared_area.is_finite()
        && squared_area >= f32::MIN_POSITIVE
}

/// Six times the signed volume of the tetrahedron between a guide triangle
/// and a nearby origin, evaluated from the same float32 points as the field.
pub(super) fn volume_term(triangle: &SurfaceTriangle, origin: [f64; 3]) -> f64 {
    let [u, v, w] = triangle
        .points
        .map(|p| std::array::from_fn::<_, 3, _>(|i| f64::from(p[i]) - origin[i]));
    u[0] * (v[1] * w[2] - v[2] * w[1])
        + u[1] * (v[2] * w[0] - v[0] * w[2])
        + u[2] * (v[0] * w[1] - v[1] * w[0])
}

#[cfg(feature = "project")]
pub(crate) fn validate_bridge_guide(
    triangles: &[SurfaceTriangle],
) -> Result<(), super::SurfaceError> {
    validate(triangles.iter().copied())
}

#[cfg(any(feature = "project", target_arch = "wasm32"))]
fn validate(rows: impl Iterator<Item = SurfaceTriangle>) -> Result<(), super::SurfaceError> {
    let mut rows = rows.peekable();
    let origin = rows.peek().ok_or(super::SurfaceError::Empty)?.points[0].map(f64::from);
    let mut volume_six = 0.;
    for (index, triangle) in rows.enumerate() {
        if !valid_triangle(&triangle) {
            return Err(super::SurfaceError::InvalidTriangle(index));
        }
        volume_six += volume_term(&triangle, origin);
    }
    if volume_six <= 0. {
        return Err(super::SurfaceError::EmptyInterior);
    }
    Ok(())
}

/// Read the triangle prefix of the ordinary packed local-space surface.
#[cfg(target_arch = "wasm32")]
#[no_mangle]
pub extern "C" fn bridge_boundary_valid(count: usize) -> bool {
    crate::INPUT.with_borrow(|data| {
        let Some(rows) = count.checked_mul(10).and_then(|len| data.get(..len)) else {
            return false;
        };
        validate(rows.as_chunks::<10>().0.iter().map(
            |&[owner, ax, ay, az, bx, by, bz, cx, cy, cz]| SurfaceTriangle {
                cell: if owner.fract() == 0. && owner >= 0. {
                    owner as u32
                } else {
                    u32::MAX
                },
                points: [[ax, ay, az], [bx, by, bz], [cx, cy, cz]],
            },
        ))
        .is_ok()
    })
}
