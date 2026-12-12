//! Carry anchors across a subdivision of existing material. A newly born
//! point on a pinned edge or face is constrained by all of its parent corners.
use std::collections::BTreeSet;

pub(super) fn inherited(
    pins: &[u32],
    old_count: usize,
    parents: &[[u32; 8]],
    cells: &[[u32; 8]],
    owners: &[usize],
    coordinates: &[[[f64; 3]; 8]],
) -> Option<Vec<u32>> {
    if cells.len() != owners.len() || cells.len() != coordinates.len() {
        return None;
    }
    let source: BTreeSet<u32> = pins.iter().copied().collect();
    let mut result = BTreeSet::new();
    let mut free = BTreeSet::new();
    for ((cell, &owner), map) in cells.iter().zip(owners).zip(coordinates) {
        let parent = parents.get(owner)?;
        for (&id, &uvw) in cell.iter().zip(map) {
            if (id as usize) < old_count {
                if source.contains(&id) {
                    result.insert(id);
                }
                continue;
            }
            let fixed = parent.iter().enumerate().all(|(slot, v)| {
                let contributes = uvw.iter().enumerate().all(|(axis, t)| {
                    let weight = if slot & (1 << axis) == 0 { 1. - t } else { *t };
                    weight.abs() > 1e-9
                });
                !contributes || source.contains(v)
            });
            if fixed {
                result.insert(id);
            } else {
                free.insert(id);
            }
        }
    }
    Some(result.difference(&free).copied().collect())
}

#[cfg(target_arch = "wasm32")]
mod wasm {
    use super::*;
    use std::cell::RefCell;
    thread_local! {static BUFFER:RefCell<Vec<f64>>=const{RefCell::new(Vec::new())};}
    #[no_mangle]
    pub extern "C" fn pin_transfer_input(len: usize) -> *mut f64 {
        if len > 512 + 64 * 8 + 64 * 33 {
            return std::ptr::null_mut();
        }
        BUFFER.with_borrow_mut(|b| {
            b.resize(len, 0.);
            b.as_mut_ptr()
        })
    }
    #[no_mangle]
    pub extern "C" fn transfer_material_pins(
        count: usize,
        old: usize,
        new: usize,
        n: usize,
    ) -> i32 {
        if !(1..=512).contains(&count) || old > 64 || new > 64 || n > count {
            return -1;
        }
        BUFFER.with_borrow_mut(|b| {
            if b.len() != n + 8 * old + 33 * new {
                return -1;
            }
            let pins = b[..n].iter().map(|x| *x as u32).collect::<Vec<_>>();
            let parents = b[n..n + 8 * old]
                .as_chunks::<8>()
                .0
                .iter()
                .map(|r| r.map(|x| x as u32))
                .collect::<Vec<_>>();
            let (mut cells, mut owners, mut coords) = (Vec::new(), Vec::new(), Vec::new());
            for row in b[n + 8 * old..].as_chunks::<33>().0 {
                owners.push(row[0] as usize);
                cells.push(std::array::from_fn(|i| row[1 + i] as u32));
                coords.push(std::array::from_fn(|i| {
                    std::array::from_fn(|k| row[9 + 3 * i + k])
                }));
            }
            let Some(result) = inherited(&pins, count, &parents, &cells, &owners, &coords) else {
                return -1;
            };
            if result.len() > b.len() {
                return -1;
            }
            for (i, v) in result.iter().enumerate() {
                b[i] = f64::from(*v);
            }
            result.len() as i32
        })
    }
}
