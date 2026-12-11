use std::fs;
use std::path::{Path, PathBuf};
use std::pin::pin;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::task::{Context, Poll, Waker};
use std::time::Duration;

use byok_shell::{
    BridgeContract, HostCommandSpec, MaintenanceLock, QuitOutcome, SupervisedHostState,
};
use nsh_core::JsonValue;
use nsh_core::element::{AlertDialogRequest, DialogButtonStyle, DialogReply};

use crate::bridge::{execute_restore_sync, execute_start_fresh_sync, finish_recovery_call};
use crate::quit::{drain_for_quit_with, should_call_desktop_quit};
use crate::supervisor::{EventHub, ShellEvent, build_runtime_shell, restart_shell_sync};

use super::{TestTempDir, count_nonempty_lines, poll_ready, wait_until};

#[test]
fn recovery_restore_and_start_fresh_trigger_restart_hook_and_quit_drain_skips_second_host_stop() {
    let tmp = TestTempDir::new("byok-adapter-recovery");
    let contract = BridgeContract::load().expect("contract loads");

    let write_mock = |name: &str,
                      store_refused: bool,
                      fail_restore: bool|
     -> (HostCommandSpec, PathBuf) {
        let shutdown_log = tmp.path().join(format!("{name}-shutdowns.log"));
        let script = format!(
            r#"
import fs from 'node:fs';
import readline from 'node:readline';

const [subcmd, arg1] = process.argv.slice(2);
if (subcmd === {snapshot_status_cmd}) {{
  process.stdout.write(JSON.stringify({{ ok: true, snapshot: {{ version: arg1, target: '/tmp/snap', at: '2026-12-01T08:30:00.000Z' }}, aside: [] }}) + '\n');
  process.exit(0);
}}
if (subcmd === {restore_cmd}) {{
  if ({fail_restore}) {{
    process.stdout.write(JSON.stringify({{
      ok: false,
      code: 'restore_failed',
      message: 'simulated restore refusal',
      movedBack: true,
    }}) + '\n');
    process.exit(1);
  }}
  process.stdout.write(JSON.stringify({{ ok: true, asidePath: '/tmp/adapter-restored.aside' }}) + '\n');
  process.exit(0);
}}
if (subcmd === {start_fresh_cmd}) {{
  process.stdout.write(JSON.stringify({{
    ok: true,
    moved: [{{ from: '/tmp/host', to: '/tmp/adapter-fresh.aside' }}],
  }}) + '\n');
  process.exit(0);
}}
if (subcmd === {custody_cmd}) {{
  let raw = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', chunk => {{ raw += chunk; }});
  process.stdin.on('end', () => {{
    process.stdout.write(JSON.stringify({{
      ok: true,
      statuses: [{{ profile_ref: 'post-restart-profile', enabled: true }}],
    }}) + '\n');
    process.exit(0);
  }});
}} else {{
  const rl = readline.createInterface({{ input: process.stdin }});
  rl.on('close', () => process.exit(0));
  rl.on('line', line => {{
    const msg = JSON.parse(line);
    if (msg.method === 'hello') {{
      process.stdout.write(JSON.stringify({{ id: msg.id, result: {{ bridgeVersion: msg.params.bridgeVersion }} }}) + '\n');
      process.stdout.write(JSON.stringify({{
        event: 'state',
        state: {{ state: 'stopped', pid: process.pid, storeRefused: {store_refused}, reason: 'stopped' }},
      }}) + '\n');
    }} else if (msg.method === 'keys.profilesChanged') {{
      process.stdout.write(JSON.stringify({{ id: msg.id, result: {{ ok: true }} }}) + '\n');
    }} else if (msg.method === 'shutdown') {{
      fs.appendFileSync({shutdown_log}, 'shutdown\n');
      process.stdout.write(JSON.stringify({{ id: msg.id, result: null }}) + '\n');
      process.exit(0);
    }}
  }});
}}
"#,
            snapshot_status_cmd =
                serde_json::to_string(&contract.host_commands.snapshot_status).unwrap(),
            restore_cmd = serde_json::to_string(&contract.host_commands.restore).unwrap(),
            start_fresh_cmd = serde_json::to_string(&contract.host_commands.start_fresh).unwrap(),
            custody_cmd = serde_json::to_string(&contract.host_commands.custody).unwrap(),
            shutdown_log =
                serde_json::to_string(&shutdown_log.to_string_lossy().into_owned()).unwrap(),
        );
        let script_path = tmp.path().join(format!("{name}.mjs"));
        fs::write(&script_path, script).expect("write mock host script");
        (HostCommandSpec::dev_node_host(script_path), shutdown_log)
    };

    let shutdown_count = |path: &Path| -> usize {
        fs::read_to_string(path)
            .map(|text| text.lines().count())
            .unwrap_or(0)
    };

    // 1. shell.restore seals lock, invokes restart() hook, and quit drain returns HandedOver
    //    without stopping the Host twice or calling plain desktop::quit().
    let (restore_spec, restore_shutdowns) = write_mock("adapter-restore", false, false);
    let shell = build_runtime_shell(restore_spec.clone(), "1.0.0", true).expect("shell starts");
    assert!(wait_until(Duration::from_secs(5), || {
        matches!(
            shell.supervisor.last_state(),
            Some(SupervisedHostState::Stopped {
                store_refused: false,
                ..
            })
        )
    }));

    let (out, relaunched) =
        execute_restore_sync(&shell.router, &shell.app_version, "2026-11-25T00-00-00.000Z");
    assert!(relaunched, "restore must request adapter restart()");
    let mut restart_calls = 0usize;
    let mut quit_calls = 0usize;
    let payload = poll_ready(finish_recovery_call(
        out,
        relaunched,
        &shell.maintenance,
        |_| {
            panic!("successful restore must not show failure dialog");
            #[allow(unreachable_code)]
            (std::future::ready(DialogReply::dismissed()), || {})
        },
        || {
            restart_calls += 1;
        },
        || {
            quit_calls += 1;
        },
    ))
    .expect("restore JSON payload");
    assert_eq!(payload["asidePath"], "/tmp/adapter-restored.aside");
    assert_eq!(restart_calls, 1);
    assert_eq!(quit_calls, 0);
    assert!(shell.maintenance.is_handed_over());

    let mut quit_stop_calls = 0usize;
    let quit_outcome = drain_for_quit_with(&shell.maintenance, || {
        quit_stop_calls += 1;
        shell.supervisor.stop()
    });
    assert_eq!(quit_outcome, QuitOutcome::HandedOver);
    assert_eq!(
        quit_stop_calls, 0,
        "quit drain must not stop Host a second time after handover"
    );
    assert!(
        !should_call_desktop_quit(quit_outcome),
        "handed-over quit drain must leave process termination to restart()"
    );
    assert_eq!(shutdown_count(&restore_shutdowns), 1);
    assert_eq!(
        shell
            .router
            .dispatch_renderer("keys.list", JsonValue::Null)
            .expect_err("sealed old shell refuses keys.list")
            .code,
        "PROVIDER_CONFIGURATION_BUSY"
    );

    let shell_restarted =
        build_runtime_shell(restore_spec, "1.0.0", false).expect("fresh post-restart shell");
    let recovered_list = shell_restarted
        .router
        .dispatch_renderer("keys.list", JsonValue::Null)
        .expect("fresh post-restart shell keys.list succeeds");
    assert_eq!(recovered_list.as_array().map(Vec::len), Some(1));

    // 2. shell.startFresh seals lock, invokes restart() hook, and quit drain returns HandedOver
    //    without stopping Host twice.
    let (fresh_spec, fresh_shutdowns) = write_mock("adapter-fresh", true, false);
    let shell_fresh =
        build_runtime_shell(fresh_spec.clone(), "1.0.0", true).expect("shell starts");
    assert!(wait_until(Duration::from_secs(5), || {
        matches!(
            shell_fresh.supervisor.last_state(),
            Some(SupervisedHostState::Stopped {
                store_refused: true,
                ..
            })
        )
    }));

    let (out, relaunched) =
        execute_start_fresh_sync(&shell_fresh.router, "2026-11-25T00-01-00.000Z");
    assert!(relaunched, "startFresh must request adapter restart()");
    let mut fresh_restart_calls = 0usize;
    let mut fresh_quit_calls = 0usize;
    let payload = poll_ready(finish_recovery_call(
        out,
        relaunched,
        &shell_fresh.maintenance,
        |_| {
            panic!("successful startFresh must not show failure dialog");
            #[allow(unreachable_code)]
            (std::future::ready(DialogReply::dismissed()), || {})
        },
        || {
            fresh_restart_calls += 1;
        },
        || {
            fresh_quit_calls += 1;
        },
    ))
    .expect("startFresh JSON payload");
    assert_eq!(payload["moved"].as_array().map(Vec::len), Some(1));
    assert_eq!(fresh_restart_calls, 1);
    assert_eq!(fresh_quit_calls, 0);
    assert!(shell_fresh.maintenance.is_handed_over());

    let mut fresh_quit_stop_calls = 0usize;
    let fresh_quit_outcome = drain_for_quit_with(&shell_fresh.maintenance, || {
        fresh_quit_stop_calls += 1;
        shell_fresh.supervisor.stop()
    });
    assert_eq!(fresh_quit_outcome, QuitOutcome::HandedOver);
    assert_eq!(fresh_quit_stop_calls, 0);
    assert!(!should_call_desktop_quit(fresh_quit_outcome));
    assert_eq!(shutdown_count(&fresh_shutdowns), 1);

    let shell_after_fresh =
        build_runtime_shell(fresh_spec, "1.0.0", false).expect("fresh post-restart shell");
    assert_eq!(
        shell_after_fresh
            .router
            .dispatch_renderer("keys.list", JsonValue::Null)
            .expect("post-restart keys.list succeeds after startFresh")
            .as_array()
            .map(Vec::len),
        Some(1)
    );

    // 3. Pre-stop refusal does NOT show dialog, call restart(), or seal lock; post-stop refusal
    //    shows the blocking dialog with the coded refusal before calling restart() and seals handover.
    let (fail_spec, fail_shutdowns) = write_mock("adapter-fail", false, true);
    let shell_fail = build_runtime_shell(fail_spec, "1.0.0", true).expect("shell starts");
    assert!(wait_until(Duration::from_secs(5), || {
        matches!(
            shell_fail.supervisor.last_state(),
            Some(SupervisedHostState::Stopped {
                store_refused: false,
                ..
            })
        )
    }));

    let (pre_out, pre_relaunched) =
        execute_start_fresh_sync(&shell_fail.router, "2026-11-25T00-02-00.000Z");
    assert!(!pre_relaunched);
    let mut pre_restarts = 0usize;
    let mut pre_quits = 0usize;
    let pre_err = poll_ready(finish_recovery_call(
        pre_out,
        pre_relaunched,
        &shell_fail.maintenance,
        |_| {
            panic!("pre-stop refusal must not show blocking relaunch dialog");
            #[allow(unreachable_code)]
            (std::future::ready(DialogReply::dismissed()), || {})
        },
        || {
            pre_restarts += 1;
        },
        || {
            pre_quits += 1;
        },
    ))
    .expect_err("startFresh without storeRefused must fail precondition");
    assert_eq!(pre_err.code(), Some("precondition_failed"));
    assert_eq!(pre_restarts, 0);
    assert_eq!(pre_quits, 0);
    assert!(!shell_fail.maintenance.is_handed_over());
    assert_eq!(shutdown_count(&fail_shutdowns), 0);

    let (post_out, post_relaunched) = execute_restore_sync(
        &shell_fail.router,
        &shell_fail.app_version,
        "2026-11-25T00-03-00.000Z",
    );
    assert!(
        post_relaunched,
        "post-stop restore refusal must still trigger restart()"
    );
    let shown_dialog = std::cell::RefCell::new(None);
    let events = std::cell::RefCell::new(Vec::new());
    let post_err = poll_ready(finish_recovery_call(
        post_out,
        post_relaunched,
        &shell_fail.maintenance,
        |dlg| {
            *shown_dialog.borrow_mut() = Some(dlg);
            events.borrow_mut().push("dialog");
            (std::future::ready(DialogReply::dismissed()), || {
                events.borrow_mut().push("close_dialog");
            })
        },
        || {
            events.borrow_mut().push("restart");
        },
        || {
            events.borrow_mut().push("quit");
        },
    ))
    .expect_err("restore refusal surfaces bridge error code");
    assert_eq!(post_err.code(), Some("restore_failed"));
    assert_eq!(*events.borrow(), vec!["dialog", "restart"]);
    let dlg: AlertDialogRequest = shown_dialog
        .into_inner()
        .expect("post-stop refusal must show blocking dialog before restart");
    assert_eq!(dlg.title.as_deref(), Some("Recovery failed"));
    let msg = dlg.message.as_deref().unwrap_or("");
    assert!(
        msg.contains("restore_failed"),
        "dialog must carry refusal code: {msg}"
    );
    assert!(
        msg.contains("simulated restore refusal"),
        "dialog must carry refusal message: {msg}"
    );
    assert!(
        msg.contains("*.aside-*"),
        "dialog must explain aside stores: {msg}"
    );
    assert!(!dlg.cancelable);
    assert!(!dlg.sheet);
    assert!(dlg.input.is_none());
    assert_eq!(dlg.buttons.len(), 1);
    assert_eq!(dlg.buttons[0].style, DialogButtonStyle::Default);
    assert!(shell_fail.maintenance.is_handed_over());
    let mut post_quit_stops = 0usize;
    assert_eq!(
        drain_for_quit_with(&shell_fail.maintenance, || {
            post_quit_stops += 1;
            shell_fail.supervisor.stop()
        }),
        QuitOutcome::HandedOver
    );
    assert_eq!(post_quit_stops, 0);
    assert_eq!(shutdown_count(&fail_shutdowns), 1);
}

#[test]
fn quit_while_recovery_draining_routes_to_desktop_quit_without_dialog_or_restart() {
    let tmp = TestTempDir::new("byok-adapter-quit-during-drain");
    let contract = BridgeContract::load().expect("contract loads");

    for (case_name, fail_restore) in [("drain-fail", true), ("drain-ok", false)] {
        let spawns_log = tmp.path().join(format!("{case_name}-spawns.log"));
        let entered_marker = tmp.path().join(format!("{case_name}-entered"));
        let release_marker = tmp.path().join(format!("{case_name}-release"));
        let script = format!(
            r#"
import fs from 'node:fs';
import readline from 'node:readline';

const [subcmd, arg1] = process.argv.slice(2);
if (subcmd === {snapshot_status_cmd}) {{
  process.stdout.write(JSON.stringify({{ ok: true, snapshot: {{ version: arg1, target: '/tmp/snap', at: '2026-12-01T08:30:00.000Z' }}, aside: [] }}) + '\n');
  process.exit(0);
}}
if (subcmd === {restore_cmd}) {{
  const tmpEntered = {entered} + '.tmp';
  fs.writeFileSync(tmpEntered, 'entered');
  fs.renameSync(tmpEntered, {entered});
  const timer = setInterval(() => {{
    if (fs.existsSync({release})) {{
      clearInterval(timer);
      if ({fail_restore}) {{
        process.stdout.write(JSON.stringify({{
          ok: false,
          code: 'restore_failed',
          message: 'disk full while staging snapshot',
          movedBack: true,
        }}) + '\n');
        process.exit(1);
      }}
      process.stdout.write(JSON.stringify({{ ok: true, asidePath: '/tmp/drained.aside' }}) + '\n');
      process.exit(0);
    }}
  }}, 10);
}} else {{
  fs.appendFileSync({spawns_log}, String(process.pid) + '\n');
  const rl = readline.createInterface({{ input: process.stdin }});
  rl.on('close', () => process.exit(0));
  rl.on('line', line => {{
    const msg = JSON.parse(line);
    if (msg.method === 'hello') {{
      process.stdout.write(JSON.stringify({{ id: msg.id, result: {{ bridgeVersion: msg.params.bridgeVersion }} }}) + '\n');
      process.stdout.write(JSON.stringify({{
        event: 'state',
        state: {{ state: 'stopped', pid: process.pid, storeRefused: false, reason: 'stopped' }},
      }}) + '\n');
    }} else if (msg.method === 'shutdown') {{
      process.stdout.write(JSON.stringify({{ id: msg.id, result: null }}) + '\n');
      process.exit(0);
    }}
  }});
}}
"#,
            snapshot_status_cmd =
                serde_json::to_string(&contract.host_commands.snapshot_status).unwrap(),
            restore_cmd = serde_json::to_string(&contract.host_commands.restore).unwrap(),
            entered =
                serde_json::to_string(&entered_marker.to_string_lossy().into_owned()).unwrap(),
            release =
                serde_json::to_string(&release_marker.to_string_lossy().into_owned()).unwrap(),
            spawns_log =
                serde_json::to_string(&spawns_log.to_string_lossy().into_owned()).unwrap(),
        );
        let script_path = tmp.path().join(format!("{case_name}.mjs"));
        fs::write(&script_path, script).expect("write drain mock");
        let shell = build_runtime_shell(HostCommandSpec::dev_node_host(script_path), "1.0.0", true)
            .expect("shell starts");
        assert!(wait_until(Duration::from_secs(5), || {
            matches!(
                shell.supervisor.last_state(),
                Some(SupervisedHostState::Stopped {
                    store_refused: false,
                    ..
                })
            )
        }));
        assert_eq!(count_nonempty_lines(&spawns_log), 1);

        let restore_shell = shell.clone();
        let restore_handle = std::thread::spawn(move || {
            execute_restore_sync(
                &restore_shell.router,
                &restore_shell.app_version,
                "2026-11-25T00-04-45.000Z",
            )
        });
        assert!(
            wait_until(Duration::from_secs(5), || entered_marker.exists()),
            "restore must reach barrier while holding MaintenanceLock"
        );

        // Quit arrives while recovery is still moving stores (`busy == true`).
        let (quit_marked_tx, quit_marked_rx) = std::sync::mpsc::channel();
        shell.maintenance.on_quit_requested(move || {
            let _ = quit_marked_tx.send(());
        });
        let quit_shell = shell.clone();
        let extra_stops = Arc::new(AtomicUsize::new(0));
        let extra_stops_bg = Arc::clone(&extra_stops);
        let quit_handle = std::thread::spawn(move || {
            drain_for_quit_with(&quit_shell.maintenance, || {
                extra_stops_bg.fetch_add(1, Ordering::SeqCst);
                quit_shell.supervisor.stop()
            })
        });
        quit_marked_rx
            .recv_timeout(Duration::from_secs(5))
            .expect("quit drain marks quitting immediately while waiting on recovery");
        assert!(
            !quit_handle.is_finished(),
            "quit drain must wait until recovery finishes moving stores"
        );

        fs::write(&release_marker, "go").expect("release recovery barrier");
        let (out, relaunched) = restore_handle.join().expect("restore thread joins");
        assert!(relaunched);
        assert_eq!(
            quit_handle.join().expect("quit thread joins"),
            QuitOutcome::HandedOver
        );
        assert_eq!(extra_stops.load(Ordering::SeqCst), 0);
        assert!(shell.maintenance.is_handed_over());

        let mut restart_calls = 0usize;
        let mut quit_calls = 0usize;
        let res = poll_ready(finish_recovery_call(
            out,
            relaunched,
            &shell.maintenance,
            |_| {
                panic!(
                    "must not open blocking dialog when quit was already requested during recovery drain"
                );
                #[allow(unreachable_code)]
                (std::future::ready(DialogReply::dismissed()), || {})
            },
            || {
                restart_calls += 1;
            },
            || {
                quit_calls += 1;
            },
        ));
        if fail_restore {
            assert_eq!(
                res.expect_err("restore refusal surfaces code").code(),
                Some("restore_failed")
            );
        } else {
            assert_eq!(res.expect("restore ok")["asidePath"], "/tmp/drained.aside");
        }
        assert_eq!(
            restart_calls, 0,
            "must not call desktop::restart() when quit was requested during recovery"
        );
        assert_eq!(
            quit_calls, 1,
            "must call desktop::quit() once recovery drained with handover still sealed"
        );
        assert!(shell.maintenance.is_handed_over());
        assert_eq!(
            restart_shell_sync(&shell)
                .expect_err("restart stays refused")
                .code(),
            Some("maintenance_busy")
        );
        assert_eq!(count_nonempty_lines(&spawns_log), 1);
    }

    // Pre-stop precondition refusal after quit already marked: `relaunched == false`, so
    // `finish_recovery_call` must call neither dialog nor restart nor quit (quit drain owns exit).
    let pre_lock = MaintenanceLock::new();
    pre_lock.mark_quitting();
    let mut pre_restarts = 0usize;
    let mut pre_quits = 0usize;
    let pre_err = poll_ready(finish_recovery_call::<JsonValue, _, _, _, _, _>(
        Err(byok_shell::ShellRouteError::new(
            "precondition_failed",
            "Restore is offered only while the Host is stopped",
        )),
        false,
        &pre_lock,
        |_| {
            panic!("pre-stop refusal must not show dialog");
            #[allow(unreachable_code)]
            (std::future::ready(DialogReply::dismissed()), || {})
        },
        || {
            pre_restarts += 1;
        },
        || {
            pre_quits += 1;
        },
    ))
    .expect_err("pre-stop refusal returns coded error");
    assert_eq!(pre_err.code(), Some("precondition_failed"));
    assert_eq!(pre_restarts, 0);
    assert_eq!(pre_quits, 0);

    // Race branch: quit marked right as dialog opens (before first poll) still closes dialog
    // via closer and routes to on_quit() without calling on_restart().
    let race_lock = MaintenanceLock::new();
    let events = std::cell::RefCell::new(Vec::new());
    let race_err = poll_ready(finish_recovery_call::<JsonValue, _, _, _, _, _>(
        Err(byok_shell::ShellRouteError::new(
            "restore_failed",
            "disk full",
        )),
        true,
        &race_lock,
        |_| {
            events.borrow_mut().push("open_dialog");
            race_lock.mark_quitting();
            (std::future::pending::<DialogReply>(), || {
                events.borrow_mut().push("close_dialog");
            })
        },
        || {
            events.borrow_mut().push("restart");
        },
        || {
            events.borrow_mut().push("quit");
        },
    ))
    .expect_err("refusal surfaces coded error");
    assert_eq!(race_err.code(), Some("restore_failed"));
    assert_eq!(*events.borrow(), vec!["open_dialog", "close_dialog", "quit"]);

    // Task cancellation while dialog is pending closes the dialog on drop without restart/quit.
    let drop_lock = MaintenanceLock::new();
    let drop_events = std::cell::RefCell::new(Vec::new());
    {
        let mut fut = pin!(finish_recovery_call::<JsonValue, _, _, _, _, _>(
            Err(byok_shell::ShellRouteError::new(
                "clear_failed",
                "revoke denied",
            )),
            true,
            &drop_lock,
            |_| {
                drop_events.borrow_mut().push("open_dialog");
                (std::future::pending::<DialogReply>(), || {
                    drop_events.borrow_mut().push("close_dialog");
                })
            },
            || {
                drop_events.borrow_mut().push("restart");
            },
            || {
                drop_events.borrow_mut().push("quit");
            },
        ));
        let waker = Waker::noop();
        let mut cx = Context::from_waker(waker);
        assert!(matches!(fut.as_mut().poll(&mut cx), Poll::Pending));
    }
    assert_eq!(*drop_events.borrow(), vec!["open_dialog", "close_dialog"]);

    // EventHub quitting hook mirrors `ShellEvent::Quitting` into MaintenanceLock synchronously.
    let hub_lock = MaintenanceLock::new();
    let hub_lock_hook = hub_lock.clone();
    let hub = EventHub::with_quitting_hook(move || hub_lock_hook.mark_quitting());
    let (_sub_id, rx) = hub.subscribe();
    hub.publish(ShellEvent::StateHint);
    assert!(!hub_lock.is_quitting());
    hub.publish(ShellEvent::Quitting);
    assert!(hub_lock.is_quitting());
    assert!(matches!(rx.recv().unwrap(), ShellEvent::StateHint));
    assert!(matches!(rx.recv().unwrap(), ShellEvent::Quitting));
}
