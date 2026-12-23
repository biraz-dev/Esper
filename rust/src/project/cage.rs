//! A Cage's record (`cage` on an `sdf-cage` object, and the `model` of a
//! file the cage lab saves): the lab's model, checked as the lab checks it
//! (cage/project-file.js `read`) and written back exactly as it came, each
//! key where the file first has it with the value it last has, as JSON.parse
//! keeps them. Nothing the lab writes is dropped: a key it does not write is
//! refused rather than lost. Whether a cell folds is the cage engine's to
//! judge as it builds the cage, as the lab's own engine does; the checks here
//! are of what the file holds.

use std::collections::{HashMap, HashSet};

use super::{Document, Json, Out, Value};

/// What a cage file holds at the most (the lab's limit), and so a record.
pub(super) const CAGE_FILE_LIMIT: usize = 24 * 1024 * 1024;
/// The lab's limits on a cage: points, cells.
const POINTS: [usize; 2] = [8, 512];
const CELLS: usize = 64;

/// What is wrong with a record: the part of it at fault.
type Rule<T> = Result<T, &'static str>;

/// A record's entries as JSON.parse keeps them: each key once, where it
/// first stands, with the value it last has. None for a value that is no
/// object.
fn entries<'j>(doc: &Document, value: &'j Json) -> Option<Vec<(Vec<u16>, &'j Json)>> {
    let Json::Object(items) = value else {
        return None;
    };
    let mut kept: Vec<(Vec<u16>, &'j Json)> = Vec::with_capacity(items.len());
    let mut at: HashMap<Vec<u16>, usize> = HashMap::with_capacity(items.len());
    for (key, value) in items {
        let units = doc.units(key);
        match at.get(&units) {
            Some(&i) => kept[i].1 = value,
            None => {
                at.insert(units.clone(), kept.len());
                kept.push((units, value));
            }
        }
    }
    Some(kept)
}

fn is(units: &[u16], ascii: &str) -> bool {
    units.iter().copied().eq(ascii.bytes().map(u16::from))
}

/// The value of `key` among `fields`, if it has one.
fn field<'j>(fields: &[(Vec<u16>, &'j Json)], key: &str) -> Option<&'j Json> {
    fields.iter().find(|(k, _)| is(k, key)).map(|(_, v)| *v)
}

/// Every key of `fields` one of `known`.
fn only(fields: &[(Vec<u16>, &Json)], known: &[&str]) -> bool {
    fields
        .iter()
        .all(|(k, _)| known.iter().any(|name| is(k, name)))
}

/// `scalar`: finite, and finite as a 32-bit float.
fn scalar(value: &Json) -> Option<f64> {
    match value {
        Json::Number(n) if n.is_finite() && (*n as f32).is_finite() => Some(*n),
        _ => None,
    }
}

fn vector(value: &Json) -> Option<[f64; 3]> {
    match value {
        Json::Array(items) if items.len() == 3 => {
            Some([scalar(&items[0])?, scalar(&items[1])?, scalar(&items[2])?])
        }
        _ => None,
    }
}

/// `index`: a whole number from 0 to under `n`.
fn index(value: &Json, n: usize) -> Option<usize> {
    match value {
        Json::Number(x) if x.fract() == 0. && *x >= 0. && *x < n as f64 => Some(*x as usize),
        _ => None,
    }
}

/// `ids`: `count` different indices under `limit`.
fn ids(value: &Json, count: usize, limit: usize) -> Option<Vec<usize>> {
    let Json::Array(items) = value else {
        return None;
    };
    if items.len() != count {
        return None;
    }
    let mut found = Vec::with_capacity(count);
    let mut seen = HashSet::new();
    for item in items {
        let id = index(item, limit)?;
        let again = if count <= 16 {
            found.contains(&id)
        } else {
            !seen.insert(id)
        };
        if again {
            return None;
        }
        found.push(id);
    }
    Some(found)
}

/// `keyedIds`: a key of `count` different indices under `n`, written as
/// Cage.key writes them (in ascending order, joined by "/").
fn keyed(key: &[u16], count: usize, n: usize) -> Option<Vec<usize>> {
    let mut found: Vec<usize> = Vec::with_capacity(count);
    for part in key.split(|&u| u == u16::from(b'/')) {
        // The digits Number's String gives: none spare, no leading zero.
        let digits = part
            .iter()
            .all(|&u| (u16::from(b'0')..=u16::from(b'9')).contains(&u));
        if part.is_empty()
            || !digits
            || part.len() > 3
            || (part.len() > 1 && part[0] == u16::from(b'0'))
        {
            return None;
        }
        let id = part
            .iter()
            .fold(0usize, |id, &u| id * 10 + usize::from(u - u16::from(b'0')));
        if id >= n || found.last().is_some_and(|&last| id <= last) {
            return None;
        }
        found.push(id);
    }
    (found.len() == count).then_some(found)
}

/// `vertices`: 8 to 512 points (`expected` of them, if given).
fn vertices(value: Option<&Json>, expected: Option<usize>) -> Option<usize> {
    match value? {
        Json::Array(items)
            if (POINTS[0]..=POINTS[1]).contains(&items.len())
                && expected.is_none_or(|e| items.len() == e)
                && items.iter().all(|p| vector(p).is_some()) =>
        {
            Some(items.len())
        }
        _ => None,
    }
}

/// `creases`: edges of points under `n`, each with a weight from 0 to 1.
fn creases(doc: &Document, value: Option<&Json>, n: usize) -> bool {
    let Some(list) = value.and_then(|v| entries(doc, v)) else {
        return false;
    };
    list.iter().all(|(key, weight)| {
        keyed(key, 2, n).is_some() && scalar(weight).is_some_and(|w| (0. ..=1.).contains(&w))
    })
}

/// A list's items, if `value` is one.
fn items(value: Option<&Json>) -> Option<&[Json]> {
    match value? {
        Json::Array(items) => Some(items),
        _ => None,
    }
}

const RULE_CHART: &str = "surface chart";

/// `chart`: the charts a cage's surface inherits, and an inset's rest cage.
fn chart(doc: &Document, detail: Option<&Json>, n: usize) -> Rule<()> {
    let Some(detail) = detail else {
        return Ok(());
    };
    const META: [&str; 4] = ["restVertices", "controlOffsets", "restCreases", "panels"];
    let fields = entries(doc, detail).ok_or(RULE_CHART)?;
    for (key, data) in &fields {
        if is(key, "tangents") {
            let faces = entries(doc, data).ok_or("tangent planes")?;
            for (face, values) in &faces {
                let whole = |v: &Json| matches!(v, Json::Number(x) if x.fract() == 0. && *x >= 0. && *x < 16_777_216.);
                match values {
                    Json::Array(list)
                        if keyed(face, 4, n).is_some()
                            && (list.len() == 384 || list.len() == 1536)
                            && list.iter().all(whole) => {}
                    _ => return Err("tangent planes"),
                }
            }
            continue;
        }
        if META.iter().any(|name| is(key, name)) {
            continue;
        }
        match data {
            Json::Array(list)
                if keyed(key, 4, n).is_some()
                    && (list.len() == 243 || list.len() == 867)
                    && list.iter().all(|v| scalar(v).is_some()) => {}
            _ => return Err("patch samples"),
        }
    }
    if !META.iter().any(|name| field(&fields, name).is_some()) {
        return Ok(());
    }
    if vertices(field(&fields, "restVertices"), Some(n)).is_none()
        || vertices(field(&fields, "controlOffsets"), Some(n)).is_none()
        || !creases(doc, field(&fields, "restCreases"), n)
    {
        return Err("rest cage");
    }
    let panels = items(field(&fields, "panels"))
        .filter(|panels| panels.len() <= 64)
        .ok_or("inset panels")?;
    for panel in panels {
        inset_panel(doc, panel, n)?;
    }
    Ok(())
}

/// One of an inset's panels: its corners (a cap and its border), or the
/// faces of a region and their corners; where it rests, and its frame.
fn inset_panel(doc: &Document, panel: &Json, n: usize) -> Rule<()> {
    let fields = entries(doc, panel).ok_or("inset panel")?;
    let get = |key| field(&fields, key);
    if !only(
        &fields,
        &["rest", "borderWeight", "cap", "border", "faces", "frame"],
    ) || get("rest").and_then(vector).is_none()
        || get("borderWeight").and_then(scalar).is_none()
    {
        return Err("inset panel");
    }
    let corners = |value: Option<&Json>, count| value.and_then(|v| ids(v, count, n));
    match get("faces") {
        None => {
            if corners(get("cap"), 4).is_none() || corners(get("border"), 4).is_none() {
                return Err("inset panel corners");
            }
        }
        Some(faces) => {
            let faces = match faces {
                Json::Array(list) if (1..=384).contains(&list.len()) => list,
                _ => return Err("region faces"),
            };
            let mut island = HashSet::new();
            for face in faces {
                island.extend(ids(face, 4, n).ok_or("region faces")?);
            }
            let cap = corners(get("cap"), island.len());
            let border = items(get("border")).filter(|border| border.len() >= 3);
            let border = border.and_then(|border| corners(get("border"), border.len()));
            if !cap.is_some_and(|cap| cap.iter().all(|id| island.contains(id))) || border.is_none()
            {
                return Err("region corners");
            }
        }
    }
    match get("frame") {
        None | Some(Json::Null) => Ok(()),
        Some(frame) => {
            let fields = entries(doc, frame).ok_or("inset frame")?;
            let get = |key| field(&fields, key);
            let axes = items(get("axes"))
                .filter(|axes| axes.len() == 3 && axes.iter().all(|a| vector(a).is_some()));
            let ok = only(&fields, &["center", "axes", "radius"])
                && get("center").and_then(vector).is_some()
                && axes.is_some()
                && get("radius").and_then(scalar).is_some_and(|r| r > 0.);
            if ok {
                Ok(())
            } else {
                Err("inset frame")
            }
        }
    }
}

/// `closedFaces`: quads that close up, each edge taken once each way.
fn closed(quads: &[[usize; 4]], open: &'static str, unclosed: &'static str) -> Rule<()> {
    let mut edges: HashMap<(usize, usize), u8> = HashMap::new();
    for ids in quads {
        for (i, &from) in ids.iter().enumerate() {
            let to = ids[(i + 1) % 4];
            let direction = if from < to { 1 } else { 2 };
            let old = edges.entry((from.min(to), from.max(to))).or_insert(0);
            if *old & direction != 0 {
                return Err(open);
            }
            *old |= direction;
        }
    }
    if edges.is_empty() || edges.values().any(|&v| v != 3) {
        return Err(unclosed);
    }
    Ok(())
}

/// `frozenGuide`: the form a fresh loop cut or inset keeps until the next
/// edit of the points.
fn frozen_guide(doc: &Document, guide: Option<&Json>) -> Rule<()> {
    let Some(guide) = guide else {
        return Ok(());
    };
    let fields = entries(doc, guide).ok_or("frozen guide")?;
    let get = |key| field(&fields, key);
    let known = only(
        &fields,
        &[
            "vertices", "creases", "freeform", "quads", "contacts", "detail",
        ],
    );
    let n = vertices(get("vertices"), None)
        .filter(|_| known)
        .ok_or("frozen guide")?;
    if !creases(doc, get("creases"), n) {
        return Err("frozen guide");
    }
    if get("freeform").is_some_and(|f| !matches!(f, Json::Bool(_))) {
        return Err("frozen guide free-form setting");
    }
    let quads = items(get("quads"))
        .filter(|quads| (6..=384).contains(&quads.len()))
        .ok_or("frozen faces")?;
    let mut faces = Vec::with_capacity(quads.len());
    let mut owners = HashSet::new();
    for quad in quads {
        let fields = entries(doc, quad).ok_or("frozen faces")?;
        let get = |key| field(&fields, key);
        let owner = get("owner").and_then(|v| index(v, CELLS));
        let face = get("face").and_then(|v| index(v, 6));
        let corners = get("ids").and_then(|v| ids(v, 4, n));
        match (
            only(&fields, &["owner", "face", "ids"]),
            owner,
            face,
            corners,
        ) {
            (true, Some(owner), Some(_), Some(c)) => {
                owners.insert(owner);
                faces.push([c[0], c[1], c[2], c[3]]);
            }
            _ => return Err("frozen faces"),
        }
    }
    let contacts = items(get("contacts"))
        .filter(|pairs| pairs.len() <= 2016)
        .ok_or("frozen contact pairs")?;
    for pair in contacts {
        if !ids(pair, 2, CELLS).is_some_and(|p| p.iter().all(|o| owners.contains(o))) {
            return Err("frozen contact pairs");
        }
    }
    closed(&faces, "frozen guide boundary", "frozen guide boundary")?;
    chart(doc, get("detail"), n)
}

/// The cells' faces (Cage.faces), by corner.
const FACES: [[usize; 4]; 6] = [
    [0, 4, 6, 2],
    [1, 3, 7, 5],
    [0, 1, 5, 4],
    [2, 6, 7, 3],
    [0, 2, 3, 1],
    [4, 5, 7, 6],
];

/// Checks a cage's record, `model`: Rule's part at fault, if any.
fn check(doc: &Document, model: &Json) -> Rule<()> {
    let fields = entries(doc, model).ok_or("record")?;
    const KEYS: [&str; 9] = [
        "verts",
        "cells",
        "creases",
        "blend",
        "freeform",
        "pins",
        "detail",
        "frozen",
        "junctions",
    ];
    if !only(&fields, &KEYS) {
        return Err("fields");
    }
    let get = |key| field(&fields, key);
    let n = vertices(get("verts"), None).ok_or("points")?;
    if get("freeform").is_some_and(|f| !matches!(f, Json::Bool(_))) {
        return Err("free-form setting");
    }
    if let Some(pins) = get("pins") {
        let ok = items(Some(pins))
            .is_some_and(|list| list.len() <= n && ids(pins, list.len(), n).is_some());
        if !ok {
            return Err("pins");
        }
    }
    let mut cells: Vec<[usize; 8]> = Vec::new();
    match items(get("cells")) {
        Some(list) if (1..=CELLS).contains(&list.len()) => {
            for cell in list {
                let c = ids(cell, 8, n).ok_or("cells")?;
                cells.push([c[0], c[1], c[2], c[3], c[4], c[5], c[6], c[7]]);
            }
        }
        _ => return Err("cells"),
    }
    // (Cage.distinctCells: two cells of the same eight points.)
    let mut sets = HashSet::new();
    for cell in &cells {
        let mut sorted = *cell;
        sorted.sort_unstable();
        if !sets.insert(sorted) {
            return Err("duplicate cells");
        }
    }
    if !creases(doc, get("creases"), n) {
        return Err("creases");
    }
    if !get("blend")
        .and_then(scalar)
        .is_some_and(|b| (0. ..=0.65).contains(&b))
    {
        return Err("junction blend");
    }
    chart(doc, get("detail"), n)?;
    frozen_guide(doc, get("frozen"))?;
    // Cage.topology: each face of the cells, by its corners, and how many
    // cells have it; those of one cell alone are the surface.
    let mut faces: Vec<([usize; 4], usize)> = Vec::new();
    let mut found: HashMap<[usize; 4], usize> = HashMap::new();
    for cell in &cells {
        for slots in FACES {
            let ids = slots.map(|i| cell[i]);
            let mut key = ids;
            key.sort_unstable();
            match found.get(&key) {
                Some(&i) => faces[i].1 += 1,
                None => {
                    found.insert(key, faces.len());
                    faces.push((ids, 1));
                }
            }
        }
    }
    let surface: Vec<[usize; 4]> = faces.iter().filter(|f| f.1 == 1).map(|f| f.0).collect();
    if let Some(junctions) = get("junctions") {
        let edges: HashSet<(usize, usize)> = surface
            .iter()
            .flat_map(|ids| {
                (0..4).map(move |i| (ids[i].min(ids[(i + 1) % 4]), ids[i].max(ids[(i + 1) % 4])))
            })
            .collect();
        junction_set(doc, junctions, &edges, cells.len(), n)?;
    }
    if faces.iter().any(|f| f.1 > 2) {
        return Err("faces shared by more than two cells");
    }
    closed(&surface, "oriented boundary", "closed boundary")
}

/// A cage's own junctions: where its branches meet, how wide each is, and
/// the rims welded.
fn junction_set(
    doc: &Document,
    set: &Json,
    edges: &HashSet<(usize, usize)>,
    cells: usize,
    n: usize,
) -> Rule<()> {
    let fields = entries(doc, set).ok_or("junction widths")?;
    if !only(&fields, &["widths", "welds"]) {
        return Err("junction widths");
    }
    if let Some(widths) = field(&fields, "widths") {
        let list = items(Some(widths))
            .filter(|list| list.len() <= 512)
            .ok_or("junction widths")?;
        for width in list {
            let fields = entries(doc, width).ok_or("junction widths")?;
            let get = |key| field(&fields, key);
            let uvw = items(get("uvw")).is_some_and(|list| {
                list.len() == 2
                    && list
                        .iter()
                        .all(|p| vector(p).is_some_and(|p| p.iter().all(|x| x.abs() <= 8.)))
            });
            let ok = only(&fields, &["cells", "uvw", "width"])
                && get("cells").and_then(|c| ids(c, 2, cells)).is_some()
                && uvw
                && get("width")
                    .and_then(scalar)
                    .is_some_and(|w| (0. ..=0.65).contains(&w));
            if !ok {
                return Err("junction widths");
            }
        }
    }
    if let Some(welds) = field(&fields, "welds") {
        let list = items(Some(welds))
            .filter(|list| list.len() <= 192)
            .ok_or("junction welds")?;
        for rim in list {
            let rim = items(Some(rim))
                .filter(|rim| (1..=768).contains(&rim.len()))
                .ok_or("junction welds")?;
            for edge in rim {
                match ids(edge, 2, n) {
                    Some(e) if edges.contains(&(e[0].min(e[1]), e[0].max(e[1]))) => {}
                    _ => return Err("junction welds"),
                }
            }
        }
    }
    Ok(())
}

/// Writes `value`, checked, as JSON.parse and then JSON.stringify would:
/// each object's keys once, where first, with their last values.
fn write(doc: &Document, value: &Json, out: &mut Out) {
    match value {
        Json::Null => out.raw("null"),
        Json::Bool(b) => out.bool(*b),
        Json::Number(n) => out.number(*n),
        Json::String(text) => out.string(&doc.units(text)),
        Json::Array(list) => {
            out.raw("[");
            for (i, item) in list.iter().enumerate() {
                if i > 0 {
                    out.raw(",");
                }
                write(doc, item, out);
            }
            out.raw("]");
        }
        Json::Object(_) => {
            out.raw("{");
            for (i, (key, item)) in entries(doc, value).unwrap_or_default().iter().enumerate() {
                if i > 0 {
                    out.raw(",");
                }
                out.string(key);
                out.raw(":");
                write(doc, item, out);
            }
            out.raw("}");
        }
    }
}

/// A cage's record checked and written to `out`; else the part at fault.
pub(super) fn record(doc: &Document, value: Value, out: &mut Out) -> Rule<()> {
    let Value::Json(model) = value else {
        return Err("record");
    };
    check(doc, model)?;
    let start = out.0.len();
    write(doc, model, out);
    if out.0.len() - start > CAGE_FILE_LIMIT {
        return Err("record, larger than a cage file holds");
    }
    Ok(())
}

/// A file the cage lab saved (format `esper.cage`), as Open and Import read
/// it: `{"cageFile":{"name":…,"cage":…}}`, its name the one the lab gave it
/// (null if none an object can have) and its model as `record` writes it.
/// The lab's view of it (camera, mode, selection) is not taken.
pub(super) fn cage_file(doc: &Document, data: Value) -> Result<String, String> {
    let mut out = Out(String::new());
    out.raw("{\"cageFile\":{\"name\":");
    match data.get("workspace", doc).get("name", doc) {
        Value::Json(Json::String(text)) if (1..=512).contains(&doc.units(text).len()) => {
            out.string(&doc.units(text))
        }
        _ => out.raw("null"),
    }
    out.raw(",\"cage\":");
    record(doc, data.get("model", doc), &mut out)
        .map_err(|part| format!("Invalid cage file: {part}."))?;
    out.raw("}}");
    Ok(out.0)
}

#[cfg(test)]
mod tests {
    use super::super::decode;

    /// The lab's box (Cage.box): a cell's eight corners, ±0.72, numbered by
    /// one bit an axis.
    fn corners(z: f64) -> Vec<String> {
        (0..4)
            .map(|i| {
                let at = |bit: usize| if i & bit != 0 { "0.72" } else { "-0.72" };
                format!("[{},{},{z}]", at(1), at(2))
            })
            .collect()
    }
    /// Two cells stacked: the second's bottom is the first's top.
    fn bar() -> String {
        let points = [corners(-0.72), corners(0.), corners(0.72)]
            .concat()
            .join(",");
        format!(
            r#"{{"verts":[{points}],"cells":[[0,1,2,3,4,5,6,7],[4,5,6,7,8,9,10,11]],"creases":{{"2/6":0.75}},"blend":0.24,"freeform":true,"pins":[0,4],"junctions":{{"widths":[{{"cells":[0,1],"uvw":[[0.5,0.5,1],[0.5,0.5,0]],"width":0.1}}],"welds":[[[0,1]]]}}}}"#
        )
    }
    /// A cage file of the lab's holding `model`.
    fn lab_file(model: &str) -> String {
        format!(
            r#"{{"format":"esper.cage","version":1,"workspace":{{"name":"Bar","preset":"box"}},"mode":"vertex","selected":[],"active":-1,"model":{model}}}"#
        )
    }
    fn read(model: &str) -> Result<String, String> {
        decode(lab_file(model).as_bytes()).map(|decoded| decoded.meta)
    }
    /// `bar()` with `from` replaced by `to`.
    fn changed(from: &str, to: &str) -> String {
        let model = bar();
        assert!(model.contains(from), "{from}");
        model.replacen(from, to, 1)
    }

    #[test]
    fn a_cage_file_is_read_whole_in_its_own_order() {
        let meta = read(&bar()).unwrap();
        assert!(
            meta.starts_with(r#"{"cageFile":{"name":"Bar","cage":{"verts":[[-0.72,-0.72,-0.72],"#),
            "{meta}"
        );
        assert!(meta.contains(r#""creases":{"2/6":0.75},"blend":0.24,"freeform":true,"pins":[0.0,4.0],"junctions":{"widths":[{"cells":[0.0,1.0],"uvw":[[0.5,0.5,1.0],[0.5,0.5,0.0]],"width":0.1}],"welds":[[[0.0,1.0]]]}}}}"#), "{meta}");
        // Keys stay where the file has them, each once, with its last value,
        // as JSON.parse keeps them; the lab's view of the file is not kept.
        let model = r#"{"blend":0.1,"cells":[[0,1,2,3,4,5,6,7]],"creases":{},"verts":[[-1,-1,-1],[1,-1,-1],[-1,1,-1],[1,1,-1],[-1,-1,1],[1,-1,1],[-1,1,1],[1,1,1]],"blend":0.24}"#;
        let meta = read(model).unwrap();
        assert!(meta.contains(r#""cage":{"blend":0.24,"cells":[[0.0,1.0,2.0,3.0,4.0,5.0,6.0,7.0]],"creases":{},"verts":[[-1.0,"#), "{meta}");
        assert!(
            !meta.contains("vertex") && !meta.contains("preset"),
            "{meta}"
        );
        // A file with no name an object can take is named by Open or Import.
        let nameless = lab_file(model).replace(r#""name":"Bar","#, "");
        assert!(decode(nameless.as_bytes())
            .unwrap()
            .meta
            .starts_with(r#"{"cageFile":{"name":null,"#));
    }

    #[test]
    fn what_the_lab_refuses_is_refused() {
        for (model, part) in [
            (changed("[-0.72,-0.72,-0.72],", ""), "cells"),
            (
                changed("[-0.72,-0.72,-0.72]", r#"["-0.72",-0.72,-0.72]"#),
                "points",
            ),
            (
                changed("[-0.72,-0.72,-0.72]", "[1e39,-0.72,-0.72]"),
                "points",
            ),
            (
                changed(r#""freeform":true"#, r#""freeform":1"#),
                "free-form setting",
            ),
            (changed(r#""pins":[0,4]"#, r#""pins":[0,12]"#), "pins"),
            (changed(r#""pins":[0,4]"#, r#""pins":[4,4]"#), "pins"),
            (
                changed(
                    r#""cells":[[0,1,2,3,4,5,6,7],"#,
                    r#""cells":[[0,1,2,3,4,5,6,6],"#,
                ),
                "cells",
            ),
            (
                changed("[4,5,6,7,8,9,10,11]", "[4,5,6,7,8,9,10,99]"),
                "cells",
            ),
            (
                changed("[4,5,6,7,8,9,10,11]", "[7,6,5,4,3,2,1,0]"),
                "duplicate cells",
            ),
            (changed(r#""2/6":0.75"#, r#""2/6":1.2"#), "creases"),
            (changed(r#""2/6":0.75"#, r#""6/2":0.75"#), "creases"),
            (changed(r#""2/6":0.75"#, r#""02/6":0.75"#), "creases"),
            (
                changed(r#""blend":0.24"#, r#""blend":0.7"#),
                "junction blend",
            ),
            (
                changed(
                    r#""blend":0.24"#,
                    r#""blend":0.24,"detail":{"0/1/2/3":[1,2]}"#,
                ),
                "patch samples",
            ),
            (
                changed(r#""welds":[[[0,1]]]"#, r#""welds":[[[0,7]]]"#),
                "junction welds",
            ),
            (
                changed(r#""width":0.1"#, r#""width":0.1,"side":1"#),
                "junction widths",
            ),
            (
                changed(r#""blend":0.24"#, r#""blend":0.24,"symmetry":1"#),
                "fields",
            ),
            (
                changed(
                    "[4,5,6,7,8,9,10,11]]",
                    "[4,5,6,7,8,9,10,11],[4,5,6,7,12,13,14,15]]",
                ),
                "cells",
            ),
        ] {
            assert_eq!(
                read(&model).err(),
                Some(format!("Invalid cage file: {part}.")),
                "{model}"
            );
        }
        // Three cells on one face: four more points for the third.
        let points = [corners(-0.72), corners(0.), corners(0.72), corners(1.44)]
            .concat()
            .join(",");
        let three = format!(
            r#"{{"verts":[{points}],"cells":[[0,1,2,3,4,5,6,7],[4,5,6,7,8,9,10,11],[4,5,6,7,12,13,14,15]],"creases":{{}},"blend":0.24}}"#
        );
        assert_eq!(
            read(&three).err().as_deref(),
            Some("Invalid cage file: faces shared by more than two cells.")
        );
    }

    #[test]
    fn a_cage_file_says_what_it_is() {
        let file = lab_file(&bar());
        let other = file.replace(r#""version":1"#, r#""version":2"#);
        assert_eq!(
            decode(other.as_bytes()).err().as_deref(),
            Some("This cage file version is not supported.")
        );
        let other = file.replace("esper.cage", "esper.cages");
        assert_eq!(
            decode(other.as_bytes()).err().as_deref(),
            Some("Invalid Esper project: file format.")
        );
        // Larger than the lab writes: refused as it is, whatever it holds.
        let padded = file.replacen('{', &format!("{{\"pad\":\"{}\",", "x".repeat(24 << 20)), 1);
        assert_eq!(
            decode(padded.as_bytes()).err().as_deref(),
            Some("This cage file exceeds the cage lab's 24 MB limit.")
        );
        assert!(decode(file.as_bytes()).is_ok());
    }

    /// An Esper project of one object of `kind`, with `cage` (none if empty).
    fn project(kind: &str, cage: &str) -> Result<String, String> {
        let cage = if cage.is_empty() {
            String::new()
        } else {
            format!(r#","cage":{cage}"#)
        };
        let text = format!(
            concat!(
                r#"{{"format":"esper-project","version":1,"scene":{{"objects":[{{"id":"c","parentId":null,"name":"c","#,
                r#""kind":"{}","shading":"white","wireframe":false,"hidden":false,"isolatedOut":false,"#,
                r#""matrix":[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1],"matrixAutoUpdate":true,"geometry":0,"#,
                r#""position":[0,0,0],"rotation":[0,0,0,1],"scale":[1,1,1],"displayScale":null,"cylinder":null,"#,
                r#""lattice":null,"curve":null,"radial":null,"pivot":null,"field":null,"fieldTargets":null,"#,
                r#""sdf":{{"blend":6,"operation":"union"}},"volume":null{}}}],"selected":[],"points":null,"curvePoints":null,"polygonPoints":null,"#,
                r#""editingPivot":null,"defaults":{{"activeShading":"white","defaultWireframe":false,"spawnScale":1}}}},"#,
                r#""geometries":[{{"positions":"","normals":"","index":null,"groups":[]}}],"extras":{{}}}}"#
            ),
            kind, cage
        );
        decode(text.as_bytes()).map(|decoded| decoded.meta)
    }

    #[test]
    fn a_project_keeps_a_cages_detail_beside_its_record() {
        // Each of the three levels as written, after the record; none for a
        // Cage saved without one, which is Balanced.
        for level in ["balanced", "fine", "extra-fine"] {
            let meta =
                project("sdf-cage", &format!(r#"{},"cageDetail":"{level}""#, bar())).unwrap();
            assert!(
                meta.contains(&format!(
                    r#""welds":[[[0.0,1.0]]]}}}},"cageDetail":"{level}"}}]"#
                )),
                "{meta}"
            );
        }
        assert!(!project("sdf-cage", &bar()).unwrap().contains("cageDetail"));
        assert!(
            !project("sdf-cage", &format!(r#"{},"cageDetail":null"#, bar()))
                .unwrap()
                .contains("cageDetail")
        );
        // A level Esper does not have is refused; on any other object none is
        // kept, and the record is the lab's as before.
        for wrong in [r#""finest""#, "2", r#""Fine""#] {
            assert_eq!(
                project("sdf-cage", &format!(r#"{},"cageDetail":{wrong}"#, bar()))
                    .err()
                    .as_deref(),
                Some("Invalid Esper project: cage detail."),
                "{wrong}"
            );
        }
        assert_eq!(
            project("sdf-cube", &format!(r#"{},"cageDetail":"fine""#, bar())).unwrap(),
            project("sdf-cube", "").unwrap()
        );
        let fine = project("sdf-cage", &format!(r#"{},"cageDetail":"fine""#, bar())).unwrap();
        let plain = project("sdf-cage", &bar()).unwrap();
        assert_eq!(fine.replace(r#","cageDetail":"fine""#, ""), plain);
    }
    #[test]
    fn a_project_keeps_a_cages_record_and_no_other_objects() {
        let meta = project("sdf-cage", &bar()).unwrap();
        assert!(
            meta.contains(r#""volume":null,"cage":{"verts":[[-0.72,"#),
            "{meta}"
        );
        assert!(meta.contains(r#""welds":[[[0.0,1.0]]]}}}]"#), "{meta}");
        // Every other object is written as before: a record on one is not kept.
        let cube = project("sdf-cube", &bar()).unwrap();
        assert_eq!(cube, project("sdf-cube", "").unwrap());
        assert!(!cube.contains("\"cage\""));
        assert_eq!(
            project("sdf-cage", "").err().as_deref(),
            Some("Invalid Esper project: missing sdf-cage parameters.")
        );
        assert_eq!(
            project("sdf-cage", "null").err().as_deref(),
            Some("Invalid Esper project: missing sdf-cage parameters.")
        );
        assert_eq!(
            project("sdf-cage", &changed(r#""2/6":0.75"#, r#""2/6":-1"#))
                .err()
                .as_deref(),
            Some("Invalid Esper project: cage creases.")
        );
    }
}
