//! 打包壳在拉起 webServer 之前清端口。
//!
//! 只杀掉「命令行精确含本次要启动的 webServer 脚本路径」的进程。命令行读得到
//! 但对不上的是别人的程序，读不到的身份不明——这两类都不杀，调用方不得再往
//! 被占的端口里 spawn。
//!
//! `spawn_web_server_recording` 走 [`clear_stale_web_server_port`]：先解析脚本
//! 路径，再列监听者、分类、只杀 Neo。纯决策在 [`decide_port_cleanup`]，I/O
//! （lsof/netstat、ps、kill）由 clear 注入，单测不另写一套。

use std::collections::HashSet;
use std::path::Path;
use std::process::Command;
use std::thread;
use std::time::Duration;

use crate::menu_i18n::Language;

pub const STALE_PORT_CLEANED_EVENT: &str = "desktop-shell-stale-port-cleaned";
pub const STALE_PORT_CLEANED_MESSAGE: &str =
    "cleared stale webServer process(es) before packaged launch";
pub const PORT_HELD_BY_FOREIGN_EVENT: &str = "desktop-shell-port-held-by-foreign-process";
pub const PORT_HELD_BY_FOREIGN_MESSAGE: &str =
    "port is held by another program; left it running and refused to start webServer";

/// 杀掉 Neo 残留后留给内核释放端口的时间。与原先 `clear_stale_web_server_port` 相同。
const PORT_RELEASE_WAIT: Duration = Duration::from_millis(300);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HolderIdentity {
    Neo,
    Foreign,
    Unknown,
}

impl HolderIdentity {
    fn as_str(self) -> &'static str {
        match self {
            Self::Neo => "neo",
            Self::Foreign => "foreign",
            Self::Unknown => "unknown",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ClassifiedHolder {
    pub pid: u32,
    pub identity: HolderIdentity,
    pub program_name: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PortClassification {
    pub neo: Vec<ClassifiedHolder>,
    pub foreign: Vec<ClassifiedHolder>,
    pub unknown: Vec<ClassifiedHolder>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ShellEventDraft {
    pub level: &'static str,
    pub event: &'static str,
    pub message: String,
    pub details: serde_json::Value,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ClearedPort {
    pub killed_pids: Vec<u32>,
    pub cleaned_event: Option<ShellEventDraft>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct PortHeld {
    pub user_message: String,
    pub event: ShellEventDraft,
    pub killed_neo_pids: Vec<u32>,
    pub cleaned_event: Option<ShellEventDraft>,
}

#[derive(Debug, Clone, PartialEq)]
pub enum PortClearError {
    Failed(String),
    /// 装箱：`PortHeld` 带着整句人话和事件草稿，直接放进 `Result` 会触发
    /// `result_large_err`。调用方匹配后解引用即可。
    Held(Box<PortHeld>),
}

impl std::fmt::Display for PortClearError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Failed(message) => formatter.write_str(message),
            Self::Held(held) => formatter.write_str(&held.user_message),
        }
    }
}

/// `command_line` 里是否精确带着 `path` 这个路径段。路径后面必须紧跟分隔符、
/// 引号、空白或命令行结尾，不能是任意前缀命中。防止 `...code-agent.dev` 被
/// `...code-agent.dev2`、`webServer.cjs` 被 `webServer.cjs.bak` 这种前缀撞上。
pub fn command_line_contains_path(command_line: &str, path: &str) -> bool {
    if path.is_empty() {
        return false;
    }
    let mut search_from = 0;
    while let Some(offset) = command_line[search_from..].find(path) {
        let match_start = search_from + offset;
        let match_end = match_start + path.len();
        let boundary_ok = command_line[match_end..]
            .chars()
            .next()
            .map(|next_char| matches!(next_char, '\\' | '/' | '"' | '\'' | ' '))
            .unwrap_or(true);
        if boundary_ok {
            return true;
        }
        search_from = match_start + 1;
    }
    false
}

/// 命令行第一个 token 的可执行文件名（两边分隔符都认，不依赖当前平台的 `Path`）。
pub fn program_basename(command_line: &str) -> Option<String> {
    let token = first_command_token(command_line)?;
    let name = token
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(token.as_str())
        .trim();
    if name.is_empty() {
        None
    } else {
        Some(name.to_string())
    }
}

fn first_command_token(command_line: &str) -> Option<String> {
    let trimmed = command_line.trim();
    if trimmed.is_empty() {
        return None;
    }
    let mut chars = trimmed.chars();
    let first = chars.next()?;
    if first == '"' || first == '\'' {
        let rest = chars.as_str();
        let end = rest.find(first)?;
        let token = &rest[..end];
        if token.is_empty() {
            None
        } else {
            Some(token.to_string())
        }
    } else {
        Some(trimmed.split_whitespace().next()?.to_string())
    }
}

fn safe_program_label(name: &str) -> Option<String> {
    let trimmed = name.trim();
    if trimmed.is_empty()
        || trimmed.chars().count() > 64
        || trimmed
            .chars()
            .any(|ch| ch.is_control() || matches!(ch, '"' | '\\' | '「' | '」' | '“' | '”'))
    {
        return None;
    }
    Some(trimmed.to_string())
}

fn sentence_program_names(holders: &[ClassifiedHolder]) -> Vec<String> {
    let mut names = Vec::new();
    for holder in holders {
        let Some(name) = holder.program_name.as_deref().and_then(safe_program_label) else {
            continue;
        };
        if !names.iter().any(|existing: &String| existing == &name) {
            names.push(name);
        }
    }
    names
}

pub fn port_occupied_sentence(language: Language, port: u16, program_names: &[String]) -> String {
    match language {
        Language::Zh => {
            if program_names.is_empty() {
                format!(
                    "端口 {port} 正被另一个程序占用，Agent Neo 无法启动自己的服务。请退出占用这个端口的程序后再打开 Agent Neo。"
                )
            } else if program_names.len() == 1 {
                format!(
                    "端口 {port} 正被「{}」占用，Agent Neo 无法启动自己的服务。请退出这个程序后再打开 Agent Neo。",
                    program_names[0]
                )
            } else {
                let list = program_names
                    .iter()
                    .map(|name| format!("「{name}」"))
                    .collect::<Vec<_>>()
                    .join("、");
                format!(
                    "端口 {port} 正被{list}占用，Agent Neo 无法启动自己的服务。请退出这些程序后再打开 Agent Neo。"
                )
            }
        }
        Language::En => {
            if program_names.is_empty() {
                format!(
                    "Port {port} is in use by another program. Agent Neo cannot start its own service. Quit the program using this port, then open Agent Neo again."
                )
            } else if program_names.len() == 1 {
                format!(
                    "Port {port} is in use by \"{}\". Agent Neo cannot start its own service. Quit that program, then open Agent Neo again.",
                    program_names[0]
                )
            } else {
                let list = program_names.join("\" and \"");
                format!(
                    "Port {port} is in use by \"{list}\". Agent Neo cannot start its own service. Quit those programs, then open Agent Neo again."
                )
            }
        }
    }
}

/// 纯决策：按注入的命令行把监听 pid 分成 Neo / 别人的程序 / 身份不明。
pub fn classify_port_holders(
    pids: &[u32],
    script_path: &str,
    mut live_command_line: impl FnMut(u32) -> Option<String>,
) -> PortClassification {
    let mut neo = Vec::new();
    let mut foreign = Vec::new();
    let mut unknown = Vec::new();
    for &pid in pids {
        let command_line = live_command_line(pid);
        let holder = match &command_line {
            Some(command) if command_line_contains_path(command, script_path) => ClassifiedHolder {
                pid,
                identity: HolderIdentity::Neo,
                program_name: program_basename(command),
            },
            Some(command) => ClassifiedHolder {
                pid,
                identity: HolderIdentity::Foreign,
                program_name: program_basename(command),
            },
            None => ClassifiedHolder {
                pid,
                identity: HolderIdentity::Unknown,
                program_name: None,
            },
        };
        match holder.identity {
            HolderIdentity::Neo => neo.push(holder),
            HolderIdentity::Foreign => foreign.push(holder),
            HolderIdentity::Unknown => unknown.push(holder),
        }
    }
    PortClassification {
        neo,
        foreign,
        unknown,
    }
}

fn cleaned_event(port: u16, killed_pids: &[u32]) -> ShellEventDraft {
    ShellEventDraft {
        level: "warning",
        event: STALE_PORT_CLEANED_EVENT,
        message: STALE_PORT_CLEANED_MESSAGE.to_string(),
        details: serde_json::json!({
            "port": port,
            "pids": killed_pids,
        }),
    }
}

fn foreign_event(port: u16, holders: &[ClassifiedHolder]) -> ShellEventDraft {
    let pids: Vec<u32> = holders.iter().map(|holder| holder.pid).collect();
    let program_names: Vec<serde_json::Value> = holders
        .iter()
        .map(|holder| match &holder.program_name {
            Some(name) => serde_json::Value::String(name.clone()),
            None => serde_json::Value::Null,
        })
        .collect();
    let identity: Vec<&str> = holders
        .iter()
        .map(|holder| holder.identity.as_str())
        .collect();
    ShellEventDraft {
        level: "error",
        event: PORT_HELD_BY_FOREIGN_EVENT,
        message: PORT_HELD_BY_FOREIGN_MESSAGE.to_string(),
        details: serde_json::json!({
            "port": port,
            "pids": pids,
            "programNames": program_names,
            "identity": identity,
        }),
    }
}

fn blocking_holders(classified: &PortClassification) -> Vec<ClassifiedHolder> {
    let mut holders = classified.foreign.clone();
    holders.extend(classified.unknown.iter().cloned());
    holders
}

/// `clear_stale_web_server_port` 的决策半边：只对 Neo pid 调用 `kill_pid`。
/// 还剩 foreign/unknown 时返回用户看的端口占用句，不再杀。
pub fn decide_port_cleanup(
    port: u16,
    pids: &[u32],
    script_path: &str,
    live_command_line: impl FnMut(u32) -> Option<String>,
    language: Language,
    mut kill_pid: impl FnMut(u32) -> Result<(), String>,
) -> Result<ClearedPort, PortClearError> {
    let classified = classify_port_holders(pids, script_path, live_command_line);
    let mut killed_pids = Vec::new();
    for holder in &classified.neo {
        if holder.pid == 0 || holder.pid == std::process::id() {
            continue;
        }
        kill_pid(holder.pid).map_err(PortClearError::Failed)?;
        killed_pids.push(holder.pid);
    }
    let cleaned_event = (!killed_pids.is_empty()).then(|| cleaned_event(port, &killed_pids));
    let blocking = blocking_holders(&classified);
    if !blocking.is_empty() {
        return Err(PortClearError::Held(Box::new(PortHeld {
            user_message: port_occupied_sentence(
                language,
                port,
                &sentence_program_names(&blocking),
            ),
            event: foreign_event(port, &blocking),
            killed_neo_pids: killed_pids,
            cleaned_event,
        })));
    }
    Ok(ClearedPort {
        killed_pids,
        cleaned_event,
    })
}

/// mac/linux：`lsof -nP -iTCP:<port> -sTCP:LISTEN -t`。`-t` 每行一个 pid；
/// 没有 `-t` 的表格式输出只保留 `(LISTEN)` 行，客户端连接不进来。
pub fn lsof_listen_args(port: u16) -> Vec<String> {
    vec![
        "-nP".to_string(),
        format!("-iTCP:{port}"),
        "-sTCP:LISTEN".to_string(),
        "-t".to_string(),
    ]
}

pub fn parse_port_holder_pids(output: &str, current_pid: u32) -> Vec<u32> {
    let mut seen = HashSet::new();
    let mut pids = Vec::new();
    for line in output.lines() {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let pid = if let Ok(pid) = line.parse::<u32>() {
            Some(pid)
        } else if line.contains("(LISTEN)") {
            line.split_whitespace()
                .nth(1)
                .and_then(|field| field.parse().ok())
        } else {
            None
        };
        let Some(pid) = pid else {
            continue;
        };
        if pid == 0 || pid == current_pid || !seen.insert(pid) {
            continue;
        }
        pids.push(pid);
    }
    pids
}

/// 解析 `netstat -ano -p TCP`。本地地址端口必须整段相等（`180` 不能命中 `8180`）。
/// pid 0（TIME_WAIT 等行）丢掉，不能拿去 taskkill。
/// 只在 Windows 和测试里编译：mac/linux 的正式二进制不调用它。
#[cfg(any(windows, test))]
pub fn parse_windows_netstat_port_holders(output: &str, port: u16, current_pid: u32) -> Vec<u32> {
    let mut seen = HashSet::new();
    let mut pids = Vec::new();
    for line in output.lines() {
        let line = line.trim();
        if line.len() < 3 || !line[..3].eq_ignore_ascii_case("tcp") {
            continue;
        }
        let mut fields = line.split_whitespace();
        let Some(_proto) = fields.next() else {
            continue;
        };
        let Some(local_addr) = fields.next() else {
            continue;
        };
        if windows_local_port(local_addr) != Some(port) {
            continue;
        }
        // Only listeners own the port. Closed connections can keep their old PID
        // after the daemon exits. A listener has no peer, even on localized Windows.
        if !matches!(fields.next(), Some("0.0.0.0:0" | "[::]:0")) {
            continue;
        }
        let Some(pid) = fields.last().and_then(|field| field.parse::<u32>().ok()) else {
            continue;
        };
        if pid == 0 || pid == current_pid || !seen.insert(pid) {
            continue;
        }
        pids.push(pid);
    }
    pids
}

#[cfg(any(windows, test))]
fn windows_local_port(local_addr: &str) -> Option<u16> {
    let (_head, port) = local_addr.rsplit_once(':')?;
    port.parse().ok()
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
pub fn stale_web_server_port_holders(port: u16) -> Result<Vec<u32>, String> {
    let output = Command::new("lsof")
        .args(lsof_listen_args(port))
        .output()
        .map_err(|error| format!("Failed to inspect localhost:{port}: {error}"))?;

    if !output.status.success() && output.stdout.is_empty() {
        return Ok(Vec::new());
    }

    let stdout = String::from_utf8_lossy(&output.stdout);
    Ok(parse_port_holder_pids(&stdout, std::process::id()))
}

#[cfg(target_os = "windows")]
pub fn stale_web_server_port_holders(port: u16) -> Result<Vec<u32>, String> {
    let output = crate::windows_command_no_window("netstat")
        .args(["-ano", "-p", "TCP"])
        .output()
        .map_err(|error| format!("Failed to inspect localhost:{port}: {error}"))?;

    if !output.status.success() && output.stdout.is_empty() {
        return Ok(Vec::new());
    }

    let stdout = String::from_utf8_lossy(&output.stdout);
    Ok(parse_windows_netstat_port_holders(
        &stdout,
        port,
        std::process::id(),
    ))
}

#[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
pub fn stale_web_server_port_holders(_port: u16) -> Result<Vec<u32>, String> {
    Ok(Vec::new())
}

/// 现场读 pid 的命令行。unix 用 `ps -o command=`（只要命令，不要 lstart）；
/// Windows 复用 WebView2 收割那条 CIM 查询。失败或空输出 → None（身份不明，不杀）。
pub fn live_command_line(pid: u32) -> Option<String> {
    #[cfg(target_os = "windows")]
    {
        return crate::windows_process_command_line(pid);
    }
    #[cfg(not(target_os = "windows"))]
    {
        let output = Command::new("ps")
            .args(["-p", &pid.to_string(), "-o", "command="])
            .output()
            .ok()?;
        if !output.status.success() {
            return None;
        }
        let text = String::from_utf8_lossy(&output.stdout).trim().to_string();
        if text.is_empty() {
            None
        } else {
            Some(text)
        }
    }
}

fn kill_holder(pid: u32) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    let status = crate::windows_command_no_window("taskkill")
        .args(["/PID", &pid.to_string(), "/T", "/F"])
        .status();

    #[cfg(not(target_os = "windows"))]
    let status = Command::new("kill").args(["-9", &pid.to_string()]).status();

    match status {
        Ok(status) if status.success() => Ok(()),
        Ok(status) => Err(format!(
            "Failed to clear stale webServer process {pid}: exit status {status}"
        )),
        Err(error) => Err(format!(
            "Failed to clear stale webServer process {pid}: {error}"
        )),
    }
}

/// 生产入口：列出监听者，只杀掉命令行对得上 `script_path` 的 pid。
/// 还剩别人的进程或身份不明的进程时，一个都不再杀，返回端口占用句和事件草稿。
pub fn clear_stale_web_server_port(
    port: u16,
    script_path: &Path,
) -> Result<ClearedPort, PortClearError> {
    let pids = stale_web_server_port_holders(port).map_err(PortClearError::Failed)?;
    let script = script_path.to_string_lossy();
    let language = crate::menu_i18n::read_language(crate::real_data_dir().as_deref());
    let outcome = decide_port_cleanup(
        port,
        &pids,
        script.as_ref(),
        live_command_line,
        language,
        kill_holder,
    )?;
    if !outcome.killed_pids.is_empty() {
        thread::sleep(PORT_RELEASE_WAIT);
    }
    Ok(outcome)
}

/// 健康检查撞上「已经有东西在答 200」时用的同一句人话。名字取当前监听者。
pub fn live_port_occupied_sentence(port: u16, script_path: &str, language: Language) -> String {
    let pids = stale_web_server_port_holders(port).unwrap_or_default();
    let classified = classify_port_holders(&pids, script_path, live_command_line);
    let mut holders = classified.neo;
    holders.extend(classified.foreign);
    holders.extend(classified.unknown);
    port_occupied_sentence(language, port, &sentence_program_names(&holders))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::menu_i18n::Language;

    const SCRIPT: &str = "/tmp/neo/dist/web/webServer.cjs";

    fn zh_named(port: u16, name: &str) -> String {
        port_occupied_sentence(Language::Zh, port, &[name.to_string()])
    }

    #[test]
    fn neo_leftover_is_killed() {
        let mut killed = Vec::new();
        let outcome = decide_port_cleanup(
            8180,
            &[42],
            SCRIPT,
            |_pid| Some(format!("node {SCRIPT}")),
            Language::Zh,
            |pid| {
                killed.push(pid);
                Ok(())
            },
        )
        .expect("neo holder is cleared");
        assert_eq!(killed, vec![42]);
        assert_eq!(outcome.killed_pids, vec![42]);
        let event = outcome.cleaned_event.expect("cleaned event");
        assert_eq!(event.event, STALE_PORT_CLEANED_EVENT);
        assert_eq!(event.message, STALE_PORT_CLEANED_MESSAGE);
        assert_eq!(event.details["pids"], serde_json::json!([42]));
        println!("event={} message={}", event.event, event.message);
    }

    #[test]
    fn foreign_holder_is_kept() {
        let mut killed = Vec::new();
        let error = decide_port_cleanup(
            8180,
            &[7],
            SCRIPT,
            |_pid| Some("python3 -m http.server 8180".to_string()),
            Language::Zh,
            |pid| {
                killed.push(pid);
                Ok(())
            },
        )
        .expect_err("foreign holder blocks launch");
        assert!(killed.is_empty(), "foreign pid was killed: {killed:?}");
        let PortClearError::Held(held) = error else {
            panic!("expected Held, got {error:?}");
        };
        assert!(held.killed_neo_pids.is_empty());
        assert_eq!(
            held.user_message,
            "端口 8180 正被「python3」占用，Agent Neo 无法启动自己的服务。请退出这个程序后再打开 Agent Neo。"
        );
        assert_eq!(held.event.event, PORT_HELD_BY_FOREIGN_EVENT);
        assert_eq!(held.event.message, PORT_HELD_BY_FOREIGN_MESSAGE);
        assert!(!held.event.message.contains("stale webServer"));
        assert!(!held.user_message.contains("stale webServer"));
        assert_eq!(
            held.event.details["identity"],
            serde_json::json!(["foreign"])
        );
        assert_eq!(
            held.event.details["programNames"],
            serde_json::json!(["python3"])
        );
        assert_eq!(held.event.details["pids"], serde_json::json!([7]));
        assert_eq!(held.event.details["port"], 8180);
        println!(
            "event={} message={} identity=foreign user_message={}",
            held.event.event, held.event.message, held.user_message
        );
    }

    #[test]
    fn unknown_command_line_is_kept() {
        let mut killed = Vec::new();
        let error = decide_port_cleanup(
            8180,
            &[9],
            SCRIPT,
            |_pid| None,
            Language::En,
            |pid| {
                killed.push(pid);
                Ok(())
            },
        )
        .expect_err("unknown holder blocks launch");
        assert!(killed.is_empty(), "unknown pid was killed: {killed:?}");
        let PortClearError::Held(held) = error else {
            panic!("expected Held, got {error:?}");
        };
        assert_eq!(
            held.user_message,
            "Port 8180 is in use by another program. Agent Neo cannot start its own service. Quit the program using this port, then open Agent Neo again."
        );
        assert_eq!(held.event.event, PORT_HELD_BY_FOREIGN_EVENT);
        assert_eq!(held.event.message, PORT_HELD_BY_FOREIGN_MESSAGE);
        assert!(!held.event.message.contains("stale webServer"));
        assert_eq!(
            held.event.details["identity"],
            serde_json::json!(["unknown"])
        );
        assert_eq!(
            held.event.details["programNames"],
            serde_json::json!([null])
        );
        println!(
            "event={} message={} identity=unknown user_message={}",
            held.event.event, held.event.message, held.user_message
        );
    }

    #[test]
    fn near_miss_script_path_is_foreign() {
        let classified =
            classify_port_holders(&[3], SCRIPT, |_pid| Some(format!("node {SCRIPT}.bak")));
        assert!(classified.neo.is_empty());
        assert_eq!(classified.foreign.len(), 1);
        assert!(classified.unknown.is_empty());
    }

    #[test]
    fn empty_script_path_matches_nothing() {
        let classified = classify_port_holders(&[3], "", |_pid| Some(format!("node {SCRIPT}")));
        assert!(classified.neo.is_empty());
        assert_eq!(classified.foreign.len(), 1);
    }

    #[test]
    fn lsof_listen_args_are_listen_only() {
        assert_eq!(
            lsof_listen_args(8180),
            vec!["-nP", "-iTCP:8180", "-sTCP:LISTEN", "-t"]
        );
    }

    #[test]
    fn lsof_parser_keeps_listen_rows_and_drops_clients() {
        let table = "\
COMMAND   PID USER   FD   TYPE DEVICE SIZE/OFF NODE NAME
python3  1111 leo    3u  IPv4 0x1      0t0  TCP *:8180 (LISTEN)
Google   2222 leo   20u  IPv4 0x2      0t0  TCP 127.0.0.1:55001->127.0.0.1:8180 (ESTABLISHED)
node     3333 leo   12u  IPv6 0x3      0t0  TCP [::1]:8180 (LISTEN)
";
        assert_eq!(parse_port_holder_pids(table, 0), vec![1111, 3333]);

        let terse = "1111\n2222\nnot-a-pid\n1111\n0\n";
        assert_eq!(parse_port_holder_pids(terse, 2222), vec![1111]);
    }

    #[test]
    fn windows_netstat_drops_pid_zero_and_matches_port_exactly() {
        let output = "\
  Proto  Local Address          Foreign Address        State           PID
  TCP    0.0.0.0:8180           0.0.0.0:0              LISTENING       4242
  TCP    127.0.0.1:8180         127.0.0.1:50123        FIN_WAIT_2      9688
  TCP    [::1]:8180             [::1]:50234            TIME_WAIT       9999
  TCP    127.0.0.1:8180         0.0.0.0:0              TIME_WAIT       0
  TCP    127.0.0.1:55321        127.0.0.1:8180         ESTABLISHED     1111
  TCP    0.0.0.0:18180          0.0.0.0:0              LISTENING       1
  TCP    0.0.0.0:81800          0.0.0.0:0              LISTENING       2
  TCP    [::]:8180              [::]:0                 LISTENING       4242
";
        assert_eq!(
            parse_windows_netstat_port_holders(output, 8180, 999),
            vec![4242]
        );
        let suffix_trap =
            "  TCP    0.0.0.0:8180           0.0.0.0:0              LISTENING       4242\n";
        assert!(parse_windows_netstat_port_holders(suffix_trap, 180, 999).is_empty());
        assert!(parse_windows_netstat_port_holders(suffix_trap, 818, 999).is_empty());
    }

    #[test]
    fn port_occupied_sentence_names_program_in_both_languages() {
        assert_eq!(
            zh_named(8180, "python3"),
            "端口 8180 正被「python3」占用，Agent Neo 无法启动自己的服务。请退出这个程序后再打开 Agent Neo。"
        );
        assert_eq!(
            port_occupied_sentence(Language::En, 8180, &["python3".to_string()]),
            "Port 8180 is in use by \"python3\". Agent Neo cannot start its own service. Quit that program, then open Agent Neo again."
        );
        assert_eq!(
            port_occupied_sentence(Language::Zh, 8180, &[]),
            "端口 8180 正被另一个程序占用，Agent Neo 无法启动自己的服务。请退出占用这个端口的程序后再打开 Agent Neo。"
        );
    }

    #[test]
    fn program_basename_uses_executable_file_name() {
        assert_eq!(
            program_basename("python3 -m http.server 8180").as_deref(),
            Some("python3")
        );
        assert_eq!(
            program_basename(r#""C:\Program Files\python.exe" -m http.server"#).as_deref(),
            Some("python.exe")
        );
        assert_eq!(
            program_basename(
                "/opt/homebrew/Cellar/python@3.14/Python.app/Contents/MacOS/Python -m http.server"
            )
            .as_deref(),
            Some("Python")
        );
    }

    #[cfg(target_os = "macos")]
    mod real_process {
        use super::*;
        use std::fs;
        use std::io::Write;
        use std::net::TcpStream;
        use std::process::{Child, Stdio};
        use std::time::Instant;

        struct Reap(Option<Child>);

        impl Drop for Reap {
            fn drop(&mut self) {
                if let Some(child) = self.0.as_mut() {
                    let _ = child.kill();
                    let _ = child.wait();
                }
            }
        }

        struct TempTree(std::path::PathBuf);

        impl Drop for TempTree {
            fn drop(&mut self) {
                let _ = fs::remove_dir_all(&self.0);
            }
        }

        fn free_port() -> u16 {
            let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("bind free port");
            listener.local_addr().expect("local addr").port()
        }

        fn wait_for_tcp(port: u16) {
            let deadline = Instant::now() + Duration::from_secs(5);
            while Instant::now() < deadline {
                if TcpStream::connect(("127.0.0.1", port)).is_ok() {
                    return;
                }
                thread::sleep(Duration::from_millis(30));
            }
            panic!("port {port} did not accept connections");
        }

        fn wait_until_raw_lsof_sees(port: u16, pid: u32, client: &mut Child) {
            let deadline = Instant::now() + Duration::from_secs(5);
            let mut last = String::new();
            while Instant::now() < deadline {
                if let Ok(Some(status)) = client.try_wait() {
                    panic!("client {pid} exited before lsof saw it: {status}");
                }
                let output = Command::new("lsof")
                    .args(["-nP", "-t", &format!("-iTCP:{port}")])
                    .output();
                if let Ok(output) = output {
                    last = String::from_utf8_lossy(&output.stdout).into_owned();
                    if parse_port_holder_pids(&last, 0).contains(&pid) {
                        return;
                    }
                }
                thread::sleep(Duration::from_millis(50));
            }
            panic!("unfiltered lsof did not see client {pid} on {port}; lsof stdout={last:?}");
        }

        fn wait_until_holder(port: u16, pid: u32) {
            let deadline = Instant::now() + Duration::from_secs(5);
            while Instant::now() < deadline {
                if stale_web_server_port_holders(port)
                    .ok()
                    .is_some_and(|pids| pids.contains(&pid))
                {
                    return;
                }
                thread::sleep(Duration::from_millis(50));
            }
            panic!(
                "lsof did not list {pid} as LISTEN on {port}: {:?}",
                stale_web_server_port_holders(port)
            );
        }

        fn assert_alive(child: &mut Child, what: &str) {
            match child.try_wait() {
                Ok(None) => {}
                Ok(Some(status)) => panic!("{what} died: {status}"),
                Err(error) => panic!("{what} wait failed: {error}"),
            }
        }

        #[test]
        fn real_python_http_server_is_spared() {
            let port = free_port();
            let mut server = Reap(Some(
                Command::new("python3")
                    .args([
                        "-m",
                        "http.server",
                        &port.to_string(),
                        "--bind",
                        "127.0.0.1",
                    ])
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .spawn()
                    .expect("spawn python3"),
            ));
            let server_pid = server.0.as_ref().unwrap().id();
            wait_for_tcp(port);
            let client_script = format!(
                "const net=require('net'); const s=net.connect({port},'127.0.0.1'); s.on('error',e=>{{console.error(e); process.exit(1);}}); setInterval(()=>{{}},1000);"
            );
            let mut client = Reap(Some(
                Command::new("node")
                    .args(["-e", &client_script])
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::inherit())
                    .spawn()
                    .expect("spawn node client"),
            ));
            let client_pid = client.0.as_ref().unwrap().id();
            wait_until_holder(port, server_pid);
            wait_until_raw_lsof_sees(port, client_pid, client.0.as_mut().unwrap());
            let holders = stale_web_server_port_holders(port).expect("lsof");
            assert!(
                !holders.contains(&client_pid),
                "LISTEN-only lsof included the client {client_pid}: {holders:?}"
            );
            assert_eq!(holders, vec![server_pid]);

            let script =
                std::path::PathBuf::from("/tmp/neo-not-the-python-server/dist/web/webServer.cjs");
            let error =
                clear_stale_web_server_port(port, &script).expect_err("python must block launch");
            assert_alive(server.0.as_mut().unwrap(), "python http.server");
            let PortClearError::Held(held) = error else {
                panic!("expected Held, got {error:?}");
            };
            let name = held.event.details["programNames"][0]
                .as_str()
                .unwrap_or("")
                .to_string();
            assert!(
                name.to_lowercase().contains("python"),
                "program name {name:?} does not name python; details={}",
                held.event.details
            );
            let language = crate::menu_i18n::read_language(crate::real_data_dir().as_deref());
            assert_eq!(
                held.user_message,
                port_occupied_sentence(language, port, &[name])
            );
            assert!(held.user_message.contains(&port.to_string()));
            assert_eq!(held.event.event, PORT_HELD_BY_FOREIGN_EVENT);
            assert_eq!(held.event.message, PORT_HELD_BY_FOREIGN_MESSAGE);
            assert!(!held.event.message.contains("stale webServer"));
            assert_eq!(
                held.event.details["identity"],
                serde_json::json!(["foreign"])
            );
            assert_eq!(held.event.details["port"], port);
            println!(
                "event={} message={} details={} user_message={}",
                held.event.event, held.event.message, held.event.details, held.user_message
            );
            drop(client);
            drop(server);
        }

        #[test]
        fn real_neo_webserver_listener_is_cleared() {
            let port = free_port();
            let unique = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .expect("clock")
                .as_nanos();
            let root = TempTree(
                std::env::temp_dir()
                    .join(format!("neo-stale-port-{unique}-{}", std::process::id())),
            );
            let script = root.0.join("dist").join("web").join("webServer.cjs");
            fs::create_dir_all(script.parent().unwrap()).expect("mkdir");
            let mut file = fs::File::create(&script).expect("create script");
            writeln!(
                file,
                "const http=require('http'); const port=Number(process.argv[2]); http.createServer((_q,res)=>{{res.writeHead(200);res.end('ok');}}).listen(port,'127.0.0.1');"
            )
            .expect("write script");
            drop(file);

            let mut server = Reap(Some(
                Command::new("node")
                    .arg(&script)
                    .arg(port.to_string())
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .spawn()
                    .expect("spawn node"),
            ));
            let server_pid = server.0.as_ref().unwrap().id();
            wait_for_tcp(port);
            wait_until_holder(port, server_pid);

            let outcome =
                clear_stale_web_server_port(port, &script).expect("neo listener is cleared");
            let deadline = Instant::now() + Duration::from_secs(2);
            let mut status = None;
            while Instant::now() < deadline {
                match server.0.as_mut().unwrap().try_wait() {
                    Ok(Some(exit)) => {
                        status = Some(exit);
                        break;
                    }
                    Ok(None) => thread::sleep(Duration::from_millis(50)),
                    Err(error) => panic!("wait node: {error}"),
                }
            }
            let status =
                status.unwrap_or_else(|| panic!("node {server_pid} still alive after clear"));
            assert_eq!(outcome.killed_pids, vec![server_pid]);
            let event = outcome.cleaned_event.expect("cleaned event");
            assert_eq!(event.event, STALE_PORT_CLEANED_EVENT);
            assert_eq!(event.message, STALE_PORT_CLEANED_MESSAGE);
            assert!(!event.message.contains("foreign"));
            assert_eq!(event.details["pids"], serde_json::json!([server_pid]));
            println!(
                "event={} message={} details={} exit={status}",
                event.event, event.message, event.details
            );
        }
    }
}
