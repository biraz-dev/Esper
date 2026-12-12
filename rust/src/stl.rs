//! Binary STL precision cleanup for generated surfaces, ported from
//! TypeScript with the same results: corners of generated faces weld to a
//! canonical vertex within a tolerance tied to Float32 output precision, and
//! faces that collapse are dropped. Faces outside the given ranges pass
//! through untouched.
// Face loops index several parallel arrays by face number.
#![allow(clippy::needless_range_loop)]
use crate::fasthash::FastMap;
use crate::jsmath;

const MIB: f64 = 1048576.;

fn f32_at(bytes: &[u8], at: usize) -> f32 {
    f32::from_le_bytes(bytes[at..at + 4].try_into().unwrap())
}
fn u32_at(bytes: &[u8], at: usize) -> u32 {
    u32::from_le_bytes(bytes[at..at + 4].try_into().unwrap())
}

/// floor(log2(x)) for a positive finite x, from its exponent bits. For the
/// Float32 values this receives it equals JavaScript's Math.floor(Math.log2(x)).
pub(crate) fn floor_log2(x: f64) -> i32 {
    let bits = x.to_bits();
    let exponent = ((bits >> 52) & 0x7ff) as i32;
    if exponent == 0 {
        // Subnormal: position of the highest set mantissa bit.
        let mantissa = bits & ((1u64 << 52) - 1);
        return -1074 + (63 - mantissa.leading_zeros() as i32);
    }
    exponent - 1023
}

fn budget_error(memory: f64) -> String {
    format!("STL precision cleanup exceeds its {} MiB budget. Increase the RAM allowance, reduce export detail, or decimate the mesh.", memory / MIB)
}

/// Clean one component: faces in `ranges` (all faces when None). Returns
/// None when no face is affected, so the input stays as it is.
fn clean_component(
    input: &[u8],
    ranges: Option<&[(usize, usize)]>,
    memory: f64,
) -> Result<Option<Vec<u8>>, String> {
    let faces = u32_at(input, 80) as usize;
    if input.len() != 84 + faces * 50 {
        return Err("Invalid binary STL length.".into());
    }
    let mut affected = vec![false; faces];
    match ranges {
        Some(ranges) => {
            for &(start, count) in ranges {
                let (from, to) = (start.min(faces), (start + count).min(faces));
                affected[from..to].fill(true);
            }
        }
        None => affected.fill(true),
    }
    let generated = affected.iter().filter(|&&a| a).count();
    let corners = generated * 3;
    if corners == 0 {
        return Ok(None);
    }
    let mut capacity = 16usize;
    while capacity < corners * 2 {
        capacity *= 2;
    }
    if (input.len() * 2 + corners * 28 + capacity * 4 + faces * 5) as f64 > memory {
        return Err(budget_error(memory));
    }
    let coordinate = |face: usize, index: usize| f32_at(input, 84 + face * 50 + 12 + index * 4);
    let mut maximum = 0f64;
    for face in 0..faces {
        if affected[face] {
            for index in 0..9 {
                let value = coordinate(face, index);
                if !value.is_finite() {
                    return Err("The generated STL has a nonfinite coordinate.".into());
                }
                maximum = jsmath::max(maximum, (value as f64).abs());
            }
        }
    }
    let tolerance = jsmath::max(
        2f64.powi(-149),
        if maximum != 0. {
            2f64.powi(floor_log2(maximum) - 22)
        } else {
            0.
        },
    );
    let squared = tolerance * tolerance;
    let mut points: Vec<[f32; 3]> = Vec::new();
    let mut cells: FastMap<[i64; 3], Vec<u32>> = FastMap::default();
    // Every occurrence of a coordinate welds where its first did. Otherwise a
    // corner that welded to a nearby point could, met again after a nearer
    // point was added, weld there instead, and the faces sharing it would
    // part, leaving a pinhole.
    let mut seen: FastMap<[u32; 3], u32> = FastMap::default();
    let mut weld = |p: [f32; 3]| -> u32 {
        let cell = p.map(|v| (v as f64 / tolerance).floor() as i64);
        if let Some(list) = cells.get(&cell) {
            if let Some(&id) = list.iter().find(|&&id| points[id as usize] == p) {
                return id;
            }
        }
        let (mut found, mut best) = (-1i64, squared);
        for dx in -1..=1 {
            for dy in -1..=1 {
                for dz in -1..=1 {
                    if let Some(list) = cells.get(&[cell[0] + dx, cell[1] + dy, cell[2] + dz]) {
                        for &id in list {
                            let q = points[id as usize];
                            let d = |a: usize| p[a] as f64 - q[a] as f64;
                            let distance = d(0) * d(0) + d(1) * d(1) + d(2) * d(2);
                            if distance < best
                                || distance == best && (found < 0 || (id as i64) < found)
                            {
                                best = distance;
                                found = id as i64;
                            }
                        }
                    }
                }
            }
        }
        if found >= 0 {
            return found as u32;
        }
        let id = points.len() as u32;
        points.push(p);
        cells.entry(cell).or_default().push(id);
        id
    };
    let mut canonical = |p: [f32; 3]| -> u32 {
        let bits = p.map(f32::to_bits);
        *seen.entry(bits).or_insert_with(|| weld(p))
    };
    let mut ids = vec![0u32; corners];
    let mut starts = vec![usize::MAX; faces];
    let mut corner = 0;
    for face in 0..faces {
        if affected[face] {
            starts[face] = corner;
            for vertex in 0..3 {
                ids[corner] = canonical([
                    coordinate(face, vertex * 3),
                    coordinate(face, vertex * 3 + 1),
                    coordinate(face, vertex * 3 + 2),
                ]);
                corner += 1;
            }
        }
    }
    // A face's welded normal, or None when it collapsed.
    let normal = |start: usize| -> Option<[f64; 4]> {
        let (a, b, c) = (
            ids[start] as usize,
            ids[start + 1] as usize,
            ids[start + 2] as usize,
        );
        if a == b || b == c || a == c {
            return None;
        }
        let p = |i: usize, axis: usize| points[i][axis] as f64;
        let (ax, ay, az) = (p(b, 0) - p(a, 0), p(b, 1) - p(a, 1), p(b, 2) - p(a, 2));
        let (bx, by, bz) = (p(c, 0) - p(a, 0), p(c, 1) - p(a, 1), p(c, 2) - p(a, 2));
        let n = [ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx];
        let length = jsmath::hypot(&n);
        (length > 0.).then_some([n[0], n[1], n[2], length])
    };
    let kept = (0..faces)
        .filter(|&face| !affected[face] || normal(starts[face]).is_some())
        .count();
    let mut output = Vec::with_capacity(84 + kept * 50);
    output.extend_from_slice(&input[..80]);
    output.extend_from_slice(&(kept as u32).to_le_bytes());
    for face in 0..faces {
        let source = 84 + face * 50;
        if !affected[face] {
            output.extend_from_slice(&input[source..source + 50]);
            continue;
        }
        let Some([nx, ny, nz, length]) = normal(starts[face]) else {
            continue;
        };
        for value in [nx / length, ny / length, nz / length] {
            output.extend_from_slice(&(value as f32).to_le_bytes());
        }
        for vertex in 0..3 {
            for value in points[ids[starts[face] + vertex] as usize] {
                output.extend_from_slice(&value.to_le_bytes());
            }
        }
        output.extend_from_slice(&input[source + 48..source + 50]);
    }
    Ok(Some(output))
}

/// cleanSDFSTL: separate disconnected ranges so a distant large coordinate
/// cannot set the weld tolerance for a small solid near the origin, then
/// clean each component. Returns None when the input needs no change.
pub fn clean(
    input: &[u8],
    ranges: Option<&[(usize, usize)]>,
    memory_limit_mb: f64,
) -> Result<Option<Vec<u8>>, String> {
    let limit = if memory_limit_mb.is_finite() {
        memory_limit_mb
    } else {
        128.
    };
    let memory = jsmath::max(32., jsmath::min(4096., limit)) * MIB;
    if input.len() < 84 {
        return Err("Invalid binary STL length.".into());
    }
    let faces = u32_at(input, 80) as usize;
    let mut ordered: Vec<(usize, usize)> = ranges
        .map_or(vec![(0, faces)], |r| r.to_vec())
        .into_iter()
        .filter(|r| r.1 > 0)
        .collect();
    ordered.sort_by_key(|r| r.0);
    if ordered.len() < 2 {
        return clean_component(input, Some(&ordered), memory);
    }
    let tolerance = |bounds: &[f64; 6]| {
        let largest = bounds
            .iter()
            .map(|v| v.abs())
            .fold(f64::NEG_INFINITY, jsmath::max);
        2f64.powi(
            floor_log2(if largest == 0. || largest.is_nan() {
                1.
            } else {
                largest
            }) - 22,
        )
    };
    struct Group {
        ranges: Vec<(usize, usize)>,
        bounds: [f64; 6],
    }
    let mut groups: Vec<Group> = Vec::new();
    for &range in &ordered {
        let mut bounds = [
            f64::INFINITY,
            f64::INFINITY,
            f64::INFINITY,
            f64::NEG_INFINITY,
            f64::NEG_INFINITY,
            f64::NEG_INFINITY,
        ];
        for face in range.0..range.0 + range.1 {
            for vertex in 0..3 {
                for axis in 0..3 {
                    let value = f32_at(input, 84 + face * 50 + 12 + vertex * 12 + axis * 4) as f64;
                    bounds[axis] = jsmath::min(bounds[axis], value);
                    bounds[axis + 3] = jsmath::max(bounds[axis + 3], value);
                }
            }
        }
        let mut component = Group {
            ranges: vec![range],
            bounds,
        };
        let mut i = 0;
        while i < groups.len() {
            let other = &groups[i];
            let margin = jsmath::max(tolerance(&component.bounds), tolerance(&other.bounds));
            let apart = (0..3).any(|a| {
                component.bounds[a] > other.bounds[a + 3] + margin
                    || other.bounds[a] > component.bounds[a + 3] + margin
            });
            if apart {
                i += 1;
                continue;
            }
            let other = groups.remove(i);
            component.ranges.extend(other.ranges);
            for a in 0..3 {
                component.bounds[a] = jsmath::min(component.bounds[a], other.bounds[a]);
                component.bounds[a + 3] = jsmath::max(component.bounds[a + 3], other.bounds[a + 3]);
            }
            i = 0;
        }
        groups.push(component);
    }
    if groups.len() == 1 {
        return clean_component(input, Some(&ordered), memory);
    }
    let largest = groups
        .iter()
        .map(|g| g.ranges.iter().map(|r| r.1 * 3).sum::<usize>())
        .max()
        .unwrap_or(0);
    let mut capacity = 16usize;
    while capacity < largest * 2 {
        capacity *= 2;
    }
    if (input.len() * 4 + largest * 20 + capacity * 4 + faces * 5) as f64 > memory {
        return Err(budget_error(memory));
    }
    let mut parts: FastMap<usize, Vec<u8>> = FastMap::default();
    for group in &mut groups {
        group.ranges.sort_by_key(|r| r.0);
        let count: usize = group.ranges.iter().map(|r| r.1).sum();
        let mut packed = Vec::with_capacity(84 + count * 50);
        packed.extend_from_slice(&input[..80]);
        packed.extend_from_slice(&(count as u32).to_le_bytes());
        for &(start, n) in &group.ranges {
            packed.extend_from_slice(&input[84 + start * 50..84 + (start + n) * 50]);
        }
        let cleaned = clean_component(&packed, None, memory)?.unwrap_or(packed);
        parts.insert(group.ranges[0].0, cleaned[84..].to_vec());
    }
    let mut body: Vec<u8> = Vec::new();
    let mut cursor = 0;
    for &(start, count) in &ordered {
        if start > cursor {
            body.extend_from_slice(&input[84 + cursor * 50..84 + start * 50]);
        }
        if let Some(part) = parts.get(&start) {
            body.extend_from_slice(part);
        }
        cursor = start + count;
    }
    if cursor < faces {
        body.extend_from_slice(&input[84 + cursor * 50..]);
    }
    let mut output = Vec::with_capacity(84 + body.len());
    output.extend_from_slice(&input[..80]);
    output.extend_from_slice(&((body.len() / 50) as u32).to_le_bytes());
    output.extend_from_slice(&body);
    Ok(Some(output))
}

thread_local! {
    static CLEANED: std::cell::RefCell<Vec<u8>> = const { std::cell::RefCell::new(Vec::new()) };
}

/// Clean a binary STL (see `clean`); `ranges` holds start/count pairs or is
/// null for all faces. Returns the cleaned byte count, 0 when unchanged, or
/// -1 on failure (message from `nv_error`); take the bytes with `nv_stl_cleaned`.
///
/// # Safety
/// `input` must hold `length` bytes and `ranges` `range_count * 2` u32.
#[no_mangle]
pub unsafe extern "C" fn nv_stl_clean(
    input: *const u8,
    length: usize,
    ranges: *const u32,
    range_count: usize,
    memory_limit_mb: f64,
) -> isize {
    let bytes = std::slice::from_raw_parts(input, length);
    let ranges: Option<Vec<(usize, usize)>> = if ranges.is_null() {
        None
    } else {
        Some(
            std::slice::from_raw_parts(ranges, range_count * 2)
                .as_chunks::<2>()
                .0
                .iter()
                .map(|r| (r[0] as usize, r[1] as usize))
                .collect(),
        )
    };
    match clean(bytes, ranges.as_deref(), memory_limit_mb) {
        Ok(Some(output)) => {
            let n = output.len() as isize;
            CLEANED.with(|stored| *stored.borrow_mut() = output);
            n
        }
        Ok(None) => 0,
        Err(message) => {
            crate::volume::report_error(crate::volume::Error {
                code: 1,
                message: Box::leak(message.into_boxed_str()),
            });
            -1
        }
    }
}

/// Take the cleaned bytes; a null `output` releases them uncopied.
///
/// # Safety
/// `output` must hold the byte count `nv_stl_clean` returned, or be null.
#[no_mangle]
pub unsafe extern "C" fn nv_stl_cleaned(output: *mut u8) {
    CLEANED.with(|stored| {
        let bytes = std::mem::take(&mut *stored.borrow_mut());
        if !output.is_null() {
            std::ptr::copy_nonoverlapping(bytes.as_ptr(), output, bytes.len());
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn floor_log2_matches_exponents() {
        assert_eq!(floor_log2(1.), 0);
        assert_eq!(floor_log2(3.9), 1);
        assert_eq!(floor_log2(0.5), -1);
        assert_eq!(floor_log2(2f64.powi(-149)), -149);
        assert_eq!(floor_log2(f32::MAX as f64), 127);
    }

    fn stl(faces: &[[[f32; 3]; 3]]) -> Vec<u8> {
        let mut bytes = vec![0u8; 80];
        bytes.extend_from_slice(&(faces.len() as u32).to_le_bytes());
        for face in faces {
            bytes.extend_from_slice(&[0u8; 12]);
            for corner in face {
                for value in corner {
                    bytes.extend_from_slice(&value.to_le_bytes());
                }
            }
            bytes.extend_from_slice(&[0u8; 2]);
        }
        bytes
    }

    #[test]
    fn a_corner_welds_to_the_same_point_every_time() {
        // Coordinates up to 64 weld within 2^(6 - 22). V welds to K when first
        // met; N, added next, is nearer V but beyond K's reach. V met again
        // must still weld to K, or the faces sharing V part.
        let t = 2f32.powi(6 - 22);
        let k = [1., 0., 0.];
        let v = [1., 0.9 * t, 0.];
        let n = [1., 1.6 * t, 0.];
        let far = |i: f32| [[10. + i, 20., 30.], [-10., 20. + i, 64.], [5., -7., i]];
        let corner = |p: [f32; 3], i: f32| {
            let [_, b, c] = far(i);
            [p, b, c]
        };
        let input = stl(&[corner(k, 1.), corner(v, 2.), corner(n, 3.), corner(v, 4.)]);
        let output = clean(&input, None, 128.).unwrap().unwrap();
        let first = |face: usize| {
            let at = 84 + face * 50 + 12;
            [0, 1, 2]
                .map(|a| f32::from_le_bytes(output[at + a * 4..at + a * 4 + 4].try_into().unwrap()))
        };
        assert_eq!(first(1), k);
        assert_eq!(first(2), n);
        assert_eq!(
            first(3),
            k,
            "the second occurrence of V welds where the first did"
        );
    }
}
