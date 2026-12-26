use std::hash::{BuildHasher, RandomState};
use std::time::{SystemTime, UNIX_EPOCH};

const DAY_MS: i64 = 86_400_000;

pub fn now_ms() -> i64 {
    millis(SystemTime::now())
}

pub fn millis(time: SystemTime) -> i64 {
    match time.duration_since(UNIX_EPOCH) {
        Ok(since) => i64::try_from(since.as_millis()).unwrap_or(i64::MAX),
        Err(before) => -i64::try_from(before.duration().as_millis()).unwrap_or(i64::MAX),
    }
}

pub fn now() -> String {
    iso(now_ms())
}

pub fn iso(ms: i64) -> String {
    let (day, rest) = (ms.div_euclid(DAY_MS), ms.rem_euclid(DAY_MS));
    let (year, month, date) = date_of(day);
    let (hour, minute, second, milli) = (rest / 3_600_000, rest / 60_000 % 60, rest / 1000 % 60, rest % 1000);
    format!("{year:04}-{month:02}-{date:02}T{hour:02}:{minute:02}:{second:02}.{milli:03}Z")
}

pub fn parse(text: &str) -> Option<i64> {
    let (day, time) = text.split_once(['T', 't', ' ']).map_or((text, None), |(day, time)| (day, Some(time)));
    let [year, month, date] = numbers(day, '-', [4, 2, 2])?;
    if !(1..=12).contains(&month) || !(1..=31).contains(&date) {
        return None;
    }
    Some(day_of(year, month, date) * DAY_MS + time.map_or(Some(0), time_of_day)?)
}

fn numbers<const N: usize>(text: &str, between: char, lengths: [usize; N]) -> Option<[i64; N]> {
    let mut parts = text.split(between);
    let mut found = [0; N];
    for (number, length) in found.iter_mut().zip(lengths) {
        *number = parts.next().filter(|part| part.len() == length && part.bytes().all(|byte| byte.is_ascii_digit()))?.parse().ok()?;
    }
    parts.next().is_none().then_some(found)
}

fn time_of_day(text: &str) -> Option<i64> {
    let zone = text.find(['Z', 'z', '+', '-']).unwrap_or(text.len());
    let (clock, zone) = text.split_at(zone);
    let (clock, fraction) = clock.split_once('.').map_or((clock, None), |(clock, fraction)| (clock, Some(fraction)));
    let [hour, minute, second] = match numbers(clock, ':', [2, 2, 2]) {
        Some(whole) => whole,
        None => numbers(clock, ':', [2, 2]).filter(|_| fraction.is_none()).map(|[hour, minute]| [hour, minute, 0])?,
    };
    let milli = match fraction {
        None => 0,
        Some(digits) if !digits.is_empty() && digits.bytes().all(|byte| byte.is_ascii_digit()) => format!("{digits:0<3}")[..3].parse().ok()?,
        Some(_) => return None,
    };
    let within = hour <= 23 && minute <= 59 && second <= 59;
    within.then_some(hour * 3_600_000 + minute * 60_000 + second * 1000 + milli - offset(zone)?)
}

fn offset(zone: &str) -> Option<i64> {
    let ahead = match zone.chars().next() {
        None | Some('Z' | 'z') if zone.len() <= 1 => return Some(0),
        Some('+') => 1,
        Some('-') => -1,
        _ => return None,
    };
    let zone = &zone[1..];
    let [hours, minutes] = numbers(zone, ':', [2, 2]).or_else(|| {
        let [both] = numbers(zone, ':', [4])?;
        Some([both / 100, both % 100])
    })?;
    (hours <= 23 && minutes <= 59).then_some(ahead * (hours * 60 + minutes) * 60_000)
}

fn date_of(day: i64) -> (i64, i64, i64) {
    let shifted = day + 719_468;
    let era = shifted.div_euclid(146_097);
    let of_era = shifted.rem_euclid(146_097);
    let year_of_era = (of_era - of_era / 1460 + of_era / 36_524 - of_era / 146_096) / 365;
    let of_year = of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let shifted_month = (5 * of_year + 2) / 153;
    let date = of_year - (153 * shifted_month + 2) / 5 + 1;
    let month = if shifted_month < 10 { shifted_month + 3 } else { shifted_month - 9 };
    (year_of_era + era * 400 + i64::from(month <= 2), month, date)
}

fn day_of(year: i64, month: i64, date: i64) -> i64 {
    let year = year - i64::from(month <= 2);
    let era = year.div_euclid(400);
    let year_of_era = year.rem_euclid(400);
    let shifted_month = if month > 2 { month - 3 } else { month + 9 };
    let of_year = (153 * shifted_month + 2) / 5 + date - 1;
    era * 146_097 + year_of_era * 365 + year_of_era / 4 - year_of_era / 100 + of_year - 719_468
}

pub fn random_bytes<const N: usize>() -> [u8; N] {
    let mut bytes = [0; N];
    for chunk in bytes.chunks_mut(8) {
        let drawn = RandomState::new().hash_one(now_ms()).to_le_bytes();
        chunk.copy_from_slice(&drawn[..chunk.len()]);
    }
    bytes
}

pub fn uuid() -> String {
    let mut bytes = random_bytes::<16>();
    bytes[6] = bytes[6] & 0x0f | 0x40;
    bytes[8] = bytes[8] & 0x3f | 0x80;
    let hex: String = bytes.iter().map(|byte| format!("{byte:02x}")).collect();
    format!("{}-{}-{}-{}-{}", &hex[..8], &hex[8..12], &hex[12..16], &hex[16..20], &hex[20..])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn times_are_written_the_way_the_old_program_wrote_them_and_read_back() {
        for (ms, text) in [
            (0, "1970-01-01T00:00:00.000Z"),
            (951_782_400_000, "2000-02-29T00:00:00.000Z"),
            (1_798_761_599_999, "2026-12-31T23:59:59.999Z"),
            (4_107_542_400_000, "2100-03-01T00:00:00.000Z"),
            (-1, "1969-12-31T23:59:59.999Z"),
        ] {
            assert_eq!(iso(ms), text);
            assert_eq!(parse(text), Some(ms));
        }
    }

    #[test]
    fn a_time_with_an_offset_or_without_every_part_is_the_moment_it_names() {
        let moment = 1_798_194_030_000;
        for (text, ms) in [
            ("2026-12-25T10:20:30Z", moment),
            ("2026-12-25 10:20:30Z", moment),
            ("2026-12-25T10:20:30", moment),
            ("2026-12-25T18:20:30+08:00", moment),
            ("2026-12-25T04:50:30.5-0530", moment + 500),
            ("2026-12-25T10:20:30.123456Z", moment + 123),
            ("2026-12-25T10:20Z", moment - 30_000),
            ("2026-12-26T00:20:30+14:00", moment),
            ("2026-12-25", 1_798_156_800_000),
        ] {
            assert_eq!(parse(text), Some(ms), "{text}");
        }
        for wrong in [
            "",
            "2026-13-25T10:20:30Z",
            "2026-12-25T",
            "2026-12-25T10Z",
            "2026-12-25T10:20:30.Z",
            "2026-12-25T10:20:30+1:00",
            "2026-12-25T10:20:30ZZ",
            "2026-12-25T10:20:30+",
            "2026-12-25T10:20:30+é",
            "2026-12-25T24:20:30Z",
            "no time at all here",
        ] {
            assert_eq!(parse(wrong), None, "{wrong}");
        }
    }

    #[test]
    fn a_uuid_has_its_version_and_does_not_repeat() {
        let (one, other) = (uuid(), uuid());
        assert_ne!(one, other);
        assert_eq!((one.len(), &one[14..15]), (36, "4"));
        assert!(matches!(&one[19..20], "8" | "9" | "a" | "b"));
    }
}
