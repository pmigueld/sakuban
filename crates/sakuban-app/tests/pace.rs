use std::cell::Cell;
use std::time::{Duration, Instant};

use sakuban_app::pace::{Pace, REST};

const MICROS: fn(u64) -> Duration = Duration::from_micros;
const LATE: Duration = Duration::from_millis(5);
const COLD: Duration = Duration::from_millis(1);

fn turning(pace: &mut Pace, now: &mut Instant, turns: usize, apart: Duration) -> Duration {
    let (clock, rested) = (Cell::new(*now), Cell::new(Duration::ZERO));
    for _ in 0..turns {
        let before = rested.get();
        pace.turn(
            || clock.get(),
            |rest| {
                clock.set(clock.get() + rest + LATE);
                rested.set(rested.get() + rest + LATE);
            },
        );
        clock.set(clock.get() + apart + if rested.get() > before { COLD } else { Duration::ZERO });
    }
    *now = clock.get();
    rested.get()
}

#[test]
fn a_window_that_draws_or_follows_a_fast_mouse_never_rests() {
    let (mut pace, mut now) = (Pace::default(), Instant::now());
    for apart in [MICROS(16_667), MICROS(8_333), MICROS(4_167), MICROS(1_000)] {
        assert_eq!(turning(&mut pace, &mut now, 5_000, apart), Duration::ZERO, "{apart:?} apart");
    }
    for _ in 0..50 {
        assert_eq!(turning(&mut pace, &mut now, 100, MICROS(11)), Duration::ZERO, "a short burst");
        now += Duration::from_millis(200);
    }
}

#[test]
fn a_window_that_turns_without_end_spends_nearly_all_its_time_at_rest() {
    for apart in [MICROS(11), MICROS(200)] {
        let (mut pace, start) = (Pace::default(), Instant::now());
        let mut now = start;
        let rested = turning(&mut pace, &mut now, 10_000, apart);
        let busy = (now - start) - rested;
        assert!(rested > busy * 30, "{apart:?} apart: rested {rested:?}, busy {busy:?}");
    }
}

#[test]
fn a_window_that_has_calmed_down_is_not_slowed_any_more() {
    let (mut pace, mut now) = (Pace::default(), Instant::now());
    assert!(turning(&mut pace, &mut now, 1_000, MICROS(11)) > REST);
    assert!(turning(&mut pace, &mut now, 5_000, MICROS(1_000)) <= REST + LATE, "a fast mouse");
    assert_eq!(turning(&mut pace, &mut now, 1_000, MICROS(8_333)), Duration::ZERO);
    assert_eq!(turning(&mut pace, &mut now, 100, MICROS(11)), Duration::ZERO);
}
