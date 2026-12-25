use std::collections::HashMap;
use std::sync::{Arc, Condvar, LazyLock, Mutex, PoisonError};

static LOCKS: LazyLock<Mutex<HashMap<String, Arc<Line>>>> = LazyLock::new(Mutex::default);

#[derive(Default)]
struct Line {
    counter: Mutex<Counter>,
    moved: Condvar,
}

#[derive(Default)]
struct Counter {
    next_ticket: u64,
    serving: u64,
}

struct Turn<'a> {
    key: &'a str,
    line: Arc<Line>,
}

impl<'a> Turn<'a> {
    fn wait(key: &'a str) -> Self {
        let (line, ticket) = {
            let mut locks = LOCKS.lock().unwrap_or_else(PoisonError::into_inner);
            let line = locks.entry(key.to_owned()).or_default().clone();
            let mut counter = line.counter.lock().unwrap_or_else(PoisonError::into_inner);
            let ticket = counter.next_ticket;
            counter.next_ticket += 1;
            drop(counter);
            (line, ticket)
        };
        let counter = line.counter.lock().unwrap_or_else(PoisonError::into_inner);
        drop(line.moved.wait_while(counter, |counter| counter.serving != ticket).unwrap_or_else(PoisonError::into_inner));
        Self { key, line }
    }
}

impl Drop for Turn<'_> {
    fn drop(&mut self) {
        let mut locks = LOCKS.lock().unwrap_or_else(PoisonError::into_inner);
        let mut counter = self.line.counter.lock().unwrap_or_else(PoisonError::into_inner);
        counter.serving += 1;
        if counter.serving == counter.next_ticket {
            locks.remove(self.key);
        }
        self.line.moved.notify_all();
    }
}

pub fn serial<T>(key: &str, task: impl FnOnce() -> T) -> T {
    let _turn = Turn::wait(key);
    task()
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicUsize, Ordering};

    use super::*;

    fn waiting(key: &str) -> usize {
        LOCKS.lock().unwrap().get(key).map_or(0, |lock| Arc::strong_count(lock) - 2)
    }

    #[test]
    fn tasks_under_one_key_never_overlap_and_the_key_is_forgotten_afterwards() {
        static INSIDE: AtomicUsize = AtomicUsize::new(0);
        std::thread::scope(|scope| {
            for _ in 0..8 {
                scope.spawn(|| {
                    serial("overlap", || {
                        assert_eq!(INSIDE.fetch_add(1, Ordering::SeqCst), 0);
                        std::thread::yield_now();
                        INSIDE.fetch_sub(1, Ordering::SeqCst);
                    });
                });
            }
        });
        assert!(!LOCKS.lock().unwrap().contains_key("overlap"));
    }

    #[test]
    fn tasks_under_one_key_run_in_the_order_they_came() {
        for _ in 0..20 {
            let order = Mutex::new(Vec::new());
            std::thread::scope(|scope| {
                serial("order", || {
                    for at in 0..12 {
                        let order = &order;
                        scope.spawn(move || serial("order", || order.lock().unwrap().push(at)));
                        while waiting("order") < at + 1 {
                            std::thread::yield_now();
                        }
                    }
                });
                for at in 12..40 {
                    serial("order", || order.lock().unwrap().push(at));
                }
            });
            assert_eq!(*order.lock().unwrap(), (0..40).collect::<Vec<usize>>());
        }
    }

    #[test]
    fn a_task_that_panics_does_not_block_the_next_one() {
        let _ = std::panic::catch_unwind(|| serial("panics", || panic!("on purpose")));
        assert_eq!(serial("panics", || 7), 7);
    }
}
