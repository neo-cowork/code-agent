// Computer-Use PiP — 自主操作（computer-use / browser-use）进行时，悬浮一个
// 非激活、防截屏（Capture Exclusion）、可拖拽、可缩放（1× / 2×）的小窗，
// 实时显示 agent 正在操作的指定应用窗口与当前步骤。
//
// 关键不变量：
// - `×` Hide（`hide_pip`）只隐藏小窗，绝不停止后台 CUA 任务（与 `stop` 严格分离）。
// - 窗口本身不可出现在屏幕采集 / 截图里（macOS `setSharingType(None)`、Windows
//   `WDA_EXCLUDEFROMCAPTURE`），避免反馈回路与遮挡污染。
// - `pip_control` 仍严格校验 `window.label() == PIP_LABEL`，不扩大 ACL 权限面。

use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use tauri::{
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, Position, Size, WebviewUrl,
    WebviewWindow, WebviewWindowBuilder,
};

const PIP_LABEL: &str = "computer-use-pip";
const PIP_WIDTH: f64 = 320.0;
const PIP_HEIGHT: f64 = 220.0;
const PIP_ZOOM_WIDTH: f64 = 640.0;
const PIP_ZOOM_HEIGHT: f64 = 440.0;
const PIP_MARGIN: f64 = 16.0;
/// 顶部留白避开菜单栏。
const PIP_TOP_OFFSET: f64 = 28.0;
const PIP_CONTROL_EVENT: &str = "surface-pip-control";

static PIP_ZOOMED: AtomicBool = AtomicBool::new(false);
static LAST_TARGET_PID: AtomicU32 = AtomicU32::new(0);

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PipControlScope {
    conversation_id: String,
    run_id: String,
    agent_id: String,
    surface_session_id: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PipControlRequestState {
    action: String,
    status: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct PipStateLabels {
    preparing: String,
    waiting_permission: String,
    running: String,
    waiting_human: String,
    paused: String,
    stopping: String,
    completed: String,
    failed: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PipLabelsPayload {
    browser_title: String,
    computer_title: String,
    waiting: String,
    hide_title: String,
    zoom_in_title: String,
    zoom_out_title: String,
    focus_app: String,
    focus_app_title: String,
    pause: String,
    resume: String,
    takeover: String,
    stop: String,
    applying: String,
    control_failed: String,
    states: PipStateLabels,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PipControlsPayload {
    version: u8,
    scope: PipControlScope,
    surface: String,
    state: String,
    available_controls: Vec<String>,
    control_request: Option<PipControlRequestState>,
    #[serde(default)]
    app_name: Option<String>,
    #[serde(default)]
    step_summary: Option<String>,
    #[serde(default)]
    target_pid: Option<u32>,
    #[serde(default)]
    window_id: Option<u64>,
    #[serde(default)]
    started_at: Option<u64>,
    #[serde(default)]
    labels: Option<PipLabelsPayload>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PipControlPayload {
    version: u8,
    scope: PipControlScope,
    action: String,
}

fn valid_scope(scope: &PipControlScope) -> bool {
    [
        &scope.conversation_id,
        &scope.run_id,
        &scope.agent_id,
        &scope.surface_session_id,
    ]
    .iter()
    .all(|value| !value.trim().is_empty() && value.len() <= 512)
}

fn valid_control(action: &str) -> bool {
    matches!(action, "pause" | "resume" | "takeover" | "stop")
}

/// PiP 窗口自身的 UI 动作（不代表停止或修改后台执行授权）。
fn valid_ui_action(action: &str) -> bool {
    matches!(action, "hide_pip" | "toggle_zoom" | "focus_app")
}

fn validate_optional_text(value: &Option<String>, max_len: usize) -> bool {
    match value {
        Some(text) => text.len() <= max_len,
        None => true,
    }
}

fn validate_controls(controls: &PipControlsPayload) -> Result<(), String> {
    if controls.version != 1 || !valid_scope(&controls.scope) {
        return Err("invalid Surface PiP control scope".into());
    }
    if !matches!(controls.surface.as_str(), "browser" | "computer") {
        return Err("invalid Surface PiP surface".into());
    }
    if !matches!(
        controls.state.as_str(),
        "preparing"
            | "waiting_permission"
            | "running"
            | "waiting_human"
            | "paused"
            | "stopping"
            | "completed"
            | "failed"
    ) || controls
        .available_controls
        .iter()
        .any(|action| !valid_control(action))
    {
        return Err("invalid Surface PiP control state".into());
    }
    if let Some(request) = &controls.control_request {
        if !valid_control(&request.action)
            || !matches!(request.status.as_str(), "pending" | "succeeded" | "failed")
        {
            return Err("invalid Surface PiP control request".into());
        }
    }
    if !validate_optional_text(&controls.app_name, 160)
        || !validate_optional_text(&controls.step_summary, 320)
    {
        return Err("invalid Surface PiP metadata".into());
    }
    Ok(())
}

fn pip_size_for_zoom(zoomed: bool) -> (f64, f64) {
    if zoomed {
        (PIP_ZOOM_WIDTH, PIP_ZOOM_HEIGHT)
    } else {
        (PIP_WIDTH, PIP_HEIGHT)
    }
}

/// 缩放时保持小窗右缘锚定并夹在显示器安全边界内，避免 2× 展开溢出屏幕。
fn compute_pip_resize_bounds(
    mon_origin: (f64, f64),
    mon_size: (f64, f64),
    current_pos: (f64, f64),
    current_size: (f64, f64),
    zoomed: bool,
) -> ((f64, f64), (f64, f64)) {
    let (raw_w, raw_h) = pip_size_for_zoom(zoomed);
    let max_w = (mon_size.0 - PIP_MARGIN * 2.0).max(PIP_WIDTH);
    let max_h = (mon_size.1 - PIP_TOP_OFFSET - PIP_MARGIN).max(PIP_HEIGHT);
    let target_w = raw_w.min(max_w);
    let target_h = raw_h.min(max_h);

    let right_edge = current_pos.0 + current_size.0;
    let desired_x = right_edge - target_w;
    let min_x = mon_origin.0 + PIP_MARGIN;
    let max_x = (mon_origin.0 + mon_size.0 - target_w - PIP_MARGIN).max(min_x);
    let min_y = mon_origin.1 + PIP_TOP_OFFSET;
    let max_y = (mon_origin.1 + mon_size.1 - target_h - PIP_MARGIN).max(min_y);

    let x = desired_x.clamp(min_x, max_x);
    let y = current_pos.1.clamp(min_y, max_y);
    ((x, y), (target_w, target_h))
}

fn pip_url() -> WebviewUrl {
    WebviewUrl::App(PathBuf::from("pip.html"))
}

/// 主屏工作区右上角坐标（逻辑像素）。
fn pip_top_right(app: &AppHandle, width: f64) -> (f64, f64) {
    if let Ok(Some(mon)) = app.primary_monitor() {
        let scale = mon.scale_factor();
        let size = mon.size();
        let pos = mon.position();
        let origin_x = pos.x as f64 / scale;
        let origin_y = pos.y as f64 / scale;
        let work_w = size.width as f64 / scale;
        let x = origin_x + work_w - width - PIP_MARGIN;
        let y = origin_y + PIP_TOP_OFFSET;
        (x, y)
    } else {
        (PIP_MARGIN, PIP_MARGIN)
    }
}

fn apply_pip_platform_attributes(app: &AppHandle, window: &WebviewWindow) {
    #[cfg(target_os = "macos")]
    {
        let app_for_level = app.clone();
        let _ = app.run_on_main_thread(move || {
            if let Some(w) = app_for_level.get_webview_window(PIP_LABEL) {
                if let Ok(ptr) = w.ns_window() {
                    unsafe { raise_pip_window_level(ptr) };
                }
            }
        });
    }
    #[cfg(target_os = "windows")]
    {
        let _ = app;
        apply_windows_capture_exclusion(window);
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = (app, window);
    }
}

/// 创建并显示 PiP 窗口（幂等：已存在则只 show）。
#[tauri::command]
pub fn pip_show(app: AppHandle) -> Result<(), String> {
    if let Some(w) = app.get_webview_window(PIP_LABEL) {
        let _ = w.set_ignore_cursor_events(false);
        let _ = w.show();
        apply_pip_platform_attributes(&app, &w);
        return Ok(());
    }
    PIP_ZOOMED.store(false, Ordering::SeqCst);
    let url = pip_url();
    let (init_w, init_h) = pip_size_for_zoom(false);
    let (pos_x, pos_y) = pip_top_right(&app, init_w);

    let window = WebviewWindowBuilder::new(&app, PIP_LABEL, url)
        .position(pos_x, pos_y)
        .inner_size(init_w, init_h)
        .transparent(true)
        .decorations(false)
        .always_on_top(true)
        .shadow(false)
        .focused(false)
        .skip_taskbar(true)
        .resizable(true)
        .closable(false)
        .minimizable(false)
        .visible(true)
        .build()
        .map_err(|e| format!("pip window build: {e}"))?;

    let _ = window.set_ignore_cursor_events(false);
    apply_pip_platform_attributes(&app, &window);
    Ok(())
}

/// 推一帧截图（dataURL）到 PiP 窗口。窗口不在则静默忽略。
#[tauri::command]
pub fn pip_frame(app: AppHandle, data_url: String) -> Result<(), String> {
    if let Some(w) = app.get_webview_window(PIP_LABEL) {
        let payload = serde_json::to_string(&data_url).map_err(|e| e.to_string())?;
        let _ = w.eval(&format!(
            "window.__setFrame && window.__setFrame({payload})"
        ));
    }
    Ok(())
}

/// 把当前 Surface scope、实际状态、目标应用元数据和可用控制投影到 PiP。
#[tauri::command]
pub fn pip_controls(app: AppHandle, controls: PipControlsPayload) -> Result<(), String> {
    validate_controls(&controls)?;
    LAST_TARGET_PID.store(controls.target_pid.unwrap_or(0), Ordering::SeqCst);
    if let Some(w) = app.get_webview_window(PIP_LABEL) {
        let payload = serde_json::to_string(&controls).map_err(|e| e.to_string())?;
        w.eval(&format!(
            "window.__setControls && window.__setControls({payload})"
        ))
        .map_err(|e| format!("pip controls: {e}"))?;
    }
    Ok(())
}

fn toggle_pip_zoom(app: &AppHandle, window: &WebviewWindow) {
    let next_zoom = !PIP_ZOOMED.load(Ordering::SeqCst);
    PIP_ZOOMED.store(next_zoom, Ordering::SeqCst);

    let current_mon = window
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| app.primary_monitor().ok().flatten());
    if let Some(mon) = current_mon {
        let scale = mon.scale_factor();
        let mon_pos = mon.position();
        let mon_size = mon.size();
        let cur_pos = window
            .outer_position()
            .map(|p| (p.x as f64 / scale, p.y as f64 / scale))
            .unwrap_or((mon_pos.x as f64 / scale + PIP_MARGIN, mon_pos.y as f64 / scale + PIP_TOP_OFFSET));
        let cur_size = window
            .outer_size()
            .map(|s| (s.width as f64 / scale, s.height as f64 / scale))
            .unwrap_or(pip_size_for_zoom(!next_zoom));
        let ((x, y), (w, h)) = compute_pip_resize_bounds(
            (mon_pos.x as f64 / scale, mon_pos.y as f64 / scale),
            (mon_size.width as f64 / scale, mon_size.height as f64 / scale),
            cur_pos,
            cur_size,
            next_zoom,
        );
        let _ = window.set_size(Size::Logical(LogicalSize { width: w, height: h }));
        let _ = window.set_position(Position::Logical(LogicalPosition { x, y }));
    } else {
        let (w, h) = pip_size_for_zoom(next_zoom);
        let _ = window.set_size(Size::Logical(LogicalSize { width: w, height: h }));
    }

    let _ = window.eval(&format!(
        "window.__setZoom && window.__setZoom({})",
        if next_zoom { "true" } else { "false" }
    ));
}

fn focus_target_app_or_main(app: &AppHandle) {
    let target_pid = LAST_TARGET_PID.load(Ordering::SeqCst);
    #[cfg(target_os = "macos")]
    {
        if target_pid > 0 {
            let pid = target_pid as i32;
            let _ = app.run_on_main_thread(move || {
                unsafe { activate_macos_app_by_pid(pid) };
            });
            return;
        }
    }
    #[cfg(not(target_os = "macos"))]
    let _ = target_pid;
    if let Some(main_win) = app.get_webview_window("main") {
        let _ = main_win.show();
        let _ = main_win.set_focus();
    }
}

/// 只接受 PiP webview 发出的 owner-scoped 控制意图或窗口本地 UI 动作。
#[tauri::command]
pub fn pip_control(
    app: AppHandle,
    window: WebviewWindow,
    payload: PipControlPayload,
) -> Result<(), String> {
    if window.label() != PIP_LABEL {
        return Err("Surface PiP controls are only accepted from the PiP window".into());
    }
    if payload.version != 1 {
        return Err("invalid Surface PiP control intent".into());
    }
    let is_ui = valid_ui_action(&payload.action);
    let is_exec = valid_control(&payload.action);
    if !is_ui && !is_exec {
        return Err("invalid Surface PiP control intent".into());
    }
    // 窗口级缩放只调整尺寸，不要求非空 scope；其余动作需带完整 scope 以便主 renderer 校验。
    if payload.action == "toggle_zoom" {
        toggle_pip_zoom(&app, &window);
        return Ok(());
    }
    if !valid_scope(&payload.scope) {
        return Err("invalid Surface PiP control intent".into());
    }
    if payload.action == "hide_pip" {
        // Hide ONLY closes/hides the floating preview; NEVER stops the background task.
        let _ = window.hide();
        return app
            .emit(PIP_CONTROL_EVENT, payload)
            .map_err(|e| format!("pip control event: {e}"));
    }
    if payload.action == "focus_app" {
        focus_target_app_or_main(&app);
        return app
            .emit(PIP_CONTROL_EVENT, payload)
            .map_err(|e| format!("pip control event: {e}"));
    }
    app.emit(PIP_CONTROL_EVENT, payload)
        .map_err(|e| format!("pip control event: {e}"))
}

/// 关闭 PiP 窗口。
#[tauri::command]
pub fn pip_hide(app: AppHandle) -> Result<(), String> {
    PIP_ZOOMED.store(false, Ordering::SeqCst);
    LAST_TARGET_PID.store(0, Ordering::SeqCst);
    if let Some(w) = app.get_webview_window(PIP_LABEL) {
        let _ = w.close();
    }
    Ok(())
}

/// 把 PiP 的 NSWindow 抬到 screen-saver 级、允许进入所有 Space + 全屏 Space，
/// 不随主窗失焦隐藏，且从屏幕采集/截图中排除（Capture Exclusion）。
/// 必须在主线程调用（由 run_on_main_thread 保证）。
#[cfg(target_os = "macos")]
unsafe fn raise_pip_window_level(ns_window_ptr: *mut std::ffi::c_void) {
    use objc2_app_kit::{NSWindow, NSWindowCollectionBehavior, NSWindowSharingType};
    if ns_window_ptr.is_null() {
        return;
    }
    let window: &NSWindow = &*(ns_window_ptr as *const NSWindow);
    // NSScreenSaverWindowLevel = 1000
    window.setLevel(1000);
    window.setHidesOnDeactivate(false);
    window.setSharingType(NSWindowSharingType::None);
    window.setCollectionBehavior(
        NSWindowCollectionBehavior::CanJoinAllSpaces
            | NSWindowCollectionBehavior::Stationary
            | NSWindowCollectionBehavior::FullScreenAuxiliary
            | NSWindowCollectionBehavior::IgnoresCycle,
    );
}

#[cfg(target_os = "macos")]
unsafe fn activate_macos_app_by_pid(pid: i32) {
    use objc2_app_kit::NSRunningApplication;
    if let Some(running) = NSRunningApplication::runningApplicationWithProcessIdentifier(pid) {
        // NSApplicationActivateAllWindows (1 << 0) | NSApplicationActivateIgnoringOtherApps (1 << 1)
        const ACTIVATE_ALL_AND_IGNORE_OTHER: usize = 0b11;
        let _: bool = objc2::msg_send![&*running, activateWithOptions: ACTIVATE_ALL_AND_IGNORE_OTHER];
    }
}

#[cfg(target_os = "windows")]
fn apply_windows_capture_exclusion(window: &WebviewWindow) {
    const WDA_EXCLUDEFROMCAPTURE: u32 = 0x0000_0011;
    extern "system" {
        fn SetWindowDisplayAffinity(hwnd: *mut std::ffi::c_void, dw_affinity: u32) -> i32;
    }
    if let Ok(hwnd) = window.hwnd() {
        unsafe {
            let _ = SetWindowDisplayAffinity(hwnd.0 as *mut std::ffi::c_void, WDA_EXCLUDEFROMCAPTURE);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_scope() -> PipControlScope {
        PipControlScope {
            conversation_id: "conv-1".into(),
            run_id: "run-1".into(),
            agent_id: "agent-1".into(),
            surface_session_id: "surface-1".into(),
        }
    }

    #[test]
    fn ui_actions_are_distinct_from_execution_controls() {
        for action in ["hide_pip", "toggle_zoom", "focus_app"] {
            assert!(valid_ui_action(action));
            assert!(!valid_control(action));
        }
        for action in ["pause", "resume", "takeover", "stop"] {
            assert!(valid_control(action));
            assert!(!valid_ui_action(action));
        }
    }

    #[test]
    fn validate_controls_accepts_optional_metadata() {
        let payload = PipControlsPayload {
            version: 1,
            scope: sample_scope(),
            surface: "computer".into(),
            state: "running".into(),
            available_controls: vec!["pause".into(), "stop".into()],
            control_request: None,
            app_name: Some("Notes".into()),
            step_summary: Some("Typing summary".into()),
            target_pid: Some(4242),
            window_id: Some(9001),
            started_at: Some(1_700_000_000_000),
            labels: None,
        };
        assert!(validate_controls(&payload).is_ok());
    }

    #[test]
    fn validate_controls_rejects_ui_actions_in_available_controls() {
        let payload = PipControlsPayload {
            version: 1,
            scope: sample_scope(),
            surface: "computer".into(),
            state: "running".into(),
            available_controls: vec!["hide_pip".into()],
            control_request: None,
            app_name: None,
            step_summary: None,
            target_pid: None,
            window_id: None,
            started_at: None,
            labels: None,
        };
        assert!(validate_controls(&payload).is_err());
    }

    #[test]
    fn zoom_resize_anchors_right_edge_and_clamps_to_monitor() {
        let ((x, y), (w, h)) = compute_pip_resize_bounds(
            (0.0, 0.0),
            (1440.0, 900.0),
            (1104.0, 28.0),
            (320.0, 220.0),
            true,
        );
        assert_eq!((w, h), (640.0, 440.0));
        assert_eq!(x, 784.0);
        assert_eq!(y, 28.0);

        let ((cx, cy), (cw, ch)) = compute_pip_resize_bounds(
            (0.0, 0.0),
            (500.0, 400.0),
            (10.0, 10.0),
            (320.0, 220.0),
            true,
        );
        assert_eq!(cw, 468.0);
        assert_eq!(ch, 356.0);
        assert_eq!(cx, 16.0);
        assert_eq!(cy, 28.0);
    }

    #[test]
    fn controls_payload_deserializes_renderer_labels_with_snake_case_states() {
        let raw = r#"{
            "version": 1,
            "scope": {
                "conversationId": "conv-1",
                "runId": "run-1",
                "agentId": "primary",
                "surfaceSessionId": "cua_live_conv-1_run-1"
            },
            "surface": "computer",
            "state": "running",
            "availableControls": [],
            "appName": "Notes",
            "stepSummary": "Typing",
            "targetPid": 412,
            "windowId": 9001,
            "startedAt": 1700000000000,
            "labels": {
                "browserTitle": "Agent Neo · Browser",
                "computerTitle": "Agent Neo · Computer",
                "waiting": "Waiting…",
                "hideTitle": "Hide window",
                "zoomInTitle": "2×",
                "zoomOutTitle": "1×",
                "focusApp": "Focus",
                "focusAppTitle": "Focus target app",
                "pause": "Pause",
                "resume": "Resume",
                "takeover": "Take over",
                "stop": "Stop",
                "applying": "Applying…",
                "controlFailed": "Control failed",
                "states": {
                    "preparing": "Preparing",
                    "waiting_permission": "Permission",
                    "running": "Running",
                    "waiting_human": "Waiting",
                    "paused": "Paused",
                    "stopping": "Stopping",
                    "completed": "Completed",
                    "failed": "Failed"
                }
            }
        }"#;
        let parsed: PipControlsPayload = serde_json::from_str(raw).expect("valid payload JSON");
        assert!(validate_controls(&parsed).is_ok());
        assert_eq!(parsed.app_name.as_deref(), Some("Notes"));
        assert_eq!(
            parsed.labels.as_ref().map(|l| l.states.waiting_permission.as_str()),
            Some("Permission")
        );
    }
}
