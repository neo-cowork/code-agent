use serde::Serialize;
use std::{path::Path, time::Duration};

#[derive(Debug, PartialEq, Eq)]
pub struct NotifyOnlyArgs {
    title: String,
    body: String,
    id: String,
    session_id: String,
}

/// Arguments exclude argv[0]. Consume flag/value pairs, including values starting with --.
pub fn parse_notify_only_args(args: &[String]) -> Option<NotifyOnlyArgs> {
    if args.first()?.as_str() != "--notify-only" || args.len() != 9 {
        return None;
    }
    let (mut title, mut body, mut id, mut session_id) = (None, None, None, None);
    for pair in args[1..].chunks_exact(2) {
        let slot = match pair[0].as_str() {
            "--title" => &mut title,
            "--body" => &mut body,
            "--id" => &mut id,
            "--session" => &mut session_id,
            _ => return None,
        };
        if slot.is_some() || pair[1].is_empty() {
            return None;
        }
        *slot = Some(pair[1].clone());
    }
    Some(NotifyOnlyArgs {
        title: title?,
        body: body?,
        id: id?,
        session_id: session_id?,
    })
}

/// A failed lookup leaves the host's missing-executable warning path available.
pub fn shell_executable_path() -> std::path::PathBuf {
    std::env::current_exe().unwrap_or_else(|error| {
        eprintln!("[native_notification] notify-only-executable-lookup-failed: {error}");
        std::path::PathBuf::new()
    })
}

/// Run before Builder/single-instance. Never initialize an application or a window here.
pub fn dispatch_notify_only() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.first().map(String::as_str) != Some("--notify-only") {
        return;
    }
    let Some(args) = parse_notify_only_args(&args) else {
        eprintln!("[native_notification] notify-only-invalid-args");
        std::process::exit(2);
    };
    let bundled = std::env::current_exe()
        .map(|exe| exe_is_in_app_bundle(&exe))
        .unwrap_or(false);
    if decide_backend(bundled, cfg!(target_os = "macos")) != NotificationBackend::Unc {
        eprintln!("[native_notification] notify-only-backend-unavailable");
        std::process::exit(3);
    }
    #[cfg(target_os = "macos")]
    let result = objc2::exception::catch(std::panic::AssertUnwindSafe(|| {
        post_unc_with_session(
            &args.title,
            &args.body,
            Some(&args.id),
            Some(&args.session_id),
            None,
            false,
        )
    }))
    .unwrap_or_else(|_| Err("notify-only-objective-c-exception".to_string()));
    #[cfg(not(target_os = "macos"))]
    let result = {
        let _ = args;
        Err::<(), _>("notify-only-platform-unsupported".to_string())
    };
    match result {
        Ok(()) => std::process::exit(0),
        Err(reason) => {
            eprintln!("[native_notification] notify-only-post-failed: {reason}");
            std::process::exit(4);
        }
    }
}

/// Completion of `addNotificationRequest` is local and fast.
const UNC_CALLBACK_TIMEOUT: Duration = Duration::from_secs(2);
/// The first authorization request shows a system prompt that only calls back after the
/// user answers, so it needs a human-scale wait. Already-decided states return at once.
const UNC_AUTHORIZATION_TIMEOUT: Duration = Duration::from_secs(120);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NotificationBackend {
    Unc,
    Legacy,
}

/// Select the only backend that is safe for this process and executable shape.
pub fn decide_backend(in_app_bundle: bool, is_macos: bool) -> NotificationBackend {
    if is_macos && in_app_bundle {
        NotificationBackend::Unc
    } else {
        NotificationBackend::Legacy
    }
}

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PostSystemNotificationResult {
    pub backend: String,
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

fn legacy_result(reason: impl Into<String>) -> PostSystemNotificationResult {
    PostSystemNotificationResult {
        backend: "legacy-needed".to_string(),
        ok: false,
        reason: Some(reason.into()),
    }
}

fn unc_result(ok: bool, reason: Option<String>) -> PostSystemNotificationResult {
    PostSystemNotificationResult {
        backend: "unc".to_string(),
        ok,
        reason,
    }
}

fn exe_is_in_app_bundle(exe: &Path) -> bool {
    exe.to_string_lossy().contains(".app/Contents/MacOS/")
}

/// Private metadata key; the value is the renderer's NotificationShowEvent.id.
const NOTIFICATION_ID_KEY: &str = "neoNotificationId";
const SESSION_ID_KEY: &str = "neoSessionId";
const JOB_ID_KEY: &str = "neoJobId";
/// NSString flag. Absent means the click is not a task failure.
const FAILURE_KEY: &str = "neoFailure";
const FAILURE_FLAG: &str = "1";
const NOTIFICATION_CLICKED_EVENT: &str = "notification-clicked";

fn nonempty<'a>(value: Option<&'a str>) -> Option<&'a str> {
    value.filter(|value| !value.is_empty())
}

/// userInfo values are NSStrings. Absent keys are omitted when the dictionary is built.
fn notification_user_info<'a>(
    id: &'a str,
    session_id: Option<&'a str>,
    job_id: Option<&'a str>,
    failure: bool,
) -> Vec<(&'static str, Option<&'a str>)> {
    let mut pairs = vec![
        (NOTIFICATION_ID_KEY, Some(id)),
        (SESSION_ID_KEY, session_id),
    ];
    if let Some(job_id) = nonempty(job_id) {
        pairs.push((JOB_ID_KEY, Some(job_id)));
    }
    if failure {
        pairs.push((FAILURE_KEY, Some(FAILURE_FLAG)));
    }
    pairs
}

fn notification_id(user_info: &serde_json::Value) -> Option<&str> {
    user_info
        .get(NOTIFICATION_ID_KEY)?
        .as_str()
        .filter(|id| !id.is_empty())
}

const NOTIFICATION_REQUEST_ID_PREFIX: &str = "agent-neo-notification-";
const NOTIFICATION_REQUEST_STABLE_ID_PREFIX: &str = "agent-neo-notification-id-";
const NOTIFICATION_REQUEST_HASH_ID_PREFIX: &str = "agent-neo-notification-hash-";
const MAX_INLINE_REQUEST_ID_LEN: usize = 128;

fn is_safe_inline_request_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= MAX_INLINE_REQUEST_ID_LEN
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
}

fn sha256_hex(input: &str) -> String {
    let digest = ring::digest::digest(&ring::digest::SHA256, input.as_bytes());
    let mut hex = String::with_capacity(digest.as_ref().len() * 2);
    for byte in digest.as_ref() {
        use std::fmt::Write as _;
        let _ = write!(&mut hex, "{byte:02x}");
    }
    hex
}

/// Map a non-blank notification `id` to a deterministic, collision-resistant
/// `UNNotificationRequest` identifier so post and `retract_system_notification`
/// construct the exact same identifier (OS-level Notification Center replacement
/// and retraction semantics require packaged macOS real-device verification).
/// Returns `None` for empty or whitespace-only `id` values.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn stable_notification_request_identifier(id: &str) -> Option<String> {
    if id.trim().is_empty() {
        return None;
    }
    if is_safe_inline_request_id(id) {
        Some(format!("{NOTIFICATION_REQUEST_STABLE_ID_PREFIX}{id}"))
    } else {
        Some(format!(
            "{NOTIFICATION_REQUEST_HASH_ID_PREFIX}{}",
            sha256_hex(id)
        ))
    }
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn ephemeral_notification_request_identifier() -> String {
    static EPHEMERAL_SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let seq = EPHEMERAL_SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    format!("{NOTIFICATION_REQUEST_ID_PREFIX}{nanos}-{seq}")
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn notification_request_identifier(id: Option<&str>) -> String {
    id.and_then(stable_notification_request_identifier)
        .unwrap_or_else(ephemeral_notification_request_identifier)
}

/// Select UNC request identifiers whose `userInfo[neoNotificationId]` matches `target_id`.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn matching_delivered_identifiers<'a>(
    delivered: &'a [(String, Option<String>)],
    target_id: &str,
) -> Vec<&'a str> {
    if target_id.is_empty() {
        return Vec::new();
    }
    delivered
        .iter()
        .filter_map(|(identifier, user_info_id)| {
            (user_info_id.as_deref() == Some(target_id)).then_some(identifier.as_str())
        })
        .collect()
}

/// Compute all UNC request identifiers to retract for `target_id`:
/// always includes the deterministic stable request identifier (for pending + delivered
/// direct removal), followed by any deduplicated legacy delivered identifiers whose
/// `userInfo[neoNotificationId]` matches `target_id`.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn retract_request_identifiers(
    target_id: &str,
    delivered: &[(String, Option<String>)],
) -> Vec<String> {
    let Some(stable) = stable_notification_request_identifier(target_id) else {
        return Vec::new();
    };
    let mut identifiers = vec![stable];
    for legacy in matching_delivered_identifiers(delivered, target_id) {
        if !identifiers.iter().any(|existing| existing == legacy) {
            identifiers.push(legacy.to_string());
        }
    }
    identifiers
}

fn clicked_payload(id: &str, session_id: Option<&str>) -> serde_json::Value {
    routed_click_payload(id, session_id, None, false)
}

fn routed_click_payload(
    id: &str,
    session_id: Option<&str>,
    job_id: Option<&str>,
    failure: bool,
) -> serde_json::Value {
    let mut payload = serde_json::json!({ "id": id });
    if let Some(session_id) = nonempty(session_id) {
        payload["sessionId"] = serde_json::json!(session_id);
    }
    if let Some(job_id) = nonempty(job_id) {
        payload["jobId"] = serde_json::json!(job_id);
    }
    if failure {
        payload["failure"] = serde_json::json!(true);
    }
    payload
}

fn clicked_payload_from_user_info(
    mut get_string: impl FnMut(&str) -> Option<String>,
) -> Option<serde_json::Value> {
    let metadata = serde_json::json!({ NOTIFICATION_ID_KEY: get_string(NOTIFICATION_ID_KEY) });
    let id = notification_id(&metadata)?;
    let session_id = get_string(SESSION_ID_KEY);
    let job_id = get_string(JOB_ID_KEY);
    let failure = get_string(FAILURE_KEY).as_deref() == Some(FAILURE_FLAG);
    Some(routed_click_payload(
        id,
        session_id.as_deref(),
        job_id.as_deref(),
        failure,
    ))
}

#[derive(Default)]
struct ClickDelivery {
    ready: bool,
    pending: Vec<serde_json::Value>,
}

impl ClickDelivery {
    fn receive(&mut self, payload: serde_json::Value) -> Option<serde_json::Value> {
        if self.ready {
            return Some(payload);
        }
        self.pending.push(payload);
        None
    }

    fn renderer_ready(&mut self) -> Vec<serde_json::Value> {
        self.ready = true;
        std::mem::take(&mut self.pending)
    }

    /// The event transport may be unavailable. The timer and event compete under
    /// the same mutex, so only the first release drains the queue (and may warn).
    fn renderer_ready_timeout(
        &mut self,
        elapsed: Duration,
    ) -> Option<(&'static str, Vec<serde_json::Value>)> {
        if self.ready || elapsed < crate::RENDERER_READY_TIMEOUT {
            return None;
        }
        Some(("notification-click-ready-timeout", self.renderer_ready()))
    }
}

/// Event name of the durable record of which path released the cold-start click
/// queue (FB-1351/FB-1343): a LaunchServices cold start has no stderr sink, so
/// the release reason has to land in desktop-shell-events.ndjson instead.
const NOTIFICATION_CLICK_RELEASED_EVENT: &str = "notification-click-released";
/// The timeout release is the abnormal path, so it warns; renderer-ready is routine.
const NOTIFICATION_CLICK_READY_TIMEOUT_REASON: &str = "notification-click-ready-timeout";

/// Pure payload for the release record. `None` when no click was waiting: every
/// normal boot fires renderer-ready with an empty queue and must stay quiet.
fn notification_click_released_payload(reason: &str, released: usize) -> Option<serde_json::Value> {
    if released == 0 {
        return None;
    }
    let level = match reason {
        NOTIFICATION_CLICK_READY_TIMEOUT_REASON => "warn",
        _ => "info",
    };
    Some(serde_json::json!({
        "event": NOTIFICATION_CLICK_RELEASED_EVENT,
        "level": level,
        "message": format!("released {released} queued notification click(s) via {reason}"),
        "details": { "reason": reason, "releasedCount": released },
    }))
}

/// Wrap the payload in the same envelope as `write_process_cleanup_event` and
/// append it to the durable shell event log.
fn write_notification_click_released<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    reason: &str,
    released: usize,
) {
    let Some(payload) = notification_click_released_payload(reason, released) else {
        return;
    };
    crate::append_shell_event_payload(
        app,
        serde_json::json!({
            "schemaVersion": 1,
            "source": "tauri-shell",
            "generatedAt": crate::now_millis_string(),
            "level": payload["level"],
            "event": payload["event"],
            "appVersion": app.config().version,
            "bundleId": app.config().identifier,
            "channel": crate::desktop_shell_channel(
                Some(&app.config().identifier),
                cfg!(debug_assertions),
            ),
            "pid": std::process::id(),
            "webPort": crate::web_port(),
            "message": payload["message"],
            "details": payload["details"],
        }),
    );
}

#[cfg(target_os = "macos")]
mod delegate {
    use super::{
        clicked_payload_from_user_info, write_notification_click_released, ClickDelivery,
        NOTIFICATION_CLICKED_EVENT,
    };
    use block2::DynBlock;
    use objc2::{
        define_class, msg_send, rc::Retained, runtime::ProtocolObject, AnyThread, DefinedClass,
    };
    use objc2_foundation::{NSObject, NSObjectProtocol, NSString};
    use objc2_user_notifications::{
        UNNotification, UNNotificationPresentationOptions, UNNotificationResponse,
        UNUserNotificationCenter, UNUserNotificationCenterDelegate,
    };
    use std::sync::{Arc, Mutex};
    use tauri::{AppHandle, Emitter, Listener};

    struct DelegateIvars {
        app: AppHandle,
        focus: fn(&AppHandle) -> bool,
        clicks: Arc<Mutex<ClickDelivery>>,
    }

    define_class!(
        // SAFETY: NSObject has no subclassing requirements. The ivars are immutable
        // and thread-safe; UNC may invoke its delegate on a background queue.
        #[unsafe(super = NSObject)]
        #[ivars = DelegateIvars]
        struct NotificationDelegate;

        unsafe impl NSObjectProtocol for NotificationDelegate {}

        unsafe impl UNUserNotificationCenterDelegate for NotificationDelegate {
            #[unsafe(method(userNotificationCenter:didReceiveNotificationResponse:withCompletionHandler:))]
            fn did_receive_response(
                &self,
                _center: &UNUserNotificationCenter,
                response: &UNNotificationResponse,
                completion: &DynBlock<dyn Fn()>,
            ) {
                let user_info = response.notification().request().content().userInfo();
                // userInfo is untyped: never send NSString messages to a wrong-type value.
                let payload = clicked_payload_from_user_info(|key| {
                    user_info
                        .objectForKey(&NSString::from_str(key))
                        .and_then(|value| value.downcast_ref::<NSString>().map(|id| id.to_string()))
                });
                if let Some(payload) = payload {
                    let ivars = self.ivars();
                    if !(ivars.focus)(&ivars.app) {
                        eprintln!("[native_notification] WARN notification-click focus failed");
                    }
                    let payload = ivars
                        .clicks
                        .lock()
                        .expect("notification click mutex poisoned")
                        .receive(payload);
                    if let Some(Err(error)) =
                        payload.map(|payload| ivars.app.emit(NOTIFICATION_CLICKED_EVENT, payload))
                    {
                        eprintln!(
                            "[native_notification] WARN notification-click emit failed: {error}"
                        );
                    }
                }
                // Also acknowledge old notifications without an id; exactly one call.
                completion.call(());
            }

            #[unsafe(method(userNotificationCenter:willPresentNotification:withCompletionHandler:))]
            fn will_present(
                &self,
                _center: &UNUserNotificationCenter,
                _notification: &UNNotification,
                completion: &DynBlock<dyn Fn(UNNotificationPresentationOptions)>,
            ) {
                completion.call((UNNotificationPresentationOptions::Banner
                    | UNNotificationPresentationOptions::List,));
            }
        }
    );

    pub(super) fn install(
        app: AppHandle,
        focus: fn(&AppHandle) -> bool,
    ) -> Result<(), &'static str> {
        let installed_at = std::time::Instant::now();
        let center = UNUserNotificationCenter::currentNotificationCenter();
        let clicks = Arc::new(Mutex::new(ClickDelivery::default()));
        let ready_clicks = clicks.clone();
        let ready_app = app.clone();
        // Reuse the existing renderer-ready signal; the renderer sends it only after
        // its click listener is registered. UNC can deliver a cold-launch response first.
        app.listen("renderer-ready", move |_| {
            let pending = ready_clicks
                .lock()
                .expect("notification click mutex poisoned")
                .renderer_ready();
            let released = pending.len();
            write_notification_click_released(&ready_app, "renderer-ready", released);
            for payload in pending {
                if let Err(error) = ready_app.emit(NOTIFICATION_CLICKED_EVENT, payload) {
                    eprintln!(
                        "[native_notification] WARN queued notification-click emit failed: {error}"
                    );
                }
            }
        });
        let timeout_app = app.clone();
        let timeout_clicks = clicks.clone();
        let this = NotificationDelegate::alloc().set_ivars(DelegateIvars { app, focus, clicks });
        // SAFETY: NSObject's init has this signature and initializes our superclass.
        let delegate: Retained<NotificationDelegate> = unsafe { msg_send![super(this), init] };
        center.setDelegate(Some(ProtocolObject::from_ref(&*delegate)));
        if center.delegate().is_none() {
            return Err("delegate missing after setDelegate");
        }
        // setDelegate is weak. Keep this one delegate, including its AppHandle,
        // alive until process exit, independent of the setup stack frame.
        std::mem::forget(delegate);
        // Reuse the shell's window-ready budget. A timer drains even a lone click;
        // waiting for the next click would leave the original one stuck forever.
        std::thread::spawn(move || {
            std::thread::sleep(
                crate::RENDERER_READY_TIMEOUT.saturating_sub(installed_at.elapsed()),
            );
            let release = timeout_clicks
                .lock()
                .expect("notification click mutex poisoned")
                .renderer_ready_timeout(installed_at.elapsed());
            if let Some((reason, pending)) = release {
                let released = pending.len();
                eprintln!(
                    "[native_notification] WARN {reason}: released {} queued click(s)",
                    pending.len()
                );
                write_notification_click_released(&timeout_app, reason, released);
                for payload in pending {
                    if let Err(error) = timeout_app.emit(NOTIFICATION_CLICKED_EVENT, payload) {
                        eprintln!(
                            "[native_notification] WARN timed-out notification-click emit failed: {error}"
                        );
                    }
                }
            }
        });
        Ok(())
    }
}

/// Called once during setup; never touch UNC in an unbundled executable.
pub fn install_notification_delegate(app: tauri::AppHandle, focus: fn(&tauri::AppHandle) -> bool) {
    #[cfg(target_os = "macos")]
    {
        static INSTALL: std::sync::Once = std::sync::Once::new();
        let in_app_bundle = match std::env::current_exe() {
            Ok(exe) => exe_is_in_app_bundle(&exe),
            Err(error) => {
                eprintln!(
                    "[native_notification] WARN delegate install executable lookup failed: {error}"
                );
                return;
            }
        };
        if decide_backend(in_app_bundle, true) != NotificationBackend::Unc {
            return;
        }
        INSTALL.call_once(|| {
            // The bundle guard is mandatory even with exception handling: UNC raises
            // an ObjC exception when called from a plain cargo/test executable.
            let result = objc2::exception::catch(std::panic::AssertUnwindSafe(|| {
                delegate::install(app, focus)
            }));
            match result {
                Ok(Ok(())) => {}
                Ok(Err(reason)) => {
                    eprintln!("[native_notification] WARN delegate install failed: {reason}")
                }
                Err(_) => eprintln!(
                    "[native_notification] WARN delegate install failed: Objective-C exception"
                ),
            }
        });
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (app, focus);
}

#[cfg(target_os = "macos")]
pub fn post_unc(title: &str, body: &str, id: Option<&str>) -> Result<(), String> {
    post_unc_routed(title, body, id, None, None, false)
}

#[cfg(target_os = "macos")]
fn post_unc_routed(
    title: &str,
    body: &str,
    id: Option<&str>,
    session_id: Option<&str>,
    job_id: Option<&str>,
    failure: bool,
) -> Result<(), String> {
    // Guard the shared entry point so shell hints and IPC callers are equally safe.
    let in_app_bundle = std::env::current_exe()
        .map(|exe| exe_is_in_app_bundle(&exe))
        .unwrap_or(false);
    if decide_backend(in_app_bundle, true) != NotificationBackend::Unc {
        return Err("UNUserNotificationCenter is reserved for macOS app bundles".to_string());
    }
    objc2::exception::catch(std::panic::AssertUnwindSafe(|| {
        post_unc_with_session(title, body, id, session_id, job_id, failure)
    }))
    .unwrap_or_else(|_| Err("notification-objective-c-exception".to_string()))
}

#[cfg(target_os = "macos")]
fn post_unc_with_session(
    title: &str,
    body: &str,
    id: Option<&str>,
    session_id: Option<&str>,
    job_id: Option<&str>,
    failure: bool,
) -> Result<(), String> {
    use block2::RcBlock;
    use objc2::rc::autoreleasepool;
    use objc2::runtime::Bool;
    use objc2_foundation::{NSDictionary, NSError, NSString};
    use objc2_user_notifications::{
        UNAuthorizationOptions, UNMutableNotificationContent, UNNotificationRequest,
        UNUserNotificationCenter,
    };
    use std::sync::mpsc;

    autoreleasepool(|_| {
        let center = UNUserNotificationCenter::currentNotificationCenter();

        let (authorization_sender, authorization_receiver) = mpsc::channel();
        let authorization_completion: RcBlock<dyn Fn(Bool, *mut NSError)> =
            RcBlock::new(move |granted: Bool, error: *mut NSError| {
                let granted = granted.as_bool();
                let result = if !error.is_null() && !granted {
                    // 带上系统原因（如 UNErrorDomain 1「Notifications are not allowed」= 非 Apple 签名包）
                    let detail = unsafe { &*error };
                    Err(format!(
                        "UNUserNotificationCenter authorization request failed: {} {} {}",
                        detail.domain(),
                        detail.code(),
                        detail.localizedDescription()
                    ))
                } else {
                    Ok(granted)
                };
                let _ = authorization_sender.send(result);
            });
        center.requestAuthorizationWithOptions_completionHandler(
            UNAuthorizationOptions::Alert,
            &authorization_completion,
        );

        let authorized = authorization_receiver
            .recv_timeout(UNC_AUTHORIZATION_TIMEOUT)
            .map_err(|_| "UNUserNotificationCenter authorization timed out".to_string())??;
        if !authorized {
            return Err("UNUserNotificationCenter authorization denied".to_string());
        }

        let content = UNMutableNotificationContent::new();
        let title = NSString::from_str(title);
        let body = NSString::from_str(body);
        content.setTitle(&title);
        content.setBody(&body);
        if let Some(id) = id {
            let (keys, values): (Vec<_>, Vec<_>) =
                notification_user_info(id, session_id, job_id, failure)
                    .into_iter()
                    .filter_map(|(key, value)| {
                        value.map(|value| (NSString::from_str(key), NSString::from_str(value)))
                    })
                    .unzip();
            let keys: Vec<_> = keys.iter().map(|key| &**key).collect();
            let user_info =
                NSDictionary::<NSString, NSString>::from_retained_objects(&keys, &values);
            // SAFETY: Erase only the dictionary's generic parameters. Both objects
            // are NSStrings, so userInfo contains property-list-compatible metadata.
            let user_info =
                unsafe { objc2::rc::Retained::cast_unchecked::<NSDictionary>(user_info) };
            unsafe { content.setUserInfo(&user_info) };
        }

        let identifier = NSString::from_str(&notification_request_identifier(id));
        let request = UNNotificationRequest::requestWithIdentifier_content_trigger(
            &identifier,
            &content,
            None,
        );

        let (sender, receiver) = mpsc::channel();
        let completion: RcBlock<dyn Fn(*mut NSError)> = RcBlock::new(move |error: *mut NSError| {
            let result = if error.is_null() {
                Ok(())
            } else {
                Err("UNUserNotificationCenter rejected notification request".to_string())
            };
            let _ = sender.send(result);
        });
        center.addNotificationRequest_withCompletionHandler(&request, Some(&completion));
        receiver
            .recv_timeout(UNC_CALLBACK_TIMEOUT)
            .map_err(|_| "UNUserNotificationCenter notification request timed out".to_string())?
    })
}

#[cfg(not(target_os = "macos"))]
pub fn post_unc(_title: &str, _body: &str, _id: Option<&str>) -> Result<(), String> {
    Err("UNUserNotificationCenter is only available on macOS".to_string())
}

#[cfg(not(target_os = "macos"))]
fn post_unc_routed(
    title: &str,
    body: &str,
    id: Option<&str>,
    _session_id: Option<&str>,
    _job_id: Option<&str>,
    _failure: bool,
) -> Result<(), String> {
    post_unc(title, body, id)
}

#[cfg(target_os = "macos")]
fn retract_unc(id: &str) -> Result<(), String> {
    let in_app_bundle = std::env::current_exe()
        .map(|exe| exe_is_in_app_bundle(&exe))
        .unwrap_or(false);
    if decide_backend(in_app_bundle, true) != NotificationBackend::Unc {
        return Err("UNUserNotificationCenter is reserved for macOS app bundles".to_string());
    }
    if stable_notification_request_identifier(id).is_none() {
        return Ok(());
    }
    objc2::exception::catch(std::panic::AssertUnwindSafe(|| retract_unc_inner(id)))
        .unwrap_or_else(|_| Err("notification-objective-c-exception".to_string()))
}

#[cfg(target_os = "macos")]
fn retract_unc_inner(id: &str) -> Result<(), String> {
    use block2::RcBlock;
    use objc2::rc::autoreleasepool;
    use objc2_foundation::{NSArray, NSString};
    use objc2_user_notifications::{UNNotification, UNUserNotificationCenter};
    use std::ptr::NonNull;
    use std::sync::mpsc;

    let Some(stable_identifier) = stable_notification_request_identifier(id) else {
        return Ok(());
    };

    autoreleasepool(|_| {
        let center = UNUserNotificationCenter::currentNotificationCenter();
        let stable_ns = NSArray::from_retained_slice(&[NSString::from_str(&stable_identifier)]);
        center.removePendingNotificationRequestsWithIdentifiers(&stable_ns);
        center.removeDeliveredNotificationsWithIdentifiers(&stable_ns);

        // Best-effort sweep for any legacy delivered banners posted with timestamp identifiers
        // whose userInfo[neoNotificationId] matches `id`.
        let (sender, receiver) = mpsc::channel();
        let completion: RcBlock<dyn Fn(NonNull<NSArray<UNNotification>>)> =
            RcBlock::new(move |notifications: NonNull<NSArray<UNNotification>>| {
                autoreleasepool(|_| {
                    // SAFETY: UNUserNotificationCenter supplies a valid NSArray<UNNotification>
                    // for the duration of this completion callback.
                    let list = unsafe { notifications.as_ref() };
                    let id_key = NSString::from_str(NOTIFICATION_ID_KEY);
                    let delivered: Vec<(String, Option<String>)> = list
                        .iter()
                        .map(|notification| {
                            let request = notification.request();
                            let identifier = request.identifier().to_string();
                            let user_info = request.content().userInfo();
                            // userInfo is untyped: never send NSString messages to a wrong-type value.
                            let user_info_id = user_info.objectForKey(&id_key).and_then(|value| {
                                value.downcast_ref::<NSString>().map(|s| s.to_string())
                            });
                            (identifier, user_info_id)
                        })
                        .collect();
                    let _ = sender.send(delivered);
                });
            });
        center.getDeliveredNotificationsWithCompletionHandler(&completion);
        if let Ok(delivered) = receiver.recv_timeout(UNC_CALLBACK_TIMEOUT) {
            let legacy_only: Vec<_> = retract_request_identifiers(id, &delivered)
                .into_iter()
                .filter(|identifier| identifier != &stable_identifier)
                .map(|identifier| NSString::from_str(&identifier))
                .collect();
            if !legacy_only.is_empty() {
                let ns_identifiers = NSArray::from_retained_slice(&legacy_only);
                center.removeDeliveredNotificationsWithIdentifiers(&ns_identifiers);
            }
        }
        Ok(())
    })
}

#[cfg(not(target_os = "macos"))]
fn retract_unc(_id: &str) -> Result<(), String> {
    Err("UNUserNotificationCenter is only available on macOS".to_string())
}

fn unc_authorization_status_to_permission_state(authorization_status: i64) -> &'static str {
    match authorization_status {
        1 => "denied",
        2..=4 => "granted",
        _ => "unknown",
    }
}

/// Passive read-only authorization status check for macOS `.app` bundles using the UNC backend.
/// Returns `None` outside macOS `.app` bundles so legacy `NSUserNotificationCenter` processes
/// never touch `UNUserNotificationCenter`.
pub fn probe_unc_notification_permission_sync() -> Option<&'static str> {
    let in_app_bundle = std::env::current_exe()
        .map(|exe| exe_is_in_app_bundle(&exe))
        .unwrap_or(false);
    if decide_backend(in_app_bundle, cfg!(target_os = "macos")) != NotificationBackend::Unc {
        return None;
    }
    probe_unc_notification_permission_inner()
}

#[cfg(target_os = "macos")]
fn probe_unc_notification_permission_inner() -> Option<&'static str> {
    objc2::exception::catch(std::panic::AssertUnwindSafe(|| {
        use block2::RcBlock;
        use objc2::rc::autoreleasepool;
        use objc2_user_notifications::{UNNotificationSettings, UNUserNotificationCenter};
        use std::ptr::NonNull;
        use std::sync::mpsc;

        autoreleasepool(|_| {
            let center = UNUserNotificationCenter::currentNotificationCenter();
            let (sender, receiver) = mpsc::channel();
            let completion: RcBlock<dyn Fn(NonNull<UNNotificationSettings>)> =
                RcBlock::new(move |settings: NonNull<UNNotificationSettings>| {
                    // SAFETY: UNUserNotificationCenter supplies a valid UNNotificationSettings
                    // pointer for the duration of this completion callback.
                    let authorization_status = unsafe { settings.as_ref() }.authorizationStatus();
                    let _ = sender.send(unc_authorization_status_to_permission_state(
                        authorization_status.0 as i64,
                    ));
                });
            center.getNotificationSettingsWithCompletionHandler(&completion);
            receiver.recv_timeout(UNC_CALLBACK_TIMEOUT).ok()
        })
    }))
    .ok()
    .flatten()
}

#[cfg(not(target_os = "macos"))]
fn probe_unc_notification_permission_inner() -> Option<&'static str> {
    None
}

#[tauri::command]
pub async fn post_system_notification(
    title: String,
    body: String,
    id: Option<String>,
    session_id: Option<String>,
    job_id: Option<String>,
    failure: Option<bool>,
) -> PostSystemNotificationResult {
    let in_app_bundle = std::env::current_exe()
        .map(|exe| exe_is_in_app_bundle(&exe))
        .unwrap_or(false);
    match decide_backend(in_app_bundle, cfg!(target_os = "macos")) {
        NotificationBackend::Legacy => legacy_result(if cfg!(target_os = "macos") {
            "UNUserNotificationCenter is reserved for macOS app bundles"
        } else {
            "UNUserNotificationCenter is only available on macOS"
        }),
        NotificationBackend::Unc => {
            let failure = failure.unwrap_or(false);
            let outcome = tokio::task::spawn_blocking(move || {
                post_unc_routed(
                    &title,
                    &body,
                    id.as_deref(),
                    session_id.as_deref(),
                    job_id.as_deref(),
                    failure,
                )
            })
            .await;
            match outcome {
                Ok(Ok(())) => unc_result(true, None),
                Ok(Err(reason)) => unc_result(false, Some(reason)),
                Err(error) => {
                    unc_result(false, Some(format!("notification worker failed: {error}")))
                }
            }
        }
    }
}

#[tauri::command]
pub async fn retract_system_notification(id: String) -> PostSystemNotificationResult {
    let in_app_bundle = std::env::current_exe()
        .map(|exe| exe_is_in_app_bundle(&exe))
        .unwrap_or(false);
    match decide_backend(in_app_bundle, cfg!(target_os = "macos")) {
        NotificationBackend::Legacy => legacy_result(if cfg!(target_os = "macos") {
            "UNUserNotificationCenter is reserved for macOS app bundles"
        } else {
            "UNUserNotificationCenter is only available on macOS"
        }),
        NotificationBackend::Unc => {
            let outcome = tokio::task::spawn_blocking(move || retract_unc(&id)).await;
            match outcome {
                Ok(Ok(())) => unc_result(true, None),
                Ok(Err(reason)) => unc_result(false, Some(reason)),
                Err(error) => {
                    unc_result(false, Some(format!("notification worker failed: {error}")))
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{
        decide_backend, NotificationBackend, PostSystemNotificationResult,
        UNC_AUTHORIZATION_TIMEOUT, UNC_CALLBACK_TIMEOUT,
    };

    fn args(values: &[&str]) -> Vec<String> {
        values.iter().map(|v| v.to_string()).collect()
    }

    #[test]
    fn parse_notify_only_args_valid() {
        let parsed = super::parse_notify_only_args(&args(&[
            "--notify-only",
            "--title",
            "Title",
            "--body",
            "Body",
            "--id",
            "n1",
            "--session",
            "s1",
        ]))
        .unwrap();
        assert_eq!(
            parsed,
            super::NotifyOnlyArgs {
                title: "Title".into(),
                body: "Body".into(),
                id: "n1".into(),
                session_id: "s1".into()
            }
        );
    }

    #[test]
    fn parse_notify_only_args_missing_fields() {
        let valid = args(&[
            "--notify-only",
            "--title",
            "Title",
            "--body",
            "Body",
            "--id",
            "n1",
            "--session",
            "s1",
        ]);
        for end in 1..valid.len() {
            assert!(super::parse_notify_only_args(&valid[..end]).is_none());
        }
        for field in [1, 3, 5, 7] {
            let mut missing = valid.clone();
            missing.drain(field..field + 2);
            assert!(super::parse_notify_only_args(&missing).is_none());
        }
    }

    #[test]
    fn parse_notify_only_args_no_flag() {
        assert!(super::parse_notify_only_args(&[]).is_none());
        assert!(super::parse_notify_only_args(&args(&["--title", "Title"])).is_none());
    }

    #[test]
    fn parse_notify_only_args_values_starting_with_flags() {
        let parsed = super::parse_notify_only_args(&args(&[
            "--notify-only",
            "--title",
            "--body",
            "--body",
            "--notify-only",
            "--id",
            "--id",
            "--session",
            "--session",
        ]))
        .unwrap();
        assert_eq!(parsed.title, "--body");
        assert_eq!(parsed.body, "--notify-only");
        assert_eq!(parsed.id, "--id");
        assert_eq!(parsed.session_id, "--session");
    }

    #[test]
    fn parse_notify_only_args_rejects_duplicate_unknown_empty_and_extra() {
        for tail in [["--title", "x"], ["--unknown", "x"], ["--session", ""]] {
            let mut invalid = args(&[
                "--notify-only",
                "--title",
                "Title",
                "--body",
                "Body",
                "--id",
                "n1",
            ]);
            invalid.extend(args(&tail));
            assert!(super::parse_notify_only_args(&invalid).is_none());
        }
        let extra = args(&[
            "--notify-only",
            "--title",
            "t",
            "--body",
            "b",
            "--id",
            "n",
            "--session",
            "s",
            "extra",
        ]);
        assert!(super::parse_notify_only_args(&extra).is_none());
    }

    #[test]
    fn cold_click_is_queued_until_renderer_ready_then_delivered_once() {
        let mut delivery = super::ClickDelivery::default();
        let payload = super::clicked_payload("n1", Some("s1"));
        assert_eq!(
            payload,
            serde_json::json!({ "id": "n1", "sessionId": "s1" })
        );
        assert_eq!(delivery.receive(payload.clone()), None);
        assert_eq!(delivery.renderer_ready(), vec![payload.clone()]);
        assert!(delivery.renderer_ready().is_empty());
        assert_eq!(delivery.receive(payload.clone()), Some(payload));
    }

    #[test]
    fn cold_click_ready_timeout_drains_once_and_delivers_later_clicks_immediately() {
        let mut delivery = super::ClickDelivery::default();
        let first = super::clicked_payload("first", Some("session-first"));
        let second = super::clicked_payload("second", None);
        assert_eq!(delivery.receive(first.clone()), None);
        assert_eq!(delivery.receive(second.clone()), None);
        assert_eq!(
            delivery.renderer_ready_timeout(
                crate::RENDERER_READY_TIMEOUT - std::time::Duration::from_nanos(1)
            ),
            None
        );
        assert_eq!(
            delivery.renderer_ready_timeout(crate::RENDERER_READY_TIMEOUT),
            Some((
                "notification-click-ready-timeout",
                vec![first.clone(), second]
            ))
        );
        // Neither a later timer check nor a late ready event replays the clicks.
        assert_eq!(
            delivery.renderer_ready_timeout(crate::RENDERER_READY_TIMEOUT),
            None
        );
        assert!(delivery.renderer_ready().is_empty());
        assert_eq!(delivery.receive(first.clone()), Some(first));
    }

    #[test]
    fn cold_click_ready_event_preempts_timeout_without_warning() {
        let mut delivery = super::ClickDelivery::default();
        let payload = super::clicked_payload("event-first", Some("session-event"));
        assert_eq!(delivery.receive(payload.clone()), None);
        assert_eq!(delivery.renderer_ready(), vec![payload.clone()]);
        // None means no timeout reason, so the production timer emits no warning.
        assert_eq!(
            delivery.renderer_ready_timeout(crate::RENDERER_READY_TIMEOUT),
            None
        );
        assert!(delivery.renderer_ready().is_empty());
        assert_eq!(delivery.receive(payload.clone()), Some(payload));
    }

    #[test]
    fn click_released_payload_records_renderer_ready_release() {
        let payload = super::notification_click_released_payload("renderer-ready", 2).unwrap();
        assert_eq!(payload["event"], super::NOTIFICATION_CLICK_RELEASED_EVENT);
        assert_eq!(payload["level"], "info");
        assert_eq!(
            payload["details"],
            serde_json::json!({ "reason": "renderer-ready", "releasedCount": 2 })
        );
        assert_eq!(
            payload["message"],
            "released 2 queued notification click(s) via renderer-ready"
        );
    }

    #[test]
    fn click_released_payload_warns_on_timeout_release() {
        let payload = super::notification_click_released_payload(
            super::NOTIFICATION_CLICK_READY_TIMEOUT_REASON,
            1,
        )
        .unwrap();
        assert_eq!(payload["event"], super::NOTIFICATION_CLICK_RELEASED_EVENT);
        assert_eq!(payload["level"], "warn");
        assert_eq!(payload["details"]["reason"], "notification-click-ready-timeout");
        assert_eq!(payload["details"]["releasedCount"], 1);
    }

    #[test]
    fn click_released_payload_is_none_without_queued_clicks() {
        assert_eq!(
            super::notification_click_released_payload("renderer-ready", 0),
            None
        );
        assert_eq!(
            super::notification_click_released_payload(
                super::NOTIFICATION_CLICK_READY_TIMEOUT_REASON,
                0
            ),
            None
        );
    }

    #[test]
    fn click_released_payload_serializes_with_the_release_contract() {
        let payload = super::notification_click_released_payload(
            super::NOTIFICATION_CLICK_READY_TIMEOUT_REASON,
            3,
        )
        .unwrap();
        // The durable record is one JSON line; the wire form keeps the dotted paths.
        let roundtripped: serde_json::Value =
            serde_json::from_str(&serde_json::to_string(&payload).unwrap()).unwrap();
        assert_eq!(roundtripped["event"], "notification-click-released");
        assert_eq!(roundtripped["details"]["reason"], "notification-click-ready-timeout");
        assert_eq!(roundtripped["details"]["releasedCount"], 3);
    }

    #[test]
    fn notification_id_present() {
        let metadata = serde_json::json!({ super::NOTIFICATION_ID_KEY: "notification-X" });
        assert_eq!(super::notification_id(&metadata), Some("notification-X"));
    }

    #[test]
    fn notification_id_absent() {
        assert_eq!(super::notification_id(&serde_json::json!({})), None);
    }

    #[test]
    fn notification_id_wrong_type() {
        for value in [
            serde_json::json!(42),
            serde_json::json!(true),
            serde_json::json!([]),
            serde_json::Value::Null,
        ] {
            assert_eq!(
                super::notification_id(&serde_json::json!({ super::NOTIFICATION_ID_KEY: value })),
                None
            );
        }
    }

    #[test]
    fn notification_id_empty_string() {
        assert_eq!(
            super::notification_id(&serde_json::json!({ super::NOTIFICATION_ID_KEY: "" })),
            None
        );
    }

    #[test]
    fn notification_clicked_payload_shape() {
        assert_eq!(
            super::clicked_payload("notification-X", None),
            serde_json::json!({ "id": "notification-X" })
        );
    }

    fn payload_from_pairs(pairs: &[(&'static str, Option<&str>)]) -> Option<serde_json::Value> {
        super::clicked_payload_from_user_info(|key| {
            pairs
                .iter()
                .find_map(|&(name, value)| (name == key).then_some(value).flatten())
                .map(str::to_owned)
        })
    }

    #[test]
    fn failure_click_matches_shared_fixture() {
        let fixture: serde_json::Value = serde_json::from_str(include_str!(
            "notification_click_fixtures/failure-click.json"
        ))
        .unwrap();
        let pairs = super::notification_user_info(
            "failure-banner",
            Some("failed-run"),
            Some("daily-job"),
            true,
        );
        assert_eq!(fixture["event"], super::NOTIFICATION_CLICKED_EVENT);
        assert_eq!(payload_from_pairs(&pairs).unwrap(), fixture["payload"]);
    }

    #[test]
    fn failure_click_roundtrips_session_job_and_failure_flag() {
        let user_info = super::notification_user_info("n-fail", Some("sess"), Some("job"), true);
        assert_eq!(
            user_info,
            vec![
                ("neoNotificationId", Some("n-fail")),
                ("neoSessionId", Some("sess")),
                ("neoJobId", Some("job")),
                ("neoFailure", Some("1")),
            ]
        );
        assert_eq!(
            payload_from_pairs(&user_info).expect("failure metadata must produce a click"),
            serde_json::json!({
                "id": "n-fail",
                "sessionId": "sess",
                "jobId": "job",
                "failure": true
            })
        );
    }

    #[test]
    fn failure_click_without_session_keeps_the_job() {
        let user_info = super::notification_user_info("n-job", Some(""), Some("job-9"), true);
        assert_eq!(
            payload_from_pairs(&user_info).expect("job-only failure must produce a click"),
            serde_json::json!({ "id": "n-job", "jobId": "job-9", "failure": true })
        );
    }

    #[test]
    fn absent_failure_flag_stays_a_session_click() {
        let user_info = super::notification_user_info("n", Some("s"), None, false);
        assert_eq!(
            payload_from_pairs(&user_info).expect("session metadata must produce a click"),
            serde_json::json!({ "id": "n", "sessionId": "s" })
        );
    }

    #[test]
    fn needs_input_click_matches_shared_fixture() {
        let fixture: serde_json::Value = serde_json::from_str(include_str!(
            "notification_click_fixtures/needs-input-click.json"
        ))
        .unwrap();
        let argv: Vec<String> = serde_json::from_value(fixture["argv"].clone()).unwrap();
        let parsed =
            super::parse_notify_only_args(&argv).expect("shared notify-only argv must parse");
        let read_payload = |session_id| {
            let user_info =
                super::notification_user_info(&parsed.id, Some(session_id), None, false);
            assert_eq!(
                user_info,
                vec![
                    ("neoNotificationId", Some(parsed.id.as_str())),
                    ("neoSessionId", Some(session_id)),
                ]
            );
            super::clicked_payload_from_user_info(|key| {
                user_info
                    .iter()
                    .find_map(|&(name, value)| (name == key).then_some(value).flatten())
                    .map(str::to_owned)
            })
            .expect("posted metadata must produce a click payload")
        };
        assert_eq!(read_payload(&parsed.session_id), fixture["payload"]);
        assert_eq!(read_payload(""), serde_json::json!({ "id": parsed.id }));
        assert_eq!(fixture["event"], super::NOTIFICATION_CLICKED_EVENT);

        let bundled = super::Path::new(fixture["executable"].as_str().unwrap());
        let unbundled = super::Path::new("target/debug/code-agent-tauri");
        assert_eq!(
            decide_backend(super::exe_is_in_app_bundle(bundled), true),
            NotificationBackend::Unc
        );
        assert_ne!(
            decide_backend(super::exe_is_in_app_bundle(unbundled), true),
            NotificationBackend::Unc
        );
    }

    #[test]
    fn authorization_wait_outlasts_a_human_answering_the_prompt() {
        assert!(UNC_AUTHORIZATION_TIMEOUT.as_secs() >= 60);
        assert!(UNC_AUTHORIZATION_TIMEOUT > UNC_CALLBACK_TIMEOUT);
    }

    #[test]
    fn backend_decision_table() {
        assert_eq!(decide_backend(true, true), NotificationBackend::Unc);
        assert_eq!(decide_backend(false, true), NotificationBackend::Legacy);
        assert_eq!(decide_backend(true, false), NotificationBackend::Legacy);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn unbundled_post_unc_rejects_with_bundle_reason() {
        assert_eq!(
            super::post_unc("Agent Neo", "body", None),
            Err("UNUserNotificationCenter is reserved for macOS app bundles".to_string())
        );
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn unbundled_retract_unc_rejects_with_bundle_reason() {
        assert_eq!(
            super::retract_unc("notif-1"),
            Err("UNUserNotificationCenter is reserved for macOS app bundles".to_string())
        );
    }

    #[test]
    fn maps_unc_authorization_status_values() {
        assert_eq!(super::unc_authorization_status_to_permission_state(0), "unknown");
        assert_eq!(super::unc_authorization_status_to_permission_state(1), "denied");
        assert_eq!(super::unc_authorization_status_to_permission_state(2), "granted");
        assert_eq!(super::unc_authorization_status_to_permission_state(3), "granted");
        assert_eq!(super::unc_authorization_status_to_permission_state(4), "granted");
        assert_eq!(super::unc_authorization_status_to_permission_state(99), "unknown");
    }

    #[test]
    fn unbundled_probe_unc_notification_permission_returns_none() {
        assert_eq!(super::probe_unc_notification_permission_sync(), None);
    }

    #[test]
    fn matching_delivered_identifiers_cases() {
        let delivered = vec![
            ("unc-1".to_string(), Some("notif-a".to_string())),
            ("unc-2".to_string(), Some("notif-b".to_string())),
            ("unc-3".to_string(), None),
            ("unc-4".to_string(), Some("notif-dup".to_string())),
            ("unc-5".to_string(), Some("notif-dup".to_string())),
        ];
        // Match one among several
        assert_eq!(
            super::matching_delivered_identifiers(&delivered, "notif-b"),
            vec!["unc-2"]
        );
        // No match
        assert!(super::matching_delivered_identifiers(&delivered, "notif-missing").is_empty());
        // Empty target
        assert!(super::matching_delivered_identifiers(&delivered, "").is_empty());
        // Item without userInfo id is ignored (and does not match empty or any target)
        assert!(super::matching_delivered_identifiers(
            &[("unc-none".to_string(), None)],
            "notif-a"
        )
        .is_empty());
        // Two items with the same id -> both returned
        assert_eq!(
            super::matching_delivered_identifiers(&delivered, "notif-dup"),
            vec!["unc-4", "unc-5"]
        );
    }

    #[test]
    fn same_id_produces_identical_request_identifier() {
        let first = super::notification_request_identifier(Some("banner-pending-4"));
        let second = super::notification_request_identifier(Some("banner-pending-4"));
        assert_eq!(first, second);
        assert_eq!(first, "agent-neo-notification-id-banner-pending-4");

        let padded_first = super::notification_request_identifier(Some("  banner-pending-4  "));
        let padded_second = super::notification_request_identifier(Some("  banner-pending-4  "));
        assert_eq!(padded_first, padded_second);
        assert!(padded_first.starts_with("agent-neo-notification-hash-"));
        assert_ne!(first, padded_first);

        let special_first =
            super::notification_request_identifier(Some("needs-input:sess-123/审批"));
        let special_second =
            super::notification_request_identifier(Some("needs-input:sess-123/审批"));
        assert_eq!(special_first, special_second);
        assert!(special_first.starts_with("agent-neo-notification-hash-"));

        let long_id = "x".repeat(200);
        let long_first = super::notification_request_identifier(Some(&long_id));
        let long_second = super::notification_request_identifier(Some(&long_id));
        assert_eq!(long_first, long_second);
        assert!(long_first.starts_with("agent-neo-notification-hash-"));
    }

    #[test]
    fn different_ids_produce_distinct_request_identifiers() {
        let long_a = "x".repeat(200);
        let long_b = "x".repeat(201);
        let literal_hash_id = format!("hash-{}", super::sha256_hex("a:b"));
        let ids = [
            "banner-a",
            "banner-b",
            " banner-a ",
            "a:b",
            " a:b ",
            "a_b",
            "a/b",
            "a-b",
            "会话-1",
            "会话-2",
            "id-foo",
            "hash-foo",
            literal_hash_id.as_str(),
            "12345",
            long_a.as_str(),
            long_b.as_str(),
        ];
        let mapped: std::collections::HashSet<String> = ids
            .iter()
            .map(|id| super::notification_request_identifier(Some(id)))
            .collect();
        assert_eq!(mapped.len(), ids.len());
        assert_ne!(
            super::notification_request_identifier(Some("a:b")),
            super::notification_request_identifier(Some(&literal_hash_id))
        );
    }

    #[test]
    fn empty_and_whitespace_ids_fall_back_to_unique_ephemeral_identifiers() {
        let none_1 = super::notification_request_identifier(None);
        let none_2 = super::notification_request_identifier(None);
        let empty_1 = super::notification_request_identifier(Some(""));
        let empty_2 = super::notification_request_identifier(Some(""));
        let space_1 = super::notification_request_identifier(Some("   \t\n "));
        let space_2 = super::notification_request_identifier(Some("   \t\n "));

        let all = [&none_1, &none_2, &empty_1, &empty_2, &space_1, &space_2];
        let unique: std::collections::HashSet<&str> = all.iter().map(|s| s.as_str()).collect();
        assert_eq!(unique.len(), all.len());
        for identifier in all {
            assert!(identifier.starts_with("agent-neo-notification-"));
            assert!(!identifier.starts_with("agent-neo-notification-id-"));
            assert!(!identifier.starts_with("agent-neo-notification-hash-"));
        }
    }

    #[test]
    fn retract_request_identifiers_matches_post_identifier_symmetrically() {
        let long_id = "z".repeat(200);
        for id in [
            "banner-pending-4",
            "  banner-pending-4  ",
            "needs-input:sess-123/审批",
            long_id.as_str(),
        ] {
            let posted = super::notification_request_identifier(Some(id));
            // Even when delivered list is empty (e.g. request still pending), retract targets exact posted id.
            assert_eq!(super::retract_request_identifiers(id, &[]), vec![posted.clone()]);

            // When delivered list already has the stable id plus a legacy timestamp id, dedupes stable id
            // and still includes the legacy delivered identifier.
            let delivered = vec![
                (posted.clone(), Some(id.to_string())),
                ("agent-neo-notification-1700000000000".to_string(), Some(id.to_string())),
                ("agent-neo-notification-id-other".to_string(), Some("other".to_string())),
            ];
            assert_eq!(
                super::retract_request_identifiers(id, &delivered),
                vec![posted, "agent-neo-notification-1700000000000".to_string()]
            );
        }

        // Empty / whitespace-only ids retract nothing.
        let delivered = vec![("agent-neo-notification-1".to_string(), Some("x".to_string()))];
        assert!(super::retract_request_identifiers("", &delivered).is_empty());
        assert!(super::retract_request_identifiers("   \t\n ", &delivered).is_empty());
    }

    #[test]
    fn click_payload_preserves_original_id_for_normalized_and_hashed_request_ids() {
        for raw_id in ["banner-pending-4", "needs-input:sess-123/审批"] {
            let req_id = super::notification_request_identifier(Some(raw_id));
            assert!(req_id.starts_with("agent-neo-notification-"));
            assert_ne!(req_id, raw_id);

            let user_info = super::notification_user_info(raw_id, Some("sess-123"), None, false);
            assert_eq!(
                payload_from_pairs(&user_info),
                Some(serde_json::json!({
                    "id": raw_id,
                    "sessionId": "sess-123"
                }))
            );
        }
    }

    #[test]
    fn result_serializes_to_the_renderer_contract() {
        let result = PostSystemNotificationResult {
            backend: "unc".to_string(),
            ok: true,
            reason: None,
        };
        assert_eq!(
            serde_json::to_value(result).unwrap(),
            serde_json::json!({ "backend": "unc", "ok": true })
        );
        let fallback = PostSystemNotificationResult {
            backend: "legacy-needed".to_string(),
            ok: false,
            reason: Some("not an app bundle".to_string()),
        };
        assert_eq!(
            serde_json::to_value(fallback).unwrap(),
            serde_json::json!({ "backend": "legacy-needed", "ok": false, "reason": "not an app bundle" })
        );
    }
}
