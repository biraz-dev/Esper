//! Loose crumbs of clay and shut pockets of air that the join would leave: found and taken away.
use super::Volume;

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

/// Leaves no loose crumb and no shut pocket: clay that the fillets put into the air without
/// touching the form's own is taken away again, and air that they shut in is filled.
pub(super) fn tidy(vol: &mut Volume, changed: &[(usize, f32)], marks: &mut [u64]) {
    let is = |marks: &[u64], i: usize| marks[i / 64] >> (i % 64) & 1 == 1;
    let set = |marks: &mut [u64], i: usize| marks[i / 64] |= 1 << (i % 64);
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
    // The air beside what is left, as far as it goes: shut in, or known to be open.
    let mut open = Vec::new();
    for &from in &queue {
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

#[cfg(test)]
#[path = "crumbs_tests.rs"]
mod tests;
