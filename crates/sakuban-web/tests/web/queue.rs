use std::cell::Cell;
use std::future::Future;
use std::pin::pin;
use std::rc::Rc;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::task::{Context, Poll, Wake, Waker};

use sakuban_web::queue::Queue;

use super::wait;

struct Woken(AtomicUsize);

impl Wake for Woken {
    fn wake(self: Arc<Self>) {
        self.0.fetch_add(1, Ordering::Relaxed);
    }
}

#[test]
fn jobs_come_out_in_the_order_they_went_in() {
    let queue = Queue::default();
    queue.push(1);
    queue.push(2);
    assert!(queue.holds(|job| *job == 2));
    assert_eq!((wait(queue.next()), wait(queue.next())), (1, 2));
    assert!(!queue.holds(|_| true));
}

#[test]
fn a_waiting_worker_is_woken_by_the_next_job() {
    let queue = Queue::default();
    let done = Rc::new(Cell::new(0));
    let woken = Arc::new(Woken(AtomicUsize::new(0)));
    let waker = Waker::from(Arc::clone(&woken));
    let mut cx = Context::from_waker(&waker);
    let mut worker = pin!({
        let (queue, done) = (queue.clone(), Rc::clone(&done));
        async move {
            loop {
                let job: i32 = queue.next().await;
                done.set(job);
            }
        }
    });
    assert_eq!(worker.as_mut().poll(&mut cx), Poll::<()>::Pending);
    queue.push(7);
    assert_eq!((woken.0.load(Ordering::Relaxed), done.get()), (1, 0));
    assert_eq!(worker.as_mut().poll(&mut cx), Poll::Pending);
    assert_eq!(done.get(), 7);
}
