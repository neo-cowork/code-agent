//! The bridge only queues work or collects a completed reply. AX never runs on
//! the connection thread. The same time budget is compiled into host and shell.
use serde_json::{json, Value};
use std::ffi::{c_char, CStr, CString};

extern "C" {
    fn neo_demo_request(input: *const c_char) -> *mut c_char;
}

pub fn request(path: &str, body: &[u8]) -> Option<Value> {
    let op = path.strip_prefix("/v1/demo/")?;
    let mut args = serde_json::from_slice::<Value>(body)
        .ok()?
        .as_object()?
        .clone();
    let id = |key: &str| {
        args.get(key)
            .and_then(Value::as_str)
            .is_some_and(|s| s.len() == 36 && s.bytes().all(|b| b == b'-' || b.is_ascii_hexdigit()))
    };
    match op {
        "available" if args.is_empty() => return Some(json!({"available": true})),
        "list" if args.is_empty() => (),
        "result" if args.len() == 1 && id("ticket") => (),
        "start" if args.len() == 2 && id("recordingId") && id("windowId") => {
            args.insert(
                "timing".into(),
                serde_json::from_str(include_str!("../../src/shared/constants/demoTiming.json"))
                    .ok()?,
            );
            let language = crate::menu_i18n::read_language(crate::real_data_dir().as_deref());
            args.insert(
                "zh".into(),
                json!(matches!(language, crate::menu_i18n::Language::Zh)),
            );
        }
        "read" | "stop" | "expire" | "discard" | "resume"
            if args.len() == 1 && id("recordingId") => {}
        _ => return None,
    }
    args.insert("op".into(), json!(op));
    let input = CString::new(serde_json::to_vec(&args).ok()?).ok()?;
    // SAFETY: input is copied synchronously. The Objective-C side returns
    // a strdup-owned UTF-8 string or null, never a borrowed Cocoa object.
    unsafe {
        let ptr = neo_demo_request(input.as_ptr());
        if ptr.is_null() {
            return None;
        }
        let result = serde_json::from_slice(CStr::from_ptr(ptr).to_bytes()).ok();
        libc::free(ptr.cast());
        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reject_unbound_or_overridden_requests() {
        assert_eq!(
            request("/v1/demo/available", b"{}"),
            Some(json!({"available":true}))
        );
        for verb in [
            "start", "read", "resume", "stop", "expire", "discard", "result", "unknown",
        ] {
            assert!(request(&format!("/v1/demo/{verb}"), b"{}").is_none());
        }
        assert!(request(
            "/v1/demo/start",
            br#"{"windowId":"file:///a.xlsx","limitMs":1}"#
        )
        .is_none());
    }

    #[test]
    fn expiry_takes_only_the_recording_id() {
        let path = "/v1/demo/expire";
        let id = "00000000-0000-4000-8000-000000000001";
        let args = json!({"recordingId": id});
        let reply = request(path, args.to_string().as_bytes()).unwrap();
        assert!(reply["ticket"].is_string());
        let override_reason = json!({"recordingId": id, "reason": "done"});
        assert!(request(path, override_reason.to_string().as_bytes()).is_none());
    }
}
