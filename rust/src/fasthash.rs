//! A fast, deterministic hasher for lookup-only maps keyed by small integers
//! (the multiply-rotate scheme of rustc's FxHash). The standard SipHash is
//! keyed per process to resist hash flooding, which local geometry does not
//! need, and costs several times more per key. Iteration order differs from
//! the standard maps, so use these only where nothing depends on it.

use std::collections::{HashMap, HashSet};
use std::hash::{BuildHasherDefault, Hasher};

#[derive(Default, Clone, Copy)]
pub struct Fx(u64);

const SEED: u64 = 0x51_7c_c1_b7_27_22_0a_95;

impl Fx {
    #[inline]
    fn add(&mut self, word: u64) {
        self.0 = (self.0.rotate_left(5) ^ word).wrapping_mul(SEED);
    }
}
impl Hasher for Fx {
    #[inline]
    fn write(&mut self, bytes: &[u8]) {
        let (chunks, rest) = bytes.as_chunks::<8>();
        for chunk in chunks {
            self.add(u64::from_le_bytes(*chunk));
        }
        for &byte in rest {
            self.add(byte as u64);
        }
    }
    #[inline]
    fn write_u8(&mut self, n: u8) {
        self.add(n as u64);
    }
    #[inline]
    fn write_u32(&mut self, n: u32) {
        self.add(n as u64);
    }
    #[inline]
    fn write_u64(&mut self, n: u64) {
        self.add(n);
    }
    #[inline]
    fn write_i64(&mut self, n: i64) {
        self.add(n as u64);
    }
    #[inline]
    fn write_usize(&mut self, n: usize) {
        self.add(n as u64);
    }
    #[inline]
    fn finish(&self) -> u64 {
        self.0
    }
}

pub type FastMap<K, V> = HashMap<K, V, BuildHasherDefault<Fx>>;
pub type FastSet<T> = HashSet<T, BuildHasherDefault<Fx>>;

/// Ids by key, in the order keys first come: open addressing on the key's
/// words, linear probing in a power-of-two table of ids, doubled before it
/// is half full. In WebAssembly a hash map's probe is a few calls, much of
/// the work where keys are many (welding).
pub(crate) struct Ids<const N: usize> {
    slots: Vec<u32>,
    keys: Vec<[u32; N]>,
}

impl<const N: usize> Ids<N> {
    /// A table of `slots` (rounded up to a power of two) with room for
    /// `keys` keys.
    pub(crate) fn new(slots: usize, keys: usize) -> Self {
        Ids {
            slots: vec![u32::MAX; slots.next_power_of_two().max(16)],
            keys: Vec::with_capacity(keys),
        }
    }

    #[inline(always)]
    fn hash(key: &[u32; N]) -> usize {
        let mut h = 0u64;
        for &word in key {
            h = (h.rotate_left(5) ^ word as u64).wrapping_mul(0x51_7c_c1_b7_27_22_0a_95);
        }
        (h ^ (h >> 29)) as usize
    }

    /// `key`'s id, and whether it is new (it then takes the next id).
    /// Inlined: it runs once per corner (a call each costs a sixth of a
    /// weld in WebAssembly).
    #[inline(always)]
    pub(crate) fn id(&mut self, key: [u32; N]) -> (u32, bool) {
        let mask = self.slots.len() - 1;
        let mut slot = Self::hash(&key) & mask;
        let found = loop {
            match self.slots[slot] {
                u32::MAX => {
                    let id = self.keys.len() as u32;
                    self.slots[slot] = id;
                    self.keys.push(key);
                    break (id, true);
                }
                id if self.keys[id as usize] == key => break (id, false),
                _ => slot = (slot + 1) & mask,
            }
        };
        if self.keys.len() * 2 > self.slots.len() {
            self.grow();
        }
        found
    }

    /// `key`'s id, if it has one.
    #[inline(always)]
    pub(crate) fn get(&self, key: &[u32; N]) -> Option<u32> {
        let mask = self.slots.len() - 1;
        let mut slot = Self::hash(key) & mask;
        loop {
            match self.slots[slot] {
                u32::MAX => return None,
                id if self.keys[id as usize] == *key => return Some(id),
                _ => slot = (slot + 1) & mask,
            }
        }
    }

    /// Twice the slots, the ids placed again.
    #[cold]
    fn grow(&mut self) {
        self.slots = vec![u32::MAX; self.slots.len() * 2];
        let mask = self.slots.len() - 1;
        for (id, key) in self.keys.iter().enumerate() {
            let mut slot = Self::hash(key) & mask;
            while self.slots[slot] != u32::MAX {
                slot = (slot + 1) & mask;
            }
            self.slots[slot] = id as u32;
        }
    }
}
