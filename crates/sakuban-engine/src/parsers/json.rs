use std::collections::HashMap;

use super::js;

const MAX_DEPTH: usize = 512;

#[derive(Clone, Debug, PartialEq)]
pub(crate) enum Json {
    Null,
    Bool(bool),
    Number(f64),
    Text(String),
    Array(Vec<Json>),
    Object(Vec<(String, Json)>),
}

pub(crate) trait Lookup<'a> {
    fn field(self, key: &str) -> Option<&'a Json>;
    fn given(self) -> Option<&'a Json>;
    fn text(self) -> Option<&'a str>;
    fn number(self) -> Option<f64>;
    fn truthy(self) -> bool;
    fn items(self) -> &'a [Json];
    fn spelled(self) -> String;
    fn pretty(self) -> String;
}

impl<'a> Lookup<'a> for Option<&'a Json> {
    fn field(self, key: &str) -> Option<&'a Json> {
        match self {
            Some(Json::Object(fields)) => fields.iter().find(|(name, _)| name == key).map(|(_, value)| value),
            _ => None,
        }
    }

    fn given(self) -> Option<&'a Json> {
        self.filter(|value| **value != Json::Null)
    }

    fn text(self) -> Option<&'a str> {
        match self {
            Some(Json::Text(text)) => Some(text),
            _ => None,
        }
    }

    fn number(self) -> Option<f64> {
        match self {
            Some(Json::Number(number)) if number.is_finite() => Some(*number),
            _ => None,
        }
    }

    fn truthy(self) -> bool {
        match self {
            None | Some(Json::Null) => false,
            Some(Json::Bool(value)) => *value,
            Some(Json::Number(number)) => *number != 0.0,
            Some(Json::Text(text)) => !text.is_empty(),
            Some(Json::Array(_) | Json::Object(_)) => true,
        }
    }

    fn items(self) -> &'a [Json] {
        match self {
            Some(Json::Array(items)) => items,
            _ => &[],
        }
    }

    fn spelled(self) -> String {
        self.map_or_else(|| "undefined".into(), Json::spelled)
    }

    fn pretty(self) -> String {
        self.map(Json::pretty).unwrap_or_default()
    }
}

impl Json {
    pub(crate) fn parse(text: &str) -> Option<Self> {
        let mut reader = Reader { text, at: 0 };
        let value = reader.value(0)?;
        reader.space();
        (reader.at == text.len()).then_some(value)
    }

    pub(crate) fn event(line: &str) -> Option<Self> {
        let trimmed = js::trim(line);
        if trimmed.starts_with('{') { Self::parse(trimmed) } else { None }
    }

    pub(crate) fn is_structure(&self) -> bool {
        matches!(self, Self::Array(_) | Self::Object(_))
    }

    pub(crate) fn entries(&self) -> Vec<(String, &Self)> {
        match self {
            Self::Object(fields) => fields.iter().map(|(key, value)| (key.clone(), value)).collect(),
            Self::Array(items) => items.iter().enumerate().map(|(at, value)| (at.to_string(), value)).collect(),
            _ => Vec::new(),
        }
    }

    pub(crate) fn spelled(&self) -> String {
        match self {
            Self::Null => "null".into(),
            Self::Bool(value) => value.to_string(),
            Self::Number(number) => js::number_text(*number),
            Self::Text(text) => text.clone(),
            Self::Array(items) => items.iter().map(|item| if *item == Self::Null { String::new() } else { item.spelled() }).collect::<Vec<_>>().join(","),
            Self::Object(_) => "[object Object]".into(),
        }
    }

    pub(crate) fn pretty(&self) -> String {
        if let Self::Text(text) = self {
            return text.clone();
        }
        let mut out = String::new();
        self.write(&mut out, 0);
        out
    }

    fn write(&self, out: &mut String, depth: usize) {
        match self {
            Self::Null => out.push_str("null"),
            Self::Bool(value) => out.push_str(if *value { "true" } else { "false" }),
            Self::Number(number) if number.is_finite() => out.push_str(&js::number_text(*number)),
            Self::Number(_) => out.push_str("null"),
            Self::Text(text) => write_text(out, text),
            Self::Array(items) if items.is_empty() => out.push_str("[]"),
            Self::Object(fields) if fields.is_empty() => out.push_str("{}"),
            Self::Array(items) => {
                out.push('[');
                for (at, item) in items.iter().enumerate() {
                    break_line(out, at, depth + 1);
                    item.write(out, depth + 1);
                }
                close_line(out, depth);
                out.push(']');
            }
            Self::Object(fields) => {
                out.push('{');
                for (at, (key, value)) in fields.iter().enumerate() {
                    break_line(out, at, depth + 1);
                    write_text(out, key);
                    out.push_str(": ");
                    value.write(out, depth + 1);
                }
                close_line(out, depth);
                out.push('}');
            }
        }
    }
}

fn break_line(out: &mut String, at: usize, depth: usize) {
    if at > 0 {
        out.push(',');
    }
    close_line(out, depth);
}

fn close_line(out: &mut String, depth: usize) {
    out.push('\n');
    for _ in 0..depth {
        out.push_str("  ");
    }
}

fn write_text(out: &mut String, text: &str) {
    out.push('"');
    for c in text.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\u{8}' => out.push_str("\\b"),
            '\u{c}' => out.push_str("\\f"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if c < ' ' => out.push_str(&format!("\\u{:04x}", u32::from(c))),
            c => out.push(c),
        }
    }
    out.push('"');
}

struct Reader<'a> {
    text: &'a str,
    at: usize,
}

impl Reader<'_> {
    fn peek(&self) -> Option<u8> {
        self.text.as_bytes().get(self.at).copied()
    }

    fn space(&mut self) {
        while matches!(self.peek(), Some(b' ' | b'\t' | b'\n' | b'\r')) {
            self.at += 1;
        }
    }

    fn take(&mut self, byte: u8) -> bool {
        let found = self.peek() == Some(byte);
        if found {
            self.at += 1;
        }
        found
    }

    fn word(&mut self, word: &str, value: Json) -> Option<Json> {
        self.text.as_bytes()[self.at..].starts_with(word.as_bytes()).then(|| {
            self.at += word.len();
            value
        })
    }

    fn value(&mut self, depth: usize) -> Option<Json> {
        if depth > MAX_DEPTH {
            return None;
        }
        self.space();
        match self.peek()? {
            b'n' => self.word("null", Json::Null),
            b't' => self.word("true", Json::Bool(true)),
            b'f' => self.word("false", Json::Bool(false)),
            b'"' => self.string().map(Json::Text),
            b'[' => self.array(depth),
            b'{' => self.object(depth),
            _ => self.number(),
        }
    }

    fn array(&mut self, depth: usize) -> Option<Json> {
        self.at += 1;
        self.space();
        let mut items = Vec::new();
        if self.take(b']') {
            return Some(Json::Array(items));
        }
        loop {
            items.push(self.value(depth + 1)?);
            self.space();
            if self.take(b']') {
                return Some(Json::Array(items));
            }
            if !self.take(b',') {
                return None;
            }
        }
    }

    fn object(&mut self, depth: usize) -> Option<Json> {
        self.at += 1;
        self.space();
        let mut fields = Vec::new();
        if self.take(b'}') {
            return Some(Json::Object(fields));
        }
        loop {
            self.space();
            if self.peek() != Some(b'"') {
                return None;
            }
            let key = self.string()?;
            self.space();
            if !self.take(b':') {
                return None;
            }
            fields.push((key, self.value(depth + 1)?));
            self.space();
            if self.take(b'}') {
                return Some(Json::Object(settle(fields)));
            }
            if !self.take(b',') {
                return None;
            }
        }
    }

    fn digits(&mut self) -> bool {
        let start = self.at;
        while self.peek().is_some_and(|byte| byte.is_ascii_digit()) {
            self.at += 1;
        }
        self.at > start
    }

    fn number(&mut self) -> Option<Json> {
        let start = self.at;
        self.take(b'-');
        if !self.take(b'0') && !self.digits() {
            return None;
        }
        if self.take(b'.') && !self.digits() {
            return None;
        }
        if matches!(self.peek(), Some(b'e' | b'E')) {
            self.at += 1;
            if !self.take(b'+') {
                self.take(b'-');
            }
            if !self.digits() {
                return None;
            }
        }
        self.text[start..self.at].parse().ok().map(Json::Number)
    }

    fn string(&mut self) -> Option<String> {
        self.at += 1;
        let mut out = String::new();
        loop {
            let start = self.at;
            while self.peek().is_some_and(|byte| byte != b'"' && byte != b'\\' && byte >= b' ') {
                self.at += 1;
            }
            out.push_str(&self.text[start..self.at]);
            match self.peek()? {
                b'"' => {
                    self.at += 1;
                    return Some(out);
                }
                b'\\' => {
                    self.at += 1;
                    out.push(self.escape()?);
                }
                _ => return None,
            }
        }
    }

    fn escape(&mut self) -> Option<char> {
        let byte = self.peek()?;
        self.at += 1;
        Some(match byte {
            b'"' => '"',
            b'\\' => '\\',
            b'/' => '/',
            b'b' => '\u{8}',
            b'f' => '\u{c}',
            b'n' => '\n',
            b'r' => '\r',
            b't' => '\t',
            b'u' => return self.unit().map(|unit| self.scalar(unit)),
            _ => return None,
        })
    }

    fn unit(&mut self) -> Option<u32> {
        let digits = self.text.as_bytes().get(self.at..self.at + 4)?;
        let unit = digits.iter().try_fold(0, |unit, &byte| char::from(byte).to_digit(16).map(|digit| unit * 16 + digit))?;
        self.at += 4;
        Some(unit)
    }

    fn scalar(&mut self, unit: u32) -> char {
        if (0xd800..0xdc00).contains(&unit) && self.text.as_bytes()[self.at..].starts_with(b"\\u") {
            let back = self.at;
            self.at += 2;
            if let Some(low) = self.unit().filter(|low| (0xdc00..0xe000).contains(low)) {
                return char::from_u32(0x10000 + ((unit - 0xd800) << 10) + (low - 0xdc00)).unwrap_or(char::REPLACEMENT_CHARACTER);
            }
            self.at = back;
        }
        char::from_u32(unit).unwrap_or(char::REPLACEMENT_CHARACTER)
    }
}

fn settle(fields: Vec<(String, Json)>) -> Vec<(String, Json)> {
    let mut places: HashMap<String, usize> = HashMap::with_capacity(fields.len());
    let mut settled: Vec<(String, Json)> = Vec::with_capacity(fields.len());
    for (key, value) in fields {
        if let Some(&at) = places.get(&key) {
            settled[at].1 = value;
        } else {
            places.insert(key.clone(), settled.len());
            settled.push((key, value));
        }
    }
    sakuban_core::order_names(&mut settled);
    settled
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn text_with_half_a_surrogate_pair_is_still_read() {
        let value = Json::parse(r#"{"a":"x\ud83d","b":"\ud83d\ude00","c":"\ud83d\u0041"}"#);
        assert_eq!(value.as_ref().field("a").text(), Some("x\u{fffd}"));
        assert_eq!(value.as_ref().field("b").text(), Some("\u{1f600}"));
        assert_eq!(value.as_ref().field("c").text(), Some("\u{fffd}A"));
    }

    #[test]
    fn what_json_does_not_allow_is_refused() {
        for text in ["", "{", "{\"a\":}", "[1,]", "01", "1.", ".5", "+1", "\"a\nb\"", "\"\\x\"", "\"\\u12\"", "nul", "{} {}", "{\"a\" 1}", "'a'", "1e", "{\"é"]
        {
            assert_eq!(Json::parse(text), None, "{text}");
        }
    }

    #[test]
    fn nesting_that_would_exhaust_the_stack_is_refused() {
        assert_eq!(Json::parse(&"[".repeat(1_000_000)), None);
        let deep = format!("{}1{}", "[".repeat(500), "]".repeat(500));
        assert!(Json::parse(&deep).is_some());
    }

    #[test]
    fn a_repeated_key_keeps_its_first_place_and_its_last_value() {
        assert_eq!(Json::parse(r#"{"b":1,"2":0,"a":2,"b":3}"#).unwrap().pretty(), "{\n  \"2\": 0,\n  \"b\": 3,\n  \"a\": 2\n}");
    }
}
