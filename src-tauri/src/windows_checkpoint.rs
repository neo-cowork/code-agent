// Windows can hold the database open through the host's last checkpoint. Only
// a graceful exit of our own bundled server allows a second SQLite open.
use super::{strip_verbatim_prefix, DesktopShellProcessCleanup};
use std::os::windows::process::CommandExt;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};
use std::{env, thread};

pub(super) fn after_exit(cleanup: &DesktopShellProcessCleanup) {
    if cleanup.owner != "tauri-shell"
        || cleanup.exit_reason != "graceful-stdin-eof"
        || cleanup.wait_status.as_deref() != Some("exit code: 0")
    {
        return;
    }
    // A custom home must never cause maintenance of a different profile.
    if env::var_os("CODE_AGENT_DATA_DIR").is_none()
        && (env::var_os("CODE_AGENT_HOME").is_some()
            || env::var_os("HOME").is_some_and(|v| Some(v) != env::var_os("USERPROFILE")))
    {
        return;
    }
    let Some(dir) = super::real_data_dir() else {
        return;
    };
    if !dir.is_absolute() || !dir.join("code-agent.db-wal").is_file() {
        return;
    }
    let file = dir.join("code-agent.db");
    let Ok(exe) = env::current_exe() else { return };
    let Some(install) = exe.parent() else { return };
    let dist = strip_verbatim_prefix(install.join("dist"));
    let node = dist.join("bundled-node/node.exe");
    let binding = dist.join("native/better-sqlite3");
    if !file.is_file() || !node.is_file() || !binding.is_dir() {
        return;
    }
    // No PATH lookup, shell interpolation, inherited Node preloads or CLI
    // arguments from the application. Keep a slow disk off the quit path.
    let Ok(mut child) = Command::new(node)
        .current_dir(&dist)
        .env_remove("NODE_OPTIONS")
        .env_remove("NODE_PATH")
        .creation_flags(0x08000000) // CREATE_NO_WINDOW
        .args(["-e", include_str!("windows_checkpoint.cjs"), "--"])
        .arg(binding)
        .arg(file)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
    else {
        eprintln!("[shutdown] SQLite final checkpoint unavailable");
        return;
    };
    let deadline = Instant::now() + Duration::from_millis(1200);
    loop {
        match child.try_wait() {
            Ok(Some(status)) if status.success() => return,
            Ok(None) if Instant::now() < deadline => thread::sleep(Duration::from_millis(20)),
            result => {
                eprintln!("[shutdown] SQLite final checkpoint deferred: {result:?}");
                return;
            }
        }
    }
}
