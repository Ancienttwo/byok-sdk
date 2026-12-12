use std::fs;
use std::path::{Path, PathBuf};
use std::pin::pin;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::task::{Context, Poll, Waker};
use std::time::{Duration, Instant};

use nsh_core::element::declarations;
use nsh_core::prelude::*;

mod bridge;
mod quit;
mod recovery_dialogs;
mod recovery_handover;
mod restart_guard;

struct TestTempDir(PathBuf);

impl TestTempDir {
    fn new(prefix: &str) -> Self {
        static NEXT_ID: AtomicUsize = AtomicUsize::new(1);
        let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!("{prefix}-{}-{id}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("create temp test dir");
        Self(dir)
    }

    fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TestTempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn wait_until(timeout: Duration, mut predicate: impl FnMut() -> bool) -> bool {
    let deadline = Instant::now() + timeout;
    while Instant::now() < deadline {
        if predicate() {
            return true;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    predicate()
}

fn poll_ready<F: std::future::Future>(fut: F) -> F::Output {
    let mut fut = pin!(fut);
    let waker = Waker::noop();
    let mut cx = Context::from_waker(waker);
    match fut.as_mut().poll(&mut cx) {
        Poll::Ready(out) => out,
        Poll::Pending => panic!("expected immediately ready future in unit test"),
    }
}

fn count_nonempty_lines(path: &Path) -> usize {
    fs::read_to_string(path)
        .map(|text| text.lines().filter(|line| !line.is_empty()).count())
        .unwrap_or(0)
}

#[test]
fn declarations_have_zero_undocumented_symbols() {
    let reg = crate::registry();
    assert!(
        reg.undocumented().is_empty(),
        "undocumented exports: {:?}",
        reg.undocumented()
    );
    let dts = declarations(&reg, &[]);
    for expected in [
        "export interface ByokShellModule",
        "export declare const ByokShell: ByokShellModule;",
        "call(method: string, params?: unknown | null): Promise<unknown>;",
        "start(appVersion?: string | null): unknown;",
        "restart(): Promise<void>;",
        "installQuitHooks(): () => void;",
        "requestQuit(): void;",
        "bridgeVersion(): number;",
        "autoUpdate(): boolean;",
        "setAutoUpdate(enabled: boolean): boolean;",
    ] {
        assert!(dts.contains(expected), "missing `{expected}` in:\n{dts}");
    }
}

#[test]
fn start_rejects_missing_build_version() {
    let error = crate::ByokShell::start(None, System::default())
        .expect_err("starting the Host requires a build version");
    assert_eq!(error.code(), Some("invalid_params"));
}
