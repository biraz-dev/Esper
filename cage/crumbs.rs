//! Loose crumbs of clay and shut pockets of air that the passes would leave: found and taken away.
use super::Volume;
use std::collections::{HashMap, HashSet};

/// The nodes beside a node along the grid's lines.
fn beside(dims: [usize; 3], i: usize) -> impl Iterator<Item = usize> {
    let [nx, ny, nz] = dims;
    let at = [i % nx, i / nx % ny, i / (nx * ny)];
    [(0, 1), (1, nx), (2, nx * ny)]
        .into_iter()
        .flat_map(move |(axis, stride)| {
            let down = (at[axis] > 0).then(|| i - stride);
            let up = (at[axis] + 1 < [nx, ny, nz][axis]).then(|| i + stride);
            [down, up].into_iter().flatten()
        })
}

/// The largest pocket that is filled, in nodes: eight steps each way.
const POCKET: usize = 512;

fn is(marks: &[u64], i: usize) -> bool {
    marks[i / 64] >> (i % 64) & 1 == 1
}
fn set(marks: &mut [u64], i: usize) {
    marks[i / 64] |= 1 << (i % 64);
}

/// Leaves no loose crumb and no shut pocket: clay that the fillets put into the air without
/// touching the form's own is taken away again, and air that they shut in is filled. Returns the
/// nodes of new clay that are left.
pub(super) fn tidy(vol: &mut Volume, changed: &[(usize, f32)], marks: &mut [u64]) -> Vec<usize> {
    // The clay that is new, less all that holds to the form's own through more of it.
    let new = || changed.iter().filter(|&&(_, plain)| plain >= 0.);
    let fresh: Vec<_> = new().filter(|&&(i, _)| vol.dist[i] < 0.).copied().collect();
    for &(i, _) in &fresh {
        set(marks, i);
    }
    let own = |i: usize| beside(vol.dims, i).any(|j| vol.dist[j] < 0. && !is(marks, j));
    let mut queue: Vec<usize> = fresh.iter().map(|c| c.0).filter(|&i| own(i)).collect();
    for &i in &queue {
        marks[i / 64] &= !(1 << (i % 64));
    }
    let mut next = 0;
    while next < queue.len() {
        for j in beside(vol.dims, queue[next]) {
            if is(marks, j) {
                marks[j / 64] &= !(1 << (j % 64));
                queue.push(j);
            }
        }
        next += 1;
    }
    for &(i, plain) in &fresh {
        if is(marks, i) {
            marks[i / 64] &= !(1 << (i % 64));
            vol.dist[i] = plain;
        }
    }
    pockets(vol, &queue, marks);
    queue
}

/// Fills the air that is shut in beside these nodes of clay.
pub(super) fn pockets(vol: &mut Volume, clay: &[usize], marks: &mut [u64]) {
    // As far as it goes: shut in, or known to be open.
    let mut open = Vec::new();
    for &from in clay {
        for seed in beside(vol.dims, from) {
            if vol.dist[seed] < 0. || is(marks, seed) {
                continue;
            }
            let mut air = vec![seed];
            set(marks, seed);
            let mut next = 0;
            let mut out = false;
            while next < air.len() && air.len() <= POCKET && !out {
                for j in beside(vol.dims, air[next]) {
                    if vol.dist[j] < 0. {
                        continue;
                    }
                    if !is(marks, j) {
                        set(marks, j);
                        air.push(j);
                    } else if !air.contains(&j) {
                        out = true;
                        break;
                    }
                }
                next += 1;
            }
            if out || air.len() > POCKET {
                open.append(&mut air);
            } else {
                for i in air {
                    vol.dist[i] = -vol.dist[i].max(0.1 * vol.h);
                    marks[i / 64] &= !(1 << (i % 64));
                }
            }
        }
    }
    for i in open {
        marks[i / 64] = 0;
    }
}

/// Air that was put into the clay to hold a slit open, but that touches no air other than its own,
/// is no slit: all of it is shut in, and too thin for the grid to hold. It goes back to what it
/// was. `opened`: the nodes that were clay, and what they held. (Clay never reaches the edge of the
/// grid, so there are nodes all about each.)
pub(super) fn bubbles(vol: &mut Volume, opened: &[(usize, f32)]) {
    let [nx, ny, _] = vol.dims;
    let about = |i: usize, k: usize| i + k % 3 + nx * (k / 3 % 3 + ny * (k / 9)) - 1 - nx - nx * ny;
    let own: HashSet<usize> = opened.iter().map(|&(i, _)| i).collect();
    let mut left: HashMap<usize, f32> = opened.iter().copied().collect();
    for &(first, was) in opened {
        if left.remove(&first).is_none() || vol.dist[first] < 0. {
            continue;
        }
        let (mut bubble, mut next, mut shut) = (vec![(first, was)], 0, true);
        while next < bubble.len() {
            let i = bubble[next].0;
            for j in (0..27).map(|k| about(i, k)) {
                if vol.dist[j] >= 0. {
                    bubble.extend(left.remove_entry(&j));
                    shut &= own.contains(&j);
                }
            }
            next += 1;
        }
        if shut {
            for (i, was) in bubble {
                vol.dist[i] = was;
            }
        }
    }
}

#[cfg(test)]
#[path = "crumbs_tests.rs"]
pub(super) mod tests;
