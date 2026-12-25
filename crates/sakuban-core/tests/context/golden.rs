use std::path::PathBuf;
use std::sync::LazyLock;

use sakuban_core::hash_text;
use serde_json::Value;

pub fn read(name: &str) -> Value {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/golden").join(name);
    let text = std::fs::read_to_string(&path).unwrap_or_else(|error| panic!("{}: {error}", path.display()));
    serde_json::from_str(&text).unwrap()
}

pub fn rows<'a>(value: &'a Value, key: &str) -> &'a [Value] {
    value[key].as_array().unwrap_or_else(|| panic!("no list called {key}"))
}

pub fn text(value: &Value) -> &str {
    value.as_str().unwrap_or_else(|| panic!("not a text: {value}"))
}

pub static SPEC: LazyLock<Vec<(String, String)>> = LazyLock::new(|| {
    let golden = read("context-spec.json");
    rows(&golden, "files").iter().map(|row| (text(&row[0]).to_owned(), text(&row[1]).to_owned())).collect()
});

pub fn stored(value: &Value) -> String {
    if let Some(text) = value.as_str() {
        return text.to_owned();
    }
    let at = |value: &Value| value.as_u64().unwrap() as usize;
    let mut lines: Vec<&str> = SPEC[at(&value["spec"])].1.split('\n').collect();
    for splice in rows(value, "splices") {
        let start = at(&splice[0]);
        let end = lines.len().min(start + at(&splice[1]));
        lines.splice(start..end, splice[2].as_array().unwrap().iter().map(text));
    }
    lines.join("\n")
}

pub fn assert_text(actual: &str, expected: &Value, what: &dyn std::fmt::Display) {
    match expected.as_str() {
        Some(expected) => assert_eq!(actual, expected, "{what}"),
        None => {
            assert_eq!(Some(actual.encode_utf16().count() as u64), expected["chars"].as_u64(), "length of {what}\n{actual}");
            assert_eq!(hash_text(actual), text(&expected["hash"]), "hash of {what}\n{actual}");
        }
    }
}
