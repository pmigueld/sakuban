use super::event::first_line;
use super::{FailureKind, ParsedFailure, js};
use crate::runs::clock;

const MAX_TIME_MS: f64 = 8.64e15;

impl ParsedFailure {
    pub(super) fn new(kind: FailureKind, lead: &str, text: Option<&str>, resets_at: Option<i64>) -> Self {
        Self { kind, message: said(lead, text), resets_at: resets_at.map(iso_time) }
    }
}

pub(super) fn said(lead: &str, text: Option<&str>) -> String {
    match text {
        Some(text) if !text.is_empty() => format!("{lead}: {}", first_line(text)),
        _ => format!("{lead}."),
    }
}

pub(super) struct LimitWording {
    pub resets_at: Option<i64>,
}

pub(super) fn limit_wording(text: &str) -> Option<LimitWording> {
    let trimmed = js::trim(text);
    let rest = ["You've hit your ", "You’ve hit your "].iter().find_map(|lead| trimmed.strip_prefix(lead))?;
    let stretch = rest.split(['\n', '·']).next()?;
    names_limit(stretch).then(|| LimitWording { resets_at: reset_named(text).filter(|&ms| ms > 0) })
}

pub(super) fn names_limit(stretch: &str) -> bool {
    let bounded = |at: usize| {
        let before = stretch[..at].chars().next_back();
        let after = stretch[at + "limit".len()..].chars().next();
        !before.is_some_and(js::is_word) && !after.is_some_and(js::is_word)
    };
    stretch.match_indices("limit").any(|(at, _)| bounded(at))
}

fn reset_named(text: &str) -> Option<i64> {
    let end = js::trim_end(text);
    let end = end.strip_suffix('.').unwrap_or(end);
    let (before, time) = end.rsplit_once("Resets at ")?;
    if before.chars().next_back().is_some_and(js::is_word) {
        return None;
    }
    parse_time(time)
}

fn parse_time(text: &str) -> Option<i64> {
    let (day, time) = text.strip_suffix('Z')?.split_once('T')?;
    let midnight = clock::parse(&format!("{day}T00:00:00Z"))?;
    let (clock_time, fraction) = time.split_once('.').map_or((time, None), |(clock_time, fraction)| (clock_time, Some(fraction)));
    let parts: Vec<i64> = clock_time.split(':').map(|part| digits(part).filter(|_| part.len() == 2)).collect::<Option<_>>()?;
    let (hour, minute, second) = match (parts.as_slice(), fraction) {
        (&[hour, minute, second], _) => (hour, minute, second),
        (&[hour, minute], None) => (hour, minute, 0),
        _ => return None,
    };
    let nothing_after = fraction.is_none_or(|fraction| fraction.bytes().all(|digit| digit == b'0'));
    let valid = minute < 60 && second < 60 && (hour < 24 || (hour, minute, second, nothing_after) == (24, 0, 0, true));
    let millis = fraction.map_or(Some(0), |fraction| {
        digits(fraction).map(|_| fraction.bytes().chain(*b"000").take(3).fold(0, |all, digit| all * 10 + i64::from(digit - b'0')))
    })?;
    valid.then(|| midnight + ((hour * 60 + minute) * 60 + second) * 1000 + millis)
}

fn digits(text: &str) -> Option<i64> {
    let plain = !text.is_empty() && text.bytes().all(|byte| byte.is_ascii_digit());
    plain.then(|| text.parse().unwrap_or(i64::MAX))
}

pub(super) fn time_of_seconds(seconds: Option<f64>) -> Option<i64> {
    let ms = seconds.filter(|seconds| *seconds > 0.0)? * 1000.0;
    (ms < MAX_TIME_MS).then_some(ms as i64)
}

pub(super) fn iso_time(ms: i64) -> String {
    let text = clock::iso(ms);
    match text.split_once('-') {
        Some((year, rest)) if year.len() > 4 => format!("+{year:0>6}-{rest}"),
        _ => text,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn times_are_read_and_written_as_javascript_does() {
        let cases = [
            ("2026-11-17T15:00:00.000Z", Some("2026-11-17T15:00:00.000Z")),
            ("2026-11-17T15:00Z", Some("2026-11-17T15:00:00.000Z")),
            ("2026-02-30T10:00:00Z", Some("2026-03-02T10:00:00.000Z")),
            ("2026-11-17T24:00:00Z", Some("2026-11-18T00:00:00.000Z")),
            ("2026-11-17T15:00:00.123456Z", Some("2026-11-17T15:00:00.123Z")),
            ("2026-11-17T10:10:10.5799999999999999999999Z", Some("2026-11-17T10:10:10.579Z")),
            ("0000-01-01T00:00:00Z", Some("0000-01-01T00:00:00.000Z")),
            ("2026-11-17T15:00:00.1Z", Some("2026-11-17T15:00:00.100Z")),
            ("2026-11-17T24:00:00.5Z", None),
            ("2026-11-17T24:00:01Z", None),
            ("2026-11-17T15Z", None),
            ("2026-11-17T15:00:00.Z", None),
            ("2026-13-17T10:00:00Z", None),
            ("2026-11-17T15:00:000Z", None),
            ("2026-11-17T::Z", None),
        ];
        for (text, expected) in cases {
            assert_eq!(parse_time(text).map(iso_time).as_deref(), expected, "{text}");
        }
        assert_eq!(time_of_seconds(Some(8.63e12)).map(iso_time).as_deref(), Some("+275443-10-25T06:13:20.000Z"));
        assert_eq!(time_of_seconds(Some(0.0005)).map(iso_time).as_deref(), Some("1970-01-01T00:00:00.000Z"));
        assert_eq!([Some(0.0), Some(-1.0), Some(1e300), None].map(time_of_seconds), [None; 4]);
    }

    #[test]
    fn only_the_agents_own_sentence_is_a_limit() {
        for text in ["You've hit your 5-hour limit · resets 3pm", " You’ve hit your usage limit. Try later.", "You've hit your limit"] {
            assert!(limit_wording(text).is_some(), "{text}");
        }
        for text in
            ["you've hit your limit", "You've hit your unlimited plan", "You've hit your plan · limit", "You've hit your\nlimit", "x You've hit your limit"]
        {
            assert!(limit_wording(text).is_none(), "{text}");
        }
    }
}
