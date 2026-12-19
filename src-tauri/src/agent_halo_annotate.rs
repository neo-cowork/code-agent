use super::escape::{register_temporary_escape, EscapeLease, LIFECYCLE};
use super::{on_temporary_escape, AgentHaloState};
#[cfg(target_os = "macos")]
use super::raise_halo_window_level;
use tauri_plugin_global_shortcut::GlobalShortcutExt;
use std::sync::mpsc;
use std::time::{Duration, Instant};
use tauri::{
    webview::PageLoadEvent, AppHandle, LogicalPosition, LogicalSize, Manager, Position, State,
    WebviewUrl, WebviewWindow, WebviewWindowBuilder,
};

const ANNOTATION_LABEL: &str = "screen-annotation";
const MAX_DURATION_MS: u64 = 5000;
const CAPTION_MAX_CHARS: usize = 80;
const ANNOTATION_HTML: &str = "<!DOCTYPE html><html><head><meta charset=\"utf-8\"><style>html,body{margin:0;background:transparent;overflow:hidden;width:100%;height:100%}</style></head><body></body></html>";

#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct DisplayLayout {
    pub id: u32,
    pub origin_x: i32,
    pub origin_y: i32,
    pub width: u32,
    pub height: u32,
    pub scale: f64,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct AxRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct PlacedAxRect {
    pub display_id: u32,
    pub local_x: f64,
    pub local_y: f64,
    pub local_w: f64,
    pub local_h: f64,
    pub window_origin: Position,
    pub logical_width: f64,
    pub logical_height: f64,
}

#[derive(Default)]
pub(crate) struct AnnotationMark {
    pub active: Option<u64>,
    next_id: u64,
}

#[derive(Default)]
pub(crate) struct AnnotationState {
    mark: AnnotationMark,
    window: Option<WebviewWindow>,
}

pub(crate) trait AnnotationEffects {
    fn register_escape(&mut self) -> bool;
    fn unregister_escape(&mut self) -> bool;
    fn show(&mut self) -> Result<(), String>;
    fn hide(&mut self);
}

pub(crate) fn annotation_duration_ms(requested: u64) -> u64 {
    if requested == 0 || requested > MAX_DURATION_MS {
        MAX_DURATION_MS
    } else {
        requested
    }
}

pub(crate) fn accept_caption(raw: &str) -> Result<(), &'static str> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.chars().count() > CAPTION_MAX_CHARS {
        return Err("screen annotation unavailable");
    }
    Ok(())
}

pub(crate) fn annotation_expired(elapsed_ms: u64, duration_ms: u64) -> bool {
    elapsed_ms >= duration_ms
}

fn logical_origin(display: &DisplayLayout) -> LogicalPosition<f64> {
    LogicalPosition::new(
        display.origin_x as f64 / display.scale,
        display.origin_y as f64 / display.scale,
    )
}

fn display_contains(display: &DisplayLayout, x: f64, y: f64) -> bool {
    if !display.scale.is_finite() || display.scale <= 0.0 {
        return false;
    }
    let origin = logical_origin(display);
    let width = display.width as f64 / display.scale;
    let height = display.height as f64 / display.scale;
    x >= origin.x && x < origin.x + width && y >= origin.y && y < origin.y + height
}

/// AX frames are already global logical points. Do not divide them by the primary scale.
pub(crate) fn place_ax_rect(displays: &[DisplayLayout], rect: AxRect) -> Option<PlacedAxRect> {
    if ![rect.x, rect.y, rect.width, rect.height].iter().all(|value| value.is_finite()) {
        return None;
    }
    if rect.width <= 0.0 || rect.height <= 0.0 {
        return None;
    }
    let center_x = rect.x + rect.width / 2.0;
    let center_y = rect.y + rect.height / 2.0;
    let display = displays.iter().find(|display| display_contains(display, center_x, center_y))?;
    // A physical position would be converted using the window's previous monitor scale.
    let origin = logical_origin(display);
    Some(PlacedAxRect {
        display_id: display.id,
        local_x: rect.x - origin.x,
        local_y: rect.y - origin.y,
        local_w: rect.width,
        local_h: rect.height,
        window_origin: Position::Logical(origin),
        logical_width: display.width as f64 / display.scale,
        logical_height: display.height as f64 / display.scale,
    })
}

pub(crate) fn begin_annotation(
    lease: &mut EscapeLease,
    mark: &mut AnnotationMark,
    blocked: bool,
    effects: &mut impl AnnotationEffects,
) -> Result<u64, &'static str> {
    if blocked || lease.countdown_owns() {
        return Err("screen annotation unavailable");
    }
    let replacing = mark.active.is_some();
    if !lease.try_annotation(|| effects.register_escape()) {
        return Err("screen annotation unavailable");
    }
    if let Err(err) = effects.show() {
        eprintln!("screen annotation show failed: {err}");
        if !replacing {
            lease.release_annotation(|| effects.unregister_escape());
        }
        return Err("screen annotation unavailable");
    }
    mark.next_id = mark.next_id.saturating_add(1);
    mark.active = Some(mark.next_id);
    Ok(mark.next_id)
}

pub(crate) fn end_annotation(
    lease: &mut EscapeLease,
    mark: &mut AnnotationMark,
    id: u64,
    effects: &mut impl AnnotationEffects,
) {
    if mark.active != Some(id) {
        return;
    }
    effects.hide();
    mark.active = None;
    lease.release_annotation(|| effects.unregister_escape());
}

pub(crate) fn withdraw_for_countdown(mark: &mut AnnotationMark, effects: &mut impl AnnotationEffects) {
    if mark.active.is_none() {
        return;
    }
    mark.active = None;
    effects.hide();
}

pub(crate) fn on_deadline(
    lease: &mut EscapeLease,
    mark: &mut AnnotationMark,
    id: u64,
    elapsed_ms: u64,
    duration_ms: u64,
    effects: &mut impl AnnotationEffects,
) {
    if annotation_expired(elapsed_ms, duration_ms) {
        end_annotation(lease, mark, id, effects);
    }
}

pub(crate) fn withdraw_live(app: &AppHandle) {
    let state = app.state::<AgentHaloState>();
    let Ok(mut guard) = state.annotation.lock() else {
        return;
    };
    let AnnotationState { mark, window } = &mut *guard;
    let mut effects = HideOnly { window };
    withdraw_for_countdown(mark, &mut effects);
}

pub(crate) fn on_escape(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let _ = end_screen_annotation(app).await;
    });
}

struct HideOnly<'a> {
    window: &'a mut Option<WebviewWindow>,
}

impl AnnotationEffects for HideOnly<'_> {
    fn register_escape(&mut self) -> bool { false }
    fn unregister_escape(&mut self) -> bool { false }
    fn show(&mut self) -> Result<(), String> { Err("screen annotation unavailable".into()) }
    fn hide(&mut self) { hide_mark(self.window); }
}

struct LiveFx<'a> {
    app: &'a AppHandle,
    window: &'a mut Option<WebviewWindow>,
    placed: PlacedAxRect,
    caption: String,
}

impl AnnotationEffects for LiveFx<'_> {
    fn register_escape(&mut self) -> bool {
        register_temporary_escape(self.app, |shortcut_app| {
            on_temporary_escape(shortcut_app);
        })
    }

    fn unregister_escape(&mut self) -> bool {
        match self.app.global_shortcut().unregister("Escape") {
            Ok(()) => true,
            Err(err) => {
                eprintln!("Temporary Escape cleanup failed: {err}");
                false
            }
        }
    }

    fn show(&mut self) -> Result<(), String> {
        show_mark(self.app, self.window, &self.placed, &self.caption)
    }

    fn hide(&mut self) { hide_mark(self.window); }
}

fn current_displays(app: &AppHandle) -> Result<Vec<DisplayLayout>, String> {
    let monitors = app.available_monitors().map_err(|_| "screen annotation unavailable".to_string())?;
    Ok(monitors.iter().enumerate().map(|(index, monitor)| DisplayLayout {
        id: index as u32,
        origin_x: monitor.position().x,
        origin_y: monitor.position().y,
        width: monitor.size().width,
        height: monitor.size().height,
        scale: monitor.scale_factor(),
    }).collect())
}

fn hide_mark(window: &mut Option<WebviewWindow>) {
    if let Some(window) = window.as_ref() {
        let _ = window.eval("document.body.replaceChildren()");
        let _ = window.hide();
    }
}

enum Readiness {
    Ready,
    TimedOut,
}

/// The page-load callback only reports readiness. Placement, drawing and show
/// happen afterwards, for the request that is current at that moment. A timeout
/// retires the window so a late load cannot draw the caption it captured.
fn finish_first_window<W>(
    window: &mut Option<W>,
    readiness: Readiness,
    retire: impl FnOnce(W),
    present: impl FnOnce(&mut W) -> Result<(), String>,
) -> Result<(), String> {
    match readiness {
        Readiness::TimedOut => {
            if let Some(window) = window.take() {
                retire(window);
            }
            Err("screen annotation unavailable".into())
        }
        Readiness::Ready => match window.as_mut() {
            Some(window) => present(window),
            None => Err("screen annotation unavailable".into()),
        },
    }
}

fn retire_native(window: WebviewWindow) {
    let _ = window.eval("document.body.replaceChildren()");
    let _ = window.hide();
    let _ = window.destroy();
}

fn draw_mark(window: &WebviewWindow, placed: &PlacedAxRect, caption: &str) -> Result<(), String> {
    let draw = include_str!("agent_halo_annotate.js");
    let args = serde_json::json!([placed.local_x, placed.local_y, placed.local_w, placed.local_h, caption]);
    window.eval(&format!("({draw})(...{args})")).map_err(|_| "screen annotation unavailable".to_string())
}

fn place_window(window: &WebviewWindow, placed: &PlacedAxRect) -> Result<(), String> {
    window.set_position(placed.window_origin)
        .map_err(|_| "screen annotation unavailable".to_string())?;
    window.set_size(LogicalSize::new(placed.logical_width, placed.logical_height))
        .map_err(|_| "screen annotation unavailable".to_string())?;
    let _ = window.set_ignore_cursor_events(true);
    #[cfg(target_os = "macos")]
    {
        let window_for_level = window.clone();
        let _ = window.app_handle().run_on_main_thread(move || {
            if let Ok(ptr) = window_for_level.ns_window() {
                unsafe { raise_halo_window_level(ptr) };
            }
        });
    }
    Ok(())
}

fn present_mark(window: &WebviewWindow, placed: &PlacedAxRect, caption: &str) -> Result<(), String> {
    place_window(window, placed)?;
    draw_mark(window, placed, caption)?;
    window.show().map_err(|_| "screen annotation unavailable".to_string())
}

fn show_mark(
    app: &AppHandle,
    slot: &mut Option<WebviewWindow>,
    placed: &PlacedAxRect,
    caption: &str,
) -> Result<(), String> {
    eprintln!("screen-annotation display={}", placed.display_id);
    if let Some(window) = slot.as_ref() {
        return present_mark(window, placed, caption);
    }
    let (tx, rx) = mpsc::channel();
    use base64::{engine::general_purpose::STANDARD, Engine as _};
    let data_url = format!("data:text/html;base64,{}", STANDARD.encode(ANNOTATION_HTML.as_bytes()));
    let url: tauri::Url = data_url.parse().map_err(|_| "screen annotation unavailable".to_string())?;
    let window = WebviewWindowBuilder::new(app, ANNOTATION_LABEL, WebviewUrl::External(url))
        .inner_size(placed.logical_width, placed.logical_height)
        .transparent(true)
        .decorations(false)
        .always_on_top(true)
        .shadow(false)
        .focused(false)
        .skip_taskbar(true)
        .resizable(false)
        .closable(false)
        .minimizable(false)
        .visible(false)
        .on_page_load(move |_window, payload| {
            if payload.event() == PageLoadEvent::Finished {
                let _ = tx.send(());
            }
        })
        .build()
        .map_err(|_| "screen annotation unavailable".to_string())?;
    let _ = window.set_ignore_cursor_events(true);
    *slot = Some(window);
    let readiness = match rx.recv_timeout(Duration::from_secs(2)) {
        Ok(()) => Readiness::Ready,
        Err(_) => Readiness::TimedOut,
    };
    finish_first_window(slot, readiness, retire_native, |window| present_mark(window, placed, caption))
}

#[tauri::command]
pub async fn start_screen_annotation(
    app: AppHandle,
    state: State<'_, AgentHaloState>,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    caption: String,
    duration_ms: u64,
) -> Result<(), String> {
    accept_caption(&caption).map_err(|err| err.to_string())?;
    let duration = annotation_duration_ms(duration_ms);
    let displays = current_displays(&app)?;
    let placed = place_ax_rect(&displays, AxRect { x, y, width, height })
        .ok_or_else(|| "screen annotation unavailable".to_string())?;
    let mut lease = LIFECYCLE.lock().await;
    let mut guard = state.annotation.lock().map_err(|_| "screen annotation unavailable".to_string())?;
    let AnnotationState { mark, window } = &mut *guard;
    let mut effects = LiveFx {
        app: &app,
        window,
        placed,
        caption: caption.trim().to_string(),
    };
    let id = begin_annotation(&mut lease, mark, false, &mut effects)
        .map_err(|err| err.to_string())?;
    drop(effects);
    drop(guard);
    drop(lease);
    let started = Instant::now();
    let app_for_deadline = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(duration));
        tauri::async_runtime::spawn(async move {
            let _ = end_annotation_id(app_for_deadline, id, Some((started, duration))).await;
        });
    });
    Ok(())
}

#[tauri::command]
pub async fn end_screen_annotation(app: AppHandle) -> Result<(), String> {
    let state = app.state::<AgentHaloState>();
    let id = state.annotation.lock().ok().and_then(|guard| guard.mark.active);
    if let Some(id) = id {
        end_annotation_id(app, id, None).await?;
    }
    Ok(())
}

async fn end_annotation_id(
    app: AppHandle,
    id: u64,
    timer: Option<(Instant, u64)>,
) -> Result<(), String> {
    let mut lease = LIFECYCLE.lock().await;
    let state = app.state::<AgentHaloState>();
    let mut guard = state.annotation.lock().map_err(|_| "screen annotation unavailable".to_string())?;
    let AnnotationState { mark, window } = &mut *guard;
    let mut effects = LiveFx {
        app: &app,
        window,
        placed: PlacedAxRect {
            display_id: 0,
            local_x: 0.0,
            local_y: 0.0,
            local_w: 1.0,
            local_h: 1.0,
            window_origin: LogicalPosition::new(0.0, 0.0).into(),
            logical_width: 1.0,
            logical_height: 1.0,
        },
        caption: String::new(),
    };
    if let Some((started, duration)) = timer {
        let elapsed = started.elapsed().as_millis() as u64;
        on_deadline(&mut lease, mark, id, elapsed, duration, &mut effects);
    } else {
        end_annotation(&mut lease, mark, id, &mut effects);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Rec {
        register: bool,
        show_ok: bool,
        registers: u32,
        unregisters: u32,
        shows: u32,
        hides: u32,
    }

    impl AnnotationEffects for Rec {
        fn register_escape(&mut self) -> bool {
            self.registers += 1;
            self.register
        }
        fn unregister_escape(&mut self) -> bool {
            self.unregisters += 1;
            true
        }
        fn show(&mut self) -> Result<(), String> {
            self.shows += 1;
            if self.show_ok { Ok(()) } else { Err("screen annotation unavailable".into()) }
        }
        fn hide(&mut self) { self.hides += 1; }
    }

    fn rec(register: bool, show_ok: bool) -> Rec {
        Rec { register, show_ok, registers: 0, unregisters: 0, shows: 0, hides: 0 }
    }

    fn display(id: u32, x: i32, y: i32, width: u32, height: u32, scale: f64) -> DisplayLayout {
        DisplayLayout { id, origin_x: x, origin_y: y, width, height, scale }
    }

    fn assert_close(actual: f64, expected: f64) {
        assert!((actual - expected).abs() < 0.001, "{actual} != {expected}");
    }

    #[test]
    fn mixed_scale_ax_rect_uses_per_display_scale_not_primary() {
        let displays = [
            display(1, 0, 0, 2880, 1800, 2.0),
            display(2, 1440, 0, 1920, 1080, 1.0),
        ];
        let placed = place_ax_rect(&displays, AxRect { x: 1600.0, y: 280.0, width: 40.0, height: 40.0 })
            .expect("secondary display");
        assert_eq!(placed.display_id, 2);
        assert_close(placed.local_x, 160.0);
        assert_close(placed.local_y, 280.0);
        assert_close(placed.local_w, 40.0);
        assert_close(placed.local_h, 40.0);
        assert_eq!(placed.window_origin, Position::Logical(LogicalPosition::new(1440.0, 0.0)));
    }

    #[test]
    fn mixed_scale_window_origin_on_retina_secondary() {
        let displays = [
            display(1, 0, 0, 1920, 1080, 1.0),
            display(2, 3840, -360, 2880, 1800, 2.0),
        ];
        let placed = place_ax_rect(&displays, AxRect { x: 2080.0, y: 100.0, width: 40.0, height: 40.0 })
            .expect("secondary display");
        assert_eq!(placed.display_id, 2);
        assert_close(placed.local_x, 160.0);
        assert_close(placed.local_y, 280.0);
        assert_eq!(placed.window_origin, Position::Logical(LogicalPosition::new(1920.0, -180.0)));
    }

    #[test]
    fn negative_origin_ax_rect_stays_on_that_display() {
        let displays = [display(7, -3840, -2160, 3840, 2160, 2.0)];
        let placed = place_ax_rect(&displays, AxRect { x: -1720.0, y: -780.0, width: 40.0, height: 20.0 })
            .expect("negative display");
        assert_eq!(placed.display_id, 7);
        assert_close(placed.local_x, 200.0);
        assert_close(placed.local_y, 300.0);
    }

    #[test]
    fn off_screen_or_non_positive_rect_is_unavailable() {
        let displays = [display(1, 0, 0, 2880, 1800, 2.0)];
        assert!(place_ax_rect(&displays, AxRect { x: 10.0, y: 10.0, width: 0.0, height: 20.0 }).is_none());
        assert!(place_ax_rect(&displays, AxRect { x: 9000.0, y: 10.0, width: 20.0, height: 20.0 }).is_none());
    }

    #[test]
    fn countdown_withdraw_keeps_escape_until_countdown_releases() {
        let mut lease = EscapeLease::default();
        let mut mark = AnnotationMark::default();
        let mut fx = rec(true, true);
        let id = begin_annotation(&mut lease, &mut mark, false, &mut fx).unwrap();
        assert_eq!(fx.registers, 1);
        assert_eq!(fx.shows, 1);
        withdraw_for_countdown(&mut mark, &mut fx);
        assert!(mark.active.is_none());
        assert_eq!(fx.hides, 1);
        lease.acquire(|| panic!("countdown must reuse the teaching Escape registration"));
        end_annotation(&mut lease, &mut mark, id, &mut fx);
        assert_eq!(fx.unregisters, 0);
        assert_eq!(fx.hides, 1);
        assert!(lease.countdown_owns());
    }

    #[test]
    fn countdown_ownership_refuses_a_second_mark() {
        let mut lease = EscapeLease::default();
        lease.acquire(|| true);
        let mut mark = AnnotationMark::default();
        let mut fx = rec(true, true);
        assert_eq!(
            begin_annotation(&mut lease, &mut mark, false, &mut fx),
            Err("screen annotation unavailable"),
        );
        assert_eq!(fx.shows, 0);
        assert_eq!(fx.registers, 0);
    }

    #[test]
    fn timed_expiry_ends_once() {
        let mut lease = EscapeLease::default();
        let mut mark = AnnotationMark::default();
        let mut fx = rec(true, true);
        let id = begin_annotation(&mut lease, &mut mark, false, &mut fx).unwrap();
        assert!(!annotation_expired(4999, 5000));
        assert!(annotation_expired(5000, 5000));
        on_deadline(&mut lease, &mut mark, id, 4999, 5000, &mut fx);
        assert_eq!(fx.hides, 0);
        on_deadline(&mut lease, &mut mark, id, 5000, 5000, &mut fx);
        assert_eq!(fx.hides, 1);
        assert_eq!(fx.unregisters, 1);
        assert!(mark.active.is_none());
        on_deadline(&mut lease, &mut mark, id, 5000, 5000, &mut fx);
        assert_eq!(fx.hides, 1);
        assert_eq!(fx.unregisters, 1);
    }

    #[test]
    fn register_failure_does_not_claim_the_mark() {
        let mut lease = EscapeLease::default();
        let mut mark = AnnotationMark::default();
        let mut fx = rec(false, true);
        assert_eq!(
            begin_annotation(&mut lease, &mut mark, false, &mut fx),
            Err("screen annotation unavailable"),
        );
        assert_eq!(fx.shows, 0);
        assert_eq!(fx.unregisters, 0);
        assert!(mark.active.is_none());
    }

    #[test]
    fn first_show_failure_is_returned() {
        let mut slot = Some(());
        let err = finish_first_window(
            &mut slot,
            Readiness::Ready,
            |_| {},
            |_| Err("screen annotation unavailable".into()),
        ).expect_err("show failure must surface");
        assert_eq!(err, "screen annotation unavailable");
        assert!(slot.is_some());
    }

    #[test]
    fn delayed_ready_after_timeout_does_not_draw() {
        let mut draws = 0;
        let mut slot = Some(());
        let err = finish_first_window(
            &mut slot,
            Readiness::TimedOut,
            |_| {},
            |_| {
                draws += 1;
                Ok(())
            },
        ).expect_err("timeout retires the first window");
        assert_eq!(err, "screen annotation unavailable");
        assert!(slot.is_none());
        let late = finish_first_window(
            &mut slot,
            Readiness::Ready,
            |_| {},
            |_| {
                draws += 1;
                Ok(())
            },
        ).expect_err("a late load must not draw");
        assert_eq!(late, "screen annotation unavailable");
        assert_eq!(draws, 0);
    }

    #[test]
    fn failed_second_show_keeps_escape_for_the_live_mark() {
        let mut lease = EscapeLease::default();
        let mut mark = AnnotationMark::default();
        let mut fx = rec(true, true);
        let id = begin_annotation(&mut lease, &mut mark, false, &mut fx).unwrap();
        fx.show_ok = false;
        assert_eq!(
            begin_annotation(&mut lease, &mut mark, false, &mut fx),
            Err("screen annotation unavailable"),
        );
        assert_eq!(mark.active, Some(id));
        assert_eq!(fx.unregisters, 0);
        end_annotation(&mut lease, &mut mark, id, &mut fx);
        assert_eq!(fx.unregisters, 1);
        assert!(mark.active.is_none());
    }

    #[test]
    fn show_failure_releases_escape_and_does_not_claim_the_mark() {
        let mut lease = EscapeLease::default();
        let mut mark = AnnotationMark::default();
        let mut fx = rec(true, false);
        assert_eq!(
            begin_annotation(&mut lease, &mut mark, false, &mut fx),
            Err("screen annotation unavailable"),
        );
        assert_eq!(fx.shows, 1);
        assert_eq!(fx.unregisters, 1);
        assert!(mark.active.is_none());
        assert!(!lease.countdown_owns());
    }
}
