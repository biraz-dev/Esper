//! Grouped cutters. A subtract or intersect operand normally cuts every
//! additive operand it meets. One placed in a group (an Outliner parent) cuts
//! only inside that group. The scene names each such group with one bit: an
//! operator's `scope` is its group's bit, and an additive operand's `scope`
//! holds the bits of every group it sits in (see `src/sdf-scope.ts`). Groups
//! nest or stay apart, so the bits describe a tree: a group's members blend
//! first, then its own operators cut them, and the result blends into the
//! group around it as a single member. Bits are numbered outermost first,
//! which orders two groups whose members coincide in one evaluation.
//!
//! An assembly (a null set to Subtract or Intersect) is a group whose shape
//! cuts instead: its members combine as any group's do, then the result cuts
//! the group the assembly is scoped to (its parent's), after that group's own
//! cutters of the same kind. Its members are never solids of the groups
//! around it. An assembly without members does nothing.
//!
//! A shell (a null set to Shell, read like an assembly with operation 4 and
//! its wall where an assembly has its blend) is a group like any other whose
//! combined shape is hollowed before its own cutters cut it: its value v
//! becomes max(v, -v - wall), the solid within `wall` inside its surface, so
//! a cutter in the group opens the wall.
//!
//! A smooth cut there would blend across the middle of a thin wall, where
//! max(v, -v - wall) folds, and leave a pointed lip. So a smooth cut of a
//! shell, or of a group holding one, rounds its corner instead (sdf.rs
//! `round_max`), at most half the wall: a full half-round rim at that limit.
//! A group's `rim` is that limit.
//!
//! The pieces of one Slice (a row read like a shell's, with operation 5) are
//! a group whose members join with no blend: the lesser of them, and just
//! inside where two of them both read exactly nothing, so that a sample on
//! the cut face of two pieces in place lies inside the form as it did before
//! the Slice. The group is a member of the group around it like any other
//! and carries the largest blend inside it, so each piece still blends with
//! every other shape. Where it stands is its own: not at its first member,
//! as other groups do, but where the piece that was there before the Slice
//! stands, which its row names by one of that piece's shapes (its scope
//! number: the shape's place among the operands, from 1). The other side's
//! shapes have fresh ids and sort anywhere; standing so, the pieces together
//! fold exactly as the form did before it was sliced, and so does every
//! group round them. A row that names no shape (0) stands at its first
//! member. A piece
//! that holds several shapes and has no cutter, shell or assembly of its own
//! is kept together by a row with operation 6, a group with no rule but
//! that: its shapes blend with each other first.
//!
//! Where every piece is a group with a bit of its own, the pieces' row may
//! name them by those bits together instead of a bit of their own: its group
//! is then every operand with any of them, the same members, and the tree is
//! the one a bit of their own makes, so pieces cost no bit of the 24. Only a
//! Slice's pieces are named so; every other row names one bit.

/// The most groups one evaluation tells apart: masks stay exact in an f32.
pub const MAX_SCOPES: u32 = 24;

/// The widest blend a scene sets, in scene units (as `src/sdf-scope.ts` keeps it).
pub const MAX_SCENE_BLEND: f64 = 1000.;

/// One member of a group.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Item {
    /// An additive operand, by input index.
    Operand(usize),
    /// An inner group, by index into `Tree::groups`.
    Group(usize),
}

#[derive(Debug, Default, PartialEq)]
pub struct Group {
    /// Additive operands and inner groups, ordered by their first operand.
    pub items: Vec<Item>,
    /// The operators cutting this group, by input index, in input order.
    pub operators: Vec<usize>,
    /// The assemblies cutting this group, by index into `Tree::groups`.
    pub assemblies: Vec<usize>,
    /// For an assembly: its operation (1 subtract, 2 intersect, 3 hard
    /// subtract, as an operand's) and its blend.
    pub cut: Option<(u32, f32)>,
    /// For a shell: its wall.
    pub shell: Option<f32>,
    /// For the pieces of one Slice: its members join with no blend.
    pub apart: bool,
    /// With a shell here or among its inner groups: the roundest a smooth
    /// cut of this group may be, half the thinnest of those walls.
    pub rim: Option<f32>,
}

/// A group of shapes that cuts as one, a shell, the pieces of one Slice, or
/// a piece that holds several shapes (see the module notes).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Assembly {
    /// Its members' bit (for a Slice's pieces, or their pieces' bits together).
    pub bit: u32,
    /// The bit of the group it cuts, or 0 for everything (0 for a shell and
    /// a piece). For a Slice's pieces, where they stand in the fold: one
    /// more than the index of the first shape of the piece that was there
    /// before the Slice, or 0 for at their own first shape.
    pub scope: u32,
    /// 1 subtract, 2 intersect, 3 hard subtract, 4 shell, 5 the pieces of
    /// one Slice, 6 a group with no rule of its own.
    pub operation: u32,
    /// Its blend, or a shell's wall (0 for a Slice's pieces and a piece).
    pub blend: f32,
}

/// An assembly's operation for a shell.
pub const SHELL: u32 = 4;
/// For the pieces of one Slice: a group whose members join with no blend.
pub const APART: u32 = 5;
/// For a group with no rule of its own (a piece that holds several shapes).
pub const PLAIN: u32 = 6;

impl Assembly {
    /// An assembly read from four numbers: bit, scope, operation, blend, its
    /// blend a scene setting in scene units (at most MAX_SCENE_BLEND), as
    /// fields evaluated in scene units take it.
    pub fn read(values: &[f64]) -> Option<Self> {
        Self::read_normalized(values)
            .filter(|assembly| f64::from(assembly.blend) <= MAX_SCENE_BLEND)
    }

    /// The same with its blend divided by a group's unit (`sdf_set_assemblies`):
    /// any finite width that is not negative, as a shape's blend in its record.
    /// A setting in range can exceed MAX_SCENE_BLEND here, on a small group.
    pub fn read_normalized(values: &[f64]) -> Option<Self> {
        let [bit, scope, operation, blend] = values.try_into().ok()?;
        // (A Slice's pieces may be named by their pieces' bits together.)
        let bit_ok = valid(bit)
            && ((bit as u32).is_power_of_two()
                || operation == f64::from(APART) && (bit as u32).count_ones() > 1);
        // (A Slice's pieces and a piece cut nothing and have no width; the
        // pieces' scope number is no group but where they stand.)
        let known = [1., 2., 3., f64::from(SHELL)].contains(&operation)
            || operation == f64::from(APART) && blend == 0.
            || operation == f64::from(PLAIN) && scope == 0. && blend == 0.;
        (bit_ok && valid(scope) && known && blend >= 0. && (blend as f32).is_finite()).then_some(
            Self {
                bit: bit as u32,
                scope: scope as u32,
                operation: operation as u32,
                blend: blend as f32,
            },
        )
    }
}

/// `groups[0]` is the whole evaluation: the operands in no group, the
/// outermost groups, and the operators without a group.
#[derive(Debug, PartialEq)]
pub struct Tree {
    pub groups: Vec<Group>,
}

/// A scope read from a record: a whole number with at most MAX_SCOPES bits.
pub fn valid(scope: f64) -> bool {
    scope >= 0. && scope.fract() == 0. && scope < (1u32 << MAX_SCOPES) as f64
}

/// The tree for operands given as (additive, scope) in input order and the
/// assemblies among their groups, or None when no operator belongs to a group
/// and there is no assembly, so the flat evaluation applies.
pub fn build(operands: &[(bool, u32)], assemblies: &[Assembly]) -> Option<Tree> {
    // An operator's group is its lowest bit: the scene gives it exactly one.
    let key = |scope: u32| {
        if scope == 0 {
            0
        } else {
            1 << scope.trailing_zeros()
        }
    };
    let mut bits: Vec<u32> = operands
        .iter()
        .filter(|(additive, scope)| !additive && *scope != 0)
        .map(|&(_, scope)| key(scope))
        .chain(assemblies.iter().flat_map(|a| {
            // (A Slice's pieces name no group they cut within.)
            [a.bit, if a.operation == APART { 0 } else { a.scope }]
        }))
        .filter(|&bit| bit != 0)
        .collect();
    if bits.is_empty() {
        return None;
    }
    bits.sort_unstable();
    bits.dedup();
    // Each group's members, ascending; a group without any cuts nothing here.
    let mut groups: Vec<(u32, Vec<usize>)> = bits
        .into_iter()
        .map(|bit| {
            let members = operands
                .iter()
                .enumerate()
                .filter(|(_, (additive, scope))| *additive && scope & bit != 0)
                .map(|(i, _)| i)
                .collect();
            (bit, members)
        })
        .filter(|(_, members): &(u32, Vec<usize>)| !members.is_empty())
        .collect();
    // Outermost first: more members first, then the lower (outer) bit.
    groups.sort_by(|a, b| b.1.len().cmp(&a.1.len()).then(a.0.cmp(&b.0)));
    let holds =
        |outer: &[usize], inner: &[usize]| inner.iter().all(|i| outer.binary_search(i).is_ok());
    // Tree group j + 1 is groups[j]. Its parent: the innermost earlier group
    // holding all its members, or the whole evaluation.
    let parents: Vec<usize> = (0..groups.len())
        .map(|j| {
            (0..j)
                .rev()
                .find(|&h| holds(&groups[h].1, &groups[j].1))
                .map_or(0, |h| h + 1)
        })
        .collect();
    // An additive operand belongs to the innermost group holding it.
    let mut home = vec![0usize; operands.len()];
    for (j, (_, members)) in groups.iter().enumerate() {
        for &i in members {
            home[i] = j + 1;
        }
    }
    let index_of = |bit: u32| groups.iter().position(|(b, _)| *b == bit).map(|j| j + 1);
    // A shell is no assembly here: its group is a member like any other. So
    // are a Slice's pieces, and a piece.
    let assembly = |j: usize| {
        assemblies
            .iter()
            .find(|a| a.bit == groups[j].0 && a.operation < SHELL)
    };
    let shell = |j: usize| {
        assemblies
            .iter()
            .find(|a| a.bit == groups[j].0 && a.operation == SHELL)
    };
    let apart = |j: usize| {
        assemblies
            .iter()
            .any(|a| a.bit == groups[j].0 && a.operation == APART)
    };
    // Where each group stands among its parent's members: at its first
    // member, but a Slice's pieces where the piece that was there stands (the
    // child of theirs that holds the shape their row names), and every group
    // round them as if all their shapes stood there too. Innermost first.
    let stands = |j: usize| {
        assemblies
            .iter()
            .find(|a| a.bit == groups[j].0 && a.operation == APART && a.scope != 0)
            .map(|a| a.scope as usize - 1)
            .filter(|q| groups[j].1.binary_search(q).is_ok())
    };
    let mut standing: Vec<usize> = (0..operands.len()).collect();
    let mut place = vec![0usize; groups.len()];
    for j in (0..groups.len()).rev() {
        let first = |members: &[usize]| members.iter().map(|&i| standing[i]).min();
        let named = stands(j).map(|q| {
            (j + 1..groups.len())
                .find(|&h| parents[h] == j + 1 && groups[h].1.binary_search(&q).is_ok())
                .map_or(standing[q], |h| place[h])
        });
        place[j] = named.or(first(&groups[j].1)).unwrap_or(0);
        if named.is_some() {
            for &i in &groups[j].1 {
                standing[i] = place[j];
            }
        }
    }
    // Members in input order: an operand at its index, a group where it
    // stands. An assembly is no member: it cuts the group it is scoped to.
    let mut placed: Vec<(usize, usize, Item)> = operands
        .iter()
        .enumerate()
        .filter(|(_, (additive, _))| *additive)
        .map(|(i, _)| (home[i], i, Item::Operand(i)))
        .chain(
            groups
                .iter()
                .enumerate()
                .filter(|&(j, _)| assembly(j).is_none())
                .map(|(j, _)| (parents[j], place[j], Item::Group(j + 1))),
        )
        .collect();
    let rank = |item: Item| match item {
        Item::Operand(i) => (0, i),
        Item::Group(g) => (1, g),
    };
    placed.sort_by_key(|&(parent, first, item)| (parent, first, rank(item)));
    let mut tree = Tree {
        groups: (0..=groups.len()).map(|_| Group::default()).collect(),
    };
    for (parent, _, item) in placed {
        tree.groups[parent].items.push(item);
    }
    for j in 0..groups.len() {
        tree.groups[j + 1].shell = shell(j).map(|a| a.blend);
        tree.groups[j + 1].apart = apart(j);
        let Some(a) = assembly(j) else { continue };
        tree.groups[j + 1].cut = Some((a.operation, a.blend));
        // Scoped to a group without members here, it has nothing to cut.
        let scope = if a.scope == 0 {
            Some(0)
        } else {
            index_of(a.scope)
        };
        if let Some(scope) = scope.filter(|&s| s != j + 1) {
            tree.groups[scope].assemblies.push(j + 1);
        }
    }
    for (i, &(additive, scope)) in operands.iter().enumerate() {
        if additive {
            continue;
        }
        let group = if scope == 0 {
            Some(0)
        } else {
            index_of(key(scope))
        };
        if let Some(group) = group {
            tree.groups[group].operators.push(i);
        }
    }
    // Inner groups come after their parents: rims gather from the last.
    for g in (0..tree.groups.len()).rev() {
        let group = &tree.groups[g];
        let inner = group.items.iter().filter_map(|item| match *item {
            Item::Group(inner) => tree.groups[inner].rim,
            Item::Operand(_) => None,
        });
        let rim = group
            .shell
            .map(|wall| wall * 0.5)
            .into_iter()
            .chain(inner)
            .reduce(f32::min);
        tree.groups[g].rim = rim;
    }
    Some(tree)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn no_grouped_operator_keeps_the_flat_evaluation() {
        assert!(build(&[(true, 0), (false, 0)], &[]).is_none());
        // Shapes inside groups whose cutters are elsewhere change nothing.
        assert!(build(&[(true, 1), (true, 2), (false, 0)], &[]).is_none());
    }

    #[test]
    fn a_grouped_cutter_reaches_only_its_group() {
        // 0 and 2 in group bit 1 with cutter 3; 1 outside; 4 cuts everything.
        let tree = build(
            &[(true, 1), (true, 0), (true, 1), (false, 1), (false, 0)],
            &[],
        )
        .unwrap();
        assert_eq!(tree.groups.len(), 2);
        assert_eq!(tree.groups[0].items, vec![Item::Group(1), Item::Operand(1)]);
        assert_eq!(tree.groups[0].operators, vec![4]);
        assert_eq!(
            tree.groups[1].items,
            vec![Item::Operand(0), Item::Operand(2)]
        );
        assert_eq!(tree.groups[1].operators, vec![3]);
    }

    #[test]
    fn nested_groups_follow_their_bits_even_with_the_same_members() {
        // Outer group bit 1 holds shape 0 and inner group bit 2 (shape 1).
        let tree = build(&[(true, 1), (true, 3), (false, 2), (false, 1)], &[]).unwrap();
        assert_eq!(tree.groups[0].items, vec![Item::Group(1)]);
        assert_eq!(tree.groups[1].items, vec![Item::Operand(0), Item::Group(2)]);
        assert_eq!(tree.groups[1].operators, vec![3]);
        assert_eq!(tree.groups[2].items, vec![Item::Operand(1)]);
        assert_eq!(tree.groups[2].operators, vec![2]);
        // Only the inner shape here: both groups hold just it, and the lower
        // bit stays outside, so the inner cutter applies first.
        let tree = build(&[(true, 3), (false, 2), (false, 1)], &[]).unwrap();
        assert_eq!(tree.groups[0].items, vec![Item::Group(1)]);
        assert_eq!(tree.groups[1].items, vec![Item::Group(2)]);
        assert_eq!(tree.groups[1].operators, vec![2]);
        assert_eq!(tree.groups[2].items, vec![Item::Operand(0)]);
        assert_eq!(tree.groups[2].operators, vec![1]);
    }

    #[test]
    fn a_group_without_members_drops_its_cutters() {
        let tree = build(&[(true, 0), (false, 4), (false, 0)], &[]).unwrap();
        assert_eq!(tree.groups.len(), 1);
        assert_eq!(tree.groups[0].items, vec![Item::Operand(0)]);
        assert_eq!(tree.groups[0].operators, vec![2]);
    }

    fn assembly(bit: u32, scope: u32, operation: u32) -> Assembly {
        Assembly {
            bit,
            scope,
            operation,
            blend: 0.,
        }
    }

    #[test]
    fn an_assembly_cuts_its_scope_and_is_no_member_of_it() {
        // Group bit 1 holds shape 0 and an assembly (bit 2) of shapes 1 and 2.
        let tree = build(&[(true, 1), (true, 3), (true, 3)], &[assembly(2, 1, 1)]).unwrap();
        assert_eq!(tree.groups[0].items, vec![Item::Group(1)]);
        assert_eq!(tree.groups[1].items, vec![Item::Operand(0)]);
        assert_eq!(tree.groups[1].assemblies, vec![2]);
        assert_eq!(
            tree.groups[2].items,
            vec![Item::Operand(1), Item::Operand(2)]
        );
        assert_eq!(tree.groups[2].cut, Some((1, 0.)));
        // Unscoped, it cuts the whole evaluation; a cutter inside cuts the assembly.
        let tree = build(&[(true, 0), (true, 1), (false, 1)], &[assembly(1, 0, 2)]).unwrap();
        assert_eq!(tree.groups[0].items, vec![Item::Operand(0)]);
        assert_eq!(tree.groups[0].assemblies, vec![1]);
        assert_eq!(tree.groups[1].operators, vec![2]);
        assert_eq!(tree.groups[1].cut, Some((2, 0.)));
        // An empty assembly does nothing; one scoped to an empty group neither.
        let tree = build(&[(true, 0)], &[assembly(1, 0, 1)]).unwrap();
        assert_eq!(tree.groups.len(), 1);
        assert!(tree.groups[0].assemblies.is_empty());
        let tree = build(&[(true, 0), (true, 2)], &[assembly(2, 1, 1)]).unwrap();
        assert!(tree.groups.iter().all(|group| group.assemblies.is_empty()));
    }

    #[test]
    fn assemblies_nest() {
        // Assembly bit 1 holds shape 1 and assembly bit 2 (shape 2), which cuts it.
        let tree = build(
            &[(true, 0), (true, 1), (true, 3)],
            &[assembly(1, 0, 1), assembly(2, 1, 1)],
        )
        .unwrap();
        assert_eq!(tree.groups[0].assemblies, vec![1]);
        assert_eq!(tree.groups[1].items, vec![Item::Operand(1)]);
        assert_eq!(tree.groups[1].assemblies, vec![2]);
        assert_eq!(tree.groups[2].items, vec![Item::Operand(2)]);
    }

    #[test]
    fn a_shell_is_a_member_group_with_its_wall() {
        // Shapes 0 and 1 in a shell (bit 1) cut by a cutter in it; shape 2 outside.
        let shell = Assembly {
            bit: 1,
            scope: 0,
            operation: SHELL,
            blend: 0.25,
        };
        let tree = build(&[(true, 1), (true, 1), (false, 1), (true, 0)], &[shell]).unwrap();
        assert_eq!(tree.groups[0].items, vec![Item::Group(1), Item::Operand(3)]);
        assert!(tree.groups[0].assemblies.is_empty());
        assert_eq!(tree.groups[0].shell, None);
        assert_eq!(
            tree.groups[1].items,
            vec![Item::Operand(0), Item::Operand(1)]
        );
        assert_eq!(tree.groups[1].operators, vec![2]);
        assert_eq!(tree.groups[1].shell, Some(0.25));
        assert_eq!(tree.groups[1].cut, None);
        // Its rim, half its wall, reaches the group holding it.
        assert_eq!(tree.groups[1].rim, Some(0.125));
        assert_eq!(tree.groups[0].rim, Some(0.125));
        // A shell alone still makes a tree.
        let tree = build(&[(true, 1)], &[shell]).unwrap();
        assert_eq!(tree.groups[1].shell, Some(0.25));
        assert_eq!(Assembly::read(&[1., 0., 4., 0.25]), Some(shell));
    }

    #[test]
    fn rims_take_the_thinnest_wall_inside_and_stay_out_of_other_groups() {
        // Shell bit 1 (wall 0.4) holds shell bit 2 (wall 0.1); group bit 4
        // beside them, with a cutter of its own, holds no shell.
        let outer = Assembly {
            bit: 1,
            scope: 0,
            operation: SHELL,
            blend: 0.4,
        };
        let inner = Assembly {
            bit: 2,
            operation: SHELL,
            blend: 0.1,
            ..outer
        };
        let tree = build(
            &[(true, 1), (true, 3), (true, 4), (false, 4), (false, 0)],
            &[outer, inner],
        )
        .unwrap();
        let rim = |bit: usize| tree.groups[bit].rim;
        assert_eq!(tree.groups[1].shell, Some(0.4));
        assert_eq!(tree.groups[2].shell, Some(0.1));
        assert_eq!(
            (rim(0), rim(1), rim(2), rim(3)),
            (Some(0.05), Some(0.05), Some(0.05), None)
        );
    }

    #[test]
    fn assemblies_read_whole_bits_and_known_operations() {
        assert_eq!(
            Assembly::read(&[4., 0., 1., 0.25]),
            Some(Assembly {
                bit: 4,
                scope: 0,
                operation: 1,
                blend: 0.25
            })
        );
        for bad in [
            [3., 0., 1., 0.],
            [4., 0., 0., 0.],
            [4., 0., 7., 0.],
            [4., -1., 1., 0.],
            [4., 0., 1., f64::NAN],
            [0., 0., 1., 0.],
        ] {
            assert_eq!(Assembly::read(&bad), None);
        }
        // The pieces of one Slice, and a piece that holds several shapes:
        // read where they cut nothing and have no width.
        assert_eq!(
            Assembly::read(&[4., 0., 5., 0.]).map(|a| (a.bit, a.operation)),
            Some((4, APART))
        );
        assert_eq!(
            Assembly::read(&[4., 0., 6., 0.]).map(|a| (a.bit, a.operation)),
            Some((4, PLAIN))
        );
        // (The pieces' scope number says where they stand: any whole number.)
        assert_eq!(
            Assembly::read(&[4., 3., 5., 0.]).map(|a| (a.bit, a.scope, a.operation)),
            Some((4, 3, APART))
        );
        for bad in [
            [4., 2.5, 5., 0.],
            [4., -1., 5., 0.],
            [4., 0., 5., 0.1],
            [4., 2., 6., 0.],
            [4., 0., 6., 0.1],
            [0., 0., 5., 0.],
            [3., 0., 6., 0.],
            [3., 0., 4., 0.1],
            [3., 3., 5., 0.1],
        ] {
            assert_eq!(Assembly::read(&bad), None);
            assert_eq!(Assembly::read_normalized(&bad), None);
        }
        // The pieces of one Slice named by their pieces' bits together (each
        // piece a group of its own): several bits, for that row alone.
        assert_eq!(
            Assembly::read(&[6., 2., 5., 0.]).map(|a| (a.bit, a.scope, a.operation)),
            Some((6, 2, APART))
        );
    }

    #[test]
    fn pieces_named_by_their_own_bits_make_the_tree_a_bit_of_their_own_makes() {
        // Rows as the kernel reads them (sdf_set_assemblies, the helpers).
        let read = |rows: &[[f64; 4]]| -> Vec<Assembly> {
            rows.iter()
                .map(|row| Assembly::read(row).expect("a row the kernel reads"))
                .collect()
        };
        // Each piece a group with its own cutter (bits 2 and 4), the pieces
        // a bit of their own (1) or their pieces' bits together (6); shape 2
        // is another shape and cutter 5 cuts everything. The same tree,
        // standing at their first shape or where shape 1 stands.
        let own = [
            (true, 3),
            (true, 5),
            (true, 0),
            (false, 2),
            (false, 4),
            (false, 0),
        ];
        let joint = [
            (true, 2),
            (true, 4),
            (true, 0),
            (false, 2),
            (false, 4),
            (false, 0),
        ];
        let tree = build(&joint, &read(&[[6., 0., 5., 0.]]));
        assert_eq!(tree, build(&own, &read(&[[1., 0., 5., 0.]])));
        assert!(tree.unwrap().groups[1].apart);
        assert_eq!(
            build(&joint, &read(&[[6., 2., 5., 0.]])),
            build(&own, &read(&[[1., 2., 5., 0.]]))
        );
        // Round them a group with its own cutter (bit 1, cutter 4 below)
        // that holds shape 3 too; the pieces stand where shape 2 stands.
        let own = [
            (true, 7),
            (true, 0),
            (true, 11),
            (true, 1),
            (false, 1),
            (false, 4),
            (false, 8),
        ];
        let joint = [
            (true, 5),
            (true, 0),
            (true, 9),
            (true, 1),
            (false, 1),
            (false, 4),
            (false, 8),
        ];
        let tree = build(&joint, &read(&[[12., 3., 5., 0.]]));
        assert_eq!(tree, build(&own, &read(&[[2., 3., 5., 0.]])));
        assert_eq!(
            tree.unwrap().groups[0].items,
            vec![Item::Operand(1), Item::Group(1)]
        );
        // Pieces that hold several shapes (bits 2 and 4, no rule of their
        // own), and inside the second an earlier Slice's pieces (bit 8),
        // each a shape alone, which keep a bit of their own.
        let own = [
            (true, 3),
            (true, 3),
            (true, 0),
            (true, 13),
            (true, 13),
            (true, 5),
        ];
        let joint = [
            (true, 2),
            (true, 2),
            (true, 0),
            (true, 12),
            (true, 12),
            (true, 4),
        ];
        let rows = |pieces: f64| {
            read(&[
                [pieces, 4., 5., 0.],
                [2., 0., 6., 0.],
                [4., 0., 6., 0.],
                [8., 5., 5., 0.],
            ])
        };
        assert_eq!(build(&joint, &rows(6.)), build(&own, &rows(1.)));
    }

    /// The row of a Slice's pieces that stand where operand `first` does.
    fn pieces_from(bit: u32, first: usize) -> Assembly {
        Assembly {
            bit,
            scope: first as u32 + 1,
            operation: APART,
            blend: 0.,
        }
    }

    #[test]
    fn the_pieces_of_a_slice_stand_where_the_piece_that_was_there_stands() {
        // Shape 0 is the other side (its fresh id happens to sort first),
        // shape 1 another shape, shape 2 the piece that was there. Named, the
        // pieces stand after the other shape, as the form did; unnamed, or
        // named by a shape that is none of theirs, at their first member.
        let operands = [(true, 1), (true, 0), (true, 1)];
        let tree = build(&operands, &[pieces_from(1, 2)]).unwrap();
        assert_eq!(tree.groups[0].items, vec![Item::Operand(1), Item::Group(1)]);
        assert_eq!(
            tree.groups[1].items,
            vec![Item::Operand(0), Item::Operand(2)]
        );
        for unnamed in [row(1, APART), pieces_from(1, 1), pieces_from(1, 7)] {
            let tree = build(&operands, &[unnamed]).unwrap();
            assert_eq!(tree.groups[0].items, vec![Item::Group(1), Item::Operand(1)]);
        }
        // A place is no group: it makes none, and names none to cut within.
        assert_eq!(tree.groups.len(), 2);
    }

    #[test]
    fn a_group_round_the_pieces_stands_where_they_stand() {
        // A group with its own cutter (bit 1, cutter 4) holds the pieces
        // (bit 2): the other side (shape 0, sorted first) and the piece that
        // was there (shape 2), each alone. Shape 1 is outside the group, and
        // shape 3 inside it beside the pieces. Before the Slice the group
        // held shapes 2 and 3 and stood after shape 1: it still does.
        let operands = [(true, 3), (true, 0), (true, 3), (true, 1), (false, 1)];
        let tree = build(&operands, &[pieces_from(2, 2)]).unwrap();
        assert_eq!(tree.groups[0].items, vec![Item::Operand(1), Item::Group(1)]);
        assert_eq!(tree.groups[1].items, vec![Item::Group(2), Item::Operand(3)]);
        assert_eq!(tree.groups[1].operators, vec![4]);
        // Unnamed, the group stands at the other side's shape, before shape 1.
        let tree = build(&operands, &[row(2, APART)]).unwrap();
        assert_eq!(tree.groups[0].items, vec![Item::Group(1), Item::Operand(1)]);
    }

    #[test]
    fn the_piece_that_was_there_may_be_a_group_or_hold_pieces_of_its_own() {
        // The pieces (bit 1): the other side, a group of shapes 0 and 1
        // (bit 2, kept together), and the piece that was there, a group of
        // shapes 3 and 4 (bit 4), named by its second shape. Shape 2 is
        // another shape. The pieces stand where shape 3 stands: after shape 2.
        let operands = [(true, 3), (true, 3), (true, 0), (true, 5), (true, 5)];
        let rows = [pieces_from(1, 4), row(2, PLAIN), row(4, PLAIN)];
        let tree = build(&operands, &rows).unwrap();
        assert_eq!(tree.groups[0].items, vec![Item::Operand(2), Item::Group(1)]);
        // An earlier Slice's pieces inside the piece that was there (bit 8:
        // its other side shape 3, its own first piece shape 4) stand where
        // theirs stood, and the outer pieces where that is.
        let operands = [
            (true, 3),
            (true, 3),
            (true, 0),
            (true, 13),
            (true, 13),
            (true, 5),
        ];
        let rows = [
            pieces_from(1, 3),
            row(2, PLAIN),
            row(4, PLAIN),
            pieces_from(8, 4),
        ];
        let tree = build(&operands, &rows).unwrap();
        assert_eq!(tree.groups[0].items, vec![Item::Operand(2), Item::Group(1)]);
        let piece = tree.groups[1]
            .items
            .iter()
            .find_map(|item| match item {
                Item::Group(g) if tree.groups[*g].items.contains(&Item::Operand(5)) => Some(*g),
                _ => None,
            })
            .unwrap();
        // Inside it, the inner pieces stand at shape 4, before shape 5.
        assert!(matches!(
            tree.groups[piece].items[..],
            [Item::Group(_), Item::Operand(5)]
        ));
    }

    fn row(bit: u32, operation: u32) -> Assembly {
        Assembly {
            bit,
            scope: 0,
            operation,
            blend: 0.,
        }
    }

    #[test]
    fn the_pieces_of_a_slice_are_one_member_that_stands_where_its_first_piece_stands() {
        // Shapes 0 and 2 are the pieces (bit 1), shape 1 another shape; no
        // cutter anywhere: the row alone makes the tree.
        let tree = build(&[(true, 1), (true, 0), (true, 1)], &[row(1, APART)]).unwrap();
        assert_eq!(tree.groups.len(), 2);
        assert_eq!(tree.groups[0].items, vec![Item::Group(1), Item::Operand(1)]);
        assert_eq!(
            tree.groups[1].items,
            vec![Item::Operand(0), Item::Operand(2)]
        );
        assert!(tree.groups[1].apart && !tree.groups[0].apart);
        let set = &tree.groups[1];
        assert_eq!((set.cut, set.shell, set.rim), (None, None, None));
        assert!(set.operators.is_empty() && tree.groups[0].assemblies.is_empty());
        // The other shape first: the pieces stand after it, where the first of them stands.
        let tree = build(&[(true, 0), (true, 1), (true, 1)], &[row(1, APART)]).unwrap();
        assert_eq!(tree.groups[0].items, vec![Item::Operand(0), Item::Group(1)]);
        // Without the row the same shapes are in no group at all.
        assert!(build(&[(true, 1), (true, 0), (true, 1)], &[]).is_none());
    }

    #[test]
    fn each_piece_with_its_own_cutter_is_a_group_inside_the_pieces_of_its_slice() {
        // Piece one: shape 0 with cutter 3 (bit 2). Piece two: shape 1 with
        // cutter 4 (bit 4). Both in the Slice's pieces (bit 1); shape 2 is
        // another shape, and cutter 5 cuts everything.
        let tree = build(
            &[
                (true, 3),
                (true, 5),
                (true, 0),
                (false, 2),
                (false, 4),
                (false, 0),
            ],
            &[row(1, APART)],
        )
        .unwrap();
        assert_eq!(tree.groups.len(), 4);
        assert_eq!(tree.groups[0].items, vec![Item::Group(1), Item::Operand(2)]);
        assert_eq!(tree.groups[0].operators, vec![5]);
        assert_eq!(tree.groups[1].items, vec![Item::Group(2), Item::Group(3)]);
        assert!(tree.groups[1].apart && tree.groups[1].operators.is_empty());
        assert_eq!(tree.groups[2].items, vec![Item::Operand(0)]);
        assert_eq!(tree.groups[2].operators, vec![3]);
        assert_eq!(tree.groups[3].items, vec![Item::Operand(1)]);
        assert_eq!(tree.groups[3].operators, vec![4]);
        assert!(!tree.groups[0].apart && !tree.groups[2].apart && !tree.groups[3].apart);
    }

    #[test]
    fn a_piece_that_holds_several_shapes_keeps_them_together() {
        // The pieces (bit 1): one of shapes 0 and 1 (bit 2, a group with no
        // rule of its own), the other shape 2 alone.
        let tree = build(
            &[(true, 3), (true, 3), (true, 1)],
            &[row(1, APART), row(2, PLAIN)],
        )
        .unwrap();
        assert_eq!(tree.groups.len(), 3);
        assert_eq!(tree.groups[0].items, vec![Item::Group(1)]);
        assert_eq!(tree.groups[1].items, vec![Item::Group(2), Item::Operand(2)]);
        assert!(tree.groups[1].apart);
        assert_eq!(
            tree.groups[2].items,
            vec![Item::Operand(0), Item::Operand(1)]
        );
        let piece = &tree.groups[2];
        assert!(!piece.apart);
        assert_eq!((piece.cut, piece.shell, piece.rim), (None, None, None));
    }

    #[test]
    fn a_shell_round_both_pieces_holds_them_and_hollows_their_join() {
        // A shell (bit 1, wall 0.1) round the pieces (bit 2) of shapes 0 and 1.
        let shell = Assembly {
            bit: 1,
            scope: 0,
            operation: SHELL,
            blend: 0.1,
        };
        let tree = build(&[(true, 3), (true, 3)], &[shell, row(2, APART)]).unwrap();
        assert_eq!(tree.groups[0].items, vec![Item::Group(1)]);
        assert_eq!(tree.groups[1].items, vec![Item::Group(2)]);
        assert_eq!(tree.groups[1].shell, Some(0.1));
        assert!(!tree.groups[1].apart && tree.groups[2].apart);
        assert_eq!(
            tree.groups[2].items,
            vec![Item::Operand(0), Item::Operand(1)]
        );
        assert_eq!((tree.groups[1].rim, tree.groups[2].rim), (Some(0.05), None));
    }

    #[test]
    fn blends_are_checked_as_scene_settings_or_as_group_widths() {
        // 2000 is wider than any scene sets; divided by a small group's unit
        // it is an ordinary width, as a shape's blend in its record.
        let wide = [1., 0., 1., 2000.];
        assert_eq!(Assembly::read(&wide), None);
        assert_eq!(
            Assembly::read_normalized(&wide).map(|a| a.blend),
            Some(2000.)
        );
        assert_eq!(
            Assembly::read(&[1., 0., 2., MAX_SCENE_BLEND]).map(|a| a.blend),
            Some(1000.)
        );
        for bad in [-1., f64::NAN, f64::INFINITY, 1e40] {
            assert_eq!(Assembly::read_normalized(&[1., 0., 1., bad]), None);
        }
    }

    #[test]
    fn scopes_must_be_whole_and_fit_a_float() {
        assert!(valid(0.) && valid(1.) && valid(16_777_215.));
        assert!(!valid(-1.) && !valid(0.5) && !valid(16_777_216.) && !valid(f64::NAN));
    }
}
