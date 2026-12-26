use rune::time::LocalTime;

const MONTHS: [&str; 12] = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

pub fn parse_time(iso: &str) -> Option<i64> {
    let (date, time) = match iso.split_once(['T', ' ']) {
        Some((date, time)) => (date, Some(time)),
        None => (iso, None),
    };
    let day = days_from(date)?;
    let Some(time) = time else { return Some(day * 86_400_000) };
    let zone = time.find(['Z', '+', '-']).unwrap_or(time.len());
    let (clock, zone) = time.split_at(zone);
    let ms = day * 86_400_000 + clock_ms(clock)?;
    let offset_minutes = match zone.split_at_checked(1) {
        None => i64::from(LocalTime::at(ms).offset) / 60,
        Some(("Z", "")) => 0,
        Some((sign, away)) => {
            let (hours, minutes) = away.split_once(':').or_else(|| away.split_at_checked(2))?;
            let away = number(hours, 2)? * 60 + number(minutes, 2)?;
            if sign == "-" { -away } else { away }
        }
    };
    Some(ms - offset_minutes * 60_000)
}

fn number(digits: &str, length: usize) -> Option<i64> {
    (digits.len() == length && digits.bytes().all(|digit| digit.is_ascii_digit())).then(|| digits.parse().ok())?
}

fn days_from(date: &str) -> Option<i64> {
    let mut parts = date.split('-');
    let (year, month, day) = (number(parts.next()?, 4)?, number(parts.next()?, 2)?, number(parts.next()?, 2)?);
    let leap = year % 4 == 0 && (year % 100 != 0 || year % 400 == 0);
    let last = match month {
        2 if leap => 29,
        2 => 28,
        4 | 6 | 9 | 11 => 30,
        1..=12 => 31,
        _ => return None,
    };
    if parts.next().is_some() || !(1..=last).contains(&day) {
        return None;
    }
    let shifted = year - i64::from(month <= 2);
    let day_of_year = (153 * ((month + 9) % 12) + 2) / 5 + day - 1;
    let era = shifted.div_euclid(400);
    let year_of_era = shifted.rem_euclid(400);
    Some(era * 146_097 + year_of_era * 365 + year_of_era / 4 - year_of_era / 100 + day_of_year - 719_468)
}

fn clock_ms(clock: &str) -> Option<i64> {
    let mut parts = clock.split(':');
    let (hour, minute) = (number(parts.next()?, 2)?, number(parts.next()?, 2)?);
    let (second, fraction) = parts.next().map_or(("00", ""), |seconds| seconds.split_once('.').unwrap_or((seconds, "")));
    let second = number(second, 2)?;
    if parts.next().is_some() || hour > 23 || minute > 59 || second > 59 || !fraction.bytes().all(|digit| digit.is_ascii_digit()) {
        return None;
    }
    let ms: i64 = format!("{fraction:0<3}")[..3].parse().ok()?;
    Some(((hour * 60 + minute) * 60 + second) * 1000 + ms)
}

pub fn iso_time(ms: i64) -> String {
    let at = LocalTime::at_offset(ms, 0);
    format!("{:04}-{:02}-{:02}T{:02}:{:02}:{:02}.{:03}Z", at.year, at.month, at.day, at.hour, at.minute, at.second, ms.rem_euclid(1000))
}

fn to_fixed(value: f64, digits: usize) -> String {
    let exact = format!("{value:.60}");
    let cut = exact.len() - 60 + digits;
    let up = exact.as_bytes()[cut] >= b'5';
    let whole: u128 = exact[..cut].replace('.', "").parse().unwrap_or_default();
    let shown = format!("{:0>1$}", whole + u128::from(up), digits + 1);
    let (whole, fraction) = shown.split_at(shown.len() - digits);
    if digits == 0 { whole.into() } else { format!("{whole}.{fraction}") }
}

fn without_trailing_zeros(text: &str) -> &str {
    if text.contains('.') { text.trim_end_matches('0').trim_end_matches('.') } else { text }
}

pub fn format_tokens(value: Option<u64>) -> String {
    let short = |scaled: f64, digits: usize, unit: &str| {
        let digits = if scaled >= 100.0 { 0 } else { digits };
        format!("{}{unit}", without_trailing_zeros(&to_fixed(scaled, digits)))
    };
    match value {
        None => "—".into(),
        Some(value) if value < 1000 => value.to_string(),
        Some(value) if value < 1_000_000 => short(value as f64 / 1000.0, 1, "k"),
        Some(value) => short(value as f64 / 1_000_000.0, 2, "M"),
    }
}

pub fn format_exact(value: Option<u64>) -> String {
    let Some(value) = value else { return "not reported".into() };
    let digits = value.to_string();
    let mut shown = String::with_capacity(digits.len() * 4 / 3);
    for (at, digit) in digits.chars().enumerate() {
        if at > 0 && (digits.len() - at).is_multiple_of(3) {
            shown.push(',');
        }
        shown.push(digit);
    }
    shown
}

pub fn format_cost(usd: Option<f64>) -> String {
    match usd {
        Some(usd) if !usd.is_finite() => "—".into(),
        None => "—".into(),
        Some(0.0) => "$0".into(),
        Some(usd) if usd < 0.01 => "<$0.01".into(),
        Some(usd) if usd >= 1e21 => format!("${}", format!("{usd:e}").replace('e', "e+")),
        Some(usd) => format!("${}", to_fixed(usd, if usd < 10.0 { 2 } else { usize::from(usd < 100.0) })),
    }
}

pub fn format_duration(ms: Option<i64>) -> String {
    let Some(ms) = ms.filter(|ms| *ms >= 0) else { return "—".into() };
    let seconds = ms.saturating_add(500) / 1000;
    let minutes = seconds / 60;
    match (seconds, minutes) {
        (..60, _) => format!("{seconds}s"),
        (_, ..60) => format!("{minutes}m {:02}s", seconds % 60),
        _ => format!("{}h {}m", minutes / 60, minutes % 60),
    }
}

pub fn format_ago(iso: Option<&str>, now_ms: i64) -> String {
    let Some(then) = iso.and_then(parse_time) else { return "—".into() };
    let seconds = ((now_ms - then + 500).div_euclid(1000)).max(0);
    let minutes = (seconds + 30) / 60;
    let hours = (minutes + 30) / 60;
    let days = (hours + 12) / 24;
    match (seconds, minutes, hours, days) {
        (..45, ..) => "just now".into(),
        (_, ..60, ..) => format!("{minutes} min ago"),
        (_, _, ..24, _) => format!("{hours} h ago"),
        (.., ..30) => format!("{days} d ago"),
        _ => date_text(&LocalTime::at(then)),
    }
}

pub fn format_date_time(iso: Option<&str>) -> String {
    iso.and_then(parse_time).map_or_else(|| "—".into(), |then| date_time_text(&LocalTime::at(then)))
}

fn month(at: &LocalTime) -> &'static str {
    MONTHS[(at.month as usize - 1) % 12]
}

pub fn date_text(at: &LocalTime) -> String {
    format!("{} {}, {}", month(at), at.day, at.year)
}

pub fn date_time_text(at: &LocalTime) -> String {
    let half = if at.hour < 12 { "AM" } else { "PM" };
    format!("{} {}, {:02}:{:02} {half}", month(at), at.day, (at.hour + 11) % 12 + 1, at.minute)
}

pub fn plural(count: usize, singular: &str) -> String {
    plural_as(count, singular, &format!("{singular}s"))
}

pub fn plural_as(count: usize, singular: &str, plural_form: &str) -> String {
    format!("{count} {}", if count == 1 { singular } else { plural_form })
}
