use std::collections::HashMap;
use std::sync::{Arc, LazyLock, Mutex, PoisonError};

static LOCKS: LazyLock<Mutex<HashMap<String, Arc<Mutex<()>>>>> = LazyLock::new(Mutex::default);

pub fn serial<T>(key: &str, task: impl FnOnce() -> T) -> T {
    let lock = LOCKS.lock().unwrap_or_else(PoisonError::into_inner).entry(key.to_owned()).or_default().clone();
    let held = lock.lock().unwrap_or_else(PoisonError::into_inner);
    let result = task();
    drop(held);
    let mut locks = LOCKS.lock().unwrap_or_else(PoisonError::into_inner);
    if Arc::strong_count(&lock) == 2 {
        locks.remove(key);
    }
    result
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicUsize, Ordering};

    use super::*;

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
    fn a_task_that_panics_does_not_block_the_next_one() {
        let _ = std::panic::catch_unwind(|| serial("panics", || panic!("on purpose")));
        assert_eq!(serial("panics", || 7), 7);
    }
}
