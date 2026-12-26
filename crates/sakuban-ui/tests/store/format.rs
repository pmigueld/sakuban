use rune::time::LocalTime;
use sakuban_ui::store::format::*;

use crate::support::Chance;

#[test]
fn tokens_are_shown_in_full_then_in_thousands_then_in_millions() {
    for (value, shown) in [
        (0, "0"),
        (999, "999"),
        (1000, "1k"),
        (1250, "1.3k"),
        (1450, "1.4k"),
        (99_949, "99.9k"),
        (99_960, "100k"),
        (100_499, "100k"),
        (999_999, "1000k"),
        (1_000_000, "1M"),
        (1_500_000, "1.5M"),
        (1_234_567, "1.23M"),
        (123_456_789, "123M"),
    ] {
        assert_eq!(format_tokens(Some(value)), shown, "{value}");
    }
    assert_eq!(format_tokens(None), "—");
}

#[test]
fn an_exact_count_groups_its_digits_or_says_it_was_not_reported() {
    assert_eq!(format_exact(None), "not reported");
    for (value, shown) in [(0, "0"), (999, "999"), (1234, "1,234"), (1_000_000, "1,000,000")] {
        assert_eq!(format_exact(Some(value)), shown);
    }
}

#[test]
fn a_cost_starts_with_a_dollar_sign_and_loses_digits_as_it_grows() {
    assert_eq!(format_cost(None), "—");
    for (usd, shown) in [
        (0.0, "$0"),
        (0.004, "<$0.01"),
        (0.01, "$0.01"),
        (0.125, "$0.13"),
        (1.005, "$1.00"),
        (9.999, "$10.00"),
        (10.25, "$10.3"),
        (99.94, "$99.9"),
        (100.5, "$101"),
    ] {
        assert_eq!(format_cost(Some(usd)), shown, "{usd}");
    }
}

#[test]
fn a_duration_is_whole_seconds_minutes_or_hours_and_never_negative() {
    assert_eq!(format_duration(None), "—");
    assert_eq!(format_duration(Some(-1)), "—");
    for (ms, shown) in
        [(0, "0s"), (499, "0s"), (500, "1s"), (59_499, "59s"), (59_500, "1m 00s"), (61_000, "1m 01s"), (3_600_000, "1h 0m"), (90_000_000, "25h 0m")]
    {
        assert_eq!(format_duration(Some(ms)), shown, "{ms}");
    }
}

#[test]
fn times_are_read_as_the_agents_and_git_write_them() {
    assert_eq!(parse_time("1970-01-01T00:00:01.500Z"), Some(1500));
    assert_eq!(parse_time("2026-11-14T01:00:00.000Z"), Some(1_794_618_000_000));
    assert_eq!(parse_time("2026-11-14T03:00:00+02:00"), Some(1_794_618_000_000));
    assert_eq!(parse_time("2026-11-13T20:30:00-04:30"), Some(1_794_618_000_000));
    assert_eq!(parse_time("2024-02-29T00:00:00Z"), Some(1_709_164_800_000));
    assert_eq!(parse_time("2026-11-14"), Some(1_794_614_400_000));
    for not_a_time in ["", "not a date", "x", "2026-13-01T00:00:00Z", "2026-02-30T00:00:00Z", "2026-11-14T25:00:00Z", "2026-11-14T01:00:00+0"] {
        assert_eq!(parse_time(not_a_time), None, "{not_a_time}");
    }
}

#[test]
fn every_moment_reads_back_as_it_was_written() {
    Chance::each(300, |chance| {
        let ms = (chance.next() % 4_102_444_800_000) as i64;
        assert_eq!(parse_time(&iso_time(ms)), Some(ms));
    });
}

#[test]
fn how_long_ago_is_told_in_the_largest_unit_that_fits() {
    let now = parse_time("2026-11-14T12:00:00Z").unwrap();
    let ago = |seconds: i64| format_ago(Some(&iso_time(now - seconds * 1000)), now);
    for (seconds, shown) in [
        (-30, "just now"),
        (0, "just now"),
        (44, "just now"),
        (45, "1 min ago"),
        (89, "1 min ago"),
        (90, "2 min ago"),
        (59 * 60, "59 min ago"),
        (60 * 60, "1 h ago"),
        (23 * 3600, "23 h ago"),
        (24 * 3600, "1 d ago"),
        (29 * 86_400, "29 d ago"),
    ] {
        assert_eq!(ago(seconds), shown, "{seconds}");
    }
    assert_eq!(format_ago(None, now), "—");
    assert_eq!(format_ago(Some("not a date"), now), "—");
    let old = parse_time("2026-09-03T12:00:00Z").unwrap();
    assert_eq!(format_ago(Some("2026-09-03T12:00:00Z"), now), date_text(&LocalTime::at(old)));
}

#[test]
fn a_date_and_a_time_are_written_the_american_way() {
    let day = parse_time("2026-11-04").unwrap();
    let at = |hour: i64, minute: i64| LocalTime::at_offset(day + (hour * 60 + minute) * 60_000, 0);
    assert_eq!(date_text(&at(0, 0)), "Nov 4, 2026");
    assert_eq!(date_time_text(&at(0, 5)), "Nov 4, 12:05 AM");
    assert_eq!(date_time_text(&at(9, 30)), "Nov 4, 09:30 AM");
    assert_eq!(date_time_text(&at(12, 0)), "Nov 4, 12:00 PM");
    assert_eq!(date_time_text(&at(23, 59)), "Nov 4, 11:59 PM");
    assert_eq!(format_date_time(None), "—");
    assert_eq!(format_date_time(Some("not a date")), "—");
}

#[test]
fn a_count_takes_its_plural() {
    assert_eq!(plural(1, "run"), "1 run");
    assert_eq!(plural(2, "run"), "2 runs");
    assert_eq!(plural(0, "run"), "0 runs");
    assert_eq!(plural_as(2, "box", "boxes"), "2 boxes");
}

#[test]
fn a_number_no_agent_should_report_is_shown_without_harm() {
    let costs = [
        (f64::INFINITY, "—"),
        (f64::NEG_INFINITY, "—"),
        (f64::NAN, "—"),
        (1e308, "$1e+308"),
        (1.5e21, "$1.5e+21"),
        (999_999_999_999_999_900_000.0, "$999999999999999868928"),
        (123_456.7, "$123457"),
    ];
    for (usd, shown) in costs {
        assert_eq!(format_cost(Some(usd)), shown, "{usd}");
    }
    assert_eq!(format_tokens(Some(u64::MAX)), "18446744073710M");
    assert!(format_duration(Some(i64::MAX)).ends_with('m'));
}
