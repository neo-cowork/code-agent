// Agent Halo — computer-use（CUA 原生驱动）进行时，以透明穿透 overlay 跟随系统指针。
// 窗口在首次使用时创建一次，正常运行周期只 hide/resume，不销毁 WebView。

use std::sync::Mutex;
use std::time::Duration;
use tauri::{
    webview::PageLoadEvent, AppHandle, Manager, PhysicalPosition, PhysicalSize, State, WebviewUrl,
    WebviewWindow, WebviewWindowBuilder,
};

#[path = "agent_halo_countdown.rs"]
pub mod countdown;
#[path = "agent_halo_escape.rs"]
pub(crate) mod escape;
#[path = "agent_halo_annotate.rs"]
pub(crate) mod annotate;
#[path = "agent_halo_takeover.rs"]
pub mod takeover;

pub(crate) fn on_temporary_escape(app: &AppHandle) {
    takeover::escape_taken(app);
    if countdown::on_escape(app) {
        return;
    }
    annotate::on_escape(app);
}

const HALO_LABEL: &str = "agent-halo";
const VISIBLE_POLL_INTERVAL: Duration = Duration::from_millis(16);
const HIDDEN_POLL_INTERVAL: Duration = Duration::from_millis(250);
const MAX_STATUS_LABEL_CHARS: usize = 140;
const MAX_APP_NAME_CHARS: usize = 60;
const MIN_PROJECTED_TARGET_EDGE: f64 = 16.0;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum HaloMode {
    /// Legacy alias for foreground active control.
    Active,
    /// Explicit foreground takeover mode (perimeter glow + status pill + bright cursor halo).
    Foreground,
    /// Explicit takeover mode (perimeter glow + status pill + bright cursor halo).
    Takeover,
    /// Background scoped operation (perimeter border & status pill hidden; subtle cursor halo).
    Background,
    /// Idle / user driving (perimeter border & status pill hidden; dim cursor halo).
    Idle,
}

impl HaloMode {
    fn parse(value: &str) -> Result<Self, String> {
        match value {
            "active" => Ok(Self::Active),
            "foreground" => Ok(Self::Foreground),
            "takeover" => Ok(Self::Takeover),
            "background" => Ok(Self::Background),
            "idle" => Ok(Self::Idle),
            _ => Err(format!("unknown halo mode: {value}")),
        }
    }

    fn as_str(self) -> &'static str {
        match self {
            Self::Active => "active",
            Self::Foreground => "foreground",
            Self::Takeover => "takeover",
            Self::Background => "background",
            Self::Idle => "idle",
        }
    }

    fn shows_foreground_chrome(self) -> bool {
        matches!(self, Self::Active | Self::Foreground | Self::Takeover)
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
struct MonitorLayout {
    origin_x: i32,
    origin_y: i32,
    width: u32,
    height: u32,
    scale: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, serde::Deserialize, serde::Serialize)]
pub struct HaloTargetRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, serde::Serialize)]
struct LocalTargetRect {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

fn sanitize_overlay_text(raw: Option<&str>, max_chars: usize) -> Option<String> {
    let raw = raw?;
    let collapsed: String = raw
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    if collapsed.is_empty() || max_chars == 0 {
        return None;
    }
    let count = collapsed.chars().count();
    if count <= max_chars {
        return Some(collapsed);
    }
    let mut truncated: String = collapsed.chars().take(max_chars.saturating_sub(1)).collect();
    truncated.push('…');
    Some(truncated)
}

fn validate_target_rect(rect: HaloTargetRect) -> Option<HaloTargetRect> {
    if ![rect.x, rect.y, rect.width, rect.height]
        .iter()
        .all(|v| v.is_finite())
    {
        return None;
    }
    if rect.width <= 0.0 || rect.height <= 0.0 {
        return None;
    }
    Some(rect)
}

fn monitor_logical_bounds(layout: MonitorLayout) -> Option<(f64, f64, f64, f64)> {
    if !layout.scale.is_finite() || layout.scale <= 0.0 || layout.width == 0 || layout.height == 0 {
        return None;
    }
    Some((
        layout.origin_x as f64 / layout.scale,
        layout.origin_y as f64 / layout.scale,
        layout.width as f64 / layout.scale,
        layout.height as f64 / layout.scale,
    ))
}

fn select_monitor_for_target(
    layouts: &[MonitorLayout],
    rect: HaloTargetRect,
) -> Option<MonitorLayout> {
    let rect = validate_target_rect(rect)?;
    let center_x = rect.x + rect.width / 2.0;
    let center_y = rect.y + rect.height / 2.0;
    layouts.iter().copied().find(|layout| {
        monitor_logical_bounds(*layout).is_some_and(|(mx, my, mw, mh)| {
            center_x >= mx && center_x < mx + mw && center_y >= my && center_y < my + mh
        })
    })
}

fn project_target_rect_to_monitor(
    rect: HaloTargetRect,
    layout: MonitorLayout,
) -> Option<LocalTargetRect> {
    let rect = validate_target_rect(rect)?;
    let (mon_x, mon_y, mon_w, mon_h) = monitor_logical_bounds(layout)?;
    let ix0 = rect.x.max(mon_x);
    let iy0 = rect.y.max(mon_y);
    let ix1 = (rect.x + rect.width).min(mon_x + mon_w);
    let iy1 = (rect.y + rect.height).min(mon_y + mon_h);
    let width = ix1 - ix0;
    let height = iy1 - iy0;
    if width < MIN_PROJECTED_TARGET_EDGE || height < MIN_PROJECTED_TARGET_EDGE {
        return None;
    }
    Some(LocalTargetRect {
        x: ix0 - mon_x,
        y: iy0 - mon_y,
        width,
        height,
    })
}

#[derive(Debug, Clone, PartialEq)]
struct DesiredHaloState {
    visible: bool,
    mode: HaloMode,
    layout: Option<MonitorLayout>,
    status_label: Option<String>,
    app_name: Option<String>,
    target_rect: Option<HaloTargetRect>,
}

impl Default for DesiredHaloState {
    fn default() -> Self {
        Self {
            visible: false,
            mode: HaloMode::Idle,
            layout: None,
            status_label: None,
            app_name: None,
            target_rect: None,
        }
    }
}

fn build_hud_payload(desired: &DesiredHaloState) -> serde_json::Value {
    let show_border = desired.mode.shows_foreground_chrome();
    let projected_rect = if show_border {
        desired
            .target_rect
            .zip(desired.layout)
            .and_then(|(rect, layout)| project_target_rect_to_monitor(rect, layout))
    } else {
        None
    };
    serde_json::json!({
        "mode": desired.mode.as_str(),
        "showBorder": show_border,
        "statusLabel": if show_border { desired.status_label.as_deref() } else { None },
        "appName": if show_border { desired.app_name.as_deref() } else { None },
        "targetRect": projected_rect,
    })
}

fn build_hud_eval(desired: &DesiredHaloState) -> String {
    let payload = build_hud_payload(desired);
    format!("window.__haloHud&&window.__haloHud({payload})")
}

#[derive(Debug)]
enum HaloPhase<W> {
    Absent,
    Loading { generation: u64 },
    Ready { generation: u64, window: W },
}

#[derive(Debug)]
struct HaloLifecycle<W> {
    generation: u64,
    phase: HaloPhase<W>,
    desired: DesiredHaloState,
}

impl<W> Default for HaloLifecycle<W> {
    fn default() -> Self {
        Self {
            generation: 0,
            phase: HaloPhase::Absent,
            desired: DesiredHaloState::default(),
        }
    }
}

#[derive(Debug)]
enum ShowAction<W> {
    Build { generation: u64 },
    Wait,
    Resume { generation: u64, window: W },
}

impl<W: Clone> HaloLifecycle<W> {
    fn request_show(&mut self) -> ShowAction<W> {
        self.desired.visible = true;
        match &self.phase {
            HaloPhase::Absent => {
                self.generation = self
                    .generation
                    .checked_add(1)
                    .expect("agent halo generation overflow");
                self.phase = HaloPhase::Loading {
                    generation: self.generation,
                };
                ShowAction::Build {
                    generation: self.generation,
                }
            }
            HaloPhase::Loading { .. } => ShowAction::Wait,
            HaloPhase::Ready { generation, window } => ShowAction::Resume {
                generation: *generation,
                window: window.clone(),
            },
        }
    }

    fn request_hide(&mut self) {
        self.desired.visible = false;
    }

    #[cfg_attr(not(test), allow(dead_code))]
    fn request_mode(&mut self, mode: HaloMode) {
        self.request_mode_with_hud(mode, None, None, None);
    }

    fn request_mode_with_hud(
        &mut self,
        mode: HaloMode,
        status_label: Option<String>,
        app_name: Option<String>,
        target_rect: Option<HaloTargetRect>,
    ) {
        self.desired.mode = mode;
        if !mode.shows_foreground_chrome() {
            self.desired.status_label = None;
            self.desired.app_name = None;
            self.desired.target_rect = None;
            return;
        }
        let has_hud_update =
            status_label.is_some() || app_name.is_some() || target_rect.is_some();
        if has_hud_update {
            if status_label.is_some() {
                self.desired.status_label =
                    sanitize_overlay_text(status_label.as_deref(), MAX_STATUS_LABEL_CHARS);
            }
            if status_label.is_some() || app_name.is_some() {
                self.desired.app_name =
                    sanitize_overlay_text(app_name.as_deref(), MAX_APP_NAME_CHARS);
            }
            self.desired.target_rect = target_rect.and_then(validate_target_rect);
        }
    }

    fn clear_foreground_chrome(&mut self) {
        self.desired.mode = HaloMode::Idle;
        self.desired.status_label = None;
        self.desired.app_name = None;
        self.desired.target_rect = None;
    }

    fn complete_loading(&mut self, generation: u64, window: W) -> bool {
        if !matches!(
            self.phase,
            HaloPhase::Loading {
                generation: current
            } if current == generation
        ) {
            return false;
        }
        self.phase = HaloPhase::Ready { generation, window };
        true
    }

    fn fail_loading(&mut self, generation: u64) -> bool {
        if !matches!(
            self.phase,
            HaloPhase::Loading {
                generation: current
            } if current == generation
        ) {
            return false;
        }
        self.phase = HaloPhase::Absent;
        self.desired.layout = None;
        true
    }

    fn is_ready_generation(&self, generation: u64) -> bool {
        matches!(
            self.phase,
            HaloPhase::Ready {
                generation: current,
                ..
            } if current == generation
        )
    }
}

#[derive(Default)]
pub struct AgentHaloState {
    lifecycle: Mutex<HaloLifecycle<WebviewWindow>>,
    countdown: Mutex<countdown::CountdownState>,
    takeover: Mutex<takeover::TakeoverState>,
    pub(crate) annotation: Mutex<annotate::AnnotationState>,
}

#[derive(Debug, Clone, Copy)]
struct CursorSample {
    layout: MonitorLayout,
    local_x: f64,
    local_y: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum CursorCoordinateSpace {
    MacPrimaryPhysicalizedGlobalLogical,
    WindowsPhysical,
    UnsupportedPhysicalFallback,
}

fn coordinate_space() -> CursorCoordinateSpace {
    #[cfg(target_os = "macos")]
    return CursorCoordinateSpace::MacPrimaryPhysicalizedGlobalLogical;

    #[cfg(target_os = "windows")]
    return CursorCoordinateSpace::WindowsPhysical;

    // Tauri currently exposes physical cursor coordinates on the other desktop backends.
    // Keep the conservative physical-delta fallback explicit so a future backend change is
    // isolated to this pure conversion layer instead of silently corrupting negative origins.
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    CursorCoordinateSpace::UnsupportedPhysicalFallback
}

fn cursor_in_layout(
    cursor_x: f64,
    cursor_y: f64,
    layout: MonitorLayout,
    primary_scale: f64,
    space: CursorCoordinateSpace,
) -> bool {
    let (x, y, origin_x, origin_y, width, height) = match space {
        CursorCoordinateSpace::MacPrimaryPhysicalizedGlobalLogical => (
            cursor_x / primary_scale,
            cursor_y / primary_scale,
            layout.origin_x as f64 / layout.scale,
            layout.origin_y as f64 / layout.scale,
            layout.width as f64 / layout.scale,
            layout.height as f64 / layout.scale,
        ),
        CursorCoordinateSpace::WindowsPhysical
        | CursorCoordinateSpace::UnsupportedPhysicalFallback => (
            cursor_x,
            cursor_y,
            layout.origin_x as f64,
            layout.origin_y as f64,
            layout.width as f64,
            layout.height as f64,
        ),
    };
    x >= origin_x && x < origin_x + width && y >= origin_y && y < origin_y + height
}

fn local_cursor_coordinates(
    cursor_x: f64,
    cursor_y: f64,
    layout: MonitorLayout,
    primary_scale: f64,
    space: CursorCoordinateSpace,
) -> (f64, f64) {
    match space {
        // Tao obtains a global logical macOS point and physicalizes the whole point with the
        // primary monitor scale. Monitor positions, however, are physicalized with each
        // monitor's own scale. Undo those two conversions independently before subtracting.
        CursorCoordinateSpace::MacPrimaryPhysicalizedGlobalLogical => (
            cursor_x / primary_scale - layout.origin_x as f64 / layout.scale,
            cursor_y / primary_scale - layout.origin_y as f64 / layout.scale,
        ),
        CursorCoordinateSpace::WindowsPhysical
        | CursorCoordinateSpace::UnsupportedPhysicalFallback => (
            (cursor_x - layout.origin_x as f64) / layout.scale,
            (cursor_y - layout.origin_y as f64) / layout.scale,
        ),
    }
}

fn available_monitor_layouts(app: &AppHandle) -> Result<Vec<MonitorLayout>, String> {
    let monitors = app
        .available_monitors()
        .map_err(|e| format!("available_monitors: {e}"))?;
    if monitors.is_empty() {
        return Err("no monitors".into());
    }
    Ok(monitors
        .iter()
        .map(|monitor| MonitorLayout {
            origin_x: monitor.position().x,
            origin_y: monitor.position().y,
            width: monitor.size().width,
            height: monitor.size().height,
            scale: monitor.scale_factor(),
        })
        .collect())
}

fn resolve_cursor_sample(app: &AppHandle) -> Result<CursorSample, String> {
    resolve_overlay_sample(app, None)
}

fn resolve_overlay_sample(
    app: &AppHandle,
    target_rect: Option<HaloTargetRect>,
) -> Result<CursorSample, String> {
    let cursor = app
        .cursor_position()
        .map_err(|e| format!("cursor_position: {e}"))?;
    let layouts = available_monitor_layouts(app)?;
    let primary_scale = app
        .primary_monitor()
        .ok()
        .flatten()
        .map(|monitor| monitor.scale_factor())
        .unwrap_or(layouts[0].scale);
    let space = coordinate_space();

    let layout = target_rect
        .and_then(|rect| select_monitor_for_target(&layouts, rect))
        .or_else(|| {
            layouts
                .iter()
                .copied()
                .find(|layout| cursor_in_layout(cursor.x, cursor.y, *layout, primary_scale, space))
        })
        .unwrap_or(layouts[0]);
    let (local_x, local_y) =
        local_cursor_coordinates(cursor.x, cursor.y, layout, primary_scale, space);
    Ok(CursorSample {
        layout,
        local_x,
        local_y,
    })
}

fn set_physical_monitor_bounds(
    window: &WebviewWindow,
    layout: MonitorLayout,
) -> Result<(), String> {
    window
        .set_position(PhysicalPosition::new(layout.origin_x, layout.origin_y))
        .map_err(|e| format!("halo set_position: {e}"))?;
    window
        .set_size(PhysicalSize::new(layout.width, layout.height))
        .map_err(|e| format!("halo set_size: {e}"))
}

fn eval_position(window: &WebviewWindow, x: f64, y: f64) -> Result<(), String> {
    window
        .eval(&format!(
            "window.__haloPos&&window.__haloPos({x:.3},{y:.3})"
        ))
        .map_err(|e| format!("halo position eval: {e}"))
}

fn eval_hud(window: &WebviewWindow, desired: &DesiredHaloState) -> Result<(), String> {
    window
        .eval(&build_hud_eval(desired))
        .map_err(|e| format!("halo hud eval: {e}"))
}

fn resume_ready_window(
    state: &AgentHaloState,
    generation: u64,
    window: &WebviewWindow,
    sample: CursorSample,
) -> Result<(), String> {
    let mut lifecycle = state
        .lifecycle
        .lock()
        .map_err(|_| "agent halo state mutex poisoned".to_string())?;
    if !lifecycle.is_ready_generation(generation) || !lifecycle.desired.visible {
        return Ok(());
    }

    if lifecycle.desired.layout != Some(sample.layout) {
        set_physical_monitor_bounds(window, sample.layout)?;
        lifecycle.desired.layout = Some(sample.layout);
    }
    window
        .eval("window.__haloResume&&window.__haloResume()")
        .map_err(|e| format!("halo resume eval: {e}"))?;
    eval_hud(window, &lifecycle.desired)?;
    // A show always sends the current point, including when it is unchanged from last run.
    eval_position(window, sample.local_x, sample.local_y)?;
    window.show().map_err(|e| format!("halo show: {e}"))
}

fn finish_loading(window: WebviewWindow, generation: u64) -> Result<(), String> {
    let app = window.app_handle().clone();
    let state = app.state::<AgentHaloState>();
    let initial_target_rect = state
        .lifecycle
        .lock()
        .ok()
        .and_then(|lc| {
            lc.desired
                .mode
                .shows_foreground_chrome()
                .then_some(lc.desired.target_rect)
                .flatten()
        });
    let sample = resolve_overlay_sample(&app, initial_target_rect)?;
    let mut lifecycle = state
        .lifecycle
        .lock()
        .map_err(|_| "agent halo state mutex poisoned".to_string())?;
    if !matches!(
        lifecycle.phase,
        HaloPhase::Loading {
            generation: current
        } if current == generation
    ) {
        return Ok(());
    }

    set_physical_monitor_bounds(&window, sample.layout)?;
    lifecycle.desired.layout = Some(sample.layout);
    window
        .eval(&format!(
            "window.__haloInit&&window.__haloInit({:.3},{:.3},'{}')",
            sample.local_x,
            sample.local_y,
            lifecycle.desired.mode.as_str()
        ))
        .map_err(|e| format!("halo init eval: {e}"))?;
    if !lifecycle.complete_loading(generation, window.clone()) {
        return Ok(());
    }
    if lifecycle.desired.visible {
        // Mode / HUD payload may have changed while the page was loading; apply latest before show.
        eval_hud(&window, &lifecycle.desired)?;
        eval_position(&window, sample.local_x, sample.local_y)?;
        window.show().map_err(|e| format!("halo show: {e}"))?;
    }
    drop(lifecycle);

    spawn_cursor_poller(app, window, generation);
    Ok(())
}

fn fail_loading(state: &AgentHaloState, generation: u64) {
    if let Ok(mut lifecycle) = state.lifecycle.lock() {
        lifecycle.fail_loading(generation);
    }
}

/// The worker owns the exact WebView handle and generation it was created for. It never looks a
/// window up by label, so a stale worker cannot attach itself to a later generation.
fn spawn_cursor_poller(app: AppHandle, window: WebviewWindow, generation: u64) {
    std::thread::spawn(move || {
        let mut last: Option<(f64, f64)> = None;
        loop {
            let state = app.state::<AgentHaloState>();
            let (visible, active_target_rect) = match state.lifecycle.lock() {
                Ok(lifecycle) if lifecycle.is_ready_generation(generation) => (
                    lifecycle.desired.visible,
                    lifecycle
                        .desired
                        .mode
                        .shows_foreground_chrome()
                        .then_some(lifecycle.desired.target_rect)
                        .flatten(),
                ),
                _ => break,
            };
            if !visible {
                std::thread::sleep(HIDDEN_POLL_INTERVAL);
                continue;
            }

            if let Ok(sample) = resolve_overlay_sample(&app, active_target_rect) {
                countdown::poll(&app, &window, sample);
                takeover::poll(&app, &window, sample);
                let mut lifecycle = match state.lifecycle.lock() {
                    Ok(lifecycle)
                        if lifecycle.is_ready_generation(generation)
                            && lifecycle.desired.visible =>
                    {
                        lifecycle
                    }
                    Ok(_) => {
                        std::thread::sleep(VISIBLE_POLL_INTERVAL);
                        continue;
                    }
                    Err(_) => break,
                };
                let monitor_changed = lifecycle.desired.layout != Some(sample.layout);
                let moved = last
                    .map(|(x, y)| {
                        (x - sample.local_x).abs() > 0.5 || (y - sample.local_y).abs() > 0.5
                    })
                    .unwrap_or(true);

                let prev_layout = lifecycle.desired.layout;
                let transition_result = if monitor_changed {
                    set_physical_monitor_bounds(&window, sample.layout).and_then(|()| {
                        lifecycle.desired.layout = Some(sample.layout);
                        window
                            .eval("window.__haloResume&&window.__haloResume()")
                            .map_err(|e| format!("halo resume eval: {e}"))?;
                        eval_hud(&window, &lifecycle.desired)
                    })
                } else {
                    Ok(())
                };
                if transition_result.is_err() {
                    lifecycle.desired.layout = prev_layout;
                } else if monitor_changed || moved {
                    // Update `last` only after Ready was rechecked and the eval succeeded.
                    if eval_position(&window, sample.local_x, sample.local_y).is_ok() {
                        lifecycle.desired.layout = Some(sample.layout);
                        last = Some((sample.local_x, sample.local_y));
                    }
                }
            }
            std::thread::sleep(VISIBLE_POLL_INTERVAL);
        }
    });
}

/// 创建并显示光晕 overlay（首次创建隐藏窗口，PageLoadEvent::Finished 后才初始化并显示）。
#[tauri::command]
pub fn agent_halo_show(app: AppHandle, state: State<'_, AgentHaloState>) -> Result<(), String> {
    countdown::set_owner(&state, true);
    show_overlay(app, state)
}

fn show_overlay(app: AppHandle, state: State<'_, AgentHaloState>) -> Result<(), String> {
    let (action, active_target_rect) = {
        let mut lifecycle = state
            .lifecycle
            .lock()
            .map_err(|_| "agent halo state mutex poisoned".to_string())?;
        let action = lifecycle.request_show();
        let target_rect = lifecycle
            .desired
            .mode
            .shows_foreground_chrome()
            .then_some(lifecycle.desired.target_rect)
            .flatten();
        (action, target_rect)
    };
    match action {
        ShowAction::Wait => Ok(()),
        ShowAction::Resume { generation, window } => {
            let sample = resolve_overlay_sample(&app, active_target_rect)?;
            resume_ready_window(&state, generation, &window, sample)
        }
        ShowAction::Build { generation } => {
            let sample = match resolve_overlay_sample(&app, active_target_rect) {
                Ok(sample) => sample,
                Err(error) => {
                    fail_loading(&state, generation);
                    return Err(error);
                }
            };
            let logical_width = sample.layout.width as f64 / sample.layout.scale;
            let logical_height = sample.layout.height as f64 / sample.layout.scale;

            use base64::{engine::general_purpose::STANDARD, Engine as _};
            let data_url = format!(
                "data:text/html;base64,{}",
                STANDARD.encode(HALO_HTML.as_bytes())
            );
            let url: tauri::Url = data_url
                .parse()
                .map_err(|e| format!("halo data url: {e}"))?;
            let build_result =
                WebviewWindowBuilder::new(&app, HALO_LABEL, WebviewUrl::External(url))
                    .inner_size(logical_width, logical_height)
                    .transparent(true)
                    .decorations(false)
                    .always_on_top(true)
                    .shadow(false)
                    .focused(false)
                    .skip_taskbar(true)
                    .resizable(false)
                    .closable(false)
                    .minimizable(false)
                    .content_protected(true)
                    .visible(false)
                    .on_page_load(move |window, payload| {
                        if payload.event() == PageLoadEvent::Finished {
                            if let Err(error) = finish_loading(window.clone(), generation) {
                                let state = window.app_handle().state::<AgentHaloState>();
                                fail_loading(&state, generation);
                                let _ = window.close();
                                eprintln!("Failed to initialize agent halo: {error}");
                            }
                        }
                    })
                    .build();
            let window = match build_result {
                Ok(window) => window,
                Err(error) => {
                    fail_loading(&state, generation);
                    return Err(format!("halo window build: {error}"));
                }
            };
            let _ = window.set_ignore_cursor_events(true);
            let _ = window.set_content_protected(true);

            // 抬到 screen-saver 级 + 全 Space + 排除录屏/截屏。AppKit 调用必须回主线程。
            #[cfg(target_os = "macos")]
            {
                let window_for_level = window.clone();
                let _ = app.run_on_main_thread(move || {
                    if let Ok(ptr) = window_for_level.ns_window() {
                        unsafe { raise_halo_window_level(ptr) };
                    }
                });
            }

            #[cfg(target_os = "windows")]
            exclude_halo_from_capture_windows(&window);

            Ok(())
        }
    }
}

/// 切换光晕与前台边框状态：
/// - `active` / `foreground` / `takeover`：显示屏幕/目标窗口发光边框 + 顶部状态胶囊 + 高亮指针光晕
/// - `background` / `idle`：隐藏边框与顶部胶囊，保持后台/空闲态无打扰
#[tauri::command]
pub fn agent_halo_mode(
    app: AppHandle,
    state: State<'_, AgentHaloState>,
    mode: String,
    status_label: Option<String>,
    app_name: Option<String>,
    target_rect: Option<HaloTargetRect>,
) -> Result<(), String> {
    let mode = HaloMode::parse(&mode)?;
    let mut lifecycle = state
        .lifecycle
        .lock()
        .map_err(|_| "agent halo state mutex poisoned".to_string())?;
    let lifecycle = &mut *lifecycle;
    lifecycle.request_mode_with_hud(mode, status_label, app_name, target_rect);
    if let HaloPhase::Ready { window, .. } = &lifecycle.phase {
        if lifecycle.desired.mode.shows_foreground_chrome() {
            if let Some(rect) = lifecycle.desired.target_rect {
                if let Ok(layouts) = available_monitor_layouts(&app) {
                    if let Some(target_layout) = select_monitor_for_target(&layouts, rect) {
                        if lifecycle.desired.layout != Some(target_layout) {
                            set_physical_monitor_bounds(window, target_layout)?;
                            lifecycle.desired.layout = Some(target_layout);
                        }
                    }
                }
            }
        }
        eval_hud(window, &lifecycle.desired)?;
    }
    Ok(())
}

/// Clears foreground border & status pill immediately (even when countdown/takeover keeps the window visible).
pub(super) fn clear_foreground_chrome(state: &AgentHaloState) {
    if let Ok(mut lifecycle) = state.lifecycle.lock() {
        lifecycle.clear_foreground_chrome();
        if let HaloPhase::Ready { window, .. } = &lifecycle.phase {
            let _ = eval_hud(window, &lifecycle.desired);
        }
    }
}

/// 隐藏持久 WebView；poller 降频等待，下一次 show 会 resume 并强制推送当前指针。
#[tauri::command]
pub fn agent_halo_hide(state: State<'_, AgentHaloState>) -> Result<(), String> {
    clear_foreground_chrome(&state);
    hide_overlay(&state)
}

/// Does nothing while a countdown or the emergency stop still needs the overlay.
fn hide_overlay(state: &AgentHaloState) -> Result<(), String> {
    if countdown::set_owner(state, false) || takeover::needs_overlay(state) { return Ok(()); }
    let mut lifecycle = state
        .lifecycle
        .lock()
        .map_err(|_| "agent halo state mutex poisoned".to_string())?;
    lifecycle.request_hide();
    if let HaloPhase::Ready { window, .. } = &lifecycle.phase {
        window.hide().map_err(|e| format!("halo hide: {e}"))?;
    }
    Ok(())
}

#[cfg(target_os = "macos")]
pub(crate) unsafe fn raise_halo_window_level(ns_window_ptr: *mut std::ffi::c_void) {
    use objc2_app_kit::{NSWindow, NSWindowCollectionBehavior, NSWindowSharingType};
    if ns_window_ptr.is_null() {
        return;
    }
    let window: &NSWindow = &*(ns_window_ptr as *const NSWindow);
    // NSScreenSaverWindowLevel = 1000
    window.setLevel(1000);
    window.setCollectionBehavior(
        NSWindowCollectionBehavior::CanJoinAllSpaces
            | NSWindowCollectionBehavior::Stationary
            | NSWindowCollectionBehavior::FullScreenAuxiliary
            | NSWindowCollectionBehavior::IgnoresCycle,
    );
    // Exclude overlay from ScreenCaptureKit / CGWindowList / screencapture so CUA captures never see it.
    window.setSharingType(NSWindowSharingType::None);
}

#[cfg(target_os = "windows")]
fn exclude_halo_from_capture_windows(window: &WebviewWindow) {
    // WDA_EXCLUDEFROMCAPTURE (0x00000011, Windows 10 2004+): hides overlay from screen capture
    // while keeping it visible on the physical display.
    const WDA_EXCLUDEFROMCAPTURE: u32 = 0x0000_0011;
    #[link(name = "user32")]
    extern "system" {
        fn SetWindowDisplayAffinity(hwnd: *mut std::ffi::c_void, dw_affinity: u32) -> i32;
    }
    if let Ok(hwnd) = window.hwnd() {
        if !hwnd.0.is_null() {
            unsafe {
                let _ = SetWindowDisplayAffinity(hwnd.0, WDA_EXCLUDEFROMCAPTURE);
            }
        }
    }
}

// 自包含 overlay 页面：前景发光边框 + 顶部居中状态胶囊 + canvas 弹簧光晕。
// 坐标保持 CSS logical pixels；canvas backing store 与绘制半径显式乘 DPR，
// 因此不调用 ctx.scale，避免 resize/resume 后重复缩放。
const HALO_HTML: &str = r#"<!DOCTYPE html>
<html><head><meta charset="utf-8"><style>
html,body{margin:0;padding:0;background:transparent;overflow:hidden;width:100vw;height:100vh;pointer-events:none;user-select:none}
canvas{position:fixed;inset:0;display:block;width:100vw;height:100vh;pointer-events:none;z-index:15}
#halo-border{position:fixed;left:0;top:0;width:100vw;height:100vh;box-sizing:border-box;border:5px solid rgba(52,211,153,0.92);box-shadow:inset 0 0 0 1px rgba(167,243,208,0.68),inset 0 0 22px rgba(16,185,129,0.45),0 0 16px rgba(52,211,153,0.48);opacity:0;pointer-events:none;z-index:10;transition:opacity 180ms ease;animation:halo-border-pulse 2.4s ease-in-out infinite;animation-play-state:paused}
#halo-border.visible{opacity:1;animation-play-state:running}
#halo-border.window-rect{border-radius:12px}
@keyframes halo-border-pulse{0%,100%{border-color:rgba(52,211,153,0.95);box-shadow:inset 0 0 0 1px rgba(167,243,208,0.72),inset 0 0 22px rgba(16,185,129,0.48),0 0 16px rgba(52,211,153,0.52)}50%{border-color:rgba(110,231,183,0.72);box-shadow:inset 0 0 0 1px rgba(167,243,208,0.45),inset 0 0 14px rgba(16,185,129,0.28),0 0 10px rgba(52,211,153,0.28)}}
#halo-pill{position:fixed;top:42px;left:50%;transform:translateX(-50%);display:none;align-items:center;gap:8px;max-width:min(560px,84vw);padding:7px 14px;border-radius:999px;background:rgba(10,26,21,0.9);border:1px solid rgba(110,231,183,0.45);box-shadow:0 6px 20px rgba(0,0,0,0.34),0 0 12px rgba(52,211,153,0.22);color:#ecfdf5;font:500 13px/1.35 -apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif;letter-spacing:0.01em;white-space:nowrap;pointer-events:none;z-index:20}
#halo-pill.visible{display:inline-flex}
#halo-pill-dot{width:8px;height:8px;border-radius:999px;flex:0 0 auto;background:#34d399;box-shadow:0 0 8px rgba(52,211,153,0.9);animation:halo-dot-pulse 1.8s ease-in-out infinite;animation-play-state:paused}
#halo-pill.visible #halo-pill-dot{animation-play-state:running}
#halo-pill-text{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
@keyframes halo-dot-pulse{0%,100%{opacity:1;transform:scale(1)}50%{opacity:0.55;transform:scale(0.84)}}
@media (prefers-reduced-motion:reduce){#halo-border,#halo-pill-dot{animation:none!important}}
</style></head><body><div id="halo-border" aria-hidden="true"></div><div id="halo-pill" aria-hidden="true"><span id="halo-pill-dot"></span><span id="halo-pill-text"></span></div><canvas id="c"></canvas><script>
(function(){
  var canvas=document.getElementById('c');
  var ctx=canvas&&canvas.getContext?canvas.getContext('2d'):null;
  var border=document.getElementById('halo-border');
  var pill=document.getElementById('halo-pill');
  var pillText=document.getElementById('halo-pill-text');
  var dpr=1;
  var target=null;
  var pos=null,vx=0,vy=0;
  var mode='idle';
  var opacity=0,opacityTarget=0.32;
  var STIFF=0.16,DAMP=0.72;
  var settledDrawn=false;
  var lastStatusLabel=null;
  var lastTargetRect=null;
  function isForegroundMode(m){
    return m==='active'||m==='foreground'||m==='takeover';
  }
  function opacityForMode(m){
    if(isForegroundMode(m)){return 0.9;}
    return m==='background'?0.18:0.32;
  }
  function applyHud(payload){
    var nextMode=(payload&&typeof payload.mode==='string')?payload.mode:mode;
    mode=nextMode;
    opacityTarget=opacityForMode(mode);
    settledDrawn=false;
    var showBorder=Boolean(payload&&typeof payload.showBorder==='boolean'?payload.showBorder:isForegroundMode(mode));
    var rect=(showBorder&&payload&&payload.targetRect&&typeof payload.targetRect.width==='number'&&typeof payload.targetRect.height==='number')
      ?payload.targetRect:null;
    var label=(showBorder&&payload&&typeof payload.statusLabel==='string')?payload.statusLabel.trim():'';
    lastStatusLabel=label||null;
    lastTargetRect=rect;
    if(border){
      border.classList.toggle('visible',showBorder);
      if(rect){
        border.classList.add('window-rect');
        border.style.left=Math.round(rect.x)+'px';
        border.style.top=Math.round(rect.y)+'px';
        border.style.width=Math.round(rect.width)+'px';
        border.style.height=Math.round(rect.height)+'px';
      }else{
        border.classList.remove('window-rect');
        border.style.left='0px';
        border.style.top='0px';
        border.style.width='100vw';
        border.style.height='100vh';
      }
    }
    if(pill&&pillText){
      if(showBorder&&label){
        pillText.textContent=label;
        pill.classList.add('visible');
        if(rect){
          var cx=Math.max(16,Math.min(rect.x+rect.width/2,innerWidth-16));
          var top=Math.max(42,Math.min(rect.y+12,innerHeight-48));
          pill.style.left=Math.round(cx)+'px';
          pill.style.top=Math.round(top)+'px';
        }else{
          pill.style.left='50%';
          pill.style.top='42px';
        }
      }else{
        pillText.textContent='';
        pill.classList.remove('visible');
      }
    }
  }
  function resize(){
    dpr=window.devicePixelRatio||1;
    if(canvas){
      canvas.width=Math.max(1,Math.round(innerWidth*dpr));
      canvas.height=Math.max(1,Math.round(innerHeight*dpr));
    }
    settledDrawn=false;
  }
  resize();addEventListener('resize',resize);
  window.__haloPos=function(x,y){
    if(target&&Math.abs(target.x-x)<0.5&&Math.abs(target.y-y)<0.5){return;}
    target={x:x,y:y};
    settledDrawn=false;
    if(!pos){pos={x:x,y:y};}
  };
  window.__haloHud=applyHud;
  window.__haloMode=function(m){
    var fg=isForegroundMode(m);
    applyHud({
      mode:m,
      showBorder:fg,
      statusLabel:fg?lastStatusLabel:null,
      targetRect:fg?lastTargetRect:null
    });
  };
  window.__haloInit=function(x,y,m){
    resize();
    applyHud({mode:m,showBorder:isForegroundMode(m),statusLabel:null,targetRect:null});
    target={x:x,y:y};pos={x:x,y:y};vx=0;vy=0;
    settledDrawn=false;
  };
  window.__haloResume=function(){
    resize();
    target=null;pos=null;vx=0;vy=0;
    settledDrawn=false;
  };
  function frame(){
    requestAnimationFrame(frame);
    if(!ctx||!pos||!target){return;}
    var settled=Math.abs(vx)<0.05&&Math.abs(vy)<0.05
      &&Math.abs(target.x-pos.x)<0.1&&Math.abs(target.y-pos.y)<0.1
      &&Math.abs(opacityTarget-opacity)<0.005;
    if(settled&&settledDrawn){return;}
    if(settled){settledDrawn=true;}
    ctx.clearRect(0,0,canvas.width,canvas.height);
    vx=(vx+(target.x-pos.x)*STIFF)*DAMP;
    vy=(vy+(target.y-pos.y)*STIFF)*DAMP;
    pos.x+=vx;pos.y+=vy;
    opacity+=(opacityTarget-opacity)*0.12;
    var fg=isForegroundMode(mode);
    var r=(fg?26:(mode==='background'?18:20))*dpr;
    var x=pos.x*dpr,y=pos.y*dpr;
    var g=ctx.createRadialGradient(x,y,r*0.15,x,y,r);
    g.addColorStop(0,'rgba(110,231,183,'+(0.55*opacity)+')');
    g.addColorStop(0.55,'rgba(52,211,153,'+(0.3*opacity)+')');
    g.addColorStop(1,'rgba(52,211,153,0)');
    ctx.fillStyle=g;
    ctx.beginPath();ctx.arc(x,y,r,0,Math.PI*2);ctx.fill();
    if(fg){
      ctx.strokeStyle='rgba(110,231,183,'+(0.5*opacity)+')';
      ctx.lineWidth=1.5*dpr;
      ctx.beginPath();ctx.arc(x,y,r*0.62,0,Math.PI*2);ctx.stroke();
    }
  }
  frame();
})();
</script></body></html>"#;

#[cfg(test)]
mod tests {
    use super::*;

    fn layout(x: i32, y: i32, width: u32, height: u32, scale: f64) -> MonitorLayout {
        MonitorLayout {
            origin_x: x,
            origin_y: y,
            width,
            height,
            scale,
        }
    }

    fn assert_point(actual: (f64, f64), expected: (f64, f64)) {
        assert!((actual.0 - expected.0).abs() < 0.001, "x: {actual:?}");
        assert!((actual.1 - expected.1).abs() < 0.001, "y: {actual:?}");
    }

    #[test]
    fn single_screen_coordinates_use_monitor_scale() {
        let monitor = layout(0, 0, 2880, 1800, 2.0);
        assert!(cursor_in_layout(
            1000.0,
            800.0,
            monitor,
            2.0,
            CursorCoordinateSpace::WindowsPhysical
        ));
        assert_point(
            local_cursor_coordinates(
                1000.0,
                800.0,
                monitor,
                2.0,
                CursorCoordinateSpace::WindowsPhysical,
            ),
            (500.0, 400.0),
        );
    }

    #[test]
    fn negative_x_and_y_origins_are_preserved() {
        let monitor = layout(-1920, -1080, 1920, 1080, 1.0);
        assert!(cursor_in_layout(
            -1720.0,
            -780.0,
            monitor,
            1.0,
            CursorCoordinateSpace::WindowsPhysical
        ));
        assert_point(
            local_cursor_coordinates(
                -1720.0,
                -780.0,
                monitor,
                1.0,
                CursorCoordinateSpace::WindowsPhysical,
            ),
            (200.0, 300.0),
        );
    }

    #[test]
    fn mac_mixed_two_x_and_one_x_uses_primary_scale_for_cursor_only() {
        let secondary = layout(1440, 0, 1920, 1080, 1.0);
        assert!(cursor_in_layout(
            3200.0,
            600.0,
            secondary,
            2.0,
            CursorCoordinateSpace::MacPrimaryPhysicalizedGlobalLogical
        ));
        assert_point(
            local_cursor_coordinates(
                3200.0,
                600.0,
                secondary,
                2.0,
                CursorCoordinateSpace::MacPrimaryPhysicalizedGlobalLogical,
            ),
            (160.0, 300.0),
        );
    }

    #[test]
    fn monitor_switch_selects_new_bounds_and_local_point() {
        let primary = layout(0, 0, 2880, 1800, 2.0);
        let secondary = layout(1440, 0, 1920, 1080, 1.0);
        let before = (2000.0, 1000.0);
        let after = (3200.0, 600.0);
        assert!(cursor_in_layout(
            before.0,
            before.1,
            primary,
            2.0,
            CursorCoordinateSpace::MacPrimaryPhysicalizedGlobalLogical
        ));
        assert!(!cursor_in_layout(
            after.0,
            after.1,
            primary,
            2.0,
            CursorCoordinateSpace::MacPrimaryPhysicalizedGlobalLogical
        ));
        assert!(cursor_in_layout(
            after.0,
            after.1,
            secondary,
            2.0,
            CursorCoordinateSpace::MacPrimaryPhysicalizedGlobalLogical
        ));
        assert_point(
            local_cursor_coordinates(
                after.0,
                after.1,
                secondary,
                2.0,
                CursorCoordinateSpace::MacPrimaryPhysicalizedGlobalLogical,
            ),
            (160.0, 300.0),
        );
    }

    #[test]
    fn stale_generation_cannot_complete_or_fail_current_load() {
        let mut lifecycle = HaloLifecycle::<()>::default();
        let ShowAction::Build { generation } = lifecycle.request_show() else {
            panic!("first show must build");
        };
        assert!(!lifecycle.complete_loading(generation + 1, ()));
        assert!(!lifecycle.fail_loading(generation + 1));
        assert!(matches!(
            lifecycle.phase,
            HaloPhase::Loading { generation: current } if current == generation
        ));
    }

    #[test]
    fn loading_records_hide_and_mode_before_ready() {
        let mut lifecycle = HaloLifecycle::<()>::default();
        let ShowAction::Build { generation } = lifecycle.request_show() else {
            panic!("first show must build");
        };
        lifecycle.request_hide();
        lifecycle.request_mode(HaloMode::Idle);
        assert!(lifecycle.complete_loading(generation, ()));
        assert!(!lifecycle.desired.visible);
        assert_eq!(lifecycle.desired.mode, HaloMode::Idle);
        assert!(lifecycle.is_ready_generation(generation));
    }

    #[test]
    fn failed_load_retries_with_a_new_monotonic_generation() {
        let mut lifecycle = HaloLifecycle::<()>::default();
        let ShowAction::Build { generation: first } = lifecycle.request_show() else {
            panic!("first show must build");
        };
        assert!(lifecycle.fail_loading(first));
        let ShowAction::Build { generation: second } = lifecycle.request_show() else {
            panic!("retry must build");
        };
        assert!(second > first);
        assert_eq!(second, first + 1);
    }

    #[test]
    fn halo_mode_parses_all_modes_and_distinguishes_foreground_chrome() {
        for (raw, expected, shows_chrome) in [
            ("active", HaloMode::Active, true),
            ("foreground", HaloMode::Foreground, true),
            ("takeover", HaloMode::Takeover, true),
            ("background", HaloMode::Background, false),
            ("idle", HaloMode::Idle, false),
        ] {
            let parsed = HaloMode::parse(raw).expect("mode should parse");
            assert_eq!(parsed, expected);
            assert_eq!(parsed.as_str(), raw);
            assert_eq!(parsed.shows_foreground_chrome(), shows_chrome);
        }
        assert!(HaloMode::parse("invalid").is_err());
        assert!(HaloMode::parse("").is_err());
    }

    #[test]
    fn sanitize_overlay_text_collapses_whitespace_and_truncates_cleanly() {
        assert_eq!(sanitize_overlay_text(None, 20), None);
        assert_eq!(sanitize_overlay_text(Some("   \n\t "), 20), None);
        assert_eq!(
            sanitize_overlay_text(Some("  Agent Neo\n\t正在操作 Safari  "), 60),
            Some("Agent Neo 正在操作 Safari".to_string())
        );
        assert_eq!(
            sanitize_overlay_text(Some("abcdef"), 4),
            Some("abc…".to_string())
        );
    }

    #[test]
    fn target_rect_selects_monitor_and_projects_into_local_css_pixels() {
        let primary = layout(0, 0, 2880, 1800, 2.0); // logical: [0..1440, 0..900]
        let secondary = layout(1440, 0, 1920, 1080, 1.0); // logical: [1440..3360, 0..1080]
        let layouts = [primary, secondary];

        let on_secondary = HaloTargetRect {
            x: 1600.0,
            y: 120.0,
            width: 800.0,
            height: 600.0,
        };
        assert_eq!(select_monitor_for_target(&layouts, on_secondary), Some(secondary));
        let projected = project_target_rect_to_monitor(on_secondary, secondary)
            .expect("should project onto secondary");
        assert_point((projected.x, projected.y), (160.0, 120.0));
        assert_point((projected.width, projected.height), (800.0, 600.0));

        // Partially overhanging target rect is clamped to the monitor bounds.
        let overhang = HaloTargetRect {
            x: -100.0,
            y: 50.0,
            width: 500.0,
            height: 400.0,
        };
        let clamped = project_target_rect_to_monitor(overhang, primary)
            .expect("overhanging rect should clamp to primary");
        assert_point((clamped.x, clamped.y), (0.0, 50.0));
        assert_point((clamped.width, clamped.height), (400.0, 400.0));

        // Off-screen or degenerate rect falls back to full-screen (None).
        assert!(project_target_rect_to_monitor(
            HaloTargetRect { x: 5000.0, y: 0.0, width: 400.0, height: 300.0 },
            primary
        )
        .is_none());
        assert!(project_target_rect_to_monitor(
            HaloTargetRect { x: 10.0, y: 10.0, width: 0.0, height: 100.0 },
            primary
        )
        .is_none());
        assert!(project_target_rect_to_monitor(
            HaloTargetRect { x: f64::NAN, y: 10.0, width: 100.0, height: 100.0 },
            primary
        )
        .is_none());
    }

    #[test]
    fn hud_payload_includes_border_and_pill_in_foreground_and_strips_in_background_or_idle() {
        let mut lifecycle = HaloLifecycle::<()>::default();
        lifecycle.desired.layout = Some(layout(0, 0, 2880, 1800, 2.0));
        lifecycle.request_mode_with_hud(
            HaloMode::Foreground,
            Some("Agent Neo 正在操作 Safari · 双按 Esc 停止".to_string()),
            Some("Safari".to_string()),
            Some(HaloTargetRect {
                x: 100.0,
                y: 80.0,
                width: 900.0,
                height: 600.0,
            }),
        );

        let fg = build_hud_payload(&lifecycle.desired);
        assert_eq!(fg["mode"], "foreground");
        assert_eq!(fg["showBorder"], true);
        assert_eq!(fg["statusLabel"], "Agent Neo 正在操作 Safari · 双按 Esc 停止");
        assert_eq!(fg["appName"], "Safari");
        assert_eq!(fg["targetRect"]["x"], 100.0);
        assert_eq!(fg["targetRect"]["width"], 900.0);

        // Switching to a new foreground app without target_rect clears stale target_rect.
        lifecycle.request_mode_with_hud(
            HaloMode::Takeover,
            Some("Agent Neo 正在操作 Notes · 双按 Esc 停止".to_string()),
            Some("Notes".to_string()),
            None,
        );
        let takeover = build_hud_payload(&lifecycle.desired);
        assert_eq!(takeover["mode"], "takeover");
        assert_eq!(takeover["showBorder"], true);
        assert_eq!(takeover["appName"], "Notes");
        assert!(takeover["targetRect"].is_null());

        // Switching to background hides border & clears status pill.
        lifecycle.request_mode(HaloMode::Background);
        let bg = build_hud_payload(&lifecycle.desired);
        assert_eq!(bg["mode"], "background");
        assert_eq!(bg["showBorder"], false);
        assert!(bg["statusLabel"].is_null());
        assert!(bg["appName"].is_null());
        assert!(bg["targetRect"].is_null());
    }

    #[test]
    fn clear_foreground_chrome_resets_mode_and_hud_metadata() {
        let mut lifecycle = HaloLifecycle::<()>::default();
        lifecycle.request_mode_with_hud(
            HaloMode::Foreground,
            Some("Agent Neo is controlling Safari · Press Esc twice to stop".to_string()),
            Some("Safari".to_string()),
            Some(HaloTargetRect { x: 10.0, y: 10.0, width: 300.0, height: 200.0 }),
        );
        lifecycle.clear_foreground_chrome();
        assert_eq!(lifecycle.desired.mode, HaloMode::Idle);
        assert!(lifecycle.desired.status_label.is_none());
        assert!(lifecycle.desired.app_name.is_none());
        assert!(lifecycle.desired.target_rect.is_none());
    }

    #[test]
    fn overlay_html_and_capture_exclusion_contracts_stay_intact() {
        assert!(HALO_HTML.contains("id=\"halo-border\""));
        assert!(HALO_HTML.contains("id=\"halo-pill\""));
        assert!(HALO_HTML.contains("window.__haloHud"));
        assert!(HALO_HTML.contains("halo-border-pulse"));
        let source = include_str!("agent_halo.rs");
        assert!(source.contains("setSharingType(NSWindowSharingType::None)"));
        assert!(source.contains("WDA_EXCLUDEFROMCAPTURE"));
        assert!(source.contains("SetWindowDisplayAffinity"));
        assert!(source.contains(".content_protected(true)"));
    }
}
