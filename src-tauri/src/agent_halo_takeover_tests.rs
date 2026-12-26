use super::super::annotate::{begin_annotation, end_annotation, AnnotationEffects, AnnotationMark};
use super::super::escape::EscapeLease;
use super::*;
use std::cell::RefCell;

const ESC: Input = Input::Escape { repeat: false };
const HELD_ESC: Input = Input::Escape { repeat: true };

fn moved(dx: f64) -> Input {
    Input::PointerMoved { dx, dy: 0.0 }
}

/// Feeds events given as (milliseconds, input, source) and returns every trigger.
fn run(state: &mut Gesture, events: &[(u64, Input, Source)]) -> Vec<&'static str> {
    let start = Instant::now();
    events
        .iter()
        .filter_map(|(ms, input, source)| decide(*input, start + Duration::from_millis(*ms), *source, state))
        .collect()
}

fn user(events: &[(u64, Input)]) -> Vec<&'static str> {
    let events: Vec<_> = events.iter().map(|(ms, input)| (*ms, *input, Source::User)).collect();
    run(&mut Gesture::default(), &events)
}

#[test]
fn two_escapes_within_500_ms_stop() {
    assert_eq!(user(&[(0, ESC), (300, ESC)]), ["escape"]);
    assert_eq!(user(&[(0, ESC), (500, ESC)]), ["escape"]);
}

#[test]
fn escapes_501_ms_apart_do_not_stop_and_the_later_one_starts_over() {
    assert!(user(&[(0, ESC), (501, ESC)]).is_empty());
    assert_eq!(user(&[(0, ESC), (501, ESC), (900, ESC)]), ["escape"]);
}

#[test]
fn a_single_escape_never_stops() {
    assert!(user(&[(0, ESC)]).is_empty());
}

#[test]
fn a_held_escape_never_counts_as_the_second_press() {
    assert!(user(&[(0, ESC), (250, HELD_ESC), (280, HELD_ESC), (310, HELD_ESC)]).is_empty());
}

#[test]
fn another_key_in_between_resets() {
    assert!(user(&[(0, ESC), (100, Input::OtherKey), (200, ESC)]).is_empty());
}

#[test]
fn background_use_of_the_mouse_does_not_stop() {
    assert!(user(&[(0, moved(400.0)), (10, moved(400.0))]).is_empty());
}

#[test]
fn the_user_mouse_stops_while_neo_holds_the_pointer() {
    let mut state = Gesture::default();
    state.hold_pointer(true);
    assert!(run(&mut state, &[(0, moved(4.0), Source::User), (8, moved(5.0), Source::User)]).is_empty());
    assert_eq!(run(&mut state, &[(16, moved(1.0), Source::User)]), ["pointer_moved"]);
}

#[test]
fn neo_moving_the_pointer_does_not_stop() {
    let mut state = Gesture::default();
    state.hold_pointer(true);
    assert!(run(&mut state, &[(0, moved(600.0), Source::Neo), (8, moved(3.0), Source::User)]).is_empty());
}

#[test]
fn moving_the_mouse_right_after_neo_let_go_does_not_stop() {
    let mut state = Gesture::default();
    state.hold_pointer(true);
    assert!(run(&mut state, &[(0, moved(9.0), Source::User)]).is_empty());
    state.hold_pointer(false);
    assert!(run(&mut state, &[(8, moved(300.0), Source::User)]).is_empty());
    state.hold_pointer(true);
    assert!(run(&mut state, &[(16, moved(9.0), Source::User)]).is_empty());
}

#[test]
fn keys_neo_presses_neither_stop_nor_break_the_users_double_press() {
    let mut state = Gesture::default();
    assert!(run(&mut state, &[(0, ESC, Source::Neo), (100, ESC, Source::Neo)]).is_empty());
    let mixed = [(200, ESC, Source::User), (300, Input::OtherKey, Source::Neo), (400, ESC, Source::User)];
    assert_eq!(run(&mut state, &mixed), ["escape"]);
}

#[test]
fn only_the_driver_helper_counts_as_neo() {
    let helper = "/Applications/Helper.app/Contents/MacOS/cua-driver";
    let mut driver = None;
    assert_eq!(source_of(0, &mut driver, |_| panic!("hardware has no process")), Source::User);
    for path in ["/Applications/Remote Desktop.app/Contents/MacOS/cua-driver-viewer", "/opt/cua-driver/remap"] {
        assert_eq!(source_of(7, &mut driver, |_| Some(path.into())), Source::User);
    }
    assert_eq!(source_of(8, &mut driver, |_| None), Source::User);
    assert_eq!(source_of(9, &mut driver, |_| Some(helper.into())), Source::Neo);
    assert_eq!(source_of(9, &mut driver, |_| panic!("already known")), Source::Neo);
}

#[test]
fn both_quick_presses_belong_to_a_countdown_or_an_annotation() {
    let mut state = Gesture { escape_owned: true, ..Gesture::default() };
    assert!(run(&mut state, &[(0, ESC, Source::User)]).is_empty());
    // The first press ended it, so the second one arrives with Esc already free.
    let start = Instant::now();
    state.escape_owned = false;
    state.take_escape(start);
    let press = |state: &mut Gesture, ms| decide(ESC, start + Duration::from_millis(ms), Source::User, state);
    assert_eq!(press(&mut state, 200), None);
    assert_eq!(press(&mut state, 499), None);
    assert_eq!(press(&mut state, 600), None);
    assert_eq!(press(&mut state, 800), Some("escape"));
}

#[derive(Default)]
struct Overlay {
    visible: bool,
}

impl AnnotationEffects for Overlay {
    fn hide(&mut self) {
        self.visible = false;
    }
    fn show(&mut self) -> Result<(), String> {
        self.visible = true;
        Ok(())
    }
    fn register_escape(&mut self) -> bool {
        true
    }
    fn unregister_escape(&mut self) -> bool {
        true
    }
}

#[test]
fn one_escape_closes_the_annotation_and_a_quick_second_one_does_not_stop() {
    let (mut lease, mut mark, mut overlay) = (EscapeLease::default(), AnnotationMark::default(), Overlay::default());
    let id = begin_annotation(&mut lease, &mut mark, false, &mut overlay).unwrap();
    assert!(overlay.visible);

    let start = Instant::now();
    let mut state = Gesture { escape_owned: lease.registered(), ..Gesture::default() };
    assert_eq!(decide(ESC, start, Source::User, &mut state), None);
    end_annotation(&mut lease, &mut mark, id, &mut overlay);
    assert!(!overlay.visible);

    state.escape_owned = lease.registered();
    assert!(!state.escape_owned);
    assert_eq!(decide(ESC, start + Duration::from_millis(200), Source::User, &mut state), None);
}

#[test]
fn a_press_before_a_countdown_does_not_combine_with_the_press_it_takes() {
    let mut state = Gesture::default();
    assert!(run(&mut state, &[(0, ESC, Source::User)]).is_empty());
    state.take_escape(Instant::now());
    assert!(run(&mut state, &[(200, ESC, Source::User)]).is_empty());
}

#[test]
fn the_mouse_during_a_countdown_cancels_only_that_step() {
    let mut state = Gesture::default();
    state.hold_pointer(true);
    state.countdown = true;
    assert!(run(&mut state, &[(0, moved(400.0), Source::User)]).is_empty());
}

#[derive(Default)]
struct FakeListener {
    denied: bool,
    calls: RefCell<Vec<&'static str>>,
}

impl Listener for FakeListener {
    fn check(&self) -> Result<(), &'static str> {
        if self.denied { Err("Input Monitoring is not allowed for this app") } else { Ok(()) }
    }
    fn install(&self) -> Result<(), &'static str> {
        self.calls.borrow_mut().push("install");
        Ok(())
    }
    fn remove(&self) {
        self.calls.borrow_mut().push("remove");
    }
}

#[test]
fn without_permission_arm_reports_not_installed_logs_why_and_never_asks() {
    let listener = FakeListener { denied: true, ..FakeListener::default() };
    let mut state = TakeoverState::default();
    let mut logged = Vec::new();
    assert!(!arm(&mut state, "hint".into(), &listener, |reason| logged.push(reason.to_string())));
    assert_eq!(logged, ["Input Monitoring is not allowed for this app"]);
    assert!(listener.calls.borrow().is_empty());
    assert_eq!(state.next_draw(false, 1.0, 1.0, Instant::now()), None);

    let source = include_str!("agent_halo_takeover.rs");
    for request in [concat!("CGRequest", "ListenEventAccess"), concat!("request_", "listen_event_access")] {
        assert!(!source.contains(request), "{request} would open a system prompt");
    }
    assert!(source.contains("LISTEN_ONLY, events, callback"));
    assert!(!source.contains(concat!("global_", "shortcut")));
}

#[test]
fn disarm_removes_the_listener_and_forgets_the_gesture() {
    let listener = FakeListener::default();
    let mut state = TakeoverState::default();
    assert!(arm(&mut state, "hint".into(), &listener, |reason| panic!("{reason}")));
    state.gesture.hold_pointer(true);
    assert_eq!(decide(ESC, Instant::now(), Source::User, &mut state.gesture), None);
    disarm(&mut state, &listener);
    assert_eq!(*listener.calls.borrow(), ["install", "remove"]);
    assert_eq!(decide(ESC, Instant::now(), Source::User, &mut state.gesture), None);
    assert_eq!(decide(moved(400.0), Instant::now(), Source::User, &mut state.gesture), None);
}

#[test]
fn the_halo_shows_the_hint_then_the_notice_and_makes_room_for_a_countdown() {
    let now = Instant::now();
    let mut state = TakeoverState { hint: Some("twice".into()), ..TakeoverState::default() };
    assert_eq!(state.next_draw(false, 10.2, 20.0, now), Some(serde_json::json!(["twice", 10, 20])));
    assert_eq!(state.next_draw(false, 10.4, 20.0, now), None);
    assert_eq!(state.next_draw(true, 10.4, 20.0, now), Some(serde_json::json!([null, 0, 0])));
    state.hint = None;
    state.notice = Some(("stopped".into(), now + NOTICE));
    assert!(state.notice_live(now));
    assert_eq!(state.next_draw(false, 10.0, 20.0, now), Some(serde_json::json!(["stopped", 10, 20])));
    assert!(!state.notice_live(now + NOTICE));
    assert_eq!(state.next_draw(false, 10.0, 20.0, now + NOTICE), Some(serde_json::json!([null, 0, 0])));
}

/// The real halo state. Only the window itself is missing, so showing it means asking for it.
fn show_halo(state: &AgentHaloState) {
    let _ = state.lifecycle.lock().unwrap().request_show();
}

fn halo_visible(state: &AgentHaloState) -> bool {
    state.lifecycle.lock().unwrap().desired.visible
}

/// One round of the cursor poller. It draws nothing while the halo is hidden.
fn drawn_text(state: &AgentHaloState) -> Option<String> {
    if !halo_visible(state) {
        return None;
    }
    let draw = state.takeover.lock().unwrap().next_draw(countdown::active(state), 10.0, 20.0, Instant::now())?;
    draw[0].as_str().map(String::from)
}

fn arm_halo(state: &AgentHaloState, listener: &FakeListener) -> bool {
    start(state, "twice".into(), listener, || show_halo(state), |_| {})
}

#[test]
fn listening_shows_a_hidden_halo_with_the_hint_and_the_end_hides_it_again() {
    let (state, listener) = (AgentHaloState::default(), FakeListener::default());
    assert!(!halo_visible(&state));
    assert!(arm_halo(&state, &listener));
    assert!(halo_visible(&state));
    assert_eq!(drawn_text(&state).as_deref(), Some("twice"));
    stop(&state, &listener, None);
    assert!(!halo_visible(&state));

    // After an emergency stop the halo stays for the notice.
    assert!(arm_halo(&state, &listener));
    stop(&state, &listener, Some("stopped".into()));
    assert!(halo_visible(&state));
    assert_eq!(drawn_text(&state).as_deref(), Some("stopped"));
    state.takeover.lock().unwrap().notice = None;
    release_overlay(&state);
    assert!(!halo_visible(&state));
}

#[test]
fn without_a_listener_the_halo_stays_hidden() {
    let state = AgentHaloState::default();
    assert!(!arm_halo(&state, &FakeListener { denied: true, ..FakeListener::default() }));
    assert!(!halo_visible(&state));
}

#[test]
fn the_hint_and_the_halo_of_a_run_do_not_hide_each_other() {
    let (state, listener) = (AgentHaloState::default(), FakeListener::default());
    countdown::set_owner(&state, true);
    show_halo(&state);
    assert!(arm_halo(&state, &listener));
    stop(&state, &listener, None);
    assert!(halo_visible(&state), "the run still owns the halo");

    // The answer ends and gives the halo up while background work goes on.
    assert!(arm_halo(&state, &listener));
    hide_overlay(&state).unwrap();
    assert!(halo_visible(&state), "the hint still needs the halo");
    stop(&state, &listener, None);
    assert!(!halo_visible(&state));
}

#[cfg(target_os = "macos")]
#[test]
fn escape_with_a_modifier_is_another_key_and_positions_stand_in_for_missing_motion() {
    assert!(matches!(tap::key_input(53, 0, false), Input::Escape { repeat: false }));
    assert!(matches!(tap::key_input(53, 0, true), Input::Escape { repeat: true }));
    assert!(matches!(tap::key_input(53, 0x0010_0000, false), Input::OtherKey));
    assert!(matches!(tap::key_input(36, 0, false), Input::OtherKey));
    // Neo jumped the pointer to 900. The user only nudged it.
    assert_eq!(tap::step((2, 0), Some((100.0, 0.0)), (902.0, 0.0)), (2.0, 0.0));
    assert_eq!(tap::step((0, 0), Some((100.0, 5.0)), (112.0, 5.0)), (12.0, 0.0));
    assert_eq!(tap::step((0, 0), None, (112.0, 5.0)), (0.0, 0.0));
}
