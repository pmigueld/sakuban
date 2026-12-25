use std::sync::{Arc, Mutex, OnceLock, PoisonError};
use std::time::{Duration, Instant};

struct Answer<K, V> {
    key: K,
    asked: Instant,
    value: Arc<OnceLock<V>>,
}

pub(crate) struct Remembered<K, V> {
    answers: Mutex<Vec<Answer<K, V>>>,
    lasts: Duration,
}

impl<K: PartialEq, V: Clone> Remembered<K, V> {
    pub(crate) const fn new(lasts: Duration) -> Self {
        Self { answers: Mutex::new(Vec::new()), lasts }
    }

    pub(crate) fn answer(&self, key: K, worth_keeping: impl Fn(&V) -> bool, ask: impl FnOnce() -> V) -> V {
        let value = self.slot(key);
        let answer = value.get_or_init(ask).clone();
        if !worth_keeping(&answer) {
            self.with(|answers| answers.retain(|known| !Arc::ptr_eq(&known.value, &value)));
        }
        answer
    }

    pub(crate) fn forget(&self) {
        self.with(Vec::clear);
    }

    fn slot(&self, key: K) -> Arc<OnceLock<V>> {
        self.with(|answers| {
            answers.retain(|known| known.asked.elapsed() < self.lasts);
            if let Some(known) = answers.iter().find(|known| known.key == key) {
                return known.value.clone();
            }
            let value = Arc::new(OnceLock::new());
            answers.push(Answer { key, asked: Instant::now(), value: value.clone() });
            value
        })
    }

    fn with<T>(&self, change: impl FnOnce(&mut Vec<Answer<K, V>>) -> T) -> T {
        change(&mut self.answers.lock().unwrap_or_else(PoisonError::into_inner))
    }
}

#[cfg(test)]
mod tests {
    use std::cell::Cell;
    use std::sync::atomic::{AtomicUsize, Ordering};

    use super::*;

    const LONG: Duration = Duration::from_secs(600);

    #[test]
    fn an_answer_is_kept_per_key_until_it_is_old_or_forgotten() {
        let asked = Cell::new(0);
        let ask = |answers: &Remembered<&str, usize>, key| {
            answers.answer(
                key,
                |_| true,
                || {
                    asked.set(asked.get() + 1);
                    asked.get()
                },
            )
        };
        let answers = Remembered::new(LONG);
        assert_eq!([ask(&answers, "a"), ask(&answers, "a"), ask(&answers, "b"), ask(&answers, "a")], [1, 1, 2, 1]);
        answers.forget();
        assert_eq!(ask(&answers, "a"), 3);
        let short = Remembered::new(Duration::ZERO);
        assert_eq!([ask(&short, "a"), ask(&short, "a")], [4, 5]);
    }

    #[test]
    fn an_answer_not_worth_keeping_is_asked_again() {
        let answers = Remembered::new(LONG);
        let ask = |value: &'static str| answers.answer((), |answer| *answer != "failed", || value);
        assert_eq!([ask("failed"), ask("fine"), ask("failed")], ["failed", "fine", "fine"]);
    }

    #[test]
    fn callers_at_the_same_time_share_one_question() {
        let (answers, asked) = (Remembered::new(LONG), AtomicUsize::new(0));
        std::thread::scope(|scope| {
            for _ in 0..8 {
                scope.spawn(|| {
                    let ask = || {
                        std::thread::sleep(Duration::from_millis(20));
                        asked.fetch_add(1, Ordering::SeqCst) + 1
                    };
                    assert_eq!(answers.answer((), |_| true, ask), 1);
                });
            }
        });
    }
}
