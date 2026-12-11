//! Epoch-ordered OS sleep-inhibition controller tied to active Host work.

use std::sync::{Arc, Mutex};

use crate::power::{KeepAwakeBackend, KeepAwakeGuard, PowerError};

use super::config::PowerErrorCallback;

struct PowerControllerState {
    closed_through: u64,
    busy: bool,
    transition_seq: u64,
    guard: Option<Box<dyn KeepAwakeGuard>>,
    last_error: Option<PowerError>,
}

pub(super) struct KeepAwakeController {
    backend: Arc<dyn KeepAwakeBackend>,
    on_error: PowerErrorCallback,
    who: String,
    reason: String,
    state: Mutex<PowerControllerState>,
}

impl KeepAwakeController {
    pub(super) fn new(
        backend: Arc<dyn KeepAwakeBackend>,
        on_error: PowerErrorCallback,
        who: String,
        reason: String,
    ) -> Self {
        Self {
            backend,
            on_error,
            who,
            reason,
            state: Mutex::new(PowerControllerState {
                closed_through: 0,
                busy: false,
                transition_seq: 0,
                guard: None,
                last_error: None,
            }),
        }
    }

    pub(super) fn sync_for_run(&self, run_id: u64, want_busy: bool) {
        let seq = {
            let mut st = self.state.lock().expect("power controller lock poisoned");
            if run_id <= st.closed_through {
                return;
            }
            if want_busy {
                if st.busy {
                    return;
                }
                st.busy = true;
                st.transition_seq = st.transition_seq.saturating_add(1);
                st.transition_seq
            } else {
                if !st.busy && st.guard.is_none() {
                    return;
                }
                st.busy = false;
                st.transition_seq = st.transition_seq.saturating_add(1);
                let old = st.guard.take();
                drop(st);
                drop(old);
                return;
            }
        };

        let result = self.backend.acquire(&self.who, &self.reason);
        let mut drop_stale: Option<Box<dyn KeepAwakeGuard>> = None;
        let mut notify_err: Option<PowerError> = None;
        {
            let mut st = self.state.lock().expect("power controller lock poisoned");
            let still_current = run_id > st.closed_through && st.busy && st.transition_seq == seq;
            match result {
                Ok(guard) => {
                    if still_current {
                        drop_stale = st.guard.replace(guard);
                        st.last_error = None;
                    } else {
                        drop_stale = Some(guard);
                    }
                }
                Err(err) => {
                    if still_current {
                        st.last_error = Some(err.clone());
                        notify_err = Some(err);
                    }
                }
            }
        }
        drop(drop_stale);
        if let Some(err) = notify_err {
            (self.on_error)(err);
        }
    }

    pub(super) fn release_through(&self, epoch: u64) {
        let old = {
            let mut st = self.state.lock().expect("power controller lock poisoned");
            st.closed_through = st.closed_through.max(epoch);
            st.busy = false;
            st.transition_seq = st.transition_seq.saturating_add(1);
            st.guard.take()
        };
        drop(old);
    }

    pub(super) fn last_error(&self) -> Option<PowerError> {
        self.state
            .lock()
            .expect("power controller lock poisoned")
            .last_error
            .clone()
    }
}
