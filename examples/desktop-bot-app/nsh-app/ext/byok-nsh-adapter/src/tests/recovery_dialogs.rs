use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use byok_shell::{
    BridgeContract, HostCommandSpec, MaintenanceLock, QuitOutcome, SupervisedHostState,
};
use nsh_core::desktop::{DesktopCommand, WindowEvent};
use nsh_core::element::desktop::{on_quit_request, quit, restart};
use nsh_core::element::{Root, px, size, spawn, view};
use nsh_core::prelude::*;
use nsh_core::{
    ApproxTextEngine, Command, Core, EventKind, EventPayload, JsonValue, MountItem, PayloadValue,
    ROOT_ID,
};

use crate::bridge::{
    execute_restore_sync, execute_start_fresh_sync, finish_recovery_call,
    open_recovery_failure_dialog,
};
use crate::quit::{drain_for_quit_with, should_call_desktop_quit};
use crate::supervisor::{RuntimeShell, build_runtime_shell, restart_shell_sync};

use super::{TestTempDir, count_nonempty_lines, wait_until};

#[test]
fn recovery_refusal_shows_nsh_core_dialog_before_desktop_restart_while_handover_sealed() {
    let tmp = TestTempDir::new("byok-adapter-nsh-dialog");
    let contract = BridgeContract::load().expect("contract loads");

    let write_fail_mock = |name: &str,
                           store_refused: bool,
                           fail_restore: bool,
                           fail_start_fresh: bool|
     -> (HostCommandSpec, PathBuf) {
        let spawns_log = tmp.path().join(format!("{name}-spawns.log"));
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
      message: 'snapshot rename denied',
      movedBack: true,
    }}) + '\n');
    process.exit(1);
  }}
  process.stdout.write(JSON.stringify({{ ok: true, asidePath: '/tmp/ok.aside' }}) + '\n');
  process.exit(0);
}}
if (subcmd === {start_fresh_cmd}) {{
  if ({fail_start_fresh}) {{
    process.stdout.write(JSON.stringify({{
      ok: false,
      code: 'clear_failed',
      message: 'enrollment revoke refused',
      movedBack: false,
    }}) + '\n');
    process.exit(1);
  }}
  process.stdout.write(JSON.stringify({{ ok: true, moved: [] }}) + '\n');
  process.exit(0);
}}
fs.appendFileSync({spawns_log}, String(process.pid) + '\n');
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
  }} else if (msg.method === 'shutdown') {{
    process.stdout.write(JSON.stringify({{ id: msg.id, result: null }}) + '\n');
    process.exit(0);
  }}
}});
"#,
            snapshot_status_cmd =
                serde_json::to_string(&contract.host_commands.snapshot_status).unwrap(),
            restore_cmd = serde_json::to_string(&contract.host_commands.restore).unwrap(),
            start_fresh_cmd = serde_json::to_string(&contract.host_commands.start_fresh).unwrap(),
            spawns_log =
                serde_json::to_string(&spawns_log.to_string_lossy().into_owned()).unwrap(),
        );
        let script_path = tmp.path().join(format!("{name}.mjs"));
        fs::write(&script_path, script).expect("write fail mock");
        (HostCommandSpec::dev_node_host(script_path), spawns_log)
    };

    // Drive the real `nsh_core::element::dialog` + `nsh_core::element::desktop::restart` path
    // inside `nsh_core::Core` for both post-stop restore (`restore_failed`) and startFresh (`clear_failed`).
    for (case_name, store_refused, expected_code, expected_msg) in [
        (
            "restore-dialog",
            false,
            "restore_failed",
            "snapshot rename denied",
        ),
        (
            "fresh-dialog",
            true,
            "clear_failed",
            "enrollment revoke refused",
        ),
    ] {
        let (spec, spawns_log) =
            write_fail_mock(case_name, store_refused, !store_refused, store_refused);
        let shell = build_runtime_shell(spec, "1.0.0", true).expect("shell starts");
        assert!(wait_until(Duration::from_secs(5), || {
            matches!(
                shell.supervisor.last_state(),
                Some(SupervisedHostState::Stopped {
                    store_refused: sr,
                    ..
                }) if sr == store_refused
            )
        }));
        assert_eq!(count_nonempty_lines(&spawns_log), 1);

        type PendingRecoveryOutcome =
            Arc<Mutex<Option<(Result<JsonValue, byok_shell::ShellRouteError>, bool)>>>;
        type RecoveryResultSlot = Arc<Mutex<Option<Result<JsonValue, JsError>>>>;

        let result_slot: RecoveryResultSlot = Arc::new(Mutex::new(None));

        // Execute the real recovery call synchronously first (as `blocking(...)` does), then
        // run real `finish_recovery_call(..., dialog, restart)` on the NSH engine thread.
        let pending_outcome: PendingRecoveryOutcome =
            Arc::new(Mutex::new(Some(if !store_refused {
                let (out, relaunched) = execute_restore_sync(
                    &shell.router,
                    &shell.app_version,
                    "2026-11-25T00-04-00.000Z",
                );
                (out.map(|v| serde_json::to_value(v).unwrap()), relaunched)
            } else {
                let (out, relaunched) =
                    execute_start_fresh_sync(&shell.router, "2026-11-25T00-04-00.000Z");
                (out.map(|v| serde_json::to_value(v).unwrap()), relaunched)
            })));

        // Handover is already sealed by `guard.confirm()` before the dialog is even shown.
        assert!(shell.maintenance.is_handed_over());

        // Component that spawns `finish_recovery_call(..., open_recovery_failure_dialog, restart, quit)` on the engine thread.
        thread_local! {
            static PENDING_CALL: std::cell::RefCell<
                Option<(PendingRecoveryOutcome, MaintenanceLock, RecoveryResultSlot)>,
            > = const { std::cell::RefCell::new(None) };
        }
        PENDING_CALL.with(|cell| {
            *cell.borrow_mut() = Some((
                Arc::clone(&pending_outcome),
                shell.maintenance.clone(),
                Arc::clone(&result_slot),
            ));
        });

        #[component]
        fn RecoveryDialogHarness() -> impl IntoElement {
            if let Some((input, maintenance, output)) =
                PENDING_CALL.with(|cell| cell.borrow_mut().take())
            {
                spawn(async move {
                    let (out, relaunched) = input.lock().unwrap().take().unwrap();
                    let res = finish_recovery_call(
                        out,
                        relaunched,
                        &maintenance,
                        open_recovery_failure_dialog,
                        restart,
                        quit,
                    )
                    .await;
                    *output.lock().unwrap() = Some(res);
                });
            }
            view()
        }

        let mut core = Core::new(ApproxTextEngine, size(px(800.0), px(600.0)));
        core.mount_root(&Root::of::<RecoveryDialogHarness>());
        let first_batch = core.commit().expect("initial commit");
        core.run_component_tasks();
        let second_batch = core.commit();

        let mut all_commands = Vec::new();
        for batch in [Some(first_batch), second_batch].into_iter().flatten() {
            for item in batch.items {
                if let MountItem::Command { id, command } = item
                    && id == ROOT_ID
                {
                    all_commands.push(command);
                }
            }
        }

        let shown_dialog = all_commands
            .iter()
            .find_map(|cmd| match cmd {
                Command::Dialog(dlg) => Some(dlg.clone()),
                _ => None,
            })
            .expect("nsh_core::element::dialog must emit Command::Dialog on ROOT_ID");
        assert!(
            !all_commands.iter().any(|cmd| {
                matches!(
                    cmd,
                    Command::Desktop(desktop) if matches!(desktop.as_ref(), DesktopCommand::Restart)
                )
            }),
            "desktop::restart() must NOT fire before user dismisses the recovery refusal dialog"
        );
        assert!(
            result_slot.lock().unwrap().is_none(),
            "recovery call must wait on dialog dismissal before completing"
        );
        assert_eq!(shown_dialog.title.as_deref(), Some("Recovery failed"));
        let msg = shown_dialog.message.as_deref().unwrap_or("");
        assert!(msg.contains(expected_code), "missing code in dialog: {msg}");
        assert!(
            msg.contains(expected_msg),
            "missing message in dialog: {msg}"
        );
        assert!(
            msg.contains("*.aside-*"),
            "missing aside note in dialog: {msg}"
        );
        assert_eq!(shown_dialog.buttons.len(), 1);
        assert_eq!(shown_dialog.buttons[0].text, "Restart");
        assert!(!shown_dialog.cancelable);
        assert!(!shown_dialog.sheet);

        // While the dialog is open, MaintenanceLock stays sealed: restart refuses and starts no Host.
        let restart_err = restart_shell_sync(&shell)
            .expect_err("restart must refuse while handover dialog is open");
        assert_eq!(restart_err.code(), Some("maintenance_busy"));
        assert_eq!(count_nonempty_lines(&spawns_log), 1);

        // User clicks "Restart" on the native alert dialog.
        let handled = core.component_event(
            ROOT_ID,
            EventKind::Dialog,
            &EventPayload::Map(vec![
                ("id", PayloadValue::Number(f64::from(shown_dialog.id))),
                ("index", PayloadValue::Number(0.0)),
            ]),
        );
        assert!(
            handled,
            "Core must route EventKind::Dialog to pending DialogAnswer"
        );
        core.run_component_tasks();
        let after_batch = core.commit().expect("commit after dialog dismissal");

        let saw_restart = after_batch.items.iter().any(|item| {
            matches!(
                item,
                MountItem::Command {
                    id,
                    command: Command::Desktop(desktop)
                } if *id == ROOT_ID && matches!(desktop.as_ref(), DesktopCommand::Restart)
            )
        });
        assert!(
            saw_restart,
            "desktop::restart() must fire immediately after user dismisses the recovery refusal dialog"
        );
        assert!(
            !after_batch.items.iter().any(|item| {
                matches!(
                    item,
                    MountItem::Command {
                        id,
                        command: Command::CloseDialog(_) | Command::Desktop(_)
                    } if *id == ROOT_ID
                        && !matches!(
                            item,
                            MountItem::Command {
                                command: Command::Desktop(desktop),
                                ..
                            } if matches!(desktop.as_ref(), DesktopCommand::Restart)
                        )
                )
            }),
            "ordinary dialog acknowledgement must not emit CloseDialog or desktop::quit()"
        );

        let final_err = result_slot
            .lock()
            .unwrap()
            .take()
            .expect("recovery call resolves after dialog dismissal")
            .expect_err("recovery refusal must still reject with coded JsError");
        assert_eq!(final_err.code(), Some(expected_code));
        assert!(shell.maintenance.is_handed_over());
        assert_eq!(count_nonempty_lines(&spawns_log), 1);
    }
}

#[test]
fn quit_during_recovery_refusal_dialog_closes_dialog_and_quits_without_restart_while_handover_sealed()
 {
    let tmp = TestTempDir::new("byok-adapter-dialog-quit");
    let contract = BridgeContract::load().expect("contract loads");

    let write_fail_mock = |name: &str,
                           store_refused: bool,
                           fail_restore: bool,
                           fail_start_fresh: bool|
     -> (HostCommandSpec, PathBuf) {
        let spawns_log = tmp.path().join(format!("{name}-spawns.log"));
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
      message: 'not enough space to stage snapshot',
      movedBack: true,
    }}) + '\n');
    process.exit(1);
  }}
  process.stdout.write(JSON.stringify({{ ok: true, asidePath: '/tmp/ok.aside' }}) + '\n');
  process.exit(0);
}}
if (subcmd === {start_fresh_cmd}) {{
  if ({fail_start_fresh}) {{
    process.stdout.write(JSON.stringify({{
      ok: false,
      code: 'clear_failed',
      message: 'enrollment revoke refused',
      movedBack: false,
    }}) + '\n');
    process.exit(1);
  }}
  process.stdout.write(JSON.stringify({{ ok: true, moved: [] }}) + '\n');
  process.exit(0);
}}
fs.appendFileSync({spawns_log}, String(process.pid) + '\n');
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
  }} else if (msg.method === 'shutdown') {{
    process.stdout.write(JSON.stringify({{ id: msg.id, result: null }}) + '\n');
    process.exit(0);
  }}
}});
"#,
            snapshot_status_cmd =
                serde_json::to_string(&contract.host_commands.snapshot_status).unwrap(),
            restore_cmd = serde_json::to_string(&contract.host_commands.restore).unwrap(),
            start_fresh_cmd = serde_json::to_string(&contract.host_commands.start_fresh).unwrap(),
            spawns_log =
                serde_json::to_string(&spawns_log.to_string_lossy().into_owned()).unwrap(),
        );
        let script_path = tmp.path().join(format!("{name}.mjs"));
        fs::write(&script_path, script).expect("write fail mock");
        (HostCommandSpec::dev_node_host(script_path), spawns_log)
    };

    // Drive system/user quit (`WindowEvent::QuitRequest`) while the native recovery-refusal
    // dialog is open for both `shell.restore` (`restore_failed`) and `shell.startFresh` (`clear_failed`).
    for (case_name, store_refused, expected_code) in [
        ("restore-quit-dialog", false, "restore_failed"),
        ("fresh-quit-dialog", true, "clear_failed"),
    ] {
        let (spec, spawns_log) =
            write_fail_mock(case_name, store_refused, !store_refused, store_refused);
        let shell = build_runtime_shell(spec, "1.0.0", true).expect("shell starts");
        assert!(wait_until(Duration::from_secs(5), || {
            matches!(
                shell.supervisor.last_state(),
                Some(SupervisedHostState::Stopped {
                    store_refused: sr,
                    ..
                }) if sr == store_refused
            )
        }));
        assert_eq!(count_nonempty_lines(&spawns_log), 1);

        type PendingRecoveryOutcome =
            Arc<Mutex<Option<(Result<JsonValue, byok_shell::ShellRouteError>, bool)>>>;
        type RecoveryResultSlot = Arc<Mutex<Option<Result<JsonValue, JsError>>>>;

        let result_slot: RecoveryResultSlot = Arc::new(Mutex::new(None));
        let quit_handler_outcome = Arc::new(Mutex::new(None::<QuitOutcome>));
        let quit_handler_stops = Arc::new(AtomicUsize::new(0));
        let pending_outcome: PendingRecoveryOutcome =
            Arc::new(Mutex::new(Some(if !store_refused {
                let (out, relaunched) = execute_restore_sync(
                    &shell.router,
                    &shell.app_version,
                    "2026-11-25T00-04-30.000Z",
                );
                (out.map(|v| serde_json::to_value(v).unwrap()), relaunched)
            } else {
                let (out, relaunched) =
                    execute_start_fresh_sync(&shell.router, "2026-11-25T00-04-30.000Z");
                (out.map(|v| serde_json::to_value(v).unwrap()), relaunched)
            })));

        assert!(shell.maintenance.is_handed_over());

        type QuitDialogHarnessState = (
            PendingRecoveryOutcome,
            RuntimeShell,
            RecoveryResultSlot,
            Arc<Mutex<Option<QuitOutcome>>>,
            Arc<AtomicUsize>,
        );
        thread_local! {
            static PENDING_QUIT_CALL: std::cell::RefCell<Option<QuitDialogHarnessState>> =
                const { std::cell::RefCell::new(None) };
        }
        PENDING_QUIT_CALL.with(|cell| {
            *cell.borrow_mut() = Some((
                Arc::clone(&pending_outcome),
                shell.clone(),
                Arc::clone(&result_slot),
                Arc::clone(&quit_handler_outcome),
                Arc::clone(&quit_handler_stops),
            ));
        });

        #[component]
        fn RecoveryDialogQuitHarness() -> impl IntoElement {
            if let Some((input, shell, output, outcome_slot, stop_counter)) =
                PENDING_QUIT_CALL.with(|cell| cell.borrow_mut().take())
            {
                let shell_for_quit = shell.clone();
                on_quit_request(move || {
                    let outcome = drain_for_quit_with(&shell_for_quit.maintenance, || {
                        stop_counter.fetch_add(1, Ordering::SeqCst);
                        shell_for_quit.supervisor.stop()
                    });
                    *outcome_slot.lock().unwrap() = Some(outcome);
                    if should_call_desktop_quit(outcome) {
                        quit();
                    }
                });
                spawn(async move {
                    let (out, relaunched) = input.lock().unwrap().take().unwrap();
                    let res = finish_recovery_call(
                        out,
                        relaunched,
                        &shell.maintenance,
                        open_recovery_failure_dialog,
                        restart,
                        quit,
                    )
                    .await;
                    *output.lock().unwrap() = Some(res);
                });
            }
            view()
        }

        let mut core = Core::new(ApproxTextEngine, size(px(800.0), px(600.0)));
        core.mount_root(&Root::of::<RecoveryDialogQuitHarness>());
        let first_batch = core.commit().expect("initial commit");
        core.run_component_tasks();
        let second_batch = core.commit();

        let mut open_commands = Vec::new();
        for batch in [Some(first_batch), second_batch].into_iter().flatten() {
            for item in batch.items {
                if let MountItem::Command { id, command } = item
                    && id == ROOT_ID
                {
                    open_commands.push(command);
                }
            }
        }

        let shown_dialog = open_commands
            .iter()
            .find_map(|cmd| match cmd {
                Command::Dialog(dlg) => Some(dlg.clone()),
                _ => None,
            })
            .expect("recovery refusal dialog must open on ROOT_ID");
        assert!(
            result_slot.lock().unwrap().is_none(),
            "recovery call must stay pending while dialog is open"
        );

        // Leave the dialog unanswered and deliver a system/user QuitRequest (e.g. macOS Log Out / Shut Down).
        core.component_event(
            ROOT_ID,
            EventKind::Window,
            &EventPayload::Window(Box::new(WindowEvent::QuitRequest)),
        );
        core.run_component_tasks();
        let after_batch = core.commit().expect("commit after quit during dialog");

        // Quit handler saw confirmed handover, skipped a second Host stop, and deferred exit to recovery.
        assert_eq!(
            *quit_handler_outcome.lock().unwrap(),
            Some(QuitOutcome::HandedOver)
        );
        assert_eq!(quit_handler_stops.load(Ordering::SeqCst), 0);

        let root_commands: Vec<&Command> = after_batch
            .items
            .iter()
            .filter_map(|item| match item {
                MountItem::Command { id, command } if *id == ROOT_ID => Some(command),
                _ => None,
            })
            .collect();

        let close_pos = root_commands
            .iter()
            .position(|cmd| matches!(cmd, Command::CloseDialog(id) if *id == shown_dialog.id))
            .expect("quit during pending refusal dialog must emit Command::CloseDialog(id)");
        let quit_pos = root_commands
            .iter()
            .position(|cmd| {
                matches!(
                    cmd,
                    Command::Desktop(desktop) if matches!(desktop.as_ref(), DesktopCommand::Quit)
                )
            })
            .expect("quit during pending refusal dialog must emit DesktopCommand::Quit");
        assert!(
            close_pos < quit_pos,
            "Command::CloseDialog must precede DesktopCommand::Quit: {root_commands:?}"
        );
        assert!(
            !root_commands.iter().any(|cmd| {
                matches!(
                    cmd,
                    Command::Desktop(desktop) if matches!(desktop.as_ref(), DesktopCommand::Restart)
                )
            }),
            "quit during pending refusal dialog must NOT emit DesktopCommand::Restart"
        );

        let final_err = result_slot
            .lock()
            .unwrap()
            .take()
            .expect("recovery call must resolve once quit closes the refusal dialog")
            .expect_err("recovery refusal must still reject with coded JsError");
        assert_eq!(final_err.code(), Some(expected_code));
        assert!(
            shell.maintenance.is_handed_over(),
            "handover must stay sealed through quit"
        );
        let restart_err = restart_shell_sync(&shell)
            .expect_err("Host restart must stay refused while handover and quit are active");
        assert_eq!(restart_err.code(), Some("maintenance_busy"));
        assert_eq!(count_nonempty_lines(&spawns_log), 1);
    }
}
