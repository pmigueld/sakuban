pub(crate) fn is_space(c: char) -> bool {
    matches!(
        c,
        '\t' | '\n' | '\u{b}' | '\u{c}' | '\r' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'
            ..='\u{200a}' | '\u{2028}' | '\u{2029}' | '\u{202f}' | '\u{205f}' | '\u{3000}' | '\u{feff}'
    )
}

pub(crate) fn trim(text: &str) -> &str {
    text.trim_matches(is_space)
}

pub(crate) fn trim_end(text: &str) -> &str {
    text.trim_end_matches(is_space)
}

pub(crate) fn is_blank(text: &str) -> bool {
    text.chars().all(is_space)
}

pub(crate) fn is_word(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_'
}

pub(crate) fn units(text: &str) -> usize {
    text.chars().map(char::len_utf16).sum()
}

pub(crate) fn cut(text: &str, limit: usize) -> Option<(String, usize)> {
    if text.len() <= limit {
        return None;
    }
    let mut taken = 0;
    for (at, c) in text.char_indices() {
        let width = c.len_utf16();
        if taken + width <= limit {
            taken += width;
            continue;
        }
        let mut kept = text[..at].to_owned();
        if taken < limit {
            kept.push(char::REPLACEMENT_CHARACTER);
        }
        return Some((kept, taken + units(&text[at..]) - limit));
    }
    None
}

pub(crate) fn number_text(value: f64) -> String {
    if value.is_nan() {
        return "NaN".into();
    }
    if value.is_infinite() {
        return if value > 0.0 { "Infinity".into() } else { "-Infinity".into() };
    }
    if value == 0.0 {
        return "0".into();
    }
    let scientific = format!("{:e}", value.abs());
    let (mantissa, exponent) = scientific.split_once('e').unwrap_or((&scientific, "0"));
    let digits = mantissa.replace('.', "");
    let point = exponent.parse::<i32>().unwrap_or(0) + 1;
    let count = i32::try_from(digits.len()).unwrap_or(i32::MAX);
    let zeros = |n: i32| "0".repeat(usize::try_from(n).unwrap_or(0));
    let split = |at: i32| digits.split_at(usize::try_from(at).unwrap_or(0));
    let body = if count <= point && point <= 21 {
        format!("{digits}{}", zeros(point - count))
    } else if 0 < point && point <= 21 {
        let (whole, rest) = split(point);
        format!("{whole}.{rest}")
    } else if -6 < point && point <= 0 {
        format!("0.{}{digits}", zeros(-point))
    } else {
        let (first, rest) = split(1);
        let sign = if point > 0 { '+' } else { '-' };
        let power = (point - 1).abs();
        if rest.is_empty() { format!("{first}e{sign}{power}") } else { format!("{first}.{rest}e{sign}{power}") }
    };
    if value < 0.0 { format!("-{body}") } else { body }
}

pub(crate) fn order_keys<T>(fields: &mut [(String, T)]) {
    fields.sort_by_key(|(key, _)| array_index(key).unwrap_or(u32::MAX));
}

fn array_index(key: &str) -> Option<u32> {
    let plain = !key.is_empty() && key.len() <= 10 && key.bytes().all(|byte| byte.is_ascii_digit()) && (key == "0" || !key.starts_with('0'));
    if !plain {
        return None;
    }
    key.parse::<u32>().ok().filter(|&index| index < u32::MAX)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_cut_counts_utf16_units_and_marks_a_split_pair() {
        assert_eq!(cut("abc", 3), None);
        assert_eq!(cut("abcd", 3), Some(("abc".into(), 1)));
        assert_eq!(cut("a\u{1f600}b", 2), Some(("a\u{fffd}".into(), 2)));
        assert_eq!(cut("a\u{1f600}b", 3), Some(("a\u{1f600}".into(), 1)));
        assert_eq!(cut("ééé", 3), None);
    }

    #[test]
    fn numbers_are_written_as_javascript_writes_them() {
        let cases = [
            (1.0, "1"),
            (-0.0, "0"),
            (0.1, "0.1"),
            (-2.5, "-2.5"),
            (1e21, "1e+21"),
            (1e20, "100000000000000000000"),
            (1.5e300, "1.5e+300"),
            (1e-6, "0.000001"),
            (1e-7, "1e-7"),
            (123_456.789, "123456.789"),
            (5e-324, "5e-324"),
        ];
        for (value, text) in cases {
            assert_eq!(number_text(value), text);
        }
    }

    #[test]
    fn keys_that_are_array_indexes_come_first_and_in_order() {
        let mut fields: Vec<(String, ())> = ["b", "10", "2", "01", "4294967294", "4294967295", "-1"].map(|key| (key.to_owned(), ())).into();
        order_keys(&mut fields);
        let keys: Vec<&str> = fields.iter().map(|(key, ())| key.as_str()).collect();
        assert_eq!(keys, ["2", "10", "4294967294", "b", "01", "4294967295", "-1"]);
    }
}
