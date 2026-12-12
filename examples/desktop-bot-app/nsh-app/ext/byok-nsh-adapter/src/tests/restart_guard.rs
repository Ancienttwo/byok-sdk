use std::fs;
use std::path::PathBuf;
use std::time::Duration;

use byok_shell::{BridgeContract, HostCommandSpec, QuitOutcome, SupervisedHostState};
use nsh_core::element::DialogReply;

use crate::bridge::{execute_restore_sync, finish_recovery_call};
use crate::quit::drain_for_quit;
use crate::supervisor::{EventHub, ShellEvent, build_runtime_shell, restart_shell_sync};

use super::{TestTempDir, count_nonempty_lines, poll_ready, wait_until};

#[test]
fn runtime_shell_retains_startup_app_version_for_restore() {
    let command = HostCommandSpec::dev_node_host(PathBuf::from("nonexistent-host.cjs"));
    let shell = build_runtime_shell(command, "2.4.0", false).expect("shell builds");
    assert_eq!(shell.app_version, "2.4.0");
}

#[test]
fn event_hub_delivers_events_and_closes_channel_on_unsubscribe() {
    let hub = EventHub::new();
    let (id, rx) = hub.subscribe();
    hub.publish(ShellEvent::StateHint);
    hub.publish(ShellEvent::Quitting);
    assert!(matches!(rx.recv().unwrap(), ShellEvent::StateHint));
    assert!(matches!(rx.recv().unwrap(), ShellEvent::Quitting));
    hub.unsubscribe(id);
    assert!(
        rx.recv().is_err(),
        "unsubscribed receiver must terminate cleanly"
    );
}

#[test]
fn adapter_restart_guard_refuses_during_barrier_handover_quit_and_allows_after_precondition_error()
{
    let tmp = TestTempDir::new("byok-adapter-restart-guard");
    let contract = BridgeContract::load().expect("contract loads");

    // 1. Barrier test through adapter's `restart_shell_sync` and `execute_restore_sync`.
    let store_path = tmp.path().join("adapter-store.json");
    let aside_path = tmp.path().join("adapter-store.json.aside");
    fs::write(&store_path, "before-restore").expect("seed store");
    let spawns_log = tmp.path().join("barrier-spawns.log");
    let shutdowns_log = tmp.path().join("barrier-shutdowns.log");
    let entered_marker = tmp.path().join("barrier-entered");
    let release_marker = tmp.path().join("barrier-release");

    let barrier_script = format!(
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
      fs.renameSync({store_path}, {aside_path});
      fs.writeFileSync({store_path}, 'after-restore');
      process.stdout.write(JSON.stringify({{ ok: true, asidePath: {aside_path} }}) + '\n');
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
      fs.appendFileSync({shutdowns_log}, String(process.pid) + '\n');
      process.stdout.write(JSON.stringify({{ id: msg.id, result: null }}) + '\n');
      process.exit(0);
    }}
  }});
}}
"#,
        snapshot_status_cmd =
            serde_json::to_string(&contract.host_commands.snapshot_status).unwrap(),
        restore_cmd = serde_json::to_string(&contract.host_commands.restore).unwrap(),
        entered = serde_json::to_string(&entered_marker.to_string_lossy().into_owned()).unwrap(),
        release = serde_json::to_string(&release_marker.to_string_lossy().into_owned()).unwrap(),
        store_path = serde_json::to_string(&store_path.to_string_lossy().into_owned()).unwrap(),
        aside_path = serde_json::to_string(&aside_path.to_string_lossy().into_owned()).unwrap(),
        spawns_log = serde_json::to_string(&spawns_log.to_string_lossy().into_owned()).unwrap(),
        shutdowns_log =
            serde_json::to_string(&shutdowns_log.to_string_lossy().into_owned()).unwrap(),
    );
    let barrier_script_path = tmp.path().join("adapter-barrier.mjs");
    fs::write(&barrier_script_path, barrier_script).expect("write barrier script");
    let shell = build_runtime_shell(
        HostCommandSpec::dev_node_host(barrier_script_path),
        "1.0.0",
        true,
    )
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

    let shell_bg = shell.clone();
    let restore_handle = std::thread::spawn(move || {
        execute_restore_sync(
            &shell_bg.router,
            &shell_bg.app_version,
            "2026-11-25T00-05-00.000Z",
        )
    });

    assert!(
        wait_until(Duration::from_secs(5), || entered_marker.exists()),
        "restore must reach barrier after Host stop"
    );
    assert_eq!(count_nonempty_lines(&shutdowns_log), 1);
    assert_eq!(fs::read_to_string(&store_path).unwrap(), "before-restore");

    let busy_err = restart_shell_sync(&shell)
        .expect_err("adapter restart must refuse while restore holds MaintenanceLock");
    assert_eq!(busy_err.code(), Some("maintenance_busy"));
    assert_eq!(
        count_nonempty_lines(&spawns_log),
        1,
        "refused adapter restart must not start a new Host"
    );

    fs::write(&release_marker, "go").expect("release barrier");
    let (out, relaunched) = restore_handle.join().expect("restore thread joins");
    assert!(relaunched);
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
    .expect("restore succeeds");
    assert_eq!(payload["asidePath"], aside_path.to_string_lossy().as_ref());
    assert_eq!(restart_calls, 1);
    assert_eq!(quit_calls, 0);
    assert!(shell.maintenance.is_handed_over());

    let post_handover_err =
        restart_shell_sync(&shell).expect_err("adapter restart must stay refused after handover");
    assert_eq!(post_handover_err.code(), Some("maintenance_busy"));
    assert_eq!(count_nonempty_lines(&spawns_log), 1);

    // 2. Recoverable precondition error releases lock so adapter restart succeeds; quit refuses it.
    let precond_spawns = tmp.path().join("precond-spawns.log");
    let precond_script = format!(
        r#"
import fs from 'node:fs';
import readline from 'node:readline';

const [subcmd] = process.argv.slice(2);
if (subcmd === {snapshot_status_cmd}) {{
  process.stdout.write(JSON.stringify({{ ok: true, snapshot: null, aside: [] }}) + '\n');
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
      state: {{ state: 'stopped', pid: process.pid, storeRefused: false, reason: 'stopped' }},
    }}) + '\n');
  }} else if (msg.method === 'shutdown') {{
    process.stdout.write(JSON.stringify({{ id: msg.id, result: null }}) + '\n');
    process.exit(0);
  }}
}});
"#,
        snapshot_status_cmd =
            serde_json::to_string(&contract.host_commands.snapshot_status).unwrap(),
        spawns_log =
            serde_json::to_string(&precond_spawns.to_string_lossy().into_owned()).unwrap(),
    );
    let precond_script_path = tmp.path().join("adapter-precond.mjs");
    fs::write(&precond_script_path, precond_script).expect("write precond script");
    let precond_shell = build_runtime_shell(
        HostCommandSpec::dev_node_host(precond_script_path),
        "1.0.0",
        true,
    )
    .expect("shell starts");
    assert!(wait_until(Duration::from_secs(5), || {
        matches!(
            precond_shell.supervisor.last_state(),
            Some(SupervisedHostState::Stopped {
                store_refused: false,
                ..
            })
        )
    }));
    let initial_pid = match precond_shell.supervisor.last_state() {
        Some(SupervisedHostState::Stopped { pid, .. }) => pid,
        other => panic!("expected stopped state, got {other:?}"),
    };
    assert_eq!(count_nonempty_lines(&precond_spawns), 1);

    let (missing_out, missing_relaunched) = execute_restore_sync(
        &precond_shell.router,
        &precond_shell.app_version,
        "2026-11-25T00-06-00.000Z",
    );
    assert!(!missing_relaunched);
    let missing_err = missing_out.expect_err("missing snapshot must refuse");
    assert_eq!(missing_err.code, "missing_snapshot");

    restart_shell_sync(&precond_shell)
        .expect("adapter restart must succeed after recoverable precondition error");
    assert!(
        wait_until(Duration::from_secs(5), || {
            matches!(
                precond_shell.supervisor.last_state(),
                Some(SupervisedHostState::Stopped { pid, .. }) if pid != initial_pid
            )
        }),
        "allowed adapter restart must spawn and connect a new Host"
    );
    assert_eq!(count_nonempty_lines(&precond_spawns), 2);

    assert_eq!(
        drain_for_quit(&precond_shell.maintenance, &precond_shell.supervisor),
        QuitOutcome::Quit
    );
    let quit_err = restart_shell_sync(&precond_shell)
        .expect_err("adapter restart must refuse once quit holds MaintenanceLock");
    assert_eq!(quit_err.code(), Some("maintenance_busy"));
    assert_eq!(count_nonempty_lines(&precond_spawns), 2);
}
