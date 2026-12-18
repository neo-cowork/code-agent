use super::{
    agent_halo_hide, resolve_cursor_sample, show_overlay, AgentHaloState, CursorSample, HALO_LABEL,
};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, State, WebviewWindow};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

const POINTER_THRESHOLD_PX: f64 = 10.0;

#[derive(Debug, PartialEq)]
enum Tick {
    Ticking { remaining_secs: u64 },
    Cancelled { reason: &'static str },
    Elapsed,
}

fn tick(elapsed_ms: u64, duration_ms: u64, pointer_delta_px: f64, esc_pressed: bool) -> Tick {
    if elapsed_ms >= duration_ms {
        Tick::Elapsed
    } else if esc_pressed {
        Tick::Cancelled { reason: "escape" }
    } else if pointer_delta_px >= POINTER_THRESHOLD_PX {
        Tick::Cancelled {
            reason: "pointer_moved",
        }
    } else {
        Tick::Ticking {
            remaining_secs: (duration_ms - elapsed_ms).div_ceil(1000),
        }
    }
}

// Only the caller that successfully acquired Escape may release it.
pub(crate) fn register_temporary_escape(
    app: &AppHandle,
    pressed: impl Fn(&AppHandle) + Send + Sync + 'static,
) -> bool {
    if app.global_shortcut().is_registered("Escape") {
        eprintln!("Temporary Escape unavailable: shortcut already registered");
        return false;
    }
    match app
        .global_shortcut()
        .on_shortcut("Escape", move |app, _, event| {
            if event.state == ShortcutState::Pressed {
                pressed(app);
            }
        }) {
        Ok(()) => true,
        Err(err) => {
            eprintln!("Temporary Escape unavailable: {err}");
            false
        }
    }
}

struct Countdown {
    id: String,
    started: Instant,
    duration: u64,
    origin: CursorSample,
    title: String,
    hint: String,
    displayed: u64,
    cancelled: bool,
}

#[derive(Default)]
pub(super) struct CountdownState {
    active: Vec<Countdown>,
    owned: bool,
}

// Escape is process-wide. Serialize first-show/registration through insertion,
// and last-removal through unregister, without holding the cursor poller's lock
// across window or shortcut calls. The deadline fallback uses the same lock.
#[derive(Default)]
struct EscapeLease(bool);

impl EscapeLease {
    fn acquire(&mut self, register: impl FnOnce() -> bool) {
        if !self.0 {
            self.0 = register();
        }
    }

    fn release(&mut self, unregister: impl FnOnce() -> bool) {
        if self.0 && unregister() {
            self.0 = false;
        }
    }
}

static LIFECYCLE: tauri::async_runtime::Mutex<EscapeLease> =
    tauri::async_runtime::Mutex::const_new(EscapeLease(false));

pub(super) fn set_owner(state: &AgentHaloState, owned: bool) -> bool {
    let mut guard = state.countdown.lock().unwrap();
    guard.owned = owned;
    !guard.active.is_empty()
}

#[tauri::command]
pub async fn start_halo_countdown(
    app: AppHandle,
    state: State<'_, AgentHaloState>,
    grace_id: String,
    duration_ms: u64,
    title: String,
    hint: String,
) -> Result<(), String> {
    let started = Instant::now();
    let mut lease = LIFECYCLE.lock().await;
    let origin = resolve_cursor_sample(&app)?;
    let first = {
        let guard = state.countdown.lock().unwrap();
        if guard.active.iter().any(|c| c.id == grace_id) {
            return Ok(());
        }
        guard.active.is_empty()
    };
    if first {
        show_overlay(app.clone(), state.clone())?;
        lease.acquire(|| {
            register_temporary_escape(&app, |app| {
                let state = app.state::<AgentHaloState>();
                let mut guard = state.countdown.lock().unwrap();
                if let Some(c) = guard.active.first_mut() {
                    update(app, c, None, true);
                }
            })
        });
    }
    state.countdown.lock().unwrap().active.push(Countdown {
        id: grace_id.clone(),
        started,
        duration: duration_ms,
        origin,
        title,
        hint,
        displayed: 0,
        cancelled: false,
    });
    // Release even if the renderer goes away or the overlay never finishes loading.
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(duration_ms).saturating_sub(started.elapsed()));
        tauri::async_runtime::spawn(end_halo_countdown(app, grace_id));
    });
    Ok(())
}

#[tauri::command]
pub async fn end_halo_countdown(app: AppHandle, grace_id: String) {
    let mut lease = LIFECYCLE.lock().await;
    let state = app.state::<AgentHaloState>();
    let mut guard = state.countdown.lock().unwrap();
    let Some(index) = guard.active.iter().position(|c| c.id == grace_id) else {
        return;
    };
    guard.active.remove(index);
    if index != 0 {
        return;
    }
    clear(&app);
    if !guard.active.is_empty() {
        return;
    }
    let hide = !guard.owned;
    drop(guard);
    lease.release(|| match app.global_shortcut().unregister("Escape") {
        Ok(()) => true,
        Err(err) => {
            eprintln!("Temporary Escape cleanup failed: {err}");
            false
        }
    });
    if hide {
        let _ = agent_halo_hide(state);
    }
}

fn clear(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(HALO_LABEL) {
        let _ = window.eval("document.getElementById('grace')?.remove()");
    }
}

pub(super) fn poll(app: &AppHandle, window: &WebviewWindow, sample: CursorSample) {
    let state = app.state::<AgentHaloState>();
    let mut guard = state.countdown.lock().unwrap();
    if let Some(c) = guard.active.first_mut() {
        update(app, c, Some((window, sample)), false);
    }
}

fn update(
    app: &AppHandle,
    c: &mut Countdown,
    cursor: Option<(&WebviewWindow, CursorSample)>,
    esc: bool,
) {
    if c.cancelled {
        return;
    }
    let delta = cursor.map_or(0.0, |(_, p)| {
        if p.layout != c.origin.layout {
            return f64::INFINITY;
        }
        (p.local_x - c.origin.local_x).hypot(p.local_y - c.origin.local_y)
    });
    match tick(
        c.started.elapsed().as_millis() as u64,
        c.duration,
        delta,
        esc,
    ) {
        Tick::Cancelled { reason } => {
            c.cancelled = true;
            let payload = serde_json::json!({"graceId": c.id, "reason": reason});
            if let Err(err) = app.emit("cua-grace-cancel", payload) {
                eprintln!("Halo cancel event failed: {err}");
            }
            clear(app);
        }
        Tick::Ticking { remaining_secs } if remaining_secs != c.displayed => {
            let Some((window, _)) = cursor else { return };
            let title = c.title.replacen("{n}", &remaining_secs.to_string(), 1);
            let args = serde_json::json!([title, c.hint, c.origin.local_x, c.origin.local_y]);
            let draw = include_str!("agent_halo_countdown.js");
            if window.eval(&format!("({draw})(...{args})")).is_ok() {
                c.displayed = remaining_secs;
            }
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn overlapping_starts_cannot_lose_escape_ownership() {
        let mut first = LIFECYCLE.try_lock().unwrap();
        first.acquire(|| {
            assert!(LIFECYCLE.try_lock().is_err());
            true
        });
        drop(first);
        let mut second = LIFECYCLE.try_lock().unwrap();
        second.acquire(|| panic!("already registered"));
        let mut releases = 0;
        second.release(|| {
            releases += 1;
            true
        });
        second.release(|| panic!("already released"));
        assert_eq!(releases, 1);
        second.acquire(|| false);
        second.release(|| panic!("never acquired"));
    }

    #[test]
    fn ticks_3_2_1_then_elapsed() {
        for (ms, remaining_secs) in [(0, 3), (1000, 2), (2000, 1), (2999, 1)] {
            assert_eq!(tick(ms, 3000, 9.0, false), Tick::Ticking { remaining_secs });
        }
        assert_eq!(tick(3000, 3000, 0.0, false), Tick::Elapsed);
    }

    #[test]
    fn pointer_11_px_or_escape_cancels() {
        assert_eq!(
            tick(100, 3000, 11.0, false),
            Tick::Cancelled {
                reason: "pointer_moved"
            }
        );
        assert_eq!(
            tick(100, 3000, 0.0, true),
            Tick::Cancelled { reason: "escape" }
        );
    }
}
