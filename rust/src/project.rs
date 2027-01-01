//! Esper project documents: parsing, validation and geometry decoding.
//!
//! This is `decodeProject` and the validation half of `encodeProject` from
//! src/project.ts, with the same checks in the same order and the same
//! messages, so the first problem in a file is reported exactly as before.
//! JSON strings are kept as UTF-16, as JavaScript sees them, and base64
//! follows `atob`. The validated document comes back as normalized JSON
//! (geometry by table index) beside the decoded geometry buffers.

use std::cell::RefCell;
use std::fmt::Write as _;

use crate::jsmath;

// A Cage's record, and the cage lab's own files (project/cage.rs).
mod cage;

const OBJECT_LIMIT: usize = 10_000;
// As in src/project.ts, which says what they hold (`nv_project_limits`).
const FLOAT_LIMIT: f64 = 36_000_000.;
const PROJECT_FILE_LIMIT: usize = 256 * 1024 * 1024;
/// The most memory, in bytes, the reader reserves for a file's values (its
/// lists, objects and escaped strings, as they grow) before it asks, from an
/// outline of the file, whether it is a Esper project at all. A project is
/// read on, whatever it takes; anything else is refused there, with the
/// first problem a small file of its kind has. A JSON file of something
/// else, millions of small records or numbers in under 256 MB, would
/// otherwise fill the module the page opens and saves with, which keeps
/// what it has grown to until the page is reloaded.
///
/// What real projects take in the WebAssembly build, which is what is
/// counted here: geometry is base64, kept as a range of the file, so a
/// sculpt of 1.2 million triangles (110 MiB) takes under 0.1 MiB, and so
/// does the bundled example; 10,000 shapes, the most a project keeps,
/// 14 MiB; 2,000 lattices with every point moved (26 MiB), 35 MiB. A curve
/// of 4,096 points, the most it keeps, takes 1.3 MiB, so a project of more
/// than 48 of them is outlined once before it is read on.
///
/// scripts/project-limits.test.mjs holds the same figure for its bounds:
/// change both together.
const HOLD_LIMIT: usize = 64 << 20;
/// A file whose values could not all be kept (src/geometry-core.ts
/// projectCall says the same when it has no room for the file itself).
const UNHELD: &str = "Not enough memory to read this project.";

// --------------------------------------------------------------------------
// JSON, as JSON.parse reads it

/// A string: a range of the input when it has no escapes, else its UTF-16.
#[derive(Clone)]
enum Text {
    Raw(usize, usize),
    Owned(Vec<u16>),
}

enum Json {
    Null,
    Bool(bool),
    Number(f64),
    String(Text),
    Array(Vec<Json>),
    Object(Vec<(Text, Json)>),
}

/// A container's values, taken out of it to be dropped.
enum Items {
    Values(Vec<Json>),
    Entries(Vec<(Text, Json)>),
}

impl Items {
    /// The values of `json`, taken out: none from an empty container or
    /// any other value.
    fn take(json: &mut Json) -> Option<Items> {
        match json {
            Json::Array(items) if !items.is_empty() => Some(Items::Values(std::mem::take(items))),
            Json::Object(entries) if !entries.is_empty() => {
                Some(Items::Entries(std::mem::take(entries)))
            }
            _ => None,
        }
    }
    fn len(&self) -> usize {
        match self {
            Items::Values(items) => items.len(),
            Items::Entries(entries) => entries.len(),
        }
    }
    fn pop(&mut self) -> Option<Json> {
        match self {
            Items::Values(items) => items.pop(),
            Items::Entries(entries) => entries.pop().map(|(_, value)| value),
        }
    }
    /// Puts `json` first, giving back the value that was there.
    fn replace_first(&mut self, json: Json) -> Json {
        match self {
            Items::Values(items) => std::mem::replace(&mut items[0], json),
            Items::Entries(entries) => std::mem::replace(&mut entries[0].1, json),
        }
    }
    fn into_json(self) -> Json {
        match self {
            Items::Values(items) => Json::Array(items),
            Items::Entries(entries) => Json::Object(entries),
        }
    }
}

// Dropping without recursion, and without allocating: a deeply nested file
// must not overflow the stack, nor one dropped because memory ran out need
// more. A list of values is dropped from its end; a value with values of its
// own has its list dropped first, the list it came from kept meanwhile in
// that list's first place and taken up again once nothing else is left.
impl Drop for Json {
    fn drop(&mut self) {
        let Some(mut items) = Items::take(self) else {
            return;
        };
        // Lists waiting, each in the first place of the one after it, and
        // the value to drop before the next.
        let (mut depth, mut next) = (0usize, None);
        loop {
            let mut value = match next.take() {
                Some(value) => value,
                None if depth > 0 && items.len() == 1 => {
                    // Only the list this one came from is left in it.
                    if let Some(mut above) = items.pop() {
                        items = Items::take(&mut above).unwrap_or(Items::Values(Vec::new()));
                    }
                    depth -= 1;
                    continue;
                }
                None => match items.pop() {
                    Some(value) => value,
                    None => return,
                },
            };
            if let Some(mut inner) = Items::take(&mut value) {
                let above = if items.len() == usize::from(depth > 0) {
                    // Nothing is left in this list but the one it came
                    // from: that one waits instead, and this one is freed
                    // now (nested lists then go outermost first, the last
                    // made first, which the allocator takes far quicker).
                    depth = depth.saturating_sub(1);
                    items.pop().unwrap_or(Json::Null)
                } else {
                    std::mem::replace(&mut items, Items::Values(Vec::new())).into_json()
                };
                next = Some(inner.replace_first(above));
                items = inner;
                depth += 1;
            }
        }
    }
}

struct Document<'a> {
    input: &'a [u8],
    root: Json,
}

/// Whether `text`, read from `input`, is `ascii`.
fn text_is(input: &[u8], text: &Text, ascii: &str) -> bool {
    match text {
        Text::Raw(start, end) => &input[*start..*end] == ascii.as_bytes(),
        Text::Owned(units) => units.iter().copied().eq(ascii.bytes().map(u16::from)),
    }
}

impl Document<'_> {
    fn units(&self, text: &Text) -> Vec<u16> {
        match text {
            Text::Raw(start, end) => std::str::from_utf8(&self.input[*start..*end])
                .map(|s| s.encode_utf16().collect())
                .unwrap_or_default(),
            Text::Owned(units) => units.clone(),
        }
    }
    fn is(&self, text: &Text, ascii: &str) -> bool {
        text_is(self.input, text, ascii)
    }
}

/// Why `parse` or `outline` gives no document.
#[derive(Debug, PartialEq)]
enum Unread {
    /// Text JSON.parse rejects.
    Invalid,
    /// The reader stopped at its limit, or memory ran out.
    Unheld,
}

impl From<std::collections::TryReserveError> for Unread {
    fn from(_: std::collections::TryReserveError) -> Self {
        Unread::Unheld
    }
}

/// What `parse` may still reserve for a document's values, in bytes, and
/// what it asks once that would run out: whether to read on with no limit.
/// None when there is no limit.
struct Room<'a>(Option<(usize, &'a mut dyn FnMut() -> bool)>);

impl<'a> Room<'a> {
    fn within(limit: usize, ask: &'a mut dyn FnMut() -> bool) -> Self {
        Room(Some((limit, ask)))
    }
    fn unlimited() -> Self {
        Room(None)
    }
    /// Room in `list` for `more` values.
    #[inline(always)]
    fn make<T>(&mut self, list: &mut Vec<T>, more: usize) -> Result<(), Unread> {
        if list.capacity() - list.len() >= more {
            return Ok(());
        }
        self.grow(list, more)
    }
    /// A list grown as Vec grows itself (to twice its capacity, or to what
    /// is needed if that is more, and to four at least), counted in bytes
    /// against what is left before it is made, and made fallibly, so that
    /// memory running out is an answer rather than the module stopping.
    #[inline(never)]
    fn grow<T>(&mut self, list: &mut Vec<T>, more: usize) -> Result<(), Unread> {
        let have = list.capacity();
        let need = list.len().checked_add(more).ok_or(Unread::Unheld)?;
        let want = need.max(have.saturating_mul(2)).max(4);
        let size = std::mem::size_of::<T>();
        if let Some((left, ask)) = &mut self.0 {
            if (want - have).saturating_mul(size) > *left {
                if !ask() {
                    return Err(Unread::Unheld);
                }
                self.0 = None;
            }
        }
        list.try_reserve_exact(want - list.len())?;
        if let Some((left, _)) = &mut self.0 {
            let granted = (list.capacity() - have) * size;
            debug_assert!(granted <= *left, "reserved past the limit");
            *left = left.saturating_sub(granted);
        }
        Ok(())
    }
}

fn space(input: &[u8], at: &mut usize) {
    while *at < input.len() && matches!(input[*at], b' ' | b'\t' | b'\n' | b'\r') {
        *at += 1;
    }
}

/// A container `parse` has open: its values so far, and an object's key
/// waiting for its value.
enum Frame {
    Array(Vec<Json>),
    Object(Vec<(Text, Json)>, Option<Text>),
}

/// Parse without recursion (V8's parser takes any depth). What the
/// document's values take is reserved from `room` as they are kept.
fn parse(input: &[u8], room: &mut Room) -> Result<Json, Unread> {
    let mut at = 0;
    let mut stack: Vec<Frame> = Vec::new();
    loop {
        space(input, &mut at);
        // A value starts here, or a container closes empty.
        let mut value = match *input.get(at).ok_or(Unread::Invalid)? {
            b'{' => {
                at += 1;
                space(input, &mut at);
                if input.get(at) == Some(&b'}') {
                    at += 1;
                    Json::Object(Vec::new())
                } else {
                    let key = string(input, &mut at, room)?;
                    space(input, &mut at);
                    if input.get(at) != Some(&b':') {
                        return Err(Unread::Invalid);
                    }
                    at += 1;
                    room.make(&mut stack, 1)?;
                    stack.push(Frame::Object(Vec::new(), Some(key)));
                    continue;
                }
            }
            b'[' => {
                at += 1;
                space(input, &mut at);
                if input.get(at) == Some(&b']') {
                    at += 1;
                    Json::Array(Vec::new())
                } else {
                    room.make(&mut stack, 1)?;
                    stack.push(Frame::Array(Vec::new()));
                    continue;
                }
            }
            b'"' => Json::String(string(input, &mut at, room)?),
            b't' if input[at..].starts_with(b"true") => {
                at += 4;
                Json::Bool(true)
            }
            b'f' if input[at..].starts_with(b"false") => {
                at += 5;
                Json::Bool(false)
            }
            b'n' if input[at..].starts_with(b"null") => {
                at += 4;
                Json::Null
            }
            _ => Json::Number(number(input, &mut at).ok_or(Unread::Invalid)?),
        };
        // Attach the value to open containers, closing those that end.
        loop {
            space(input, &mut at);
            match stack.last_mut() {
                None if at == input.len() => return Ok(value),
                None => return Err(Unread::Invalid),
                Some(Frame::Array(items)) => {
                    room.make(items, 1)?;
                    items.push(value);
                    match input.get(at) {
                        Some(b',') => {
                            at += 1;
                            break;
                        }
                        Some(b']') => {
                            at += 1;
                            let Some(Frame::Array(items)) = stack.pop() else {
                                unreachable!()
                            };
                            value = Json::Array(items);
                        }
                        _ => return Err(Unread::Invalid),
                    }
                }
                Some(Frame::Object(entries, key)) => {
                    let name = key.take().ok_or(Unread::Invalid)?;
                    room.make(entries, 1)?;
                    entries.push((name, value));
                    match input.get(at) {
                        Some(b',') => {
                            at += 1;
                            space(input, &mut at);
                            let next = string(input, &mut at, room)?;
                            space(input, &mut at);
                            if input.get(at) != Some(&b':') {
                                return Err(Unread::Invalid);
                            }
                            at += 1;
                            *key = Some(next);
                            break;
                        }
                        Some(b'}') => {
                            at += 1;
                            let Some(Frame::Object(entries, _)) = stack.pop() else {
                                unreachable!()
                            };
                            value = Json::Object(entries);
                        }
                        _ => return Err(Unread::Invalid),
                    }
                }
            }
        }
    }
}

/// Open containers, a bit each (set for an object): how `outline` follows
/// the nesting of a document it does not hold.
#[derive(Default)]
struct Nesting {
    bits: Vec<u64>,
    depth: usize,
}

impl Nesting {
    fn open(&mut self, object: bool) -> Result<(), Unread> {
        let (word, bit) = (self.depth / 64, self.depth % 64);
        if word == self.bits.len() {
            self.bits.try_reserve(1)?;
            self.bits.push(0);
        }
        self.bits[word] = self.bits[word] & !(1 << bit) | u64::from(object) << bit;
        self.depth += 1;
        Ok(())
    }
    /// Whether the innermost open container is an object; none if none is.
    fn innermost(&self) -> Option<bool> {
        let last = self.depth.checked_sub(1)?;
        Some(self.bits[last / 64] >> (last % 64) & 1 == 1)
    }
    fn close(&mut self) {
        self.depth -= 1;
    }
}

/// The literal or number at `at`, read past (a string, object or array is
/// read by the caller): a number's value only if `read`, else null.
fn scalar(input: &[u8], at: &mut usize, read: bool) -> Result<Json, Unread> {
    let (json, length) = match input[*at] {
        b't' if input[*at..].starts_with(b"true") => (Json::Bool(true), 4),
        b'f' if input[*at..].starts_with(b"false") => (Json::Bool(false), 5),
        b'n' if input[*at..].starts_with(b"null") => (Json::Null, 4),
        _ if read => return number(input, at).map(Json::Number).ok_or(Unread::Invalid),
        _ => {
            *at = number_end(input, *at).ok_or(Unread::Invalid)?;
            return Ok(Json::Null);
        }
    };
    *at += length;
    Ok(json)
}

/// A document's outline, read through as `parse` reads it but keeping only
/// what `decode`'s first checks look at: the document itself if it is no
/// object (an array kept empty), or else the last entry for each of `keys`
/// among its own (an object or array in one kept empty). Strings are kept
/// only where they may be looked at, and then only as far as HEAD units, so
/// that it takes next to nothing whatever the document: a bit for each
/// container open.
fn outline<const N: usize>(input: &[u8], keys: [&str; N]) -> Result<Json, Unread> {
    let mut at = 0;
    let mut open = Nesting::default();
    let mut kept: [Option<(Text, Json)>; N] = std::array::from_fn(|_| None);
    // The key of the document's own entry being read.
    let mut key: Option<Text> = None;
    loop {
        space(input, &mut at);
        // (Only a value that may be kept is read for what it holds.)
        let wanted = open.depth == 0
            || open.depth == 1
                && key
                    .as_ref()
                    .is_some_and(|name| keys.iter().any(|k| text_is(input, name, k)));
        let mut value = match *input.get(at).ok_or(Unread::Invalid)? {
            b'{' => {
                at += 1;
                space(input, &mut at);
                if input.get(at) == Some(&b'}') {
                    at += 1;
                    Json::Object(Vec::new())
                } else {
                    // (The document's own keys are kept.)
                    if open.depth == 0 {
                        key = Some(string_head(input, &mut at)?);
                    } else {
                        skip_string(input, &mut at)?;
                    }
                    space(input, &mut at);
                    if input.get(at) != Some(&b':') {
                        return Err(Unread::Invalid);
                    }
                    at += 1;
                    open.open(true)?;
                    continue;
                }
            }
            b'[' => {
                at += 1;
                space(input, &mut at);
                if input.get(at) == Some(&b']') {
                    at += 1;
                    Json::Array(Vec::new())
                } else {
                    open.open(false)?;
                    continue;
                }
            }
            b'"' if wanted => Json::String(string_head(input, &mut at)?),
            b'"' => {
                skip_string(input, &mut at)?;
                Json::Null
            }
            _ => scalar(input, &mut at, wanted && open.depth == 1)?,
        };
        // Close the containers that end after it.
        loop {
            space(input, &mut at);
            let Some(object) = open.innermost() else {
                return if at == input.len() {
                    Ok(value)
                } else {
                    Err(Unread::Invalid)
                };
            };
            if object && open.depth == 1 {
                let name = key.take().ok_or(Unread::Invalid)?;
                if let Some(i) = keys.iter().position(|k| text_is(input, &name, k)) {
                    kept[i] = Some((name, value));
                }
            }
            match (object, input.get(at)) {
                (_, Some(b',')) => {
                    at += 1;
                    if object {
                        space(input, &mut at);
                        if open.depth == 1 {
                            key = Some(string_head(input, &mut at)?);
                        } else {
                            skip_string(input, &mut at)?;
                        }
                        space(input, &mut at);
                        if input.get(at) != Some(&b':') {
                            return Err(Unread::Invalid);
                        }
                        at += 1;
                    }
                    break;
                }
                (false, Some(b']')) => {
                    at += 1;
                    open.close();
                    value = Json::Array(Vec::new());
                }
                (true, Some(b'}')) => {
                    at += 1;
                    open.close();
                    let mut entries = Vec::new();
                    if open.depth == 0 {
                        // The document itself: what is kept of it.
                        entries.try_reserve_exact(N)?;
                        entries.extend(kept.iter_mut().filter_map(Option::take));
                    }
                    value = Json::Object(entries);
                }
                _ => return Err(Unread::Invalid),
            }
        }
    }
}

/// From `i`, past the whole groups of eight bytes that hold no quote, no
/// backslash and no control byte: a geometry's text runs to tens of
/// megabytes of such bytes, read here a word at a time. The byte that ends
/// the run lies within the eight that follow.
fn plain_run(input: &[u8], mut i: usize) -> usize {
    const ONES: u64 = 0x0101_0101_0101_0101;
    const HIGH: u64 = 0x8080_8080_8080_8080;
    while let Some(group) = input.get(i..i + 8) {
        let word = u64::from_le_bytes(group.try_into().unwrap());
        // A zero byte in `quote` is a quote, in `slash` a backslash; the
        // third term has a byte's high bit where the byte is under 0x20.
        let quote = word ^ (ONES * b'"' as u64);
        let slash = word ^ (ONES * b'\\' as u64);
        let ends = (quote.wrapping_sub(ONES) & !quote)
            | (slash.wrapping_sub(ONES) & !slash)
            | (word.wrapping_sub(ONES * 0x20) & !word);
        if ends & HIGH != 0 {
            break;
        }
        i += 8;
    }
    i
}

/// How a string begins: all of it, read past, when it has no escapes (its
/// text is then a range of the input); else where its first escape is, or
/// the end of the input for one that never ends.
enum Start {
    Plain(usize, usize),
    Escaped(usize),
}

/// The string at `at` as JSON.parse reads one, as far as its first escape.
#[inline(always)]
fn string_start(input: &[u8], at: &mut usize) -> Result<Start, Unread> {
    if input.get(*at) != Some(&b'"') {
        return Err(Unread::Invalid);
    }
    let start = *at + 1;
    let mut i = plain_run(input, start);
    while i < input.len() && input[i] != b'"' && input[i] != b'\\' {
        if input[i] < 0x20 {
            return Err(Unread::Invalid);
        }
        i += 1;
    }
    if input.get(i) == Some(&b'"') {
        *at = i + 1;
        return Ok(Start::Plain(start, i));
    }
    Ok(Start::Escaped(i))
}

/// A piece of the text of a string with escapes, as it is read.
enum Piece<'a> {
    /// Text between escapes.
    Plain(&'a str),
    /// What an escape stands for.
    Unit(u16),
}

/// The rest of the string at `at` from its first escape, at `i`: read
/// past, its text (the UTF-16 JavaScript sees, lone surrogates included)
/// handed to `add` piece by piece from the string's start.
fn escaped<'i>(
    input: &'i [u8],
    at: &mut usize,
    mut i: usize,
    mut add: impl FnMut(Piece<'i>) -> Result<(), Unread>,
) -> Result<(), Unread> {
    let utf8 = |bytes| std::str::from_utf8(bytes).map_err(|_| Unread::Invalid);
    add(Piece::Plain(utf8(&input[*at + 1..i])?))?;
    loop {
        match *input.get(i).ok_or(Unread::Invalid)? {
            b'"' => {
                *at = i + 1;
                return Ok(());
            }
            b'\\' => {
                i += 1;
                let unit = match *input.get(i).ok_or(Unread::Invalid)? {
                    b'"' => 0x22,
                    b'\\' => 0x5c,
                    b'/' => 0x2f,
                    b'b' => 0x08,
                    b'f' => 0x0c,
                    b'n' => 0x0a,
                    b'r' => 0x0d,
                    b't' => 0x09,
                    b'u' => {
                        let hex = input
                            .get(i + 1..i + 5)
                            .and_then(|hex| std::str::from_utf8(hex).ok())
                            .ok_or(Unread::Invalid)?;
                        if !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
                            return Err(Unread::Invalid);
                        }
                        i += 4;
                        u16::from_str_radix(hex, 16).map_err(|_| Unread::Invalid)?
                    }
                    _ => return Err(Unread::Invalid),
                };
                add(Piece::Unit(unit))?;
                i += 1;
            }
            byte if byte < 0x20 => return Err(Unread::Invalid),
            _ => {
                let begin = i;
                while i < input.len() && input[i] != b'"' && input[i] != b'\\' {
                    if input[i] < 0x20 {
                        return Err(Unread::Invalid);
                    }
                    i += 1;
                }
                add(Piece::Plain(utf8(&input[begin..i])?))?;
            }
        }
    }
}

/// The string at `at`, read past: a range of the input when it has no
/// escapes, else its UTF-16, reserved from `room`.
fn string(input: &[u8], at: &mut usize, room: &mut Room) -> Result<Text, Unread> {
    let i = match string_start(input, at)? {
        Start::Plain(start, end) => return Ok(Text::Raw(start, end)),
        Start::Escaped(i) => i,
    };
    let mut units: Vec<u16> = Vec::new();
    escaped(input, at, i, |piece| {
        match piece {
            Piece::Plain(text) => {
                // (No more units than bytes.)
                room.make(&mut units, text.len())?;
                units.extend(text.encode_utf16());
            }
            Piece::Unit(unit) => {
                room.make(&mut units, 1)?;
                units.push(unit);
            }
        }
        Ok(())
    })?;
    Ok(Text::Owned(units))
}

/// The most units of a string `outline` keeps: one more than the longest
/// word it looks for ("esper-project"), so that a string it keeps only in
/// part is still told from every word.
const HEAD: usize = 16;

/// The string at `at`, read past as `string` reads it, but with escapes
/// kept only as far as its first HEAD units.
fn string_head(input: &[u8], at: &mut usize) -> Result<Text, Unread> {
    let i = match string_start(input, at)? {
        Start::Plain(start, end) => return Ok(Text::Raw(start, end)),
        Start::Escaped(i) => i,
    };
    let (mut head, mut length) = ([0u16; HEAD], 0);
    escaped(input, at, i, |piece| {
        let mut keep = |unit| {
            if length < HEAD {
                head[length] = unit;
                length += 1;
            }
        };
        match piece {
            Piece::Plain(text) => text.encode_utf16().take(HEAD).for_each(&mut keep),
            Piece::Unit(unit) => keep(unit),
        }
        Ok(())
    })?;
    let mut units = Vec::new();
    units.try_reserve_exact(length)?;
    units.extend_from_slice(&head[..length]);
    Ok(Text::Owned(units))
}

/// Reads past the string at `at`, keeping nothing of it.
fn skip_string(input: &[u8], at: &mut usize) -> Result<(), Unread> {
    match string_start(input, at)? {
        Start::Plain(..) => Ok(()),
        Start::Escaped(i) => escaped(input, at, i, |_| Ok(())),
    }
}

fn number(input: &[u8], at: &mut usize) -> Option<f64> {
    let start = *at;
    *at = number_end(input, start)?;
    // Rust and JavaScript both round decimal text correctly.
    std::str::from_utf8(&input[start..*at]).ok()?.parse().ok()
}

/// Where the number at `at` ends, as JSON.parse reads one; none if no
/// number starts there.
fn number_end(input: &[u8], at: usize) -> Option<usize> {
    let mut i = at;
    let digits = |i: &mut usize| {
        let begin = *i;
        while *i < input.len() && input[*i].is_ascii_digit() {
            *i += 1;
        }
        *i > begin
    };
    if input.get(i) == Some(&b'-') {
        i += 1;
    }
    match input.get(i) {
        Some(b'0') => i += 1,
        Some(b'1'..=b'9') => {
            digits(&mut i);
        }
        _ => return None,
    }
    if input.get(i) == Some(&b'.') {
        i += 1;
        if !digits(&mut i) {
            return None;
        }
    }
    if matches!(input.get(i), Some(b'e' | b'E')) {
        i += 1;
        if matches!(input.get(i), Some(b'+' | b'-')) {
            i += 1;
        }
        if !digits(&mut i) {
            return None;
        }
    }
    Some(i)
}

// --------------------------------------------------------------------------
// Values as the validation helpers in project.ts see them

/// A property read: `undefined` when the key is absent.
#[derive(Clone, Copy)]
enum Value<'j> {
    Undefined,
    Json(&'j Json),
}

impl<'j> Value<'j> {
    fn get(self, key: &str, doc: &Document) -> Value<'j> {
        match self {
            // Duplicate keys: the last one wins, as in JSON.parse.
            Value::Json(Json::Object(entries)) => entries
                .iter()
                .rev()
                .find(|(k, _)| doc.is(k, key))
                .map_or(Value::Undefined, |(_, v)| Value::Json(v)),
            _ => Value::Undefined,
        }
    }
    fn undefined(self) -> bool {
        matches!(self, Value::Undefined)
    }
    fn null(self) -> bool {
        matches!(self, Value::Json(Json::Null))
    }
    /// `== null`
    fn nullish(self) -> bool {
        self.undefined() || self.null()
    }
}

type Check<T> = Result<T, String>;

fn fail<T>(field: &str) -> Check<T> {
    Err(format!("Invalid Esper project: {field}."))
}

/// Normalized output, written while validating (discarded on failure).
struct Out(String);

impl Out {
    fn raw(&mut self, text: &str) {
        self.0.push_str(text);
    }
    fn key(&mut self, first: &mut bool, key: &str) {
        if !*first {
            self.0.push(',');
        }
        *first = false;
        let _ = write!(self.0, "\"{key}\":");
    }
    fn number(&mut self, value: f64) {
        // Shortest round trip, so JSON.parse returns the same double; -0 too.
        let _ = write!(self.0, "{value:?}");
    }
    fn numbers(&mut self, values: &[f64]) {
        self.0.push('[');
        for (i, value) in values.iter().enumerate() {
            if i > 0 {
                self.0.push(',');
            }
            self.number(*value);
        }
        self.0.push(']');
    }
    fn string(&mut self, units: &[u16]) {
        self.0.push('"');
        for &unit in units {
            match unit {
                0x22 => self.0.push_str("\\\""),
                0x5c => self.0.push_str("\\\\"),
                0x20..=0x7e => self.0.push(unit as u8 as char),
                _ => {
                    let _ = write!(self.0, "\\u{unit:04x}");
                }
            }
        }
        self.0.push('"');
    }
    fn bool(&mut self, value: bool) {
        self.0.push_str(if value { "true" } else { "false" });
    }
    fn ceramic(&mut self, ceramic: &Ceramic) {
        let _ = write!(self.0, "{{\"color\":\"{}\",\"finish\":", ceramic.color);
        self.number(ceramic.finish);
        self.raw(",\"glaze\":");
        self.number(ceramic.glaze);
        self.raw(",\"metal\":");
        self.number(ceramic.metal);
        self.raw(",\"lustre\":");
        self.number(ceramic.lustre);
        self.raw("}");
    }
}

struct Reader<'a, 'j> {
    doc: &'a Document<'j>,
}

impl<'j> Reader<'_, 'j> {
    fn record(&self, value: Value<'j>, label: &str) -> Check<Value<'j>> {
        match value {
            Value::Json(Json::Object(_)) => Ok(value),
            _ => fail(label),
        }
    }
    fn list(&self, value: Value<'j>, label: &str, max: usize) -> Check<&'j [Json]> {
        match value {
            Value::Json(Json::Array(items)) if items.len() <= max => Ok(items),
            _ => fail(label),
        }
    }
    fn number(&self, value: Value, label: &str, min: f64, max: f64) -> Check<f64> {
        match value {
            Value::Json(Json::Number(n)) if n.is_finite() && *n >= min && *n <= max => Ok(*n),
            _ => fail(label),
        }
    }
    fn integer(&self, value: Value, label: &str, min: f64, max: f64) -> Check<f64> {
        let n = self.number(value, label, min, max)?;
        if n.trunc() == n {
            Ok(n)
        } else {
            fail(label)
        }
    }
    fn bool(&self, value: Value, label: &str) -> Check<bool> {
        match value {
            Value::Json(Json::Bool(b)) => Ok(*b),
            _ => fail(label),
        }
    }
    fn text(&self, value: Value) -> Option<Vec<u16>> {
        match value {
            Value::Json(Json::String(text)) => Some(self.doc.units(text)),
            _ => None,
        }
    }
    /// A ceramic surface's settings: none when absent or null.
    fn ceramic(&self, value: Value<'j>, label: &str) -> Check<Option<Ceramic>> {
        if value.nullish() {
            return Ok(None);
        }
        let doc = self.doc;
        let record = self.record(value, label)?;
        let color = match self.text(record.get("color", doc)) {
            Some(units)
                if units.len() == 7
                    && units[0] == u16::from(b'#')
                    && units[1..]
                        .iter()
                        .all(|&u| u < 128 && (u as u8).is_ascii_hexdigit()) =>
            {
                String::from_utf16_lossy(&units).to_ascii_lowercase()
            }
            _ => return fail(label),
        };
        let amount = |key: &str| self.number(record.get(key, doc), label, 0., 1.);
        // A lustre's film (none where a file has no word of it).
        let lustre = match record.get("lustre", doc) {
            Value::Undefined => 0.,
            value => self.number(value, label, 0., 1.)?,
        };
        Ok(Some(Ceramic {
            color,
            finish: amount("finish")?,
            glaze: amount("glaze")?,
            metal: amount("metal")?,
            lustre,
        }))
    }
    /// An optional wireframe overlay: none when absent or null.
    fn overlay(&self, value: Value, label: &str) -> Check<Option<String>> {
        if value.nullish() {
            return Ok(None);
        }
        self.choice(value, &WIRE_OVERLAYS, label).map(Some)
    }
    fn choice(&self, value: Value, choices: &[&str], label: &str) -> Check<String> {
        if let Value::Json(Json::String(text)) = value {
            for choice in choices {
                if self.doc.is(text, choice) {
                    return Ok(choice.to_string());
                }
            }
        }
        fail(label)
    }
    fn vector(
        &self,
        value: Value<'j>,
        size: usize,
        label: &str,
        min: f64,
        max: f64,
    ) -> Check<Vec<f64>> {
        let values = self.list(value, label, size)?;
        if values.len() != size {
            return fail(label);
        }
        values
            .iter()
            .map(|v| self.number(Value::Json(v), label, min, max))
            .collect()
    }
    fn vector_default(&self, value: Value<'j>, size: usize, label: &str) -> Check<Vec<f64>> {
        self.vector(value, size, label, -1e30, 1e30)
    }
    fn quaternion(&self, value: Value<'j>, label: &str) -> Check<Vec<f64>> {
        let values = self.vector_default(value, 4, label)?;
        // values.reduce((sum, value) => sum + value * value, 0)
        let sum = values.iter().fold(0., |sum, v| sum + v * v);
        if (sum - 1.).abs() > 0.001 {
            return fail(&format!("{label} must be a unit quaternion"));
        }
        Ok(values)
    }
    /// What a Matrix pull, stroke or seam holds to (src/matrix-pins.ts
    /// `MatrixHold`): the id of the shape it was set on and that shape's
    /// world matrix then. Written after the record's other keys; nothing
    /// for a record without one.
    fn matrix_hold(&self, value: Value<'j>, out: &mut Out) -> Check<()> {
        if value.undefined() || value.nullish() {
            return Ok(());
        }
        let doc = self.doc;
        let hold = self.record(value, "matrix hold")?;
        let on = self.id(hold.get("on", doc), "matrix hold shape")?;
        let at = self.vector_default(hold.get("at", doc), 16, "matrix hold place")?;
        // (An id is letters, digits, underscores and hyphens only: written between quotes as it is.)
        out.raw(",\"hold\":{\"on\":\"");
        out.raw(&on);
        out.raw("\",\"at\":");
        out.numbers(&at);
        out.raw("}");
        Ok(())
    }

    fn id(&self, value: Value, label: &str) -> Check<String> {
        if let Some(units) = self.text(value) {
            let valid = (1..=128).contains(&units.len())
                && units.iter().all(|&u| {
                    u < 128
                        && ((u as u8).is_ascii_alphanumeric()
                            || u == b'_' as u16
                            || u == b'-' as u16)
                });
            if valid {
                return Ok(units.iter().map(|&u| u as u8 as char).collect());
            }
        }
        fail(label)
    }
    fn ids(&self, value: Value<'j>, label: &str) -> Check<Vec<String>> {
        self.list(value, label, OBJECT_LIMIT)?
            .iter()
            .map(|v| self.id(Value::Json(v), label))
            .collect()
    }
}

fn write_ids(out: &mut Out, ids: &[String]) {
    out.raw("[");
    for (i, id) in ids.iter().enumerate() {
        if i > 0 {
            out.raw(",");
        }
        let _ = write!(out.0, "\"{id}\"");
    }
    out.raw("]");
}

// --------------------------------------------------------------------------
// Polygon contours (sampledContour and validateContour in sdf-primitives.ts)

/// V8's Math.hypot: scaled by the largest magnitude, Kahan-summed.
fn hypot(values: &[f64]) -> f64 {
    let mut max: f64 = 0.;
    let mut nan = false;
    for &v in values {
        if v.is_nan() {
            nan = true;
        } else if v.abs() > max {
            max = v.abs();
        }
    }
    if max == f64::INFINITY {
        return f64::INFINITY;
    }
    if nan {
        return f64::NAN;
    }
    if max == 0. {
        return 0.;
    }
    let (mut sum, mut compensation) = (0f64, 0f64);
    for &v in values {
        let n = v.abs() / max;
        let summand = n * n - compensation;
        let preliminary = sum + summand;
        compensation = (preliminary - sum) - summand;
        sum = preliminary;
    }
    sum.sqrt() * max
}

type ContourPoint = [[f64; 2]; 3]; // position, in, out

fn sampled_contour(points: &[ContourPoint]) -> Vec<[f64; 2]> {
    let mut result = Vec::new();
    for i in 0..points.len() {
        let (a, b) = (&points[i], &points[(i + 1) % points.len()]);
        let curved = a[2].iter().any(|&v| v != 0.) || b[1].iter().any(|&v| v != 0.);
        let samples = if curved { 8 } else { 1 };
        for j in 0..samples {
            let t = j as f64 / samples as f64;
            let u = 1. - t;
            result.push([0, 1].map(|axis| {
                jsmath::pow(u, 3.) * a[0][axis]
                    + 3. * u * u * t * (a[0][axis] + a[2][axis])
                    + 3. * u * t * t * (b[0][axis] + b[1][axis])
                    + jsmath::pow(t, 3.) * b[0][axis]
            }));
        }
    }
    result
}

/// Whether validateContour accepts the points (its messages are not used here).
fn valid_contour(points: &[ContourPoint]) -> bool {
    if points.len() < 3 || points.len() > 64 {
        return false;
    }
    let polygon = sampled_contour(points);
    let (mut min, mut max) = ([f64::INFINITY; 2], [f64::NEG_INFINITY; 2]);
    for p in &polygon {
        for axis in 0..2 {
            min[axis] = jsmath::min(min[axis], p[axis]);
            max[axis] = jsmath::max(max[axis], p[axis]);
        }
    }
    let span = [max[0] - min[0], max[1] - min[1]];
    let tolerance = jsmath::max(span[0], span[1]) * 1e-9;
    let cross = |a: &[f64; 2], b: &[f64; 2], c: &[f64; 2]| {
        (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
    };
    let on = |p: &[f64; 2], q: &[f64; 2], r: &[f64; 2], value: f64| {
        value.abs() <= tolerance
            && r[0] >= jsmath::min(p[0], q[0]) - tolerance
            && r[0] <= jsmath::max(p[0], q[0]) + tolerance
            && r[1] >= jsmath::min(p[1], q[1]) - tolerance
            && r[1] <= jsmath::max(p[1], q[1]) + tolerance
    };
    let n = polygon.len();
    let mut area = 0.;
    for i in 0..n {
        let (a, b) = (&polygon[i], &polygon[(i + 1) % n]);
        if hypot(&[b[0] - a[0], b[1] - a[1]]) <= tolerance {
            return false;
        }
        area += a[0] * b[1] - b[0] * a[1];
        for j in i + 2..n {
            if i == 0 && j == n - 1 {
                continue;
            }
            let (c, d) = (&polygon[j], &polygon[(j + 1) % n]);
            let (ab_c, ab_d, cd_a, cd_b) = (
                cross(a, b, c),
                cross(a, b, d),
                cross(c, d, a),
                cross(c, d, b),
            );
            if (ab_c > tolerance && ab_d < -tolerance || ab_c < -tolerance && ab_d > tolerance)
                && (cd_a > tolerance && cd_b < -tolerance || cd_a < -tolerance && cd_b > tolerance)
            {
                return false;
            }
            if on(a, b, c, ab_c) || on(a, b, d, ab_d) || on(c, d, a, cd_a) || on(c, d, b, cd_b) {
                return false;
            }
        }
    }
    area.abs() > tolerance * jsmath::max(span[0], span[1])
}

// --------------------------------------------------------------------------
// The document

const KINDS: [&str; 22] = [
    "sphere",
    "cube",
    "cylinder",
    "suzanne",
    "null",
    "stl",
    "lattice",
    "symmetry",
    "curve",
    "circle",
    "radial",
    "field",
    "scatter",
    "instance",
    "sdf-sphere",
    "sdf-cube",
    "sdf-cone",
    "sdf-cylinder",
    "sdf-torus",
    "sdf-polygon",
    "sdf-volume",
    "sdf-cage",
];
/// A Cage's Detail levels (src/volume-quality.ts CAGE_DETAIL_LEVELS).
const CAGE_DETAILS: [&str; 3] = ["balanced", "fine", "extra-fine"];
/// A soft Field's falloff curves (src/cage-soft.ts SOFT_CURVES).
const SOFT_CURVES: [&str; 4] = ["smooth", "linear", "sharp", "dome"];
const SHADING: [&str; 8] = [
    "white",
    "chrome",
    "gold",
    "redClay",
    "greenClay",
    "normals",
    "silhouette",
    "ceramic",
];

/// A ceramic surface (src/ceramic.ts): the body's colour, `#rrggbb`, and its
/// finish, glaze, metal and lustre, each 0 to 1.
struct Ceramic {
    color: String,
    finish: f64,
    glaze: f64,
    metal: f64,
    lustre: f64,
}

impl Ceramic {
    /// Raw clay: what a ceramic object without settings shows (DEFAULT_CERAMIC).
    fn clay() -> Ceramic {
        Ceramic {
            color: "#d9cfc0".to_string(),
            finish: 0.,
            glaze: 0.,
            metal: 0.,
            lustre: 0.,
        }
    }
}
/// Edges drawn over the shaded or the flat-shaded surface (src/wire-display.ts).
const WIRE_OVERLAYS: [&str; 2] = ["shaded", "flat"];

/// What the scene checks need of each object.
struct Summary {
    id: String,
    parent: Option<String>,
    kind: String,
    curve_points: Option<usize>,
    contour_points: Option<usize>,
    /// A lattice's control points (27 for 3x3x3).
    lattice_points: Option<usize>,
}

impl<'j> Reader<'_, 'j> {
    fn repair_report(&self, value: Value<'j>, out: &mut Out) -> Check<()> {
        let data = self.record(value, "mesh repair report")?;
        const KEYS: [&str; 13] = [
            "inputTriangles",
            "outputTriangles",
            "weldedVertices",
            "removedInvalid",
            "removedDegenerate",
            "removedDuplicates",
            "flippedFaces",
            "filledHoles",
            "addedTriangles",
            "boundaryEdges",
            "nonManifoldEdges",
            "inconsistentEdges",
            "unresolvedHoles",
        ];
        let mut counts = [0f64; 13];
        for (i, key) in KEYS.iter().enumerate() {
            counts[i] = self.integer(
                data.get(key, self.doc),
                &format!("repair {key}"),
                0.,
                FLOAT_LIMIT,
            )?;
        }
        let tolerance = self.number(
            data.get("tolerance", self.doc),
            "repair tolerance",
            f64::from_bits(1),
            1e30,
        )?;
        let closed = self.bool(data.get("closed", self.doc), "repair closed")?;
        let changed = self.bool(data.get("changed", self.doc), "repair changed")?;
        let mut warnings = Vec::new();
        for warning in self.list(data.get("warnings", self.doc), "repair warnings", 64)? {
            match self.text(Value::Json(warning)) {
                Some(units) if units.len() <= 1024 => warnings.push(units),
                _ => return fail("repair warning"),
            }
        }
        // boundaryEdges, nonManifoldEdges, inconsistentEdges, unresolvedHoles
        if closed && (counts[9] != 0. || counts[10] != 0. || counts[11] != 0. || counts[12] != 0.) {
            return fail("inconsistent mesh repair report");
        }
        out.raw("{");
        let mut first = true;
        for (i, key) in KEYS.iter().enumerate() {
            out.key(&mut first, key);
            out.number(counts[i]);
        }
        out.key(&mut first, "tolerance");
        out.number(tolerance);
        out.key(&mut first, "closed");
        out.bool(closed);
        out.key(&mut first, "changed");
        out.bool(changed);
        out.key(&mut first, "warnings");
        out.raw("[");
        for (i, w) in warnings.iter().enumerate() {
            if i > 0 {
                out.raw(",");
            }
            out.string(w);
        }
        out.raw("]}");
        Ok(())
    }

    fn contour_points(&self, value: Value<'j>) -> Check<Vec<ContourPoint>> {
        let mut points = Vec::new();
        for point in self.list(value, "polygon contour", 64)? {
            let point = self.record(Value::Json(point), "polygon point")?;
            let pair = |key: &str, label: &str| -> Check<[f64; 2]> {
                let v = self.vector(point.get(key, self.doc), 2, label, -1000., 1000.)?;
                Ok([v[0], v[1]])
            };
            points.push([
                pair("position", "polygon anchor")?,
                pair("in", "polygon handle")?,
                pair("out", "polygon handle")?,
            ]);
        }
        Ok(points)
    }

    /// A lattice's `resized` (src/modifier-objects.ts): the size and points
    /// of the bend last made by hand, another size than the lattice's own,
    /// and the lattice's points as fitted from it (`points` of them). None
    /// when absent or when anything in it does not fit.
    fn lattice_resized(
        &self,
        value: Value<'j>,
        divisions: [usize; 3],
        points: usize,
    ) -> Option<([usize; 3], Vec<f64>, Vec<f64>)> {
        if value.nullish() {
            return None;
        }
        let data = self.record(value, "lattice resize").ok()?;
        let most = crate::deform::LATTICE_AXIS_MAX as f64;
        let size = self
            .vector(
                data.get("divisions", self.doc),
                3,
                "lattice resize",
                1.,
                most,
            )
            .ok()?;
        if size.iter().any(|v| v.fract() != 0.) {
            return None;
        }
        let size = [size[0] as usize, size[1] as usize, size[2] as usize];
        if size == divisions {
            return None;
        }
        let count = size.iter().product::<usize>() * 3;
        let bend = self
            .vector_default(data.get("offsets", self.doc), count, "lattice resize")
            .ok()?;
        let fitted = self
            .vector_default(data.get("fitted", self.doc), points * 3, "lattice resize")
            .ok()?;
        Some((size, bend, fitted))
    }

    fn object(&self, value: Value<'j>, geometries: usize, out: &mut Out) -> Check<Summary> {
        let doc = self.doc;
        let row = self.record(value, "object")?;
        let kind = self.choice(row.get("kind", doc), &KINDS, "object kind")?;
        let matrix = self.vector_default(row.get("matrix", doc), 16, "object matrix")?;
        if matrix[3] != 0. || matrix[7] != 0. || matrix[11] != 0. || matrix[15] != 1. {
            return fail("object matrix must be affine");
        }
        let name = match self.text(row.get("name", doc)) {
            Some(units) if units.len() <= 512 => units,
            _ => return fail("object name"),
        };
        let id = self.id(row.get("id", doc), "object id")?;
        let parent_value = row.get("parentId", doc);
        let parent = if parent_value.null() {
            None
        } else {
            Some(self.id(parent_value, "parent id")?)
        };
        let shading = self.choice(row.get("shading", doc), &SHADING, "material")?;
        // A ceramic object's surface (raw clay where a file has none); other
        // materials have no settings.
        let ceramic = if shading == "ceramic" {
            Some(
                self.ceramic(row.get("ceramic", doc), "ceramic")?
                    .unwrap_or_else(Ceramic::clay),
            )
        } else {
            None
        };
        let wireframe = self.bool(row.get("wireframe", doc), "wireframe")?;
        // Absent in older files; edges alone win over an overlay.
        let wireframe_on = self
            .overlay(row.get("wireframeOn", doc), "wireframe display")?
            .filter(|_| !wireframe);
        let hidden = match row.get("hidden", doc) {
            Value::Undefined => false,
            v => self.bool(v, "object visibility")?,
        };
        let isolated = match row.get("isolatedOut", doc) {
            Value::Undefined => false,
            v => self.bool(v, "object isolation")?,
        };
        // Hidden before an isolation showed it, for Exit Isolate to hide it
        // again (absent in older files, and wherever it is not so).
        let shown_by_isolation = match row.get("shownByIsolation", doc) {
            Value::Undefined => false,
            v => self.bool(v, "object isolation")?,
        };
        let auto = self.bool(row.get("matrixAutoUpdate", doc), "automatic matrix")?;
        let geometry = self.integer(
            row.get("geometry", doc),
            "geometry reference",
            0.,
            geometries as f64 - 1.,
        )?;
        let position = self.vector_default(row.get("position", doc), 3, "position")?;
        let rotation = self.quaternion(row.get("rotation", doc), "rotation")?;
        let scale = self.vector_default(row.get("scale", doc), 3, "scale")?;
        let display = row.get("displayScale", doc);
        let display = if display.nullish() {
            None
        } else {
            Some(self.vector(display, 3, "null display size", 0., 1e30)?)
        };
        let symmetry = row.get("symmetrySize", doc);
        let symmetry = if symmetry.undefined() {
            None
        } else {
            Some(self.number(symmetry, "symmetry size", 0., 1e30)?)
        };
        let targets = row.get("fieldTargets", doc);
        let field_targets = if targets.nullish() {
            None
        } else {
            Some(self.ids(targets, "field targets")?)
        };
        // An instance's picked source (absent in older files).
        let picked = row.get("instanceSourceId", doc);
        let instance_source = if picked.nullish() {
            None
        } else {
            Some(self.id(picked, "instance source")?)
        };
        // The Fields and Lattices that what was drawn on a bent form is not
        // bent by (absent on every other object).
        let unbent = row.get("unbentBy", doc);
        let unbent_by = if unbent.nullish() {
            Vec::new()
        } else {
            self.ids(unbent, "unbent by")?
        };
        // A Slice's mark on its pieces (absent on every other object): pieces
        // that share one never blend with each other (scope.rs).
        let marked = row.get("sliceId", doc);
        let slice = if marked.nullish() {
            None
        } else {
            Some(self.id(marked, "slice mark")?)
        };
        // Which piece of a Slice was there before it, kept only while so.
        let was_there = row.get("sliceFirst", doc);
        let slice_first = !was_there.nullish() && self.bool(was_there, "slice first piece")?;
        // The group a bake hid its originals in (absent on every other object).
        let put_by = row.get("bakeOriginals", doc);
        let bake_originals = !put_by.nullish() && self.bool(put_by, "bake originals")?;

        out.raw("{");
        let mut first = true;
        out.key(&mut first, "id");
        let _ = write!(out.0, "\"{id}\"");
        out.key(&mut first, "parentId");
        match &parent {
            Some(p) => {
                let _ = write!(out.0, "\"{p}\"");
            }
            None => out.raw("null"),
        }
        out.key(&mut first, "name");
        out.string(&name);
        out.key(&mut first, "kind");
        let _ = write!(out.0, "\"{kind}\"");
        out.key(&mut first, "shading");
        let _ = write!(out.0, "\"{shading}\"");
        if let Some(ceramic) = &ceramic {
            out.key(&mut first, "ceramic");
            out.ceramic(ceramic);
        }
        out.key(&mut first, "wireframe");
        out.bool(wireframe);
        if let Some(on) = &wireframe_on {
            out.key(&mut first, "wireframeOn");
            let _ = write!(out.0, "\"{on}\"");
        }
        out.key(&mut first, "hidden");
        out.bool(hidden);
        out.key(&mut first, "isolatedOut");
        out.bool(isolated);
        if shown_by_isolation {
            out.key(&mut first, "shownByIsolation");
            out.bool(true);
        }
        out.key(&mut first, "matrix");
        out.numbers(&matrix);
        out.key(&mut first, "matrixAutoUpdate");
        out.bool(auto);
        out.key(&mut first, "geometry");
        out.number(geometry);
        out.key(&mut first, "position");
        out.numbers(&position);
        out.key(&mut first, "rotation");
        out.numbers(&rotation);
        out.key(&mut first, "scale");
        out.numbers(&scale);
        out.key(&mut first, "displayScale");
        match &display {
            Some(d) => out.numbers(d),
            None => out.raw("null"),
        }
        if let Some(s) = symmetry {
            out.key(&mut first, "symmetrySize");
            out.number(s);
        }
        out.key(&mut first, "fieldTargets");
        match &field_targets {
            Some(t) => write_ids(out, t),
            None => out.raw("null"),
        }
        if let Some(source) = &instance_source {
            out.key(&mut first, "instanceSourceId");
            let _ = write!(out.0, "\"{source}\"");
        }
        if !unbent_by.is_empty() {
            out.key(&mut first, "unbentBy");
            write_ids(out, &unbent_by);
        }
        if let Some(mark) = &slice {
            out.key(&mut first, "sliceId");
            let _ = write!(out.0, "\"{mark}\"");
        }
        if slice_first {
            out.key(&mut first, "sliceFirst");
            out.raw("true");
        }
        if bake_originals {
            out.key(&mut first, "bakeOriginals");
            out.raw("true");
        }

        // cylinder
        let cylinder = row.get("cylinder", doc);
        out.key(&mut first, "cylinder");
        if cylinder.nullish() {
            out.raw("null");
        } else {
            let data = self.record(cylinder, "cylinder")?;
            const KEYS: [(&str, f64, f64); 7] = [
                ("topRadius", 0., 100.),
                ("bottomRadius", 0., 100.),
                ("height", 0.01, 100.),
                ("facets", 3., 128.),
                ("topBevel", 0., 100.),
                ("bottomBevel", 0., 100.),
                ("sweep", 1., 360.),
            ];
            let mut p = [0f64; 7];
            for (i, (key, min, max)) in KEYS.iter().enumerate() {
                p[i] = self.number(data.get(key, doc), &format!("cylinder {key}"), *min, *max)?;
            }
            self.integer(
                Value::Json(&Json::Number(p[3])),
                "cylinder facets",
                3.,
                128.,
            )?;
            let [top, bottom, height, _, top_bevel, bottom_bevel, _] = p;
            if top + bottom <= 0.
                || top_bevel > jsmath::min(top * 0.95, height * 0.45) + 1e-10
                || bottom_bevel > jsmath::min(bottom * 0.95, height * 0.45) + 1e-10
            {
                return fail("cylinder dimensions");
            }
            out.raw("{");
            let mut f = true;
            for (i, (key, _, _)) in KEYS.iter().enumerate() {
                out.key(&mut f, key);
                out.number(p[i]);
            }
            out.raw("}");
        }

        // lattice
        let lattice = row.get("lattice", doc);
        out.key(&mut first, "lattice");
        let mut lattice_points = None;
        if lattice.nullish() {
            out.raw("null");
        } else {
            let data = self.record(lattice, "lattice")?;
            // Points along x, y and z, 1 to LATTICE_AXIS_MAX each; 3x3x3 when
            // absent (every file from before lattices took other sizes).
            let size = data.get("divisions", doc);
            let divisions = if size.nullish() {
                [3usize; 3]
            } else {
                let most = crate::deform::LATTICE_AXIS_MAX as f64;
                let values = self.vector(size, 3, "lattice size", 1., most)?;
                if values.iter().any(|v| v.fract() != 0.) {
                    return fail("lattice size");
                }
                [values[0] as usize, values[1] as usize, values[2] as usize]
            };
            let points = divisions.iter().product::<usize>();
            lattice_points = Some(points);
            let offsets =
                self.vector_default(data.get("offsets", doc), points * 3, "lattice points")?;
            let targets = data.get("targets", doc);
            let targets = if targets.null() {
                None
            } else {
                Some(self.ids(targets, "lattice targets")?)
            };
            out.raw("{\"offsets\":");
            out.numbers(&offsets);
            out.raw(",\"targets\":");
            match &targets {
                Some(t) => write_ids(out, t),
                None => out.raw("null"),
            }
            // A 3x3x3 lattice is written as before, so older versions open it.
            if divisions != [3, 3, 3] {
                out.raw(",\"divisions\":");
                out.numbers(&divisions.map(|n| n as f64));
            }
            // The bend last made by hand while other sizes are tried
            // (src/modifier-objects.ts resizeLattice): its size and points,
            // and the points it was fitted to. Absent in older files; left
            // out wherever it does not fit, as it is only a memory.
            if let Some((size, bend, fitted)) =
                self.lattice_resized(data.get("resized", doc), divisions, points)
            {
                out.raw(",\"resized\":{\"divisions\":");
                out.numbers(&size.map(|n| n as f64));
                out.raw(",\"offsets\":");
                out.numbers(&bend);
                out.raw(",\"fitted\":");
                out.numbers(&fitted);
                out.raw("}");
            }
            out.raw("}");
        }

        // curve
        let curve = row.get("curve", doc);
        let mut curve_points = None;
        out.key(&mut first, "curve");
        if curve.nullish() {
            out.raw("null");
        } else {
            let data = self.record(curve, "curve")?;
            let mut points = Vec::new();
            for point in self.list(data.get("points", doc), "curve points", 4096)? {
                let point = self.record(Value::Json(point), "curve point")?;
                points.push([
                    self.vector_default(point.get("position", doc), 3, "curve anchor")?,
                    self.vector_default(point.get("in", doc), 3, "curve handle")?,
                    self.vector_default(point.get("out", doc), 3, "curve handle")?,
                ]);
            }
            let closed = self.bool(data.get("closed", doc), "closed curve")?;
            let copies = self.integer(data.get("copies", doc), "curve copies", 1., 64.)?;
            let circle = data.get("circle", doc);
            let circle = if circle.undefined() {
                None
            } else {
                Some(self.number(circle, "circle radius", f64::from_bits(1), 1e30)?)
            };
            curve_points = Some(points.len());
            out.raw("{\"points\":[");
            for (i, [position, handle_in, handle_out]) in points.iter().enumerate() {
                if i > 0 {
                    out.raw(",");
                }
                out.raw("{\"position\":");
                out.numbers(position);
                out.raw(",\"in\":");
                out.numbers(handle_in);
                out.raw(",\"out\":");
                out.numbers(handle_out);
                out.raw("}");
            }
            out.raw("],\"closed\":");
            out.bool(closed);
            out.raw(",\"copies\":");
            out.number(copies);
            if let Some(c) = circle {
                out.raw(",\"circle\":");
                out.number(c);
            }
            out.raw("}");
        }

        // radial
        let radial = row.get("radial", doc);
        out.key(&mut first, "radial");
        if radial.nullish() {
            out.raw("null");
        } else {
            let data = self.record(radial, "radial")?;
            let count = self.integer(data.get("count", doc), "radial copies", 2., 64.)?;
            let radius = self.number(data.get("radius", doc), "radial radius", 0., 10_000.)?;
            out.raw("{\"count\":");
            out.number(count);
            out.raw(",\"radius\":");
            out.number(radius);
            out.raw("}");
        }

        // scatter (absent in older files)
        let scatter = row.get("scatter", doc);
        if !scatter.nullish() {
            let data = self.record(scatter, "scatter")?;
            const KEYS: [(&str, f64, f64, bool); 11] = [
                ("count", 1., 5000., true),
                ("seed", 0., 1e9, true),
                ("radius", 0., 1e6, false),
                ("scaleMin", 0.001, 1000., false),
                ("scaleMax", 0.001, 1000., false),
                ("stretch", 0., 1., false),
                ("align", 0., 1., false),
                ("spin", 0., 360., false),
                ("tilt", 0., 90., false),
                ("lift", -1e6, 1e6, false),
                ("overlap", 0., 1., false),
            ];
            out.key(&mut first, "scatter");
            out.raw("{");
            for (i, (key, min, max, whole)) in KEYS.iter().enumerate() {
                let label = format!("scatter {key}");
                let value = if *whole {
                    self.integer(data.get(key, doc), &label, *min, *max)?
                } else {
                    self.number(data.get(key, doc), &label, *min, *max)?
                };
                if i > 0 {
                    out.raw(",");
                }
                let _ = write!(out.0, "\"{key}\":");
                out.number(value);
            }
            out.raw(",\"targetId\":");
            let target = data.get("targetId", doc);
            if target.nullish() {
                out.raw("null");
            } else {
                let id = self.id(target, "scatter target")?;
                let _ = write!(out.0, "\"{id}\"");
            }
            out.raw("}");
        }

        // pivot
        let pivot = row.get("pivot", doc);
        out.key(&mut first, "pivot");
        if pivot.nullish() {
            out.raw("null");
        } else {
            let data = self.record(pivot, "pivot")?;
            let position = self.vector_default(data.get("position", doc), 3, "pivot position")?;
            let rotation = self.quaternion(data.get("rotation", doc), "pivot rotation")?;
            out.raw("{\"position\":");
            out.numbers(&position);
            out.raw(",\"rotation\":");
            out.numbers(&rotation);
            out.raw("}");
        }

        // field
        let field = row.get("field", doc);
        out.key(&mut first, "field");
        if field.nullish() {
            out.raw("null");
        } else {
            let data = self.record(field, "field")?;
            let radius = self.number(data.get("radius", doc), "field radius", 0.001, 1_000_000.)?;
            let strength = self.number(data.get("strength", doc), "field strength", 0., 1.)?;
            let translation = self.vector(
                data.get("translation", doc),
                3,
                "field translation",
                -100_000.,
                100_000.,
            )?;
            let rotation = self.vector(
                data.get("rotation", doc),
                3,
                "field rotation",
                -36_000.,
                36_000.,
            )?;
            let scale = self.vector(data.get("scale", doc), 3, "field scale", -1000., 1000.)?;
            out.raw("{\"radius\":");
            out.number(radius);
            out.raw(",\"strength\":");
            out.number(strength);
            out.raw(",\"translation\":");
            out.numbers(&translation);
            out.raw(",\"rotation\":");
            out.numbers(&rotation);
            out.raw(",\"scale\":");
            out.numbers(&scale);
            // soft: a soft Field's stretches (seven numbers each: from, to, weight;
            // src/field.ts FIELD_SOFT_STRETCHES at most) and its falloff
            // (src/cage-soft.ts SOFT_CURVES). A plain Field has none.
            let soft = data.get("soft", doc);
            if !soft.nullish() {
                let soft = self.record(soft, "field soft part")?;
                let core = self.list(soft.get("core", doc), "field soft stretches", 7 * 256)?;
                if core.is_empty() || core.len() % 7 != 0 {
                    return fail("field soft stretches");
                }
                let core = core
                    .iter()
                    .map(|v| {
                        self.number(
                            Value::Json(v),
                            "field soft stretches",
                            -10_000_000.,
                            10_000_000.,
                        )
                    })
                    .collect::<Check<Vec<f64>>>()?;
                let curve =
                    self.choice(soft.get("curve", doc), &SOFT_CURVES, "field soft falloff")?;
                out.raw(",\"soft\":{\"core\":");
                out.numbers(&core);
                let _ = write!(out.0, ",\"curve\":\"{curve}\"");
                // along: the reach goes along the cage, not straight through space, out from
                // these points of it (two a stretch), and how the Field stood on it then.
                let along = soft.get("along", doc);
                if !along.nullish() {
                    let along = self.record(along, "field soft way")?;
                    let ends = self.list(along.get("ends", doc), "field soft way", 2 * 256)?;
                    let frame = self.list(along.get("frame", doc), "field soft way", 16)?;
                    if ends.len() != core.len() / 7 * 2 || frame.len() != 16 {
                        return fail("field soft way");
                    }
                    let ends = ends
                        .iter()
                        .map(|v| self.integer(Value::Json(v), "field soft way", 0., 1_000_000.))
                        .collect::<Check<Vec<f64>>>()?;
                    let frame = frame
                        .iter()
                        .map(|v| self.number(Value::Json(v), "field soft way", -1e12, 1e12))
                        .collect::<Check<Vec<f64>>>()?;
                    out.raw(",\"along\":{\"ends\":");
                    out.numbers(&ends);
                    out.raw(",\"frame\":");
                    out.numbers(&frame);
                    out.raw("}");
                }
                out.raw("}");
            }
            // flow: a long move carried out in short steps (src/field.ts fieldSteps); left out where it is not.
            let flow = data.get("flow", doc);
            if !flow.nullish() && self.bool(flow, "field flow")? {
                out.raw(",\"flow\":true");
            }
            // whole: the shapes a soft Field moves whole, each with its share of the
            // move (src/whole-fields.ts); left out where it moves none so.
            let whole = data.get("whole", doc);
            if !whole.nullish() {
                if soft.nullish() {
                    return fail("field shapes moved whole");
                }
                let members = self.list(whole, "field shapes moved whole", 100_000)?;
                out.raw(",\"whole\":[");
                for (index, member) in members.iter().enumerate() {
                    let member = self.record(Value::Json(member), "field shape moved whole")?;
                    let id = self.id(member.get("id", doc), "field shape moved whole")?;
                    let share = self.number(member.get("share", doc), "field share", 0., 1.)?;
                    if index > 0 {
                        out.raw(",");
                    }
                    let _ = write!(out.0, "{{\"id\":\"{id}\",\"share\":");
                    out.number(share);
                    // deep: chosen inside another group than the Field's.
                    let deep = member.get("deep", doc);
                    if !deep.nullish() && self.bool(deep, "field shape moved whole")? {
                        out.raw(",\"deep\":true");
                    }
                    out.raw("}");
                }
                out.raw("]");
            }
            out.raw("}");
        }

        // sdf
        let sdf = row.get("sdf", doc);
        let mut contour_points = None;
        out.key(&mut first, "sdf");
        if sdf.nullish() {
            out.raw("null");
        } else {
            let data = self.record(sdf, "SDF")?;
            let blend = self.number(data.get("blend", doc), "SDF blend", 0., 1000.)?;
            let operation = self.choice(
                data.get("operation", doc),
                &["union", "subtract", "intersect", "shell", "panel"],
                "SDF operation",
            )?;
            out.raw("{\"blend\":");
            out.number(blend);
            let _ = write!(out.0, ",\"operation\":\"{operation}\"");
            // A null set to Shell (src/sdf-scope.ts) keeps its wall.
            if operation == "shell" {
                if kind != "null" {
                    return fail("only a null can be a shell");
                }
                let wall = self.number(data.get("wall", doc), "shell wall", 0.00001, 1000.)?;
                out.raw(",\"wall\":");
                out.number(wall);
            }
            // An additive SDF hollowed by itself keeps its wall (src/sdf-scope.ts).
            if operation == "union" && kind != "null" {
                let own = data.get("wall", doc);
                if !own.nullish() {
                    let wall = self.number(own, "SDF wall", 0.00001, 1000.)?;
                    out.raw(",\"wall\":");
                    out.number(wall);
                }
            }
            // A null set to Panel (src/sdf-scope.ts) keeps its joint.
            if operation == "panel" {
                if kind != "null" {
                    return fail("only a null can be a Panel cut");
                }
                let joint =
                    self.choice(data.get("joint", doc), &["keys", "butt"], "panel joint")?;
                let _ = write!(out.0, ",\"joint\":\"{joint}\"");
                for (key, label, low) in [
                    ("key", "panel key size", 0.00001),
                    ("spacing", "panel key spacing", 0.00001),
                    ("clearance", "panel clearance", 0.),
                ] {
                    let value = self.number(data.get(key, doc), label, low, 1000.)?;
                    let _ = write!(out.0, ",\"{key}\":");
                    out.number(value);
                }
            }
            for key in [
                "radius",
                "width",
                "height",
                "depth",
                "bottomRadius",
                "topRadius",
                "majorRadius",
                "tubeRadius",
                "bevel",
                "sweep",
            ] {
                let v = data.get(key, doc);
                if !v.undefined() {
                    let min = if key == "sweep" {
                        1.
                    } else if matches!(key, "bottomRadius" | "topRadius" | "bevel") {
                        0.
                    } else {
                        0.001
                    };
                    let max = if key == "sweep" { 360. } else { 1000. };
                    let n = self.number(v, &format!("SDF {key}"), min, max)?;
                    let _ = write!(out.0, ",\"{key}\":");
                    out.number(n);
                }
            }
            let hard = data.get("hardCut", doc);
            if !hard.undefined() && self.bool(hard, "hard SDF cut")? {
                out.raw(",\"hardCut\":true");
            }
            // A cutter's Hard edge (src/sdf.ts), kept only while ticked.
            let edge = data.get("hardEdge", doc);
            if !edge.undefined() && self.bool(edge, "hard SDF edge")? {
                out.raw(",\"hardEdge\":true");
            }
            let contour = data.get("contour", doc);
            if !contour.undefined() {
                let points = self.contour_points(contour)?;
                if !valid_contour(&points) {
                    return fail("polygon contour must enclose a simple, nonzero area");
                }
                contour_points = Some(points.len());
                out.raw(",\"contour\":[");
                for (i, [position, handle_in, handle_out]) in points.iter().enumerate() {
                    if i > 0 {
                        out.raw(",");
                    }
                    out.raw("{\"position\":");
                    out.numbers(position);
                    out.raw(",\"in\":");
                    out.numbers(handle_in);
                    out.raw(",\"out\":");
                    out.numbers(handle_out);
                    out.raw("}");
                }
                out.raw("]");
            }
            if kind == "sdf-polygon" && contour_points.is_none() {
                return fail("polygon contour");
            }
            out.raw("}");
        }

        // volume
        let volume = row.get("volume", doc);
        let mut has_volume = false;
        out.key(&mut first, "volume");
        if volume.nullish() {
            out.raw("null");
        } else {
            let data = self.record(volume, "volume")?;
            let voxel = self.number(
                data.get("voxelSize", doc),
                "volume voxel size",
                0.00001,
                100_000.,
            )?;
            let band = self.integer(data.get("bandVoxels", doc), "volume band width", 2., 16.)?;
            let preview = self.number(
                data.get("previewVoxelSize", doc),
                "volume preview voxel size",
                0.00001,
                100_000.,
            )?;
            let export = self.number(
                data.get("exportVoxelSize", doc),
                "volume export voxel size",
                0.00001,
                100_000.,
            )?;
            let memory = self.number(
                data.get("memoryLimitMB", doc),
                "volume memory budget",
                32.,
                4096.,
            )?;
            if preview < voxel || export < voxel {
                return fail("volume output step below source voxel size");
            }
            // Shells one inside another (the Hollower's): none is buried in
            // another's solid, so nothing is left out of its distances.
            let nested = data.get("nested", doc);
            let nested = !nested.undefined() && self.bool(nested, "volume nested shells")?;
            // Its source is rounded before it is converted (smooth-source.ts).
            let smooth = data.get("smooth", doc);
            let smooth = !smooth.undefined() && self.bool(smooth, "volume smooth source")?;
            // Its display keeps its source's creases crisp (volume/crisp.rs).
            let crisp = data.get("crisp", doc);
            let crisp = !crisp.undefined() && self.bool(crisp, "volume crisp edges")?;
            // Its display shades it smooth (src/volume-shading.ts).
            let shading = data.get("smoothShading", doc);
            let shading = !shading.undefined() && self.bool(shading, "volume smooth shading")?;
            // Its exports are meshed finer where they stray (adaptive.rs).
            let finer = data.get("finer", doc);
            let finer = !finer.undefined() && self.bool(finer, "volume finer where detailed")?;
            has_volume = true;
            out.raw("{\"voxelSize\":");
            out.number(voxel);
            out.raw(",\"bandVoxels\":");
            out.number(band);
            out.raw(",\"previewVoxelSize\":");
            out.number(preview);
            out.raw(",\"exportVoxelSize\":");
            out.number(export);
            out.raw(",\"memoryLimitMB\":");
            out.number(memory);
            if nested {
                out.raw(",\"nested\":true");
            }
            if smooth {
                out.raw(",\"smooth\":true");
            }
            if crisp {
                out.raw(",\"crisp\":true");
            }
            if shading {
                out.raw(",\"smoothShading\":true");
            }
            if finer {
                out.raw(",\"finer\":true");
            }
            out.raw("}");
        }

        // cage: a Cage's model, the cage lab's (project/cage.rs), on a Cage
        // alone; any other object has none to keep. cageDetail: its Detail,
        // kept beside the model, not in it (src/volume-quality.ts
        // CAGE_DETAIL_LEVELS), one of three; none is Balanced, the Detail of
        // every Cage saved before Cages had one.
        let mut has_cage = false;
        if kind == "sdf-cage" {
            let model = row.get("cage", doc);
            if !model.nullish() {
                out.key(&mut first, "cage");
                cage::record(doc, model, out).or_else(|part| fail(&format!("cage {part}")))?;
                has_cage = true;
            }
            let detail = row.get("cageDetail", doc);
            if !detail.nullish() {
                let detail = self.choice(detail, &CAGE_DETAILS, "cage detail")?;
                out.key(&mut first, "cageDetail");
                let _ = write!(out.0, "\"{detail}\"");
            }
        }

        // repair
        let repair = row.get("repair", doc);
        if !repair.nullish() {
            let data = self.record(repair, "mesh repair")?;
            let original = self.integer(
                data.get("originalGeometry", doc),
                "repair original geometry",
                0.,
                geometries as f64 - 1.,
            )?;
            if original == geometry {
                return fail("repair original must be a separate source");
            }
            out.key(&mut first, "repair");
            out.raw("{\"originalGeometry\":");
            out.number(original);
            out.raw(",\"report\":");
            self.repair_report(data.get("report", doc), out)?;
            out.raw("}");
        }

        let missing = (kind == "cylinder" && cylinder.nullish())
            || (kind == "lattice" && lattice.nullish())
            || (kind == "field" && field.nullish())
            || ((kind == "curve" || kind == "circle") && curve.nullish())
            || (kind == "radial" && radial.nullish())
            || (kind == "scatter" && scatter.nullish())
            || (kind.starts_with("sdf-") && sdf.nullish())
            || (kind == "sdf-volume" && !has_volume)
            || (kind == "sdf-cage" && !has_cage);
        if missing {
            return fail(&format!("missing {kind} parameters"));
        }
        out.raw("}");
        Ok(Summary {
            id,
            parent,
            kind,
            curve_points,
            contour_points,
            lattice_points,
        })
    }

    /// A curve or polygon handle selection; `labels` name the key list, a
    /// key and the weights.
    fn handles(
        &self,
        value: Value<'j>,
        labels: [&str; 3],
        owner: &str,
        count: usize,
        out: &mut Out,
    ) -> Check<()> {
        let [label, key_label, weight_label] = labels;
        let mut keys = Vec::new();
        for key in self.list(value.get("keys", self.doc), label, count * 3)? {
            let units = self.text(Value::Json(key)).unwrap_or_default();
            let text: String = String::from_utf16_lossy(&units);
            let ok = matches!(key, Json::String(_)) && {
                let (digits, part) = text.split_once(':').unwrap_or(("", ""));
                !digits.is_empty()
                    && digits.bytes().all(|b| b.is_ascii_digit())
                    && matches!(part, "position" | "in" | "out")
                    && text.is_ascii()
                    && digits.parse::<f64>().is_ok_and(|n| n < count as f64)
            };
            if !ok {
                return fail(key_label);
            }
            keys.push(text);
        }
        let weights = self.vector(
            value.get("weights", self.doc),
            keys.len(),
            weight_label,
            0.,
            1.,
        )?;
        let _ = write!(out.0, "{{\"id\":\"{owner}\",\"keys\":[");
        for (i, k) in keys.iter().enumerate() {
            if i > 0 {
                out.raw(",");
            }
            let _ = write!(out.0, "\"{k}\"");
        }
        out.raw("],\"weights\":");
        out.numbers(&weights);
        out.raw("}");
        Ok(())
    }

    fn scene(&self, value: Value<'j>, geometries: usize, out: &mut Out) -> Check<()> {
        let doc = self.doc;
        let data = self.record(value, "scene")?;
        out.raw("{\"objects\":[");
        let mut objects = Vec::new();
        for (i, row) in self
            .list(data.get("objects", doc), "scene objects", OBJECT_LIMIT)?
            .iter()
            .enumerate()
        {
            if i > 0 {
                out.raw(",");
            }
            objects.push(self.object(Value::Json(row), geometries, out)?);
        }
        out.raw("]");
        let mut by_id: std::collections::HashMap<&str, &Summary> = std::collections::HashMap::new();
        for object in &objects {
            by_id.insert(&object.id, object);
        }
        if by_id.len() != objects.len() {
            return fail("duplicate object ids");
        }
        let mut complete: std::collections::HashSet<&str> = std::collections::HashSet::new();
        for object in &objects {
            let mut path: Vec<&str> = Vec::new();
            let mut row = Some(object);
            while let Some(r) = row {
                if complete.contains(r.id.as_str()) {
                    break;
                }
                if path.contains(&r.id.as_str()) {
                    return fail("cyclic hierarchy");
                }
                path.push(&r.id);
                if let Some(parent) = &r.parent {
                    if !by_id.contains_key(parent.as_str()) {
                        return fail("unknown parent");
                    }
                }
                row = r
                    .parent
                    .as_ref()
                    .and_then(|p| by_id.get(p.as_str()).copied());
            }
            complete.extend(path);
        }
        let selected = self.ids(data.get("selected", doc), "selection")?;
        let unique: std::collections::HashSet<&String> = selected.iter().collect();
        if unique.len() != selected.len()
            || selected.iter().any(|s| !by_id.contains_key(s.as_str()))
        {
            return fail("unknown selected object");
        }
        out.raw(",\"selected\":");
        write_ids(out, &selected);
        let defaults = self.record(data.get("defaults", doc), "defaults")?;
        let editing = data.get("editingPivot", doc);
        let editing = if editing.null() {
            None
        } else {
            Some(self.id(editing, "edited pivot")?)
        };
        let shading = self.choice(
            defaults.get("activeShading", doc),
            &SHADING,
            "default material",
        )?;
        // The ceramic new models take (absent in older files).
        let active_ceramic = self.ceramic(defaults.get("activeCeramic", doc), "default ceramic")?;
        let wireframe = self.bool(defaults.get("defaultWireframe", doc), "default wireframe")?;
        let wireframe_on = self
            .overlay(
                defaults.get("defaultWireframeOn", doc),
                "default wireframe display",
            )?
            .filter(|_| !wireframe);
        let spawn = self.number(
            defaults.get("spawnScale", doc),
            "creation scale",
            f64::from_bits(1),
            1e30,
        )?;
        if let Some(e) = &editing {
            if !by_id.contains_key(e.as_str()) {
                return fail("unknown edited pivot");
            }
        }
        out.raw(",\"points\":");
        let points = data.get("points", doc);
        if points.nullish() {
            out.raw("null");
        } else {
            let p = self.record(points, "point selection")?;
            let owner_id = self.id(p.get("id", doc), "point owner")?;
            let owner = by_id.get(owner_id.as_str()).filter(|o| o.kind == "lattice");
            let Some((owner, count)) = owner.and_then(|o| o.lattice_points.map(|n| (o, n))) else {
                return fail("point selection owner");
            };
            let mut indices = Vec::new();
            for v in self.list(p.get("indices", doc), "selected points", count)? {
                indices.push(self.integer(
                    Value::Json(v),
                    "point index",
                    0.,
                    (count - 1) as f64,
                )?);
            }
            let weights = self.vector(
                p.get("weights", doc),
                indices.len(),
                "point weights",
                0.,
                1.,
            )?;
            let _ = write!(out.0, "{{\"id\":\"{}\",\"indices\":", owner.id);
            out.numbers(&indices);
            out.raw(",\"weights\":");
            out.numbers(&weights);
            out.raw("}");
        }
        out.raw(",\"curvePoints\":");
        let curve = data.get("curvePoints", doc);
        if curve.nullish() {
            out.raw("null");
        } else {
            let p = self.record(curve, "curve selection")?;
            let owner_id = self.id(p.get("id", doc), "curve owner")?;
            let Some((owner, count)) = by_id
                .get(owner_id.as_str())
                .and_then(|o| o.curve_points.map(|n| (o, n)))
            else {
                return fail("curve selection owner");
            };
            self.handles(
                p,
                ["selected handles", "curve handle", "handle weights"],
                &owner.id,
                count,
                out,
            )?;
        }
        out.raw(",\"polygonPoints\":");
        let polygon = data.get("polygonPoints", doc);
        if polygon.nullish() {
            out.raw("null");
        } else {
            let p = self.record(polygon, "polygon selection")?;
            let owner_id = self.id(p.get("id", doc), "polygon owner")?;
            let Some((owner, count)) = by_id
                .get(owner_id.as_str())
                .filter(|o| o.kind == "sdf-polygon")
                .and_then(|o| o.contour_points.map(|n| (o, n)))
            else {
                return fail("polygon selection owner");
            };
            self.handles(
                p,
                [
                    "selected polygon handles",
                    "polygon handle",
                    "polygon handle weights",
                ],
                &owner.id,
                count,
                out,
            )?;
        }
        out.raw(",\"editingPivot\":");
        match &editing {
            Some(e) => {
                let _ = write!(out.0, "\"{e}\"");
            }
            None => out.raw("null"),
        }
        let _ = write!(out.0, ",\"defaults\":{{\"activeShading\":\"{shading}\"");
        if let Some(ceramic) = &active_ceramic {
            out.raw(",\"activeCeramic\":");
            out.ceramic(ceramic);
        }
        out.raw(",\"defaultWireframe\":");
        out.bool(wireframe);
        if let Some(on) = &wireframe_on {
            let _ = write!(out.0, ",\"defaultWireframeOn\":\"{on}\"");
        }
        out.raw(",\"spawnScale\":");
        out.number(spawn);
        out.raw("}}");
        Ok(())
    }

    fn extras(&self, value: Value<'j>, out: &mut Out) -> Check<()> {
        let doc = self.doc;
        // `value ?? {}`
        let value = if value.nullish() {
            Value::Json(&EMPTY_OBJECT)
        } else {
            value
        };
        let data = match value {
            Value::Json(Json::Object(_)) => value,
            _ => return fail("project settings"),
        };
        out.raw("{");
        let mut first = true;
        let workplane = data.get("workplane", doc);
        if !workplane.undefined() {
            let p = self.record(workplane, "workplane")?;
            let position = self.vector_default(p.get("position", doc), 3, "workplane position")?;
            let orientation =
                self.quaternion(p.get("orientation", doc), "workplane orientation")?;
            out.key(&mut first, "workplane");
            out.raw("{\"position\":");
            out.numbers(&position);
            out.raw(",\"orientation\":");
            out.numbers(&orientation);
            out.raw("}");
        }
        let meshing = data.get("meshing", doc);
        if !meshing.undefined() {
            let p = self.record(meshing, "meshing")?;
            let resolution = self.integer(p.get("resolution", doc), "resolution", 1., 4.)?;
            let decimation = self.number(p.get("decimation", doc), "decimation", 0., 0.9)?;
            out.key(&mut first, "meshing");
            out.raw("{\"resolution\":");
            out.number(resolution);
            out.raw(",\"decimation\":");
            out.number(decimation);
            out.raw("}");
        }
        // (Esper is millimetres: a project keeps no unit. One written before is left out.)
        let images = data.get("images", doc);
        if !images.undefined() && !images.nullish() {
            out.key(&mut first, "images");
            self.images(images, out)?;
        }
        // 1: hidden cutters take no part (src/project.ts decodeProject).
        let rule = data.get("hiddenRule", doc);
        if !rule.undefined() {
            let rule = self.integer(rule, "hidden rule", 1., 1.)?;
            out.key(&mut first, "hiddenRule");
            out.number(rule);
        }
        // Matrix's turned pulls (src/matrix-pins.ts): the two blocks'
        // parting direction, and pulls set for further pieces, each with the
        // place its arrow stands. Directions are unit.
        let matrix = data.get("matrix", doc);
        if !matrix.undefined() && !matrix.nullish() {
            let p = self.record(matrix, "matrix pulls")?;
            out.key(&mut first, "matrix");
            out.raw("{");
            let parting = p.get("parting", doc);
            if !parting.undefined() && !parting.nullish() {
                let direction = self.direction(parting, "matrix parting direction")?;
                out.raw("\"parting\":");
                out.numbers(&direction);
                out.raw(",");
            }
            out.raw("\"pieces\":[");
            let pieces = p.get("pieces", doc);
            if !pieces.undefined() && !pieces.nullish() {
                let list = self.list(pieces, "matrix piece pulls", MATRIX_PINS_LIMIT)?;
                for (i, piece) in list.iter().enumerate() {
                    let piece = self.record(Value::Json(piece), "matrix piece pull")?;
                    let direction =
                        self.direction(piece.get("direction", doc), "matrix piece pull direction")?;
                    let anchor = self.vector_default(
                        piece.get("anchor", doc),
                        3,
                        "matrix piece pull anchor",
                    )?;
                    if i > 0 {
                        out.raw(",");
                    }
                    out.raw("{\"direction\":");
                    out.numbers(&direction);
                    out.raw(",\"anchor\":");
                    out.numbers(&anchor);
                    // (A pull taken up by painting follows its paint: the
                    // worker chooses it again at each check.)
                    let follows = piece.get("follows", doc);
                    if !follows.undefined()
                        && !follows.nullish()
                        && self.bool(follows, "matrix piece pull follows")?
                    {
                        out.raw(",\"follows\":true");
                    }
                    // (A pull begun by a stroke of the brush has its piece
                    // on its paint alone.)
                    let begun = piece.get("begun", doc);
                    if !begun.undefined()
                        && !begun.nullish()
                        && self.bool(begun, "matrix piece pull begun")?
                    {
                        out.raw(",\"begun\":true");
                    }
                    self.matrix_hold(piece.get("hold", doc), out)?;
                    out.raw("}");
                }
            }
            out.raw("]");
            // Painted surface (src/matrix-pins.ts): strokes of the brush in
            // order, each giving the surface under it to a piece (0 and 1
            // the two blocks, 2 and up the user's pulls) or, with -1, back
            // to Matrix. Points are xyz triples in the room.
            let paint = p.get("paint", doc);
            if !paint.undefined() && !paint.nullish() {
                let strokes = self.list(paint, "matrix paint", MATRIX_STROKES_LIMIT)?;
                out.raw(",\"paint\":[");
                for (i, stroke) in strokes.iter().enumerate() {
                    let stroke = self.record(Value::Json(stroke), "matrix paint stroke")?;
                    let role = self.integer(
                        stroke.get("role", doc),
                        "matrix paint role",
                        -1.,
                        (MATRIX_PINS_LIMIT + 1) as f64,
                    )?;
                    let radius =
                        self.number(stroke.get("radius", doc), "matrix paint radius", 1e-9, 1e9)?;
                    let points = self.list(
                        stroke.get("points", doc),
                        "matrix paint points",
                        MATRIX_STROKE_NUMBERS,
                    )?;
                    if points.is_empty() || !points.len().is_multiple_of(3) {
                        return fail("matrix paint points must be xyz triples");
                    }
                    let mut values = Vec::with_capacity(points.len());
                    for value in points {
                        values.push(self.number(
                            Value::Json(value),
                            "matrix paint point",
                            -1e30,
                            1e30,
                        )?);
                    }
                    if i > 0 {
                        out.raw(",");
                    }
                    out.raw("{\"role\":");
                    out.number(role);
                    out.raw(",\"radius\":");
                    out.number(radius);
                    out.raw(",\"points\":");
                    out.numbers(&values);
                    self.matrix_hold(stroke.get("hold", doc), out)?;
                    out.raw("}");
                }
                out.raw("]");
            }
            // Seams drawn on the surface (src/matrix-pins.ts): lines of xyz
            // triples in the room, two points or more each.
            let seams = p.get("seams", doc);
            if !seams.undefined() && !seams.nullish() {
                let lines = self.list(seams, "matrix seams", MATRIX_SEAMS_LIMIT)?;
                out.raw(",\"seams\":[");
                for (i, seam) in lines.iter().enumerate() {
                    let seam = self.record(Value::Json(seam), "matrix seam")?;
                    let points = self.list(
                        seam.get("points", doc),
                        "matrix seam points",
                        MATRIX_STROKE_NUMBERS,
                    )?;
                    if points.len() < 6 || !points.len().is_multiple_of(3) {
                        return fail("matrix seam points must be two xyz triples or more");
                    }
                    let mut values = Vec::with_capacity(points.len());
                    for value in points {
                        values.push(self.number(
                            Value::Json(value),
                            "matrix seam point",
                            -1e30,
                            1e30,
                        )?);
                    }
                    if i > 0 {
                        out.raw(",");
                    }
                    out.raw("{\"points\":");
                    out.numbers(&values);
                    self.matrix_hold(seam.get("hold", doc), out)?;
                    out.raw("}");
                }
                out.raw("]");
            }
            // Locked pieces (src/matrix-pins.ts): the parts whose pull and
            // paint "Propose again" keeps (0 and 1 the two blocks, 2 and up
            // the user's pulls).
            let locked = p.get("locked", doc);
            if !locked.undefined() && !locked.nullish() {
                let roles = self.list(locked, "matrix locked pieces", MATRIX_PINS_LIMIT + 2)?;
                out.raw(",\"locked\":[");
                for (i, role) in roles.iter().enumerate() {
                    let role = self.integer(
                        Value::Json(role),
                        "matrix locked piece",
                        0.,
                        (MATRIX_PINS_LIMIT + 1) as f64,
                    )?;
                    if i > 0 {
                        out.raw(",");
                    }
                    out.number(role);
                }
                out.raw("]");
            }
            out.raw("}");
        }
        out.raw("}");
        Ok(())
    }

    /// A unit direction, xyz.
    fn direction(&self, value: Value<'j>, label: &str) -> Check<Vec<f64>> {
        let values = self.vector(value, 3, label, -1., 1.)?;
        let sum = values.iter().fold(0., |sum, v| sum + v * v);
        if (sum - 1.).abs() > 0.001 {
            return fail(&format!("{label} must be a unit direction"));
        }
        Ok(values)
    }

    /// Images a project keeps (image-boards.ts): the mood board's (its
    /// null's id and its pictures, in order) and the reference images of the
    /// six orthographic views (each with its size in scene units, offset and
    /// opacity).
    fn images(&self, value: Value<'j>, out: &mut Out) -> Check<()> {
        let doc = self.doc;
        let p = self.record(value, "images")?;
        out.raw("{");
        let mut first = true;
        let board = p.get("board", doc);
        if !board.undefined() && !board.nullish() {
            let b = self.record(board, "mood board")?;
            let id = self.id(b.get("id", doc), "mood board id")?;
            let list = self.list(b.get("images", doc), "mood board images", BOARD_IMAGE_LIMIT)?;
            out.key(&mut first, "board");
            let _ = write!(out.0, "{{\"id\":\"{id}\",\"images\":[");
            for (i, image) in list.iter().enumerate() {
                if i > 0 {
                    out.raw(",");
                }
                out.raw("{");
                self.picture(Value::Json(image), "mood board image", out)?;
                out.raw("}");
            }
            out.raw("]}");
        }
        let references = p.get("references", doc);
        if !references.undefined() && !references.nullish() {
            let r = self.record(references, "reference images")?;
            out.key(&mut first, "references");
            out.raw("{");
            let mut views = true;
            for view in ["front", "back", "left", "right", "top", "bottom"] {
                let reference = r.get(view, doc);
                if reference.undefined() || reference.nullish() {
                    continue;
                }
                let v = self.record(reference, "reference image")?;
                out.key(&mut views, view);
                out.raw("{");
                self.picture(v, "reference image", out)?;
                let size = self.number(v.get("size", doc), "reference image size", 1e-6, 1e9)?;
                let offset =
                    self.vector_default(v.get("offset", doc), 2, "reference image offset")?;
                let opacity =
                    self.number(v.get("opacity", doc), "reference image opacity", 0., 1.)?;
                out.raw(",\"size\":");
                out.number(size);
                out.raw(",\"offset\":");
                out.numbers(&offset);
                out.raw(",\"opacity\":");
                out.number(opacity);
                out.raw("}");
            }
            out.raw("}");
        }
        out.raw("}");
        Ok(())
    }

    /// A picture's fields: a PNG, JPEG or WebP data URL (base64) and its size in pixels.
    fn picture(&self, value: Value<'j>, label: &str, out: &mut Out) -> Check<()> {
        let doc = self.doc;
        let p = self.record(value, label)?;
        let Some(src) = self.text(p.get("src", doc)) else {
            return fail(label);
        };
        let header = [
            "data:image/png;base64,",
            "data:image/jpeg;base64,",
            "data:image/webp;base64,",
        ]
        .iter()
        .find(|prefix| {
            src.len() > prefix.len() && src.iter().zip(prefix.bytes()).all(|(&u, b)| u == b as u16)
        });
        let Some(header) = header else {
            return fail(&format!("{label} must be a PNG, JPEG or WebP picture"));
        };
        let body_ok = src.len() <= IMAGE_SOURCE_LIMIT
            && src[header.len()..].iter().all(|&u| {
                u < 128
                    && ((u as u8).is_ascii_alphanumeric()
                        || u == b'+' as u16
                        || u == b'/' as u16
                        || u == b'=' as u16)
            });
        if !body_ok {
            return fail(label);
        }
        let width = self.integer(p.get("width", doc), label, 1., IMAGE_SIDE_LIMIT)?;
        let height = self.integer(p.get("height", doc), label, 1., IMAGE_SIDE_LIMIT)?;
        out.raw("\"src\":");
        out.string(&src);
        out.raw(",\"width\":");
        out.number(width);
        out.raw(",\"height\":");
        out.number(height);
        Ok(())
    }
}

/// The most piece pulls a project keeps (src/matrix-pins.ts MOST_PINS).
const MATRIX_PINS_LIMIT: usize = 10;
/// The most strokes of Matrix's brush a project keeps, and the most numbers
/// (three a point) in one stroke (src/matrix-pins.ts MOST_STROKES and
/// MOST_STROKE_POINTS).
const MATRIX_STROKES_LIMIT: usize = 400;
const MATRIX_SEAMS_LIMIT: usize = 60;
const MATRIX_STROKE_NUMBERS: usize = 1500;
/// A mood board's pictures at most, each picture's data URL's length and side.
const BOARD_IMAGE_LIMIT: usize = 500;
const IMAGE_SOURCE_LIMIT: usize = 48 * 1024 * 1024;
const IMAGE_SIDE_LIMIT: f64 = 16384.;

/// The `{}` read for missing project settings.
static EMPTY_OBJECT: Json = Json::Object(Vec::new());

// --------------------------------------------------------------------------
// Geometry

/// Each byte's value as a base64 digit; 0xff for a byte that is none.
const BASE64_DIGITS: [u8; 256] = {
    let mut table = [0xffu8; 256];
    let alphabet = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut i = 0;
    while i < 64 {
        table[alphabet[i] as usize] = i as u8;
        i += 1;
    }
    table
};

/// `atob`: the forgiving base64 decode of the HTML standard. None where atob throws.
///
/// A geometry's text is all digits up to its padding, tens of megabytes of
/// them: whole groups of four digits are decoded straight from the text,
/// by table, for as long as they come; what follows the first byte that is
/// no digit (white space, padding, or what atob refuses) is decoded by the
/// standard's own steps. The groups before it are whole, so those steps
/// find the rest as they would have found it in the whole text.
fn atob(text: &Text, doc: &Document) -> Option<Vec<u8>> {
    let owned;
    let bytes: &[u8] = match text {
        Text::Raw(start, end) => &doc.input[*start..*end],
        Text::Owned(units) => {
            owned = units
                .iter()
                .map(|&u| u8::try_from(u).ok())
                .collect::<Option<Vec<u8>>>()?;
            &owned
        }
    };
    let mut output = vec![0u8; bytes.len() / 4 * 3];
    let mut groups = 0;
    for (digits, out) in bytes
        .as_chunks::<4>()
        .0
        .iter()
        .zip(output.as_chunks_mut::<3>().0.iter_mut())
    {
        let (a, b, c, d) = (
            BASE64_DIGITS[digits[0] as usize],
            BASE64_DIGITS[digits[1] as usize],
            BASE64_DIGITS[digits[2] as usize],
            BASE64_DIGITS[digits[3] as usize],
        );
        if (a | b | c | d) & 0x80 != 0 {
            break;
        }
        let value = (a as u32) << 18 | (b as u32) << 12 | (c as u32) << 6 | d as u32;
        out[0] = (value >> 16) as u8;
        out[1] = (value >> 8) as u8;
        out[2] = value as u8;
        groups += 1;
    }
    output.truncate(groups * 3);
    let rest = &bytes[groups * 4..];
    if rest.is_empty() {
        return Some(output);
    }
    let mut data: Vec<u8> = rest
        .iter()
        .copied()
        .filter(|b| !matches!(b, b'\t' | b'\n' | 0x0c | b'\r' | b' '))
        .collect();
    if data.len().is_multiple_of(4) {
        if data.ends_with(b"==") {
            data.truncate(data.len() - 2);
        } else if data.ends_with(b"=") {
            data.truncate(data.len() - 1);
        }
    }
    if data.len() % 4 == 1 {
        return None;
    }
    output.reserve(data.len() / 4 * 3 + 2);
    let (mut buffer, mut bits) = (0u32, 0);
    for &b in &data {
        let digit = BASE64_DIGITS[b as usize];
        if digit == 0xff {
            return None;
        }
        buffer = buffer << 6 | digit as u32;
        bits += 6;
        if bits == 24 {
            output.extend_from_slice(&buffer.to_be_bytes()[1..]);
            buffer = 0;
            bits = 0;
        }
    }
    match bits {
        12 => output.push((buffer >> 4) as u8),
        18 => {
            output.push((buffer >> 10) as u8);
            output.push((buffer >> 2) as u8);
        }
        _ => {}
    }
    Some(output)
}

struct Geometry {
    positions: Vec<f32>,
    normals: Vec<f32>,
    index: Option<Vec<u32>>,
    groups: Vec<[f64; 3]>,
}

impl<'j> Reader<'_, 'j> {
    fn base64(&self, value: Value, label: &str) -> Check<Vec<u8>> {
        let Value::Json(Json::String(text)) = value else {
            return fail(label);
        };
        if let Text::Owned(units) = text {
            if units.len() > PROJECT_FILE_LIMIT {
                return fail(label);
            }
        }
        let Some(bytes) = atob(text, self.doc) else {
            return fail(label);
        };
        if bytes.len() % 4 != 0 || bytes.len() as f64 / 4. > FLOAT_LIMIT {
            return fail(label);
        }
        Ok(bytes)
    }
    fn groups(&self, value: Value<'j>, count: usize) -> Check<Vec<[f64; 3]>> {
        self.list(value, "material groups", 1024)?
            .iter()
            .map(|group| {
                let row = self.record(Value::Json(group), "material group")?;
                let start =
                    self.integer(row.get("start", self.doc), "group start", 0., count as f64)?;
                let n = self.integer(
                    row.get("count", self.doc),
                    "group count",
                    0.,
                    count as f64 - start,
                )?;
                let material = self.integer(
                    row.get("materialIndex", self.doc),
                    "group material",
                    0.,
                    1023.,
                )?;
                Ok([start, n, material])
            })
            .collect()
    }
    fn geometry(&self, value: Value<'j>) -> Check<Geometry> {
        let data = self.record(value, "geometry")?;
        let floats = |bytes: Vec<u8>| -> Vec<f32> {
            bytes
                .as_chunks::<4>()
                .0
                .iter()
                .map(|b| f32::from_le_bytes(*b))
                .collect()
        };
        let positions = floats(self.base64(data.get("positions", self.doc), "positions")?);
        let normals = floats(self.base64(data.get("normals", self.doc), "normals")?);
        if positions.len() % 3 != 0
            || positions.len() != normals.len()
            || !positions.iter().all(|v| v.is_finite())
            || !normals.iter().all(|v| v.is_finite())
        {
            return fail("geometry values");
        }
        let index_value = data.get("index", self.doc);
        let index = if index_value.null() {
            None
        } else {
            let bytes = self.base64(index_value, "indices")?;
            Some(
                bytes
                    .as_chunks::<4>()
                    .0
                    .iter()
                    .map(|b| u32::from_le_bytes(*b))
                    .collect::<Vec<u32>>(),
            )
        };
        let vertices = positions.len() / 3;
        let count = index.as_ref().map_or(vertices, |i| i.len());
        if count % 3 != 0
            || index
                .as_ref()
                .is_some_and(|i| i.iter().any(|&v| v as usize >= vertices))
        {
            return fail("triangle indices");
        }
        let groups = self.groups(data.get("groups", self.doc), count)?;
        Ok(Geometry {
            positions,
            normals,
            index,
            groups,
        })
    }
}

// --------------------------------------------------------------------------
// Entry points

struct Decoded {
    meta: String,
    geometries: Vec<Geometry>,
}

/// The words for a file `parse` or `outline` could not read.
fn unread<T>(why: Unread) -> Check<T> {
    match why {
        Unread::Invalid => fail("file is not valid JSON"),
        Unread::Unheld => Err(UNHELD.into()),
    }
}

/// What a file says it is: an Esper project, or a cage the cage lab saved
/// (cage/project-file.js). Both end in .esper.
#[derive(Clone, Copy, PartialEq)]
enum Format {
    Project,
    Cage,
}

/// decode's first checks: the document, if it says it is a version 1
/// Esper project or a version 1 cage file of the lab's (no larger than the
/// lab writes), and which.
fn first_checks<'j>(doc: &'j Document<'j>) -> Check<(Value<'j>, Format)> {
    let reader = Reader { doc };
    let data = reader.record(Value::Json(&doc.root), "document")?;
    let format = match data.get("format", doc) {
        Value::Json(Json::String(t)) if doc.is(t, "esper-project") => Format::Project,
        Value::Json(Json::String(t)) if doc.is(t, "esper.cage") => Format::Cage,
        _ => return fail("file format"),
    };
    if !matches!(data.get("version", doc), Value::Json(Json::Number(n)) if *n == 1.) {
        return Err(match format {
            Format::Project => "This Esper project version is not supported.",
            Format::Cage => "This cage file version is not supported.",
        }
        .into());
    }
    if format == Format::Cage && doc.input.len() > cage::CAGE_FILE_LIMIT {
        return Err("This cage file exceeds the cage lab's 24 MB limit.".into());
    }
    Ok((data, format))
}

/// The first checks, made on the outline of `input`: what a file that is
/// not a version 1 project (or cage file) is refused with, whatever its size.
fn first_problem(input: &[u8]) -> Check<()> {
    let root = outline(input, ["format", "version"]).or_else(unread)?;
    first_checks(&Document { input, root }).map(|_| ())
}

fn decode(input: &[u8]) -> Check<Decoded> {
    decode_within(input, HOLD_LIMIT)
}

/// `decode`, the reader taking `limit` bytes at most before it asks whether
/// the file is a version 1 project at all, from its outline. One that is is
/// read on, all of it kept as before; any other file is refused there with
/// its first problem, the one it would have if it were small.
fn decode_within(input: &[u8], limit: usize) -> Check<Decoded> {
    // The outline's answer, once asked for.
    let mut asked: Option<Check<()>> = None;
    let parsed = {
        let mut ask = || {
            let problem = first_problem(input);
            let project = problem.is_ok();
            asked = Some(problem);
            project
        };
        parse(input, &mut Room::within(limit, &mut ask))
    };
    let root = match parsed {
        Ok(root) => root,
        Err(Unread::Unheld) => {
            // Stopped at the limit, or memory ran out: a file that is not a
            // project says so, as a small one would, and one that is
            // cannot be read.
            asked.unwrap_or_else(|| first_problem(input))?;
            return Err(UNHELD.into());
        }
        Err(why) => return unread(why),
    };
    let doc = Document { input, root };
    let reader = Reader { doc: &doc };
    let (data, format) = first_checks(&doc)?;
    if format == Format::Cage {
        // A cage file: its Cage, for Open or Import to place (src/project.ts).
        let meta = cage::cage_file(&doc, data)?;
        return Ok(Decoded {
            meta,
            geometries: Vec::new(),
        });
    }
    let mut extras = Out(String::new());
    reader.extras(data.get("extras", &doc), &mut extras)?;
    let mut geometries = Vec::new();
    for row in reader.list(
        data.get("geometries", &doc),
        "geometry table",
        OBJECT_LIMIT * 2,
    )? {
        geometries.push(reader.geometry(Value::Json(row))?);
    }
    let mut scene = Out(String::new());
    reader.scene(data.get("scene", &doc), geometries.len(), &mut scene)?;
    let mut meta = String::with_capacity(scene.0.len() + extras.0.len() + 64);
    meta.push_str("{\"scene\":");
    meta.push_str(&scene.0);
    meta.push_str(",\"extras\":");
    meta.push_str(&extras.0);
    meta.push_str(",\"groups\":[");
    for (i, g) in geometries.iter().enumerate() {
        if i > 0 {
            meta.push(',');
        }
        meta.push('[');
        for (j, [start, count, material]) in g.groups.iter().enumerate() {
            if j > 0 {
                meta.push(',');
            }
            let _ = write!(meta, "[{start:?},{count:?},{material:?}]");
        }
        meta.push(']');
    }
    meta.push_str("]}");
    Ok(Decoded { meta, geometries })
}

/// encodeProject's checks: `{ scene, extras, geometries: count }` with
/// geometry referenced by index. Returns the normalized extras.
fn validate(input: &[u8]) -> Check<String> {
    // (The page's own scene: all its values kept, memory allowing.)
    let root = match parse(input, &mut Room::unlimited()) {
        Ok(root) => root,
        Err(why) => return unread(why),
    };
    let doc = Document { input, root };
    let reader = Reader { doc: &doc };
    let data = Value::Json(&doc.root);
    let count = match data.get("geometries", &doc) {
        Value::Json(Json::Number(n)) => *n as usize,
        _ => 0,
    };
    let mut scene = Out(String::new());
    reader.scene(data.get("scene", &doc), count, &mut scene)?;
    let mut extras = Out(String::new());
    reader.extras(data.get("extras", &doc), &mut extras)?;
    Ok(extras.0)
}

thread_local! {
    static RESULT: RefCell<Option<Decoded>> = const { RefCell::new(None) };
    static MESSAGE: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
}

fn finish(result: Check<Option<Decoded>>, text: Option<String>) -> i32 {
    match result {
        Ok(decoded) => {
            let message = decoded
                .as_ref()
                .map_or_else(|| text.unwrap_or_default(), |d| d.meta.clone());
            MESSAGE.with(|m| *m.borrow_mut() = message.into_bytes());
            RESULT.with(|r| *r.borrow_mut() = decoded);
            0
        }
        Err(message) => {
            MESSAGE.with(|m| *m.borrow_mut() = message.into_bytes());
            RESULT.with(|r| *r.borrow_mut() = None);
            1
        }
    }
}

/// Decode a project file's UTF-8 text. 0 on success: the message is the
/// normalized document and the geometry can be taken; 1 on failure, with the
/// error as the message.
///
/// # Safety
/// `text` must hold `length` bytes.
#[no_mangle]
pub unsafe extern "C" fn nv_project_decode(text: *const u8, length: usize) -> i32 {
    let input = if length == 0 {
        &[][..]
    } else {
        std::slice::from_raw_parts(text, length)
    };
    finish(decode(input).map(Some), None)
}

/// Validate a scene before encoding (see `validate`). 0 on success, with
/// the normalized extras as the message; 1 with the error.
///
/// # Safety
/// `text` must hold `length` bytes.
#[no_mangle]
pub unsafe extern "C" fn nv_project_validate(text: *const u8, length: usize) -> i32 {
    let input = if length == 0 {
        &[][..]
    } else {
        std::slice::from_raw_parts(text, length)
    };
    match validate(input) {
        Ok(extras) => finish(Ok(None), Some(extras)),
        Err(message) => finish(Err(message), None),
    }
}

#[no_mangle]
pub extern "C" fn nv_project_message_size() -> usize {
    MESSAGE.with(|m| m.borrow().len())
}

/// # Safety
/// `output` must have room for `nv_project_message_size()` bytes, or be null
/// (nothing written).
#[no_mangle]
pub unsafe extern "C" fn nv_project_message(output: *mut u8) {
    if output.is_null() {
        return;
    }
    MESSAGE.with(|m| {
        let m = m.borrow();
        std::ptr::copy_nonoverlapping(m.as_ptr(), output, m.len());
    });
}

/// Writes positions, normals and index counts (index -1 when absent); 1,
/// nothing written, for a geometry it does not have or a null `sizes`.
///
/// # Safety
/// `sizes` must have room for three doubles, or be null.
#[no_mangle]
pub unsafe extern "C" fn nv_project_geometry_size(i: usize, sizes: *mut f64) -> i32 {
    if sizes.is_null() {
        return 1;
    }
    RESULT.with(|r| {
        let r = r.borrow();
        let Some(g) = r.as_ref().and_then(|d| d.geometries.get(i)) else {
            return 1;
        };
        let values = [
            g.positions.len() as f64,
            g.normals.len() as f64,
            g.index.as_ref().map_or(-1., |x| x.len() as f64),
        ];
        std::ptr::copy_nonoverlapping(values.as_ptr(), sizes, 3);
        0
    })
}

/// Copies geometry `i` out; 1, nothing written, for a geometry it does not
/// have or a null output it needs.
///
/// # Safety
/// The outputs must have room for the sizes `nv_project_geometry_size` gave.
#[no_mangle]
pub unsafe extern "C" fn nv_project_geometry(
    i: usize,
    positions: *mut f32,
    normals: *mut f32,
    index: *mut u32,
) -> i32 {
    RESULT.with(|r| {
        let r = r.borrow();
        let Some(g) = r.as_ref().and_then(|d| d.geometries.get(i)) else {
            return 1;
        };
        if positions.is_null() || normals.is_null() || g.index.is_some() && index.is_null() {
            return 1;
        }
        std::ptr::copy_nonoverlapping(g.positions.as_ptr(), positions, g.positions.len());
        std::ptr::copy_nonoverlapping(g.normals.as_ptr(), normals, g.normals.len());
        if let Some(x) = &g.index {
            std::ptr::copy_nonoverlapping(x.as_ptr(), index, x.len());
        }
        0
    })
}

/// The most floats a geometry holds and the most characters a project's
/// text has, for src/project.ts to be checked against.
///
/// # Safety
/// `output` must have room for two doubles.
#[no_mangle]
pub unsafe extern "C" fn nv_project_limits(output: *mut f64) {
    if !output.is_null() {
        output.write(FLOAT_LIMIT);
        output.add(1).write(PROJECT_FILE_LIMIT as f64);
    }
}

#[no_mangle]
pub extern "C" fn nv_project_release() {
    RESULT.with(|r| *r.borrow_mut() = None);
    MESSAGE.with(|m| *m.borrow_mut() = Vec::new());
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The whole of `input`, read with no limit.
    fn whole(input: &[u8]) -> Result<Json, Unread> {
        parse(input, &mut Room::unlimited())
    }

    #[test]
    fn json_matches_json_parse() {
        for bad in [
            "",
            "{",
            "[1,]",
            "{\"a\":1,}",
            "01",
            "1.",
            ".5",
            "+1",
            "\"\t\"",
            "\"\\x\"",
            "nul",
            "[1] 2",
            "\"\\u12\"",
        ] {
            assert_eq!(whole(bad.as_bytes()).err(), Some(Unread::Invalid), "{bad}");
        }
        for good in [
            "0",
            "-0",
            "1e400",
            " [ ] ",
            "{\"a\":[{}]}",
            "\"\\ud800\"",
            "-1.5E+3",
        ] {
            assert!(whole(good.as_bytes()).is_ok(), "{good}");
        }
        // Deep nesting, which V8 also accepts.
        let deep = "[".repeat(100_000) + &"]".repeat(100_000);
        assert!(whole(deep.as_bytes()).is_ok());
    }

    /// What `parse` reserves for all of `input`, in bytes.
    fn reserved(input: &[u8]) -> usize {
        let mut never = || -> bool { unreachable!("no limit is reached") };
        let mut room = Room::within(usize::MAX, &mut never);
        let _ = parse(input, &mut room);
        match room {
            Room(Some((left, _))) => usize::MAX - left,
            Room(None) => unreachable!(),
        }
    }

    /// The bytes `json`'s lists, objects and strings hold.
    fn held(json: &Json) -> usize {
        let text = |text: &Text| match text {
            Text::Raw(..) => 0,
            Text::Owned(units) => units.capacity() * std::mem::size_of::<u16>(),
        };
        match json {
            Json::Array(items) => {
                items.capacity() * std::mem::size_of::<Json>()
                    + items.iter().map(held).sum::<usize>()
            }
            Json::Object(entries) => {
                entries.capacity() * std::mem::size_of::<(Text, Json)>()
                    + entries
                        .iter()
                        .map(|(key, value)| text(key) + held(value))
                        .sum::<usize>()
            }
            Json::String(t) => text(t),
            _ => 0,
        }
    }

    #[test]
    fn a_file_past_the_limit_is_answered_as_a_small_one_is() {
        // Five million numbers (10 MB) take more than HOLD_LIMIT as they
        // are kept, in the page's module and here. A file that says it is
        // a project is read on, and refused, as before, for what it lacks;
        // one that does not is refused at the limit, as a small one is.
        let many = "0,".repeat(5_000_000);
        let points = |head: &str| format!("{{{head}\"points\":[{many}0]}}");
        assert!(reserved(points("").as_bytes()) > HOLD_LIMIT);
        for (head, answer) in [
            (
                "\"format\":\"esper-project\",\"version\":1,",
                "Invalid Esper project: geometry table.",
            ),
            ("", "Invalid Esper project: file format."),
            (
                "\"format\":\"esper-project\",\"version\":2,",
                "This Esper project version is not supported.",
            ),
        ] {
            let text = points(head);
            assert_eq!(decode(text.as_bytes()).err().as_deref(), Some(answer));
            let mut cut = text.into_bytes();
            cut.pop();
            assert_eq!(
                decode(&cut).err().as_deref(),
                Some("Invalid Esper project: file is not valid JSON.")
            );
        }
    }

    #[test]
    fn parse_counts_what_it_reserves_and_asks_before_it_takes_more() {
        // Texts, and the most containers open in each at once.
        for (text, depth) in [
            ("0", 0),
            ("[]", 0),
            ("\"\\u0061bc\"", 0),
            ("[1,[2,3]]", 2),
            ("{\"a\":{},\"b\":[\"\\n\",null]}", 2),
            ("{\"a\":1,\"b\":2,\"c\":3,\"d\":4,\"e\":5}", 1),
            ("[[[[[[[[[0]]]]]]]]]", 9),
            ("{\"\\n\":\"\\t1234567890\\\\\"}", 1),
        ] {
            let input = text.as_bytes();
            let all = reserved(input);
            // What the lists hold, and the open containers' own list,
            // grown as Vec grows.
            let frames = match depth {
                0 => 0,
                d => usize::max(4, usize::next_power_of_two(d)),
            };
            let tree = whole(input).unwrap();
            assert_eq!(
                all,
                held(&tree) + frames * std::mem::size_of::<Frame>(),
                "{text}"
            );
            // Within the limit: read without asking.
            let mut never = || -> bool { panic!("asked within the limit: {text}") };
            assert!(parse(input, &mut Room::within(all, &mut never)).is_ok());
            // A byte short: asked once, before taking more; then read on,
            // to the same tree, or stopped there.
            for go_on in [true, false].into_iter().filter(|_| all > 0) {
                let mut asked = 0;
                let mut ask = || {
                    asked += 1;
                    go_on
                };
                let read = parse(input, &mut Room::within(all - 1, &mut ask));
                assert_eq!(asked, 1, "{text}");
                match read {
                    Ok(json) => assert!(go_on && count(&json) == count(&tree), "{text}"),
                    Err(why) => assert!(!go_on && why == Unread::Unheld, "{text}"),
                }
            }
        }
        // A file cut short or broken before the limit is still not JSON,
        // and the limit is not asked about.
        let mut never = || -> bool { panic!("asked") };
        assert_eq!(
            parse(b"[1,2", &mut Room::within(1000, &mut never)).err(),
            Some(Unread::Invalid)
        );
    }

    #[test]
    fn what_parse_keeps_before_it_stops_is_within_its_limit() {
        // Lists of small records, objects of many entries, many escaped
        // strings and long ones, deep nesting: whatever the shape, the
        // reader asks once, before it would take more than its limit (Room
        // checks what it was granted against what was left), and stops
        // there when told to.
        let shapes = [
            format!("[{}]", vec!["{\"a\":{\"a\":{\"a\":0}}}"; 3000].join(",")),
            format!("{{{}}}", vec!["\"a\":0"; 3000].join(",")),
            format!("[{}]", vec!["\"\\n\""; 3000].join(",")),
            format!("[\"\\n{}\"]", "x".repeat(30_000)),
            format!("{{\"\\n{}\":0}}", "x".repeat(30_000)),
            format!("{}0{}", "[".repeat(3000), "]".repeat(3000)),
            format!("[{}]", vec!["[1.5,2.5]"; 3000].join(",")),
        ];
        for text in &shapes {
            let all = reserved(text.as_bytes());
            for limit in [0, 100, 1000, 10_000, all / 2, all - 1] {
                let mut asked = 0;
                let mut ask = || {
                    asked += 1;
                    false
                };
                assert_eq!(
                    parse(text.as_bytes(), &mut Room::within(limit, &mut ask)).err(),
                    Some(Unread::Unheld)
                );
                assert_eq!(asked, 1, "{} within {limit}", &text[..20]);
            }
        }
    }

    /// Every value in `json`, itself included.
    fn count(json: &Json) -> usize {
        1 + match json {
            Json::Array(items) => items.iter().map(count).sum(),
            Json::Object(entries) => entries.iter().map(|(_, value)| count(value)).sum(),
            _ => 0,
        }
    }

    #[test]
    fn a_limit_changes_what_the_reader_takes_never_its_answer() {
        const PROJECT: &str = r#"{"format":"esper-project","version":1,"scene":{"objects":[{"id":"model","parentId":null,"name":"model","kind":"stl","shading":"white","wireframe":false,"hidden":false,"isolatedOut":false,"matrix":[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1],"matrixAutoUpdate":true,"geometry":0,"position":[0,0,0],"rotation":[0,0,0,1],"scale":[1,1,1],"displayScale":null,"cylinder":null,"lattice":null,"curve":null,"radial":null,"pivot":null,"field":null,"fieldTargets":null,"sdf":null,"volume":null}],"selected":[],"points":null,"curvePoints":null,"polygonPoints":null,"editingPivot":null,"defaults":{"activeShading":"white","defaultWireframe":false,"spawnScale":1}},"geometries":[{"positions":"AAAAAAAAAAAAAAAAAACAPwAAAAAAAAAAAAAAAAAAgD8AAAAA","normals":"AAAAAAAAAAAAAIA/AAAAAAAAAAAAAIA/AAAAAAAAAAAAAIA/","index":null,"groups":[]}],"extras":{"units":"mm"}}"#;
        // What decode gives: the file's first problem, or its document.
        let outcome = |text: &[u8], limit| match decode_within(text, limit) {
            Ok(decoded) => decoded.meta,
            Err(message) => message,
        };
        assert!(outcome(PROJECT.as_bytes(), usize::MAX).starts_with("{\"scene\":"));
        let mut texts: Vec<Vec<u8>> = Vec::new();
        // The document's own entries changed: the last of a key counts, an
        // escaped key or text is the same, a value may be any kind.
        for (from, to) in [
            ("{\"format\"", "{\"format\":\"x\",\"format\""),
            ("\"version\":1,", "\"version\":1,\"format\":\"x\","),
            ("\"version\":1,", "\"version\":2,\"version\":1,"),
            ("\"version\":1,", "\"version\":1,\"version\":\"1\","),
            ("\"version\":1,", "\"version\":1e0,"),
            ("\"version\":1,", "\"version\":10E-1,"),
            ("\"version\":1,", "\"version\":true,"),
            ("\"version\":1,", "\"version\":[1],"),
            ("\"version\":1,", ""),
            ("\"format\"", "\"form\\u0061t\""),
            ("\"version\"", "\"versio\\u006e\""),
            ("\"esper-project\"", "\"esper\\u002dproject\""),
            ("\"esper-project\"", "\"esper-project \""),
            ("\"esper-project\"", "\"esper-project\\u0020\""),
            ("\"esper-project\"", "\"\\u0073ojourn-project-and-more\""),
            ("\"esper-project\"", "[\"esper-project\"]"),
            ("\"esper-project\"", "{\"format\":\"esper-project\"}"),
            ("\"esper-project\"", "null"),
            ("\"units\":\"mm\"", "\"format\":\"x\",\"version\":2"),
            ("\"units\":\"mm\"", "\"units\":\"\\n\\u00e9\""),
            ("\"name\":\"model\"", "\"name\":\"\\\"model\\\"\""),
            ("{\"format\"", " \n{ \"format\" "),
            ("}}", "} } \t"),
        ] {
            texts.push(PROJECT.replacen(from, to, 1).into_bytes());
        }
        for wrapped in [
            format!("[{PROJECT}]"),
            "\"esper-project\"".into(),
            "\"esper\\u002dproject\"".into(),
            "1".into(),
            "{}".into(),
        ] {
            texts.push(wrapped.into_bytes());
        }
        // Cut short anywhere, and any byte changed for one that breaks or
        // shifts the nesting.
        let bytes = PROJECT.as_bytes();
        for at in 0..bytes.len() {
            texts.push(bytes[..at].to_vec());
            for byte in *b"\"{}[],:x\\" {
                let mut text = bytes.to_vec();
                text[at] = byte;
                texts.push(text);
            }
        }
        let (mut over, mut refused, mut read_on) = (0, 0, 0);
        for text in &texts {
            let answer = outcome(text, usize::MAX);
            let all = reserved(text);
            for limit in [0, 1, 50, 200, 700, 2000, 5000] {
                assert_eq!(
                    outcome(text, limit),
                    answer,
                    "{} within {limit}",
                    String::from_utf8_lossy(text)
                );
                if all > limit {
                    over += 1;
                    match first_problem(text) {
                        Ok(()) => read_on += 1,
                        Err(_) => refused += 1,
                    }
                }
            }
        }
        // (Both kinds of file came to the limit: projects read on, and
        // others refused there with their first problem.)
        assert!(
            read_on > 10_000 && refused > 1_000 && over == read_on + refused,
            "{over} {read_on} {refused}"
        );
    }

    #[test]
    fn an_outline_follows_any_nesting() {
        // Objects and arrays in turn, 200 deep, across the outline's words.
        let open: String = (0..200)
            .map(|i| if i % 3 == 0 { "{\"a\":" } else { "[" })
            .collect();
        let close: String = (0..200)
            .rev()
            .map(|i| if i % 3 == 0 { "}" } else { "]" })
            .collect();
        let good = format!("{open}0{close}");
        assert!(whole(good.as_bytes()).is_ok());
        assert!(outline(good.as_bytes(), ["a"]).is_ok());
        // Closed and opened again past a word's end, then a closer that
        // does not match.
        let again = format!("[{open}0{close},{open}1{close}]");
        assert!(outline(again.as_bytes(), ["a"]).is_ok());
        for at in [0, 1, 64, 65, 128, 199] {
            let mut bad = good.clone().into_bytes();
            let i = good.len() - 1 - at;
            bad[i] = if bad[i] == b'}' { b']' } else { b'}' };
            assert_eq!(whole(&bad).err(), Some(Unread::Invalid), "{at}");
            assert_eq!(outline(&bad, ["a"]).err(), Some(Unread::Invalid), "{at}");
        }
        // The same answers as parse on everything JSON.parse takes or not.
        for text in [
            "",
            "{",
            "[1,]",
            "{\"a\":1,}",
            "01",
            "nul",
            "[1] 2",
            "\"\\u12\"",
            " [ ] ",
            "{\"a\":[{}]}",
            "-1.5E+3",
            "\"\\ud800\"",
            "{\"\\x\":1}",
            "{\"a\":{\"\\x\":1}}",
            "[\"\\n\\x\"]",
            "{\"a\":\"\u{1}\"}",
        ] {
            assert_eq!(
                whole(text.as_bytes()).err(),
                outline(text.as_bytes(), ["a"]).err(),
                "{text}"
            );
        }
        // What is kept of an object: the last of each key asked for.
        let doc = br#"{"a":1,"b":[2],"a":{"c":3},"d":"e"}"#;
        let Ok(Json::Object(ref kept)) = outline(doc, ["a", "d", "f"]) else {
            panic!("an object")
        };
        let keys: Vec<_> = kept.iter().map(|(k, _)| doc_text(doc, k)).collect();
        assert_eq!(keys, ["a", "d"]);
        assert!(matches!(&kept[0].1, Json::Object(entries) if entries.is_empty()));
        assert!(matches!(&kept[1].1, Json::String(t) if text_is(doc, t, "e")));
        // Escaped keys and texts are kept as far as HEAD units, and nothing
        // of the strings within: a long one takes no more than a short.
        let long = "x".repeat(100_000);
        let doc = format!(
            "{{\"\\u0061\":\"\\n{long}\",\"b\":[\"\\n{long}\"],\"{long}\\n\":0,\"d\":\"\\u0065\"}}"
        );
        let Ok(Json::Object(ref kept)) = outline(doc.as_bytes(), ["a", "b", "d"]) else {
            panic!("an object")
        };
        let held: Vec<_> = kept
            .iter()
            .map(|(_, value)| match value {
                Json::String(Text::Owned(units)) => units.len(),
                Json::Array(items) => items.capacity(),
                _ => usize::MAX,
            })
            .collect();
        assert_eq!(held, [HEAD, 0, 1]);
        assert!(matches!(&kept[2].1, Json::String(t) if text_is(doc.as_bytes(), t, "e")));
    }

    fn doc_text(input: &[u8], text: &Text) -> String {
        match text {
            Text::Raw(start, end) => String::from_utf8_lossy(&input[*start..*end]).into(),
            Text::Owned(units) => String::from_utf16_lossy(units),
        }
    }

    #[test]
    fn deep_and_part_read_documents_drop_without_recursion() {
        let depth = 100_000;
        for (open, close) in [("{\"a\":", "}"), ("[{\"a\":", "}]"), ("[0,", "]")] {
            let text = format!("{}0{}", open.repeat(depth), close.repeat(depth));
            assert!(whole(text.as_bytes()).is_ok(), "{open}");
            // Given up part read, everything open is dropped.
            let mut stop = || false;
            let limit = reserved(text.as_bytes()) / 2;
            assert_eq!(
                parse(text.as_bytes(), &mut Room::within(limit, &mut stop)).err(),
                Some(Unread::Unheld),
                "{open}"
            );
        }
        // Wide and deep at once: lists with values left in them wait.
        let wide = format!("[{}]", vec!["[[1,[2,{\"a\":[3]}]],4]"; 50_000].join(","));
        let json = whole(wide.as_bytes()).ok().unwrap();
        assert_eq!(count(&json), 1 + 50_000 * 9);
    }

    #[test]
    fn hypot_matches_v8() {
        // Node's Math.hypot for the same arguments.
        let cases: [(f64, f64, f64); 7] = [
            (3., 4., 5.),
            (1e-200, 1e-200, 1.414213562373095e-200),
            (0.1, 0.2, 0.223606797749979),
            (1e300, 1e300, 1.4142135623730952e300),
            (5e-324, 5e-324, 5e-324),
            (1.5, -2.25, 2.704163456597992),
            (1e-8, 3., 3.),
        ];
        for (a, b, expected) in cases {
            assert_eq!(hypot(&[a, b]).to_bits(), expected.to_bits(), "{a} {b}");
        }
        assert_eq!(hypot(&[-0., 0.]), 0.);
    }

    #[test]
    fn a_string_ends_at_the_same_byte_wherever_its_words_fall() {
        // Plain bytes of every kind (the highest and lowest that are plain,
        // and bytes beside the quote's and the backslash's), then each
        // ending at every offset into the words read at a time.
        let plain: Vec<u8> = (0..40u8)
            .map(|i| [0x20, 0x21, 0x23, 0x5b, 0x5d, 0x7f, 0x80, 0xff, b'A', b'/'][i as usize % 10])
            .collect();
        for length in 0..plain.len() {
            for lead in 0..9 {
                for end in [b'"', b'\\', 0x1f, 0x00, b'\n'] {
                    let mut input = vec![b' '; lead];
                    input.push(b'"');
                    input.extend_from_slice(&plain[..length]);
                    input.push(end);
                    input.extend_from_slice(b"n\" tail");
                    let mut at = lead;
                    let found = string(&input, &mut at, &mut Room::unlimited()).ok();
                    // Kept only in part, or not at all, it ends at the same
                    // byte, and is refused just the same.
                    let (mut head_at, mut skip_at) = (lead, lead);
                    let head = string_head(&input, &mut head_at).ok();
                    let skipped = skip_string(&input, &mut skip_at).ok();
                    assert_eq!(head.is_some(), found.is_some());
                    assert_eq!(skipped.is_some(), found.is_some());
                    if found.is_some() {
                        assert_eq!((head_at, skip_at), (at, at));
                    }
                    match (&found, &head) {
                        (Some(Text::Raw(a, b)), Some(Text::Raw(c, d))) => {
                            assert_eq!((a, b), (c, d))
                        }
                        (Some(Text::Owned(all)), Some(Text::Owned(part))) => {
                            assert_eq!(&all[..all.len().min(HEAD)], &part[..]);
                        }
                        (None, None) => {}
                        _ => panic!("kept alike"),
                    }
                    match end {
                        b'"' => {
                            assert!(
                                matches!(found, Some(Text::Raw(a, b)) if a == lead + 1 && b == lead + 1 + length)
                            );
                            assert_eq!(at, lead + 2 + length);
                        }
                        b'\\' => {
                            // (Bytes over 0x7f alone are no UTF-8: refused.)
                            let ascii = plain[..length].iter().all(|b| *b < 0x80);
                            match found {
                                Some(Text::Owned(units)) => {
                                    assert!(ascii);
                                    assert_eq!(units.len(), length + 1);
                                    assert_eq!(units[length], 0x0a);
                                    assert_eq!(at, lead + 4 + length);
                                }
                                None => assert!(!ascii),
                                _ => panic!("an escape makes an owned text"),
                            }
                        }
                        _ => assert!(found.is_none()),
                    }
                }
            }
        }
    }

    #[test]
    fn a_cutters_hard_edge_is_kept_while_ticked_and_an_old_file_reads_as_before() {
        // One SDF cylinder, its settings `sdf`, as encodeProject writes it (src/project.ts).
        let read = |sdf: &str| {
            let text = format!(
                concat!(
                    r#"{{"format":"esper-project","version":1,"scene":{{"objects":[{{"id":"c","parentId":null,"name":"c","#,
                    r#""kind":"sdf-cylinder","shading":"white","wireframe":false,"hidden":false,"isolatedOut":false,"#,
                    r#""matrix":[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1],"matrixAutoUpdate":true,"geometry":0,"#,
                    r#""position":[0,0,0],"rotation":[0,0,0,1],"scale":[1,1,1],"displayScale":null,"cylinder":null,"#,
                    r#""lattice":null,"curve":null,"radial":null,"pivot":null,"field":null,"fieldTargets":null,"#,
                    r#""sdf":{},"volume":null}}],"selected":[],"points":null,"curvePoints":null,"polygonPoints":null,"#,
                    r#""editingPivot":null,"defaults":{{"activeShading":"white","defaultWireframe":false,"spawnScale":1}}}},"#,
                    r#""geometries":[{{"positions":"","normals":"","index":null,"groups":[]}}],"extras":{{}}}}"#
                ),
                sdf
            );
            decode(text.as_bytes()).map(|decoded| decoded.meta)
        };
        let ticked =
            read(r#"{"operation":"intersect","blend":0,"hardCut":true,"hardEdge":true}"#).unwrap();
        assert!(
            ticked.contains(
                r#""sdf":{"blend":0.0,"operation":"intersect","hardCut":true,"hardEdge":true}"#
            ),
            "{ticked}"
        );
        // Unticked, or saved before the tick existed: no key, as before.
        for sdf in [
            r#"{"operation":"intersect","blend":0,"hardCut":true,"hardEdge":false}"#,
            r#"{"operation":"intersect","blend":0,"hardCut":true}"#,
        ] {
            let old = read(sdf).unwrap();
            assert!(
                old.contains(r#""sdf":{"blend":0.0,"operation":"intersect","hardCut":true}"#),
                "{old}"
            );
        }
        assert_eq!(
            read(r#"{"operation":"intersect","blend":0,"hardEdge":1}"#)
                .err()
                .as_deref(),
            Some("Invalid Esper project: hard SDF edge.")
        );
    }

    #[test]
    fn atob_follows_the_forgiving_decode() {
        let doc = Document {
            input: b"",
            root: Json::Null,
        };
        let t = |s: &str| atob(&Text::Owned(s.encode_utf16().collect()), &doc);
        assert_eq!(t("QUJD"), Some(b"ABC".to_vec()));
        assert_eq!(t("QUI="), Some(b"AB".to_vec()));
        assert_eq!(t("QUI"), Some(b"AB".to_vec()));
        assert_eq!(t(" Q U I = "), Some(b"AB".to_vec()));
        assert_eq!(t("QUJDR"), None);
        assert_eq!(t("QU=I"), None);
        assert_eq!(t("QUI=="), None);
        // Whole groups decoded straight from the text, then what the
        // standard's steps make of the rest: the same as of the whole.
        assert_eq!(t("QUJDQUJD"), Some(b"ABCABC".to_vec()));
        assert_eq!(t("QUJDQUI="), Some(b"ABCAB".to_vec()));
        assert_eq!(t("QUJDQQ=="), Some(b"ABCA".to_vec()));
        assert_eq!(t("QUJDQQ"), Some(b"ABCA".to_vec()));
        assert_eq!(t("QUJD\nQUJD"), Some(b"ABCABC".to_vec()));
        assert_eq!(t("QUJDQ UJD"), Some(b"ABCABC".to_vec()));
        assert_eq!(t("QUJD QUI="), Some(b"ABCAB".to_vec()));
        assert_eq!(t("QUJDQ"), None);
        assert_eq!(t("QUJD="), None);
        assert_eq!(t("QUJD=QUJD"), None);
        assert_eq!(t("QUJDQU-D"), None);
        assert_eq!(t("QUJDQUI=QUJD"), None);
        assert_eq!(t(""), Some(Vec::new()));
        // Against the steps alone, on texts of every length with white
        // space, padding and a stray byte at every place.
        let plain = |s: &str| -> Option<Vec<u8>> {
            let mut data: Vec<u8> = s
                .bytes()
                .filter(|b| !matches!(b, b'\t' | b'\n' | 0x0c | b'\r' | b' '))
                .collect();
            if data.len().is_multiple_of(4) {
                if data.ends_with(b"==") {
                    data.truncate(data.len() - 2);
                } else if data.ends_with(b"=") {
                    data.truncate(data.len() - 1);
                }
            }
            if data.len() % 4 == 1 {
                return None;
            }
            let (mut out, mut buffer, mut bits) = (Vec::new(), 0u32, 0);
            for &b in &data {
                let v = match b {
                    b'A'..=b'Z' => b - b'A',
                    b'a'..=b'z' => b - b'a' + 26,
                    b'0'..=b'9' => b - b'0' + 52,
                    b'+' => 62,
                    b'/' => 63,
                    _ => return None,
                } as u32;
                buffer = buffer << 6 | v;
                bits += 6;
                if bits == 24 {
                    out.extend_from_slice(&buffer.to_be_bytes()[1..]);
                    buffer = 0;
                    bits = 0;
                }
            }
            match bits {
                12 => out.push((buffer >> 4) as u8),
                18 => {
                    out.push((buffer >> 10) as u8);
                    out.push((buffer >> 2) as u8);
                }
                _ => {}
            }
            Some(out)
        };
        let digits = "Esper+/09AZazQUJDR0hJ";
        for length in 0..=digits.len() {
            let base = &digits[..length];
            assert_eq!(t(base), plain(base), "{base}");
            for at in 0..=length {
                for stray in [" ", "\n", "=", "==", "-", "\u{e9}"] {
                    let text = format!("{}{}{}", &base[..at], stray, &base[at..]);
                    assert_eq!(t(&text), plain(&text), "{text:?}");
                }
            }
        }
    }
}
