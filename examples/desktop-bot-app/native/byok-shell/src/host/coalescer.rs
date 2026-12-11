//! Trailing burst coalescer for Host state-changed notifications.

use std::sync::{Arc, Condvar, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

type HintCallback = Box<dyn Fn() + Send + Sync>;

/// Coalesces bursts of Host state pushes into a single trailing notification (`50ms` default).
pub struct StateHintCoalescer {
    window: Duration,
    inner: Arc<CoalescerInner>,
    worker: Option<JoinHandle<()>>,
}

struct CoalescerInner {
    state: Mutex<CoalescerState>,
    cv: Condvar,
}

struct CoalescerState {
    deadline: Option<Instant>,
    closed: bool,
}

impl StateHintCoalescer {
    /// Creates a coalescer firing `send` at most once per `window` burst on a dedicated OS thread.
    pub fn new<F>(window: Duration, send: F) -> Self
    where
        F: Fn() + Send + Sync + 'static,
    {
        let inner = Arc::new(CoalescerInner {
            state: Mutex::new(CoalescerState {
                deadline: None,
                closed: false,
            }),
            cv: Condvar::new(),
        });
        let worker_inner = Arc::clone(&inner);
        let send: HintCallback = Box::new(send);
        let worker = thread::Builder::new()
            .name("byok-state-hint".to_owned())
            .spawn(move || {
                let mut guard = worker_inner.state.lock().expect("hint lock poisoned");
                loop {
                    if guard.closed {
                        return;
                    }
                    match guard.deadline {
                        None => {
                            guard = worker_inner.cv.wait(guard).expect("hint lock poisoned");
                        }
                        Some(at) => {
                            let now = Instant::now();
                            if now >= at {
                                guard.deadline = None;
                                drop(guard);
                                send();
                                guard = worker_inner.state.lock().expect("hint lock poisoned");
                            } else {
                                let (next, _) = worker_inner
                                    .cv
                                    .wait_timeout(guard, at.saturating_duration_since(now))
                                    .expect("hint lock poisoned");
                                guard = next;
                            }
                        }
                    }
                }
            })
            .expect("spawn state-hint thread");

        Self {
            window,
            inner,
            worker: Some(worker),
        }
    }

    /// Schedules a trailing hint if none is currently armed for this burst (`window` ms).
    pub fn trigger(&self) {
        let mut guard = self.inner.state.lock().expect("hint lock poisoned");
        if guard.closed {
            return;
        }
        if guard.deadline.is_none() {
            guard.deadline = Some(Instant::now() + self.window);
            self.inner.cv.notify_one();
        }
    }
}

impl Drop for StateHintCoalescer {
    fn drop(&mut self) {
        {
            let mut guard = self.inner.state.lock().expect("hint lock poisoned");
            guard.closed = true;
            guard.deadline = None;
            self.inner.cv.notify_all();
        }
        if let Some(worker) = self.worker.take() {
            let _ = worker.join();
        }
    }
}
