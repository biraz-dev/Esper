//! Loose crumbs and shut pockets in the grid as the crate hands it on, after all its passes.
use super::super::skins::tests::{surface, turned, Block, D};
use crate::CageSurface;

/// How many pieces the clay is in, and how many the air: nodes of one kind that touch along the
/// grid's lines.
fn pieces(dimensions: [usize; 3], is_clay: &[bool]) -> [usize; 2] {
    let mut done = vec![false; is_clay.len()];
    let mut found = [0; 2];
    for first in 0..done.len() {
        if done[first] {
            continue;
        }
        let clay = is_clay[first];
        found[usize::from(!clay)] += 1;
        done[first] = true;
        let mut queue = vec![first];
        while let Some(i) = queue.pop() {
            for j in super::beside(dimensions, i) {
                if !done[j] && is_clay[j] == clay {
                    done[j] = true;
                    queue.push(j);
                }
            }
        }
    }
    found
}

/// Two crisp boxes: a slab, and a block set into its top at a slant, an edge or a corner of it
/// close under the slab's face; the two turned as a whole.
fn slanted(seed: u32) -> [Block; 2] {
    let mut state = seed.wrapping_mul(0x9e37_79b9) | 1;
    let mut next = |lo: f64, hi: f64| {
        state ^= state << 13;
        state ^= state >> 17;
        state ^= state << 5;
        lo + (hi - lo) * f64::from(state >> 8 & 0xffff) / 65_535.
    };
    let half: D = [next(0.3, 0.5), next(0.3, 0.5), next(0.12, 0.25)];
    let tilt = turned([next(0.1, 0.6), next(-0.3, 0.3), next(0., 1.5)]);
    let block = Block::new([0.; 3], half).laid(&tilt, 1.);
    // How far the block reaches up, and so how high it stands: a part of it still under the face.
    let top = block.top();
    let block = block.moved([
        next(-0.3, 0.3),
        next(-0.3, 0.3),
        0.3 + next(-0.9, 0.9) * top,
    ]);
    let ways = turned([next(0., 1.5), next(0., 1.5), next(0., 1.5)]);
    [Block::new([0.; 3], [1., 1., 0.3]), block].map(|b| b.laid(&ways, 1.))
}

// An edge of the block kept crisp under the slab's face used to cut the clay between them into
// pockets, up to thirteen in one form. Seen failing on that: every edge kept crisp, buried or not.
// (An edge of which one side alone is seen lies along the crossing itself. Taking those too passes
// here and in the tests of the skins: no form was found that tells the two apart.) Of 60 such forms
// at two Junction blends each none has a pocket of its own; here are those that were cut the most.
#[test]
fn an_edge_buried_under_a_face_cuts_no_pocket_out_of_it() {
    let mut found = Vec::new();
    for (seed, blend) in [
        (10, 0.),
        (19, 0.24),
        (46, 0.),
        (50, 0.24),
        (54, 0.),
        (55, 0.),
    ] {
        let blocks = slanted(seed);
        let form = CageSurface::from_boundary_auto(&surface(&blocks), blend).unwrap();
        let grid = form.grid();
        let joined: Vec<_> = grid.distances.iter().map(|&d| d < 0.).collect();
        let joined = pieces(grid.dimensions, &joined);
        if joined == [1, 1] {
            continue;
        }
        let [nx, ny, _] = grid.dimensions;
        let far = |i: usize| {
            let at = [i % nx, i / nx % ny, i / (nx * ny)];
            let p = std::array::from_fn(|k| {
                f64::from(grid.origin[k]) + f64::from(grid.spacing) * at[k] as f64
            });
            blocks[0].far(p).min(blocks[1].far(p))
        };
        // (Where the two meet at a sharp angle, the end of the air between them can fall into
        // pieces by itself, from node to node.)
        let own: Vec<_> = (0..grid.distances.len()).map(|i| far(i) < 0.).collect();
        let own = pieces(grid.dimensions, &own);
        if joined[0] > own[0] || joined[1] > own[1] {
            found.push((seed, blend, own, joined));
        }
    }
    println!("seed, blend, pieces of clay and of air by the boxes and in the grid: {found:?}");
    assert_eq!(found.len(), 0);
}
