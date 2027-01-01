//! Binary STL precision cleanup for generated surfaces, ported from
//! TypeScript with the same results: corners of generated faces weld to a
//! canonical vertex within a tolerance tied to Float32 output precision, and
//! faces that collapse are dropped. Faces outside the given ranges pass
//! through untouched.
// Face loops index several parallel arrays by face number.
#![allow(clippy::needless_range_loop)]
use crate::fasthash::{FastMap, FastSet};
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

/// Faces to clean: the first, how many, and their reach (0 where nothing is
/// known of it). A copy made by a Symmetry or an array was rounded once more,
/// in its object's own numbers, and those can be larger than the ones in the
/// file: `reach` is how large they are in the world. Where two shapes of one
/// form meet, their copies' corners then lie further apart than the file's own
/// rounding puts them, and are welded within what theirs can (ROUNDED).
pub type Faces = (usize, usize, f64);

/// How many times the rounding of one number two copies of a corner can lie
/// apart: each is rounded in its shape's own space twice and in the file once,
/// along three axes.
const ROUNDED: f64 = 4.;

/// How much further apart than corners are welded an edge left open and the one
/// it is joined with can lie (join_open).
const WIDER: f64 = 16.;

/// Close what the weld leaves open where copies meet. Each shape's copies are
/// cut at a Symmetry's plane by themselves, so the seam between two shapes that
/// blend is cut twice, each time from that shape's own rounding; and where it
/// crosses the plane at a low slope, the two places lie further apart than a
/// rounding. So an edge that no other face runs back along is joined with the
/// nearest that runs the other way, if both its ends lie within `wide` of that
/// one's (one no longer than that can be its own). A closed surface stays as it
/// is.
///
/// A face whose corners come together goes, and so do two that come to lie on
/// the same three corners, back to back: a fin with no thickness.
///
/// Returns how many faces more than two ran along the same edge, before it was
/// joined: none where the weld has brought nothing together that it should not.
fn join_open(ids: &mut [u32], points: &[[f32; 3]], wide: f64) -> usize {
    /// What a corner is joined to in the end.
    fn top(joined: &FastMap<u32, u32>, mut id: u32) -> u32 {
        while let Some(&next) = joined.get(&id) {
            id = next;
        }
        id
    }
    let whole = |t: &[u32; 3]| t[0] != t[1] && t[1] != t[2] && t[0] != t[2];
    // How often each edge is run one way more than the other.
    let mut runs: FastMap<(u32, u32), i32> = FastMap::default();
    let mut faces = 0;
    for t in ids.as_chunks::<3>().0.iter().filter(|t| whole(t)) {
        faces += 1;
        for k in 0..3 {
            let (a, b) = (t[k], t[(k + 1) % 3]);
            *runs.entry((a.min(b), a.max(b))).or_default() += if a < b { 1 } else { -1 };
        }
    }
    let mut open: Vec<(u32, u32)> = runs
        .iter()
        .filter(|(_, &n)| n != 0)
        .map(|(&(a, b), &n)| if n > 0 { (a, b) } else { (b, a) })
        .collect();
    // (Two faces to each edge but the open ones, or there are fewer edges.)
    let crowded = (faces * 3 + open.len()).saturating_sub(runs.len() * 2);
    drop(runs);
    open.sort_unstable();
    let cell = |id: u32| points[id as usize].map(|v| (v as f64 / wide).floor() as i64);
    let apart = |a: u32, b: u32| {
        let (p, q) = (points[a as usize], points[b as usize]);
        (0..3)
            .map(|k| (p[k] as f64 - q[k] as f64).powi(2))
            .sum::<f64>()
    };
    let mut ends: FastMap<[i64; 3], Vec<usize>> = FastMap::default();
    for (i, edge) in open.iter().enumerate() {
        ends.entry(cell(edge.1)).or_default().push(i);
    }
    // What each corner is joined to: one with a lower number.
    let mut joined: FastMap<u32, u32> = FastMap::default();
    for &(a, b) in &open {
        let c = cell(a);
        let mut best: Option<(f64, usize)> = None;
        for dx in -1..=1 {
            for dy in -1..=1 {
                for dz in -1..=1 {
                    let near = ends.get(&[c[0] + dx, c[1] + dy, c[2] + dz]);
                    for &j in near.into_iter().flatten() {
                        let (p, q) = (apart(a, open[j].1), apart(b, open[j].0));
                        if p.max(q) <= wide * wide && best.is_none_or(|least| (p + q, j) < least) {
                            best = Some((p + q, j));
                        }
                    }
                }
            }
        }
        if let Some((_, j)) = best {
            for (p, q) in [(a, open[j].1), (b, open[j].0)] {
                let (p, q) = (top(&joined, p), top(&joined, q));
                if p != q {
                    joined.insert(p.max(q), p.min(q));
                }
            }
        }
    }
    if joined.is_empty() {
        return crowded;
    }
    let meeting: FastSet<u32> = joined.values().map(|&id| top(&joined, id)).collect();
    for id in ids.iter_mut() {
        *id = top(&joined, *id);
    }
    let mut lone: FastMap<[u32; 3], Vec<usize>> = FastMap::default();
    for face in 0..ids.len() / 3 {
        let t = [ids[face * 3], ids[face * 3 + 1], ids[face * 3 + 2]];
        if !whole(&t) || !t.iter().any(|id| meeting.contains(id)) {
            continue;
        }
        let first = (0..3).min_by_key(|&k| t[k]).unwrap_or(0);
        let [a, b, c] = [0, 1, 2].map(|k| t[(first + k) % 3]);
        match lone.get_mut(&[a, c, b]).and_then(Vec::pop) {
            Some(other) => {
                for gone in [other, face] {
                    ids[gone * 3 + 1] = ids[gone * 3];
                }
            }
            None => lone.entry([a, b, c]).or_default().push(face),
        }
    }
    crowded
}

/// A face's welded normal and its length, or None when it collapsed: such a
/// face is not written.
fn welded_normal(ids: &[u32], points: &[[f32; 3]], start: usize) -> Option<[f64; 4]> {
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
}

/// How many edges of the faces that are written are not run once each way:
/// those left open, and those that more than two faces share. (A face whose
/// corners lie in one line is not written, and the three edges around it are
/// then open, though no gap shows.)
fn unsound(ids: &[u32], points: &[[f32; 3]]) -> usize {
    // How often each edge is run from its lower corner, and how often to it.
    let mut runs: FastMap<(u32, u32), [u8; 2]> = FastMap::default();
    for start in (0..ids.len() / 3).map(|face| face * 3) {
        if welded_normal(ids, points, start).is_none() {
            continue;
        }
        for k in 0..3 {
            let (a, b) = (ids[start + k], ids[start + (k + 1) % 3]);
            let run = runs.entry((a.min(b), a.max(b))).or_default();
            let way = usize::from(a > b);
            run[way] = run[way].saturating_add(1);
        }
    }
    runs.values().filter(|&&run| run != [1, 1]).count()
}

/// The corners of the `affected` faces, each as the number of its place: those
/// within `tolerance` of each other share one.
fn welded(input: &[u8], affected: &[bool], tolerance: f64) -> (Vec<u32>, Vec<[f32; 3]>) {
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
    let mut ids = Vec::with_capacity(affected.iter().filter(|&&a| a).count() * 3);
    for face in (0..affected.len()).filter(|&face| affected[face]) {
        for vertex in 0..3 {
            let at = 84 + face * 50 + 12 + vertex * 12;
            ids.push(canonical([0, 4, 8].map(|axis| f32_at(input, at + axis))));
        }
    }
    (ids, points)
}

/// Clean one component: faces in `ranges` (all faces when None). Returns
/// None when no face is affected, so the input stays as it is.
fn clean_component(
    input: &[u8],
    ranges: Option<&[Faces]>,
    reach: f64,
    memory: f64,
) -> Result<Option<Vec<u8>>, String> {
    let faces = u32_at(input, 80) as usize;
    if input.len() != 84 + faces * 50 {
        return Err("Invalid binary STL length.".into());
    }
    let mut affected = vec![false; faces];
    match ranges {
        Some(ranges) => {
            for &(start, count, _) in ranges {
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
    let mut starts = vec![usize::MAX; faces];
    let mut corner = 0;
    for face in 0..faces {
        if affected[face] {
            for index in 0..9 {
                let value = coordinate(face, index);
                if !value.is_finite() {
                    return Err("The generated STL has a nonfinite coordinate.".into());
                }
                maximum = jsmath::max(maximum, (value as f64).abs());
            }
            starts[face] = corner;
            corner += 3;
        }
    }
    let rounding = |largest: f64| {
        jsmath::max(
            2f64.powi(-149),
            if largest != 0. {
                2f64.powi(floor_log2(largest) - 22)
            } else {
                0.
            },
        )
    };
    let wide = rounding(jsmath::max(maximum, reach * ROUNDED));
    let (mut ids, mut points) = welded(input, &affected, wide);
    if reach > 0. {
        // Welded so widely, a form's own smallest faces can come together as
        // well: two sheets of it then share an edge, four faces to it. Where
        // any do, its corners are welded as in a file without copies, and what
        // that leaves open is joined as widely. Of the two, the one is taken
        // that leaves fewer edges unsound in the file as it is written; where
        // both leave as many, the closer weld, which keeps the form's own
        // faces apart.
        let crowded = join_open(&mut ids, &points, wide * WIDER);
        if crowded > 0 && rounding(maximum) < wide {
            let (mut closer, places) = welded(input, &affected, rounding(maximum));
            join_open(&mut closer, &places, wide * WIDER);
            if unsound(&closer, &places) <= unsound(&ids, &points) {
                (ids, points) = (closer, places);
            }
        }
    }
    let normal = |start: usize| welded_normal(&ids, &points, start);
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

struct Group {
    ranges: Vec<Faces>,
    bounds: [f64; 6],
}

/// cleanSDFSTL: separate disconnected ranges so a distant large coordinate
/// cannot set the weld tolerance for a small solid near the origin, then
/// clean each component. Returns None when the input needs no change.
pub fn clean(
    input: &[u8],
    ranges: Option<&[Faces]>,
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
    let mut ordered: Vec<Faces> = ranges
        .map_or(vec![(0, faces, 0.)], |r| r.to_vec())
        .into_iter()
        .filter(|r| r.1 > 0)
        .collect();
    ordered.sort_by_key(|r| r.0);
    let farthest = |ranges: &[Faces]| ranges.iter().fold(0f64, |most, r| jsmath::max(most, r.2));
    if ordered.len() < 2 {
        return clean_component(input, Some(&ordered), farthest(&ordered), memory);
    }
    let tolerance = |group: &Group| {
        let largest = group
            .bounds
            .iter()
            .map(|v| v.abs())
            .fold(farthest(&group.ranges) * ROUNDED, jsmath::max);
        2f64.powi(
            floor_log2(if largest == 0. || largest.is_nan() {
                1.
            } else {
                largest
            }) - 22,
        )
    };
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
            let margin = jsmath::max(tolerance(&component), tolerance(other));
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
        return clean_component(input, Some(&ordered), farthest(&ordered), memory);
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
        for &(start, n, _) in &group.ranges {
            packed.extend_from_slice(&input[84 + start * 50..84 + (start + n) * 50]);
        }
        let cleaned =
            clean_component(&packed, None, farthest(&group.ranges), memory)?.unwrap_or(packed);
        parts.insert(group.ranges[0].0, cleaned[84..].to_vec());
    }
    let mut body: Vec<u8> = Vec::new();
    let mut cursor = 0;
    for &(start, count, _) in &ordered {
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

/// Clean a binary STL (see `clean`); `ranges` holds start/count pairs and
/// `reaches` a reach for each (`Faces`), or `ranges` is null for all faces.
/// Returns the cleaned byte count, 0 when unchanged, or -1 on failure (message
/// from `nv_error`); take the bytes with `nv_stl_cleaned`.
///
/// # Safety
/// `input` must hold `length` bytes, `ranges` `range_count * 2` u32 and
/// `reaches` `range_count` doubles.
#[no_mangle]
pub unsafe extern "C" fn nv_stl_clean(
    input: *const u8,
    length: usize,
    ranges: *const u32,
    range_count: usize,
    reaches: *const f64,
    memory_limit_mb: f64,
) -> isize {
    let bytes = std::slice::from_raw_parts(input, length);
    let ranges: Option<Vec<Faces>> = if ranges.is_null() {
        None
    } else {
        Some(
            std::slice::from_raw_parts(ranges, range_count * 2)
                .as_chunks::<2>()
                .0
                .iter()
                .zip(std::slice::from_raw_parts(reaches, range_count))
                .map(|(r, &reach)| (r[0] as usize, r[1] as usize, reach))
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

    /// The edges of a file that are not run once each way, by its own numbers;
    /// and how many faces it has.
    fn open(bytes: &[u8]) -> (usize, usize) {
        let faces = u32_at(bytes, 80) as usize;
        let corner = |face: usize, k: usize| {
            [0, 1, 2].map(|axis| u32_at(bytes, 84 + face * 50 + 12 + (k % 3) * 12 + axis * 4))
        };
        let mut runs: FastMap<([u32; 3], [u32; 3]), (i32, i32)> = FastMap::default();
        for face in 0..faces {
            for k in 0..3 {
                let (a, b) = (corner(face, k), corner(face, k + 1));
                let run = runs.entry((a.min(b), a.max(b))).or_default();
                if a < b {
                    run.0 += 1;
                } else {
                    run.1 += 1;
                }
            }
        }
        (runs.values().filter(|&&run| run != (1, 1)).count(), faces)
    }

    #[test]
    fn a_seam_that_copies_leave_open_is_joined() {
        // Two halves of an octahedron, its middle 48 away, the lower one's rim
        // and the upper one's so many times as far up as a copy's corners are
        // welded. (A reach of 48 allows four roundings of it: 192, and so
        // 2^(7 - 22).)
        let weld = 2f32.powi(7 - 22);
        let halves = |low: f32, high: f32| {
            let rim = |k: usize, up: f32| {
                let (x, z) = [(1., 0.), (0., -1.), (-1., 0.), (0., 1.)][k % 4];
                [48. + x, up * weld, z]
            };
            (0..4)
                .flat_map(|k| {
                    [
                        [rim(k, high), rim(k + 1, high), [48., 1., 0.]],
                        [rim(k + 1, low), rim(k, low), [48., -1., 0.]],
                    ]
                })
                .collect::<Vec<_>>()
        };
        let cleaned = |faces: &[[[f32; 3]; 3]], reach: f64| {
            let all = [(0, faces.len(), reach)];
            open(&clean(&stl(faces), Some(&all), 128.).unwrap().unwrap())
        };
        assert_eq!(cleaned(&halves(0., 0.9), 48.), (0, 8), "welded");
        assert_eq!(cleaned(&halves(0., 3.), 48.), (0, 8), "joined");
        assert_eq!(cleaned(&halves(0., 15.), 48.), (0, 8), "further apart");
        assert_eq!(cleaned(&halves(0., 17.), 48.), (8, 8), "too far apart");
        // What is no copy is welded and no more.
        assert_eq!(cleaned(&halves(0., 3.), 0.), (8, 8), "no copy");
        // Of two seams side by side, each is joined with its own.
        let both = [halves(0., 3.), halves(8., 11.)].concat();
        assert_eq!(cleaned(&both, 48.), (0, 16), "the nearest");
        // Two faces that come together back to back in the join go; one by
        // itself stays, and so do two that lay so before, in a closed file.
        let sheet = |up: f32| [[40., up, 0.], [41., up, 0.], [40., up + 1., 0.]];
        let back = |up: f32| [1, 0, 2].map(|k| [sheet(up)[k][0], sheet(up)[k][1], 3. * weld]);
        let with = |more: &[[[f32; 3]; 3]]| [&halves(0., 3.)[..], more].concat();
        assert_eq!(cleaned(&with(&[sheet(5.)]), 48.), (3, 9), "one by itself");
        assert_eq!(cleaned(&with(&[sheet(5.), back(5.)]), 48.), (0, 8), "a fin");
        let flat = [1, 0, 2].map(|k| sheet(5.)[k]);
        assert_eq!(cleaned(&with(&[sheet(5.), flat]), 48.), (0, 10), "a sheet");
        // A plate a third as thick as a copy's corners are welded, its two
        // sides cut alike: they would come together, four faces to the edge
        // across them. It stays as it is, and the seam beside it is joined.
        let plate = |k: usize, up: usize| {
            let (x, z) = [(1., 0.), (1., 1.), (2., 1.), (2., 0.)][k % 4];
            [x, up as f32 * weld / 3., z]
        };
        let sides = (0..4).flat_map(|k| {
            let [a, b, c, d] = [(k, 0), (k + 1, 0), (k + 1, 1), (k, 1)].map(|(k, up)| plate(k, up));
            [[a, b, c], [a, c, d]]
        });
        let plate: Vec<_> = [[2, 1, 0], [3, 2, 0]]
            .map(|face| face.map(|k| plate(k, 0)))
            .into_iter()
            .chain([[0, 1, 2], [0, 2, 3]].map(|face| face.map(|k| plate(k, 1))))
            .chain(sides)
            .collect();
        assert_eq!(cleaned(&plate, 0.), (0, 12), "a plate");
        assert_eq!(cleaned(&plate, 48.), (0, 12), "a thin plate");
        assert_eq!(
            cleaned(&[plate.clone(), halves(0., 15.)].concat(), 48.),
            (0, 20),
            "both"
        );
        // Of the two welds, the one that leaves fewer edges unsound in the
        // file. A solid with one edge halved on one side only, half as far
        // from its end as a copy's corners are welded, and a face with no
        // area between: welded widely it is four sound faces; welded closer,
        // that face has three corners, is not written, and leaves three edges
        // open. A thin plate's two sides the wide weld brings together: one
        // edge with four faces to it, and two counted as crowded. Beside one
        // such plate or two the wide weld is the lesser fault, by what it
        // leaves and not by what it crowded; beside three it is not, and the
        // closer one is taken, which keeps them.
        let sliver = {
            let [a, b, c, d] = [[4., 0., 0.], [5., 0., 0.], [4., 1., 0.], [4., 0., 1.]];
            let m = [4. + weld / 2., 0., 0.];
            vec![
                [a, c, b],
                [a, m, d],
                [m, b, d],
                [a, d, c],
                [b, c, d],
                [a, b, m],
            ]
        };
        assert_eq!(cleaned(&sliver, 48.), (0, 4), "halved within a weld");
        assert_eq!(cleaned(&sliver, 0.), (3, 5), "a face with no area");
        let plates = |count: usize| {
            (0..count)
                .flat_map(|i| {
                    plate
                        .iter()
                        .map(move |face| face.map(|[x, y, z]| [x, y + i as f32, z]))
                })
                .chain(sliver.clone())
                .collect::<Vec<_>>()
        };
        assert_eq!(cleaned(&plates(1), 48.), (1, 8), "the wide weld");
        assert_eq!(cleaned(&plates(2), 48.), (2, 12), "by what is left");
        assert_eq!(cleaned(&plates(3), 48.), (3, 41), "as many: the closer");
        assert_eq!(cleaned(&plates(4), 48.), (3, 53), "the closer weld");
    }
}
