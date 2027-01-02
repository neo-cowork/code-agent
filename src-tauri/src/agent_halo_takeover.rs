//! Emergency stop while Neo operates the computer: Esc twice in any app, or the real mouse
//! while Neo holds the pointer. The tap only listens, and exists only between arm and disarm.

use super::countdown::{self, POINTER_THRESHOLD_PX};
use super::escape::LIFECYCLE;
use super::{hide_overlay, show_overlay, AgentHaloState, CursorSample, HALO_LABEL};
use std::path::Path;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager, State, WebviewWindow};

const DOUBLE_PRESS: Duration = Duration::from_millis(500);
const NOTICE: Duration = Duration::from_millis(2500);
const DRIVER_BINARY: &str = "cua-driver";

#[derive(Clone, Copy, Debug)]
enum Input {
    Escape { repeat: bool },
    OtherKey,
    PointerMoved { dx: f64, dy: f64 },
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Source {
    User,
    Neo,
}

#[derive(Default)]
struct Gesture {
    first_escape: Option<Instant>,
    /// A countdown or an annotation holds Esc right now.
    escape_owned: bool,
    /// It took an Esc a moment ago, so the next quick press still belongs to it.
    escape_taken_until: Option<Instant>,
    /// A countdown watches the pointer itself.
    countdown: bool,
    pointer_held: bool,
    travel: (f64, f64),
}

impl Gesture {
    fn take_escape(&mut self, now: Instant) {
        self.first_escape = None;
        self.escape_taken_until = Some(now + DOUBLE_PRESS);
    }

    fn hold_pointer(&mut self, held: bool) {
        self.pointer_held = held;
        self.travel = (0.0, 0.0);
    }
}

/// Decides whether one input event is the user taking the computer back.
fn decide(input: Input, now: Instant, source: Source, state: &mut Gesture) -> Option<&'static str> {
    if source == Source::Neo {
        return None;
    }
    match input {
        Input::Escape { repeat: true } => None,
        Input::Escape { .. } if state.escape_owned => {
            state.take_escape(now);
            None
        }
        Input::Escape { .. } if state.escape_taken_until.is_some_and(|until| now < until) => None,
        Input::Escape { .. } => {
            let double = state
                .first_escape
                .is_some_and(|first| now.duration_since(first) <= DOUBLE_PRESS);
            state.first_escape = (!double).then_some(now);
            double.then_some("escape")
        }
        Input::OtherKey => {
            state.first_escape = None;
            None
        }
        Input::PointerMoved { .. } if !state.pointer_held || state.countdown => {
            state.travel = (0.0, 0.0);
            None
        }
        Input::PointerMoved { dx, dy } => {
            state.travel = (state.travel.0 + dx, state.travel.1 + dy);
            if state.travel.0.hypot(state.travel.1) < POINTER_THRESHOLD_PX {
                return None;
            }
            state.travel = (0.0, 0.0);
            Some("pointer_moved")
        }
    }
}

/// Only the running driver helper is Neo. Remote desktop and key remapping tools also post
/// events with a process id, and those are the user.
fn source_of(pid: i64, driver: &mut Option<i64>, path_of: impl FnOnce(i64) -> Option<String>) -> Source {
    if pid <= 0 {
        return Source::User;
    }
    if *driver != Some(pid) {
        let is_driver = path_of(pid)
            .is_some_and(|path| Path::new(&path).file_name().is_some_and(|name| name == DRIVER_BINARY));
        if !is_driver {
            return Source::User;
        }
        *driver = Some(pid);
    }
    Source::Neo
}

#[derive(Default)]
pub(super) struct TakeoverState {
    gesture: Gesture,
    /// Present only while the listener is really installed.
    hint: Option<String>,
    notice: Option<(String, Instant)>,
    drawn: Option<(String, i64, i64)>,
    driver: Option<i64>,
}

impl TakeoverState {
    fn notice_live(&self, now: Instant) -> bool {
        self.notice.as_ref().is_some_and(|(_, until)| now < *until)
    }

    /// The next draw call, or None when the halo already shows the right text in the right place.
    fn next_draw(&mut self, countdown: bool, x: f64, y: f64, now: Instant) -> Option<serde_json::Value> {
        let text = match &self.notice {
            _ if countdown => None,
            Some((text, until)) if now < *until => Some(text),
            _ => self.hint.as_ref(),
        };
        let wanted = text.map(|text| (text.clone(), x.round() as i64, y.round() as i64));
        if wanted == self.drawn {
            return None;
        }
        self.drawn = wanted;
        Some(match &self.drawn {
            Some((text, x, y)) => serde_json::json!([text, x, y]),
            None => serde_json::json!([null, 0, 0]),
        })
    }
}

trait Listener {
    /// A silent check. It must never make the system ask the user for a permission.
    fn check(&self) -> Result<(), &'static str>;
    fn install(&self) -> Result<(), &'static str>;
    fn remove(&self);
}

fn arm(state: &mut TakeoverState, hint: String, listener: &impl Listener, log: impl FnOnce(&str)) -> bool {
    state.gesture = Gesture::default();
    state.driver = None;
    match listener.check().and_then(|()| listener.install()) {
        Ok(()) => state.hint = Some(hint),
        Err(reason) => {
            state.hint = None;
            log(reason);
        }
    }
    state.hint.is_some()
}

fn disarm(state: &mut TakeoverState, listener: &impl Listener) {
    listener.remove();
    state.gesture = Gesture::default();
    state.hint = None;
    state.drawn = None;
}

/// Starts listening. Returns false, and stays silent for the user, when that is not possible.
#[tauri::command]
pub fn arm_takeover_stop(app: AppHandle, state: State<'_, AgentHaloState>, hint: String) -> bool {
    let tap = SystemTap(app.clone());
    let show = || {
        if let Err(error) = show_overlay(app, state.clone()) {
            eprintln!("[takeover-stop] hint not shown: {error}");
        }
    };
    start(&state, hint, &tap, show, |reason| eprintln!("[takeover-stop] not listening: {reason}"))
}

/// The hint is drawn on the halo, which may still be hidden: not every tool shows it.
fn start(
    state: &AgentHaloState,
    hint: String,
    listener: &impl Listener,
    show: impl FnOnce(),
    log: impl FnOnce(&str),
) -> bool {
    let installed = arm(&mut state.takeover.lock().unwrap(), hint, listener, log);
    if installed {
        show();
    }
    installed
}

fn stop(state: &AgentHaloState, listener: &impl Listener, notice: Option<String>) {
    let mut takeover = state.takeover.lock().unwrap();
    disarm(&mut takeover, listener);
    let stopped_with_notice = notice.is_some();
    if let Some(text) = notice {
        takeover.notice = Some((text, Instant::now() + NOTICE));
    }
    drop(takeover);
    if stopped_with_notice {
        super::clear_foreground_chrome(state);
    }
    release_overlay(state);
}

/// Hides the overlay unless the halo of a run owns it.
pub(super) fn release_overlay(state: &AgentHaloState) {
    if !countdown::owned(state) {
        let _ = hide_overlay(state);
    }
}

/// Neo holds the real pointer only while a foreground call or a drag is in flight.
#[tauri::command]
pub fn set_takeover_pointer(state: State<'_, AgentHaloState>, held: bool) {
    state.takeover.lock().unwrap().gesture.hold_pointer(held);
}

/// Stops listening. After an emergency stop the halo says so for a moment.
#[tauri::command]
pub fn disarm_takeover_stop(
    app: AppHandle,
    state: State<'_, AgentHaloState>,
    notice: Option<String>,
) -> Result<(), String> {
    let stopped = notice.is_some();
    stop(&state, &SystemTap(app.clone()), notice);
    if let Some(window) = app.get_webview_window(HALO_LABEL) {
        let _ = window.eval("document.getElementById('takeover')?.remove()");
    }
    if !stopped {
        return Ok(());
    }
    show_overlay(app.clone(), state)?;
    std::thread::spawn(move || {
        std::thread::sleep(NOTICE);
        release_overlay(&app.state::<AgentHaloState>());
    });
    Ok(())
}

pub(super) fn needs_overlay(state: &AgentHaloState) -> bool {
    let takeover = state.takeover.lock().unwrap();
    takeover.hint.is_some() || takeover.notice_live(Instant::now())
}

/// A countdown or an annotation used this Esc. The stop must not count it, nor a quick second one.
pub(super) fn escape_taken(app: &AppHandle) {
    let state = app.state::<AgentHaloState>();
    state.takeover.lock().unwrap().gesture.take_escape(Instant::now());
}

pub(super) fn poll(app: &AppHandle, window: &WebviewWindow, sample: CursorSample) {
    let state = app.state::<AgentHaloState>();
    let busy = countdown::active(&state);
    // Release the lock before the eval: the tap reads the same state on the main thread.
    let draw = state
        .takeover
        .lock()
        .unwrap()
        .next_draw(busy, sample.local_x, sample.local_y, Instant::now());
    if let Some(args) = draw {
        let script = include_str!("agent_halo_takeover.js");
        let _ = window.eval(&format!("({script})(...{args})"));
    }
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn on_input(app: &AppHandle, input: Input, pid: i64, path_of: impl FnOnce(i64) -> Option<String>) {
    let state = app.state::<AgentHaloState>();
    // Never wait here. A busy lease means a countdown or an annotation is just starting.
    let escape_owned = LIFECYCLE.try_lock().map_or(true, |lease| lease.registered());
    let countdown = countdown::active(&state);
    let mut guard = state.takeover.lock().unwrap();
    let source = source_of(pid, &mut guard.driver, path_of);
    guard.gesture.escape_owned = escape_owned;
    guard.gesture.countdown = countdown;
    let Some(reason) = decide(input, Instant::now(), source, &mut guard.gesture) else { return };
    drop(guard);
    let at_ms = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |at| at.as_millis() as u64);
    let app = app.clone();
    std::thread::spawn(move || {
        let payload = serde_json::json!({ "reason": reason, "atMs": at_ms });
        if let Err(error) = app.emit("cua-takeover-stop", payload) {
            eprintln!("[takeover-stop] event failed: {error}");
        }
    });
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
struct SystemTap(AppHandle);

#[cfg(not(target_os = "macos"))]
impl Listener for SystemTap {
    fn check(&self) -> Result<(), &'static str> {
        Err("this platform is not supported")
    }
    fn install(&self) -> Result<(), &'static str> {
        self.check()
    }
    fn remove(&self) {}
}

#[cfg(target_os = "macos")]
mod tap {
    use super::{on_input, Input, Listener, SystemTap};
    use crate::appshots::dual_command_hotkey::preflight_listen_event_access;
    use std::os::raw::{c_long, c_void};
    use std::sync::atomic::{AtomicPtr, Ordering};
    use std::sync::{Mutex, OnceLock};
    use tauri::AppHandle;

    const SESSION_TAP: u32 = 1;
    const HEAD_INSERT: u32 = 0;
    const LISTEN_ONLY: u32 = 1;
    const KEY_DOWN: u32 = 10;
    /// Mouse moved, and dragged with the left, right or another button.
    const MOVES: [u32; 4] = [5, 6, 7, 27];
    const DISABLED_BY_TIMEOUT: u32 = 0xFFFF_FFFE;
    const DISABLED_BY_USER_INPUT: u32 = 0xFFFF_FFFF;
    const FIELD_MOUSE_DELTA_X: u32 = 4;
    const FIELD_MOUSE_DELTA_Y: u32 = 5;
    const FIELD_KEY_REPEAT: u32 = 8;
    const FIELD_KEYCODE: u32 = 9;
    const FIELD_SOURCE_PID: u32 = 41;
    const ESCAPE_KEYCODE: i64 = 53;
    /// Control, Option and Command.
    const MODIFIERS: u64 = 0x0004_0000 | 0x0008_0000 | 0x0010_0000;

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct CGPoint {
        x: f64,
        y: f64,
    }

    type Callback = unsafe extern "C" fn(*const c_void, u32, *const c_void, *mut c_void) -> *const c_void;

    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGEventTapCreate(
            tap: u32,
            place: u32,
            options: u32,
            events: u64,
            callback: Callback,
            user_info: *mut c_void,
        ) -> *mut c_void;
        fn CGEventTapEnable(tap: *mut c_void, enable: bool);
        fn CGEventGetFlags(event: *const c_void) -> u64;
        fn CGEventGetIntegerValueField(event: *const c_void, field: u32) -> i64;
        fn CGEventGetLocation(event: *const c_void) -> CGPoint;
    }

    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        static kCFAllocatorDefault: *mut c_void;
        static kCFRunLoopCommonModes: *const c_void;
        fn CFRunLoopGetMain() -> *mut c_void;
        fn CFMachPortCreateRunLoopSource(allocator: *mut c_void, port: *mut c_void, order: c_long) -> *mut c_void;
        fn CFMachPortInvalidate(port: *mut c_void);
        fn CFRunLoopAddSource(run_loop: *mut c_void, source: *mut c_void, mode: *const c_void);
        fn CFRunLoopRemoveSource(run_loop: *mut c_void, source: *mut c_void, mode: *const c_void);
        fn CFRelease(object: *const c_void);
    }

    #[link(name = "System", kind = "dylib")]
    extern "C" {
        fn proc_pidpath(pid: i32, buffer: *mut c_void, size: u32) -> i32;
    }

    static APP: OnceLock<AppHandle> = OnceLock::new();
    static TAP: AtomicPtr<c_void> = AtomicPtr::new(std::ptr::null_mut());
    static SOURCE: AtomicPtr<c_void> = AtomicPtr::new(std::ptr::null_mut());
    static LAST_POINT: Mutex<Option<CGPoint>> = Mutex::new(None);

    impl Listener for SystemTap {
        fn check(&self) -> Result<(), &'static str> {
            if preflight_listen_event_access() {
                Ok(())
            } else {
                Err("Input Monitoring is not allowed for this app")
            }
        }

        fn install(&self) -> Result<(), &'static str> {
            let _ = APP.set(self.0.clone());
            install()
        }

        fn remove(&self) {
            remove();
        }
    }

    fn install() -> Result<(), &'static str> {
        if !TAP.load(Ordering::SeqCst).is_null() {
            return Ok(());
        }
        let events = MOVES.iter().fold(1_u64 << KEY_DOWN, |mask, kind| mask | 1 << kind);
        unsafe {
            let tap = CGEventTapCreate(SESSION_TAP, HEAD_INSERT, LISTEN_ONLY, events, callback, std::ptr::null_mut());
            if tap.is_null() {
                return Err("the system refused the event tap");
            }
            let source = CFMachPortCreateRunLoopSource(kCFAllocatorDefault, tap, 0);
            if source.is_null() {
                CFMachPortInvalidate(tap);
                CFRelease(tap);
                return Err("the event tap has no run loop source");
            }
            TAP.store(tap, Ordering::SeqCst);
            SOURCE.store(source, Ordering::SeqCst);
            CFRunLoopAddSource(CFRunLoopGetMain(), source, kCFRunLoopCommonModes);
            CGEventTapEnable(tap, true);
        }
        Ok(())
    }

    fn remove() {
        let tap = TAP.swap(std::ptr::null_mut(), Ordering::SeqCst);
        let source = SOURCE.swap(std::ptr::null_mut(), Ordering::SeqCst);
        *LAST_POINT.lock().unwrap() = None;
        if tap.is_null() {
            return;
        }
        unsafe {
            CGEventTapEnable(tap, false);
            CFRunLoopRemoveSource(CFRunLoopGetMain(), source, kCFRunLoopCommonModes);
            CFMachPortInvalidate(tap);
            CFRelease(source);
            CFRelease(tap);
        }
    }

    fn path_of(pid: i64) -> Option<String> {
        let mut buffer = vec![0_u8; 4096];
        let length = unsafe { proc_pidpath(i32::try_from(pid).ok()?, buffer.as_mut_ptr().cast(), 4096) };
        buffer.truncate(usize::try_from(length).ok().filter(|length| *length > 0)?);
        String::from_utf8(buffer).ok()
    }

    pub(super) fn key_input(keycode: i64, flags: u64, repeat: bool) -> Input {
        if keycode == ESCAPE_KEYCODE && flags & MODIFIERS == 0 {
            Input::Escape { repeat }
        } else {
            Input::OtherKey
        }
    }

    /// Relative motion ignores the jumps Neo makes. Some remote desktops only send positions.
    pub(super) fn step(delta: (i64, i64), from: Option<(f64, f64)>, to: (f64, f64)) -> (f64, f64) {
        match from {
            _ if delta != (0, 0) => (delta.0 as f64, delta.1 as f64),
            Some(from) => (to.0 - from.0, to.1 - from.1),
            None => (0.0, 0.0),
        }
    }

    unsafe extern "C" fn callback(
        _proxy: *const c_void,
        kind: u32,
        event: *const c_void,
        _user_info: *mut c_void,
    ) -> *const c_void {
        if kind == DISABLED_BY_TIMEOUT || kind == DISABLED_BY_USER_INPUT {
            let tap = TAP.load(Ordering::SeqCst);
            if !tap.is_null() {
                CGEventTapEnable(tap, true);
            }
            return event;
        }
        let Some(app) = APP.get() else { return event };
        let field = |field| CGEventGetIntegerValueField(event, field);
        let input = if kind == KEY_DOWN {
            key_input(field(FIELD_KEYCODE), CGEventGetFlags(event), field(FIELD_KEY_REPEAT) != 0)
        } else {
            let to = CGEventGetLocation(event);
            let from = LAST_POINT.lock().unwrap().replace(to).map(|point| (point.x, point.y));
            let (dx, dy) = step((field(FIELD_MOUSE_DELTA_X), field(FIELD_MOUSE_DELTA_Y)), from, (to.x, to.y));
            Input::PointerMoved { dx, dy }
        };
        on_input(app, input, field(FIELD_SOURCE_PID), path_of);
        event
    }
}

#[cfg(test)]
#[path = "agent_halo_takeover_tests.rs"]
mod tests;
