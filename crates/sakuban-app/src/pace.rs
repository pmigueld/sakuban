use std::time::{Duration, Instant};

pub const REST: Duration = Duration::from_millis(100);

#[derive(Clone, Copy, Debug)]
struct TooMany {
    turns: u32,
    within: Duration,
}

const AT_FIRST: TooMany = TooMany { turns: 200, within: Duration::from_millis(100) };
const AFTER_A_REST: TooMany = TooMany { turns: 8, within: Duration::from_millis(4) };

#[derive(Clone, Copy, Debug)]
struct Count {
    since: Instant,
    turns: u32,
    limit: TooMany,
}

#[derive(Clone, Copy, Debug, Default)]
pub struct Pace(Option<Count>);

impl Pace {
    pub fn turn(&mut self, clock: impl Fn() -> Instant, rest: impl FnOnce(Duration)) {
        let now = clock();
        let count = self.0.filter(|count| now.duration_since(count.since) < count.limit.within);
        let mut count = count.unwrap_or(Count { since: now, turns: 0, limit: AT_FIRST });
        count.turns += 1;
        if count.turns >= count.limit.turns {
            rest(REST);
            count = Count { since: clock(), turns: 0, limit: AFTER_A_REST };
        }
        self.0 = Some(count);
    }
}
