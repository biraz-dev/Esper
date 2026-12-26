//! Loose crumbs and shut pockets in the grid as the crate hands it on, after all its passes.
use super::super::skins::tests::{plain, rows, skins, surface, turned, Block, D};
use super::super::{Refinement, Triangle, Volume};
use super::bubbles;
use crate::{CageSurface, GuideTriangle};

/// How many pieces the clay is in, and how many the air: nodes of one kind that touch along the
/// grid's lines.
pub fn pieces(dimensions: [usize; 3], is_clay: &[bool]) -> [usize; 2] {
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

/// Three thin crisp boxes through each other at any angle, the second turned inside out.
fn thin(seed: u32) -> Vec<Block> {
    let mut state = seed.wrapping_mul(0x9e37_79b9) | 1;
    let mut next = |lo: f64, hi: f64| {
        state ^= state << 13;
        state ^= state >> 17;
        state ^= state << 5;
        lo + (hi - lo) * f64::from(state >> 8 & 0xffff) / 65_535.
    };
    (0..3)
        .map(|i| {
            let half = [next(0.3, 0.8), next(0.1, 0.5), next(0.015, 0.12)];
            let block = Block::new([0.; 3], half);
            let ways = turned([next(0., 1.5), next(0., 1.5), next(0., 1.5)]);
            let by = [next(-0.3, 0.3), next(-0.3, 0.3), next(-0.2, 0.2)];
            let block = if i == 1 { block.inside_out() } else { block };
            block.laid(&ways, 1.).moved(by)
        })
        .collect()
}

/// Whether the grid of some boxes has more pieces of clay, or of air, than the boxes themselves:
/// the boxes' own and the grid's. (Where two meet at a sharp angle, or end thinner than a step,
/// what the boxes themselves hold falls into pieces from node to node.)
fn shattered(blocks: &[Block], blend: f32) -> Option<[[usize; 2]; 2]> {
    let form = CageSurface::from_boundary_auto(&surface(blocks), blend).unwrap();
    let grid = form.grid();
    let joined: Vec<_> = grid.distances.iter().map(|&d| d < 0.).collect();
    let joined = pieces(grid.dimensions, &joined);
    if joined == [1, 1] {
        return None;
    }
    let [nx, ny, _] = grid.dimensions;
    let own = |i: usize| {
        let at = [i % nx, i / nx % ny, i / (nx * ny)];
        let p = std::array::from_fn(|k| {
            f64::from(grid.origin[k]) + f64::from(grid.spacing) * at[k] as f64
        });
        blocks.iter().map(|block| block.at(p)).sum::<i32>() > 0
    };
    let own: Vec<_> = (0..grid.distances.len()).map(own).collect();
    let own = pieces(grid.dimensions, &own);
    (joined[0] > own[0] || joined[1] > own[1]).then_some([own, joined])
}

// An edge of the block kept crisp under the slab's face used to cut the clay between them into
// pockets, up to thirteen in one form. Seen failing on that: every edge kept crisp, buried or not.
// (An edge of which one side alone is seen lies along the crossing itself. Taking those too passes
// here and in the tests of the skins: no form was found that tells the two apart.) Of 60 such forms
// at two Junction blends each none has a pocket of its own; here are those that were cut the most.
#[test]
fn an_edge_buried_under_a_face_cuts_no_pocket_out_of_it() {
    let cut = [
        (10, 0.),
        (19, 0.24),
        (46, 0.),
        (50, 0.24),
        (54, 0.),
        (55, 0.),
    ];
    let found = cut.map(|(seed, blend)| shattered(&slanted(seed), blend));
    println!("pieces of clay and of air by the boxes and in the grid: {found:?}");
    assert_eq!(found, [None; 6]);
}

// Where a part is turned inside out its edges stand in the air, and kept crisp they strewed bits
// of clay about: up to 87 in one form. Seen failing on that. Of 310 such forms at two Junction
// blends each, 19 and 15 have a piece too many (with every edge kept crisp 303 and 303); here are
// six of the worst.
#[test]
fn an_edge_that_stands_in_the_air_strews_no_clay_about() {
    let found = [1, 11, 15, 16, 21, 52].map(|seed| shattered(&thin(seed), 0.));
    println!("pieces of clay and of air by the boxes and in the grid: {found:?}");
    assert_eq!(found, [None; 6]);
}

// A node goes by the edge nearest to it that fits what it holds, and where that one is not seen it
// stays as it is. Left to the next edge, two or three steps off, it could change sides: of 180
// forms pulled about, 7 had more loose bits of clay than the engine gave them before it knew what
// is hidden, and now one has. Here is a fin two and a half steps thick, its top hidden. Seen
// failing on: the next edge that is seen taken instead, and every edge kept crisp.
#[test]
fn a_node_beside_a_hidden_edge_stays_as_it_is() {
    let fin = [Block::new([0.; 3], [0.8, 0.5, 0.05])];
    let rows = rows(&skins(&fin, 6));
    let tris: Vec<_> = rows.as_chunks::<10>().0.iter().map(Triangle::new).collect();
    let mut vol = plain(&tris);
    let held = vol.dist.clone();
    let guides = GuideTriangle::from_samples(&rows);
    let seen = |t: usize, _| tris[t].n[2] < 0.5;
    crate::crease::reconstruct(&mut vol, &guides, &rows, &Refinement::default(), seen);
    // The nodes about the long edges, each way beside the hidden one and beside the other.
    let mut changed = [[0; 2]; 2];
    let [nx, ny, _] = vol.dims;
    for (i, (now, held)) in vol.dist.iter().zip(&held).enumerate() {
        let [x, y, z] = vol.world(i % nx, i / nx % ny, i / (nx * ny));
        let off = [0.05, -0.05].map(|edge| (y.abs() - 0.5).hypot(z - edge) / vol.h);
        let beside = usize::from(off[1] < off[0]);
        if x.abs() < 0.6 && off[beside] < 1. {
            changed[beside][usize::from(now != held)] += 1;
        }
    }
    println!("nodes held and changed, by the hidden edge and by the other: {changed:?}");
    assert!(changed[0][0] > 100 && changed[1][1] > 100, "{changed:?}");
    assert_eq!(changed[0][1], 0);
}

/// Two slabs with air between them, thinner than a step, whose far end lies inside a block; turned
/// as a whole. And the ways they are turned, how high the air is at the slabs' middle and how it
/// grows along them, and how far along them the block begins.
fn wedge(seed: u32) -> ([Block; 3], [D; 3], [f64; 3]) {
    let mut state = seed.wrapping_mul(0x9e37_79b9) | 1;
    let mut next = |lo: f64, hi: f64| {
        state ^= state << 13;
        state ^= state >> 17;
        state ^= state << 5;
        lo + (hi - lo) * f64::from(state >> 8 & 0xffff) / 65_535.
    };
    let tilt = next(0.002, 0.012);
    let gap = next(0.9, 1.6) * tilt;
    let lean = turned([0., tilt, 0.]);
    let upper = Block::new([0., 0., 0.25], [0.8, 0.5, 0.25]).laid(&lean, 1.);
    let start = next(0.2, 0.5);
    let blocks = [
        Block::new([0., 0., -0.25], [0.9, 0.6, 0.25]),
        upper.moved([0., 0., gap]),
        Block::new([start + 0.4, 0., 0.], [0.4, 0.7, 0.4]),
    ];
    let ways = turned([next(0., 1.5), next(0., 1.5), next(0., 1.5)]);
    let slope = lean[0][2] / lean[0][0];
    (blocks.map(|b| b.laid(&ways, 1.)), ways, [gap, slope, start])
}

// A slit thinner than a step is held open by a support that reaches a few steps past where the air
// was seen. Where the slit ends inside another part, 56 to 89 nodes up to 2.9 steps deep in solid
// clay were opened with it, in each of 12 such forms looked at; about round bars some of them
// stayed as bubbles, and a Shell of one had a loose lump about it. Now none is, in 24 forms, and
// the slits are open all along. Seen failing on: a support that opens every node it reaches; and
// on none at all (the slits shut in places).
#[test]
fn a_slit_is_held_open_where_it_is_and_no_further() {
    for seed in 1..=5 {
        let (blocks, ways, [gap, slope, start]) = wedge(seed);
        let form = CageSurface::from_boundary_auto(&surface(&blocks), 0.).unwrap();
        let grid = form.grid();
        let (h, [nx, ny, nz]) = (f64::from(grid.spacing), grid.dimensions);
        let deep = |&i: &usize| {
            let at = [i % nx, i / nx % ny, i / (nx * ny)];
            let p = std::array::from_fn(|k| f64::from(grid.origin[k]) + h * at[k] as f64);
            grid.distances[i] >= 0. && blocks.iter().any(|b| b.far(p) < -0.7 * h)
        };
        let deep = (0..nx * ny * nz).filter(deep).count();
        // The grid as it is read between its nodes, half way up the slit.
        let read = |at: D| {
            let from = at.map(|v| v.floor() as usize);
            let corner = |c: usize| {
                let by = [c & 1, c >> 1 & 1, c >> 2];
                let part = |k: usize| (1. - by[k] as f64 - at[k] + from[k] as f64).abs();
                let i = from[0] + by[0] + nx * (from[1] + by[1] + ny * (from[2] + by[2]));
                part(0) * part(1) * part(2) * f64::from(grid.distances[i])
            };
            (0..8).map(corner).sum::<f64>()
        };
        let open = |&k: &i32| {
            let x = -0.7 + (start + 0.6) * f64::from(k % 20) / 19.;
            let own = [
                x,
                -0.4 + 0.8 * f64::from(k / 20) / 19.,
                0.5 * (gap + slope * x),
            ];
            let p: D = std::array::from_fn(|a| (0..3).map(|k| ways[k][a] * own[k]).sum());
            read(std::array::from_fn(|k| {
                (p[k] - f64::from(grid.origin[k])) / h
            })) >= 0.
        };
        let open = (0..400).filter(open).count();
        assert_eq!((deep, open), (0, 400), "form {seed}");
    }
}

/// Two slabs a hair apart, the air between them shut in on all sides, a step or two across.
fn shut_in(seed: u32) -> [Block; 6] {
    let mut state = seed.wrapping_mul(0x9e37_79b9) | 1;
    let mut next = |lo: f64, hi: f64| {
        state ^= state << 13;
        state ^= state >> 17;
        state ^= state << 5;
        lo + (hi - lo) * f64::from(state >> 8 & 0xffff) / 65_535.
    };
    let (gap, wide) = (next(0.001, 0.004), next(0.01, 0.03));
    let ways = turned([next(0., 1.5), next(0., 1.5), next(0., 1.5)]);
    [
        Block::new([0., 0., -0.25], [0.9, 0.6, 0.25]),
        Block::new([0., 0., 0.25 + gap], [0.9, 0.6, 0.25]),
        Block::new([0.5 + wide, 0., 0.], [0.5, 0.7, 0.35]),
        Block::new([-0.5 - wide, 0., 0.], [0.5, 0.7, 0.35]),
        Block::new([0., 0.4 + wide, 0.], [0.7, 0.4, 0.4]),
        Block::new([0., -0.4 - wide, 0.], [0.7, 0.4, 0.4]),
    ]
    .map(|b| b.laid(&ways, 1.))
}

// Air that is shut in, and too thin for any node to stand in it, was opened to a bubble a step
// wide: in 19 of 60 such forms, and now in none. Here are six of them. Seen failing on: nothing
// put back, and only a node that was opened all by itself put back (18 of the 60).
#[test]
fn air_shut_in_and_too_thin_for_the_grid_leaves_no_bubble() {
    let found = [3, 9, 13, 14, 18, 30].map(|seed| shattered(&shut_in(seed), 0.));
    println!("pieces of clay and of air by the boxes and in the grid: {found:?}");
    assert_eq!(found, [None; 6]);
}

// A place opened to hold a slit touches the air about the clay in any way a cell's corners do: by a
// face, an edge or a corner. Only one that touches none goes back to clay. Seen failing on a look
// at its six nearest nodes alone, which closed slits that run aslant.
#[test]
fn a_place_that_touches_the_air_by_a_corner_stays_open() {
    for way in 0..27 {
        let mut vol = Volume::new([0.; 3], 1., [9; 3]);
        vol.dist.fill(-1.);
        let about = |k: usize| vol_index([4 + k % 3 - 1, 4 + k / 3 % 3 - 1, 4 + k / 9 - 1]);
        let first = about(13);
        vol.dist[first] = 0.1;
        if way != 13 {
            vol.dist[about(way)] = 0.5;
        }
        bubbles(&mut vol, &[(first, -0.3)]);
        let open = vol.dist[first] >= 0.;
        assert_eq!(open, way != 13, "with air at its neighbour {way}");
    }
}
fn vol_index([x, y, z]: [usize; 3]) -> usize {
    x + 9 * (y + 9 * z)
}
