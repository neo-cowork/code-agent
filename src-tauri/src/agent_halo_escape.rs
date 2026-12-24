use tauri::AppHandle;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

#[derive(Clone, Copy, PartialEq, Eq, Debug, Default)]
enum EscapeRole {
    #[default]
    None,
    Annotation,
    Countdown,
}

#[derive(Default)]
pub(crate) struct EscapeLease {
    registered: bool,
    role: EscapeRole,
}

impl EscapeLease {
    pub(crate) fn acquire(&mut self, register: impl FnOnce() -> bool) {
        if !self.registered {
            self.registered = register();
        }
        if self.registered {
            self.role = EscapeRole::Countdown;
        }
    }

    pub(crate) fn release(&mut self, unregister: impl FnOnce() -> bool) {
        if self.registered && unregister() {
            self.registered = false;
            self.role = EscapeRole::None;
        }
    }

    pub(crate) fn registered(&self) -> bool {
        self.registered
    }

    pub(crate) fn countdown_owns(&self) -> bool {
        self.role == EscapeRole::Countdown
    }

    pub(crate) fn try_annotation(&mut self, register: impl FnOnce() -> bool) -> bool {
        if self.role == EscapeRole::Countdown || (self.registered && self.role != EscapeRole::Annotation) {
            return false;
        }
        if self.role == EscapeRole::Annotation {
            return true;
        }
        if !register() {
            return false;
        }
        self.registered = true;
        self.role = EscapeRole::Annotation;
        true
    }

    pub(crate) fn release_annotation(&mut self, unregister: impl FnOnce() -> bool) {
        if self.role != EscapeRole::Annotation {
            return;
        }
        self.release(unregister);
    }
}

pub(crate) static LIFECYCLE: tauri::async_runtime::Mutex<EscapeLease> =
    tauri::async_runtime::Mutex::const_new(EscapeLease {
        registered: false,
        role: EscapeRole::None,
    });

pub(crate) fn register_temporary_escape(
    app: &AppHandle,
    pressed: impl Fn(&AppHandle) + Send + Sync + 'static,
) -> bool {
    if app.global_shortcut().is_registered("Escape") {
        eprintln!("Temporary Escape unavailable: shortcut already registered");
        return false;
    }
    match app.global_shortcut().on_shortcut("Escape", move |app, _, event| {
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
}
