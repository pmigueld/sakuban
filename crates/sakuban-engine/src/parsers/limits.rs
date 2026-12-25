use super::event::first_line;
use super::{FailureKind, ParsedFailure, js};

const MAX_TIME_MS: f64 = 8.64e15;
const DAY_MS: i64 = 86_400_000;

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
    let bytes = text.strip_suffix('Z')?.as_bytes();
    let number = |from: usize, length: usize| -> Option<i64> {
        let digits = bytes.get(from..from + length)?;
        digits.iter().try_fold(0, |value, byte| byte.is_ascii_digit().then(|| value * 10 + i64::from(byte - b'0')))
    };
    let mark = |at: usize, byte: u8| bytes.get(at) == Some(&byte);
    if !(mark(4, b'-') && mark(7, b'-') && mark(10, b'T') && mark(13, b':')) {
        return None;
    }
    let (year, month, day, hour, minute) = (number(0, 4)?, number(5, 2)?, number(8, 2)?, number(11, 2)?, number(14, 2)?);
    let mut second = 0;
    let mut fraction: &[u8] = &[];
    if bytes.len() > 16 {
        second = number(17, 2).filter(|_| mark(16, b':'))?;
        if bytes.len() > 19 {
            fraction = bytes.get(20..).filter(|digits| mark(19, b'.') && !digits.is_empty() && digits.iter().all(u8::is_ascii_digit))?;
        }
    }
    let millis = fraction.iter().chain(b"000").take(3).fold(0, |value, digit| value * 10 + i64::from(digit - b'0'));
    let midnight = hour == 24 && minute == 0 && second == 0 && fraction.iter().all(|&digit| digit == b'0');
    let valid = (1..=12).contains(&month) && (1..=31).contains(&day) && minute < 60 && second < 60 && (hour < 24 || midnight);
    valid.then(|| days_from_civil(year, month, day) * DAY_MS + ((hour * 60 + minute) * 60 + second) * 1000 + millis)
}

pub(super) fn time_of_seconds(seconds: Option<f64>) -> Option<i64> {
    let ms = seconds.filter(|seconds| *seconds > 0.0)? * 1000.0;
    (ms < MAX_TIME_MS).then_some(ms as i64)
}

pub(super) fn iso_time(ms: i64) -> String {
    let (year, month, day) = civil_from_days(ms.div_euclid(DAY_MS));
    let rest = ms.rem_euclid(DAY_MS);
    let (hour, minute, second, milli) = (rest / 3_600_000, rest / 60_000 % 60, rest / 1000 % 60, rest % 1000);
    let year = if year > 9999 { format!("+{year:06}") } else { format!("{year:04}") };
    format!("{year}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}.{milli:03}Z")
}

fn days_from_civil(year: i64, month: i64, day: i64) -> i64 {
    let year = if month <= 2 { year - 1 } else { year };
    let era = year.div_euclid(400);
    let of_era = year.rem_euclid(400);
    let of_year = (153 * ((month + 9) % 12) + 2) / 5 + day - 1;
    era * 146_097 + of_era * 365 + of_era / 4 - of_era / 100 + of_year - 719_468
}

fn civil_from_days(days: i64) -> (i64, i64, i64) {
    let shifted = days + 719_468;
    let era = shifted.div_euclid(146_097);
    let of_era = shifted.rem_euclid(146_097);
    let year = (of_era - of_era / 1460 + of_era / 36_524 - of_era / 146_096) / 365;
    let of_year = of_era - (365 * year + year / 4 - year / 100);
    let shifted_month = (5 * of_year + 2) / 153;
    let month = if shifted_month < 10 { shifted_month + 3 } else { shifted_month - 9 };
    (year + era * 400 + i64::from(month <= 2), month, of_year - (153 * shifted_month + 2) / 5 + 1)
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
