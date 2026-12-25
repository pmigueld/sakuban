use std::cell::RefCell;
use std::collections::VecDeque;
use std::future::poll_fn;
use std::rc::Rc;
use std::task::{Poll, Waker};

pub struct Queue<T> {
    inner: Rc<RefCell<Inner<T>>>,
}

struct Inner<T> {
    items: VecDeque<T>,
    waiting: Option<Waker>,
}

impl<T> Default for Queue<T> {
    fn default() -> Self {
        Self { inner: Rc::new(RefCell::new(Inner { items: VecDeque::new(), waiting: None })) }
    }
}

impl<T> Clone for Queue<T> {
    fn clone(&self) -> Self {
        Self { inner: Rc::clone(&self.inner) }
    }
}

impl<T> Queue<T> {
    pub fn push(&self, item: T) {
        let waiting = {
            let mut inner = self.inner.borrow_mut();
            inner.items.push_back(item);
            inner.waiting.take()
        };
        if let Some(waker) = waiting {
            waker.wake();
        }
    }

    pub fn holds(&self, wanted: impl Fn(&T) -> bool) -> bool {
        self.inner.borrow().items.iter().any(wanted)
    }

    pub async fn next(&self) -> T {
        poll_fn(|cx| {
            let mut inner = self.inner.borrow_mut();
            match inner.items.pop_front() {
                Some(item) => Poll::Ready(item),
                None => {
                    inner.waiting = Some(cx.waker().clone());
                    Poll::Pending
                }
            }
        })
        .await
    }
}
