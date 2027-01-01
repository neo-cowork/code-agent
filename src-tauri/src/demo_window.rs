//! The bridge only queues work or collects a completed reply. AX never runs on
//! the connection thread. The same time budget is compiled into host and shell.
use serde_json::{json, Map, Value};
use std::ffi::{c_char, CStr, CString};
use std::path::{Component, Path};

extern "C" {
    fn neo_demo_request(input: *const c_char) -> *mut c_char;
}

fn uuid(value: Option<&Value>) -> bool {
    matches!(value, Some(Value::String(s))
        if s.len() == 36 && s.bytes().enumerate().all(|(i, b)| match i {
            8 | 13 | 18 | 23 => b == b'-',
            _ => b.is_ascii_hexdigit(),
        }))
}

/// A name Excel accepts for a worksheet.
fn sheet(value: &str) -> bool {
    (1..=31).contains(&value.chars().count())
        && !value.chars().any(|c| c.is_control() || "/\\:*?[]".contains(c))
}

/// One cell in A1 style, inside Excel's grid.
fn address(value: &str) -> bool {
    let bytes = value.as_bytes();
    let letters = bytes.iter().take_while(|b| b.is_ascii_uppercase()).count();
    let digits = &bytes[letters..];
    if letters == 0
        || letters > 3
        || digits.is_empty()
        || digits.len() > 7
        || digits[0] == b'0'
        || !digits.iter().all(u8::is_ascii_digit)
    {
        return false;
    }
    let column = bytes[..letters]
        .iter()
        .fold(0u32, |sum, b| sum * 26 + u32::from(b - b'A' + 1));
    let row = std::str::from_utf8(digits)
        .ok()
        .and_then(|digits| digits.parse::<u32>().ok());
    column <= 16384 && row.is_some_and(|row| row <= 1_048_576)
}

/// Text Excel keeps as typed. = + @ and a - that is not a number would run as a formula.
fn literal(value: &str) -> bool {
    let number = value
        .strip_prefix('-')
        .is_some_and(|rest| !rest.is_empty() && rest.chars().all(|c| c.is_ascii_digit() || c == '.'));
    (1..=1024).contains(&value.chars().count())
        && !value.chars().any(char::is_control)
        && !matches!(value.chars().next(), Some('=' | '+' | '@'))
        && (!value.starts_with('-') || number)
}

/// The closed set: one cell, one sheet, or saving the copy. Nothing else has a shape.
fn step(value: &Value) -> bool {
    let Value::Object(step) = value else {
        return false;
    };
    let text = |key: &str| step.get(key).and_then(Value::as_str);
    match (text("kind"), step.len()) {
        (Some("copy"), 1) => true,
        (Some("sheet"), 2) => text("sheet").is_some_and(|sheet| self::sheet(sheet)),
        (Some("cell"), 4) => {
            text("sheet").is_some_and(|sheet| self::sheet(sheet))
                && text("address").is_some_and(|address| self::address(address))
                && text("value").is_some_and(literal)
        }
        _ => false,
    }
}

/// Only the direct child of the host's mkdtemp directory for this run.
/// The native worker checks ownership, file type and link count before opening.
fn copy(value: &str, run: &str, data_dir: Option<&Path>) -> bool {
    let path = Path::new(value);
    let Some(dir) = data_dir else { return false };
    let Some(folder) = path.parent() else { return false };
    let suffix = folder.file_name().and_then(|s| s.to_str())
        .and_then(|s| s.strip_prefix("excel-replay-"));
    value.len() <= 1024
        && !value.chars().any(char::is_control)
        && path.is_absolute()
        && folder.parent() == Some(dir)
        && suffix.is_some_and(|s| s.len() == 6 && s.bytes().all(|b| b.is_ascii_alphanumeric()))
        && path.components().all(|part| matches!(part, Component::RootDir | Component::Normal(_)))
        && path.file_name().is_some_and(|name| name == std::ffi::OsStr::new(&format!("neo-{run}.xlsx")))
}

/// A plain .xlsx file name, without path separators, control characters or a leading dot.
fn result_name(value: &str) -> bool {
    let path = Path::new(value);
    // Match outputName() and NSString.length, including surrogate pairs.
    (1..=180).contains(&value.encode_utf16().count())
        && !value.starts_with('.')
        && !value.chars().any(|c| c.is_control() || c == '/' || c == '\\')
        && path.components().count() == 1
        && matches!(path.components().next(), Some(Component::Normal(_)))
        && path.extension().is_some_and(|ext| ext.eq_ignore_ascii_case("xlsx"))
        && path.file_stem().is_some_and(|stem| !stem.is_empty())
}

/// Every argument is admitted here or nowhere. The Objective-C side only ever
/// sees what this returns.
fn parse(route: &str, body: &[u8], data_dir: Option<&Path>) -> Option<Map<String, Value>> {
    let op = route.strip_prefix("/v1/demo/")?;
    let mut args = serde_json::from_slice::<Value>(body)
        .ok()?
        .as_object()?
        .clone();
    let id = |key: &str| uuid(args.get(key));
    match op {
        "available" if args.is_empty() => {}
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
        // Replay drives one copy at a time and identifies it again before every step.
        "open"
            if (args.len() == 2
                || (args.len() == 3
                    && args
                        .get("outputName")
                        .and_then(Value::as_str)
                        .is_some_and(result_name)))
                && id("runId")
                && args.get("path").and_then(Value::as_str).is_some_and(|path| copy(path, args["runId"].as_str().unwrap_or_default(), data_dir)) => {}
        "check" | "close" if args.len() == 1 && id("runId") => {}
        "apply" if args.len() == 2 && id("runId") && args.get("step").is_some_and(step) => {}
        _ => return None,
    }
    Some(with_op(op, args))
}

fn with_op(op: &str, mut args: Map<String, Value>) -> Map<String, Value> {
    args.insert("op".into(), json!(op));
    args
}

pub fn request(path: &str, body: &[u8]) -> Option<Value> {
    let args = parse(path, body, crate::real_data_dir().as_deref())?;
    if args["op"] == "available" {
        return Some(json!({"available": true}));
    }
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

    const RUN: &str = "00000000-0000-4000-8000-000000000002";
    const DIR: &str = "/neo/data";
    const COPY: &str = "/neo/data/excel-replay-Ab123c/neo-00000000-0000-4000-8000-000000000002.xlsx";

    fn body(value: Value) -> Vec<u8> {
        value.to_string().into_bytes()
    }

    #[test]
    fn replay_opens_only_a_neo_owned_xlsx_copy() {
        let open = |path: &str| {
            parse(
                "/v1/demo/open",
                &body(json!({"runId": RUN, "path": path})),
                Some(Path::new(DIR)),
            )
        };
        assert!(open(COPY).is_some());
        assert!(open("/neo/data/neo-1.xlsx").is_none());
        assert!(open(&COPY.replace("Ab123c/", "Ab123c/sub/")).is_none());
        assert!(open(&COPY.replace("excel-replay-Ab123c", "reports")).is_none());
        assert!(open(&COPY.replace("002.xlsx", "001.xlsx")).is_none());
        assert!(open(&COPY.replace(".xlsx", ".xlsm")).is_none());
        for path in [
            "excel-replay-7/neo-1.xlsx",      // relative
            "/neo/data/../neo-1.xlsx",        // parent reference
            "/neo/data/excel-replay-7/../neo-1.xlsx",
            "/neo/data/neo-1.xls",            // another format
            "/neo/data/neo-1.xlsm",           // can carry macros
            "/neo/data/neo-1.xlsb",
            "/neo/data/neo-1.csv",
            "/neo/data/neo-1.xlsx.zip",
            "/neo/data/.xlsx",
            "/neo/data/neo-1",
            "/neo/data/neo-1.xlsx\u{0}",
            "/neo/data/neo-1\n.xlsx",
            "/neo/other/neo-1.xlsx",          // outside the data directory
            "/neo/data-other/neo-1.xlsx",     // shares the prefix only
            "/users/me/report.xlsx",          // the user's own file
        ] {
            assert!(open(path).is_none(), "{path}");
        }
        // Without a data directory nothing can be shown to be Neo's.
        assert!(parse("/v1/demo/open", &body(json!({"runId": RUN, "path": COPY})), None).is_none());
    }

    #[test]
    fn replay_requests_carry_their_exact_keys() {
        let dir = Some(Path::new(DIR));
        for (route, body) in [
            ("/v1/demo/open", json!({"runId": RUN, "path": COPY, "script": "tell application"})),
            ("/v1/demo/open", json!({"runId": RUN, "path": COPY, "workbook": "Book1"})),
            ("/v1/demo/open", json!({"runId": RUN, "path": COPY, "runId2": RUN})),
            ("/v1/demo/open", json!({"runId": "desktop", "path": COPY})),
            ("/v1/demo/open", json!({"runId": RUN})),
            ("/v1/demo/open", json!({"path": COPY})),
            ("/v1/demo/open", json!({"runId": RUN, "path": [COPY]})),
            ("/v1/demo/check", json!({"runId": RUN, "path": COPY})),
            ("/v1/demo/check", json!({"runId": RUN, "recordingId": RUN})),
            ("/v1/demo/check", json!({})),
            ("/v1/demo/close", json!({"runId": RUN, "saving": "yes"})),
            ("/v1/demo/close", json!({"runId": RUN, "workbook": "Book1"})),
            ("/v1/demo/apply", json!({"runId": RUN})),
            ("/v1/demo/apply", json!({"runId": RUN, "step": {"kind": "copy"}, "sheet": "S"})),
            ("/v1/demo/apply", json!({"runId": RUN, "step": {"kind": "cell", "sheet": "S", "address": "E2", "value": "85", "formula": "=1"}})),
            ("/v1/demo/apply", json!({"runId": RUN, "step": {"kind": "sheet"}, "index": 2})),
        ] {
            assert!(
                parse(route, body.to_string().as_bytes(), dir).is_none(),
                "{route} {body}"
            );
        }
        for (route, body, keys) in [
            ("/v1/demo/check", json!({"runId": RUN}), 2),
            ("/v1/demo/close", json!({"runId": RUN}), 2),
            ("/v1/demo/open", json!({"runId": RUN, "path": COPY}), 3),
            ("/v1/demo/open", json!({"runId": RUN, "path": COPY, "outputName": "季度销售-副本.xlsx"}), 4),
            ("/v1/demo/open", json!({"runId": RUN, "path": COPY, "outputName": "report.XLSX"}), 4),
            ("/v1/demo/apply", json!({"runId": RUN, "step": {"kind": "copy"}}), 3),
        ] {
            let parsed = parse(route, body.to_string().as_bytes(), dir).unwrap();
            assert_eq!(parsed["op"], route.trim_start_matches("/v1/demo/"));
            // The admitted keys and the operation, nothing else.
            assert_eq!(parsed.len(), keys);
        }
    }

    #[test]
    fn replay_output_name_counts_utf16_units_like_the_host() {
        let open = |name: String| {
            let args = json!({"runId": RUN, "path": COPY, "outputName": name});
            parse("/v1/demo/open", &body(args), Some(Path::new(DIR)))
        };
        assert!(open(format!("{}.xlsx", "表".repeat(175))).is_some());
        assert!(open(format!("{}表.xlsx", "📈".repeat(87))).is_some());
        assert!(open(format!("{}.xlsx", "📈".repeat(88))).is_none());
        assert!(open(format!("{}.xlsx", "a".repeat(176))).is_none());
    }

    #[test]
    fn replay_open_validates_result_name_and_rejects_extra_keys() {
        let dir = Some(Path::new(DIR));
        let open = |extra: Value| parse("/v1/demo/open", &body(extra), dir);
        assert!(open(json!({"runId": RUN, "path": COPY, "outputName": "sales-copy.xlsx"})).is_some());
        assert!(open(json!({"runId": RUN, "path": COPY, "outputName": "季度销售-副本.xlsx"})).is_some());
        for bad in [
            json!("sub/report.xlsx"),
            json!("/tmp/report.xlsx"),
            json!("sub\\report.xlsx"),
            json!("../report.xlsx"),
            json!(".hidden.xlsx"),
            json!(".xlsx"),
            json!("report.xlsm"),
            json!("report.xls"),
            json!("report.csv"),
            json!("report"),
            json!(""),
            json!("report\n.xlsx"),
            json!("report\u{0}.xlsx"),
            json!(123),
        ] {
            assert!(
                open(json!({"runId": RUN, "path": COPY, "outputName": bad})).is_none(),
                "{bad}"
            );
        }
        assert!(open(json!({
            "runId": RUN,
            "path": COPY,
            "outputName": "sales-copy.xlsx",
            "extra": true
        }))
        .is_none());
    }

    #[test]
    fn replay_refuses_every_other_operation() {
        // Through the same door the bridge uses. None of these reaches Objective-C.
        for verb in [
            "launch", "quit", "script", "macro", "share", "mail", "print", "menu", "keys", "click",
            "type", "evaluate", "formula", "saveAs", "activate", "run", "open", "check", "apply", "close",
        ] {
            for body in ["{}", "{not json", "{\"recordingId\":\"00000000-0000-4000-8000-000000000001\"}"] {
                assert!(request(&format!("/v1/demo/{verb}"), body.as_bytes()).is_none(), "{verb} {body}");
            }
        }
    }

    #[test]
    fn replay_steps_are_a_closed_set() {
        let apply = |step: Value| {
            parse(
                "/v1/demo/apply",
                &body(json!({"runId": RUN, "step": step})),
                Some(Path::new(DIR)),
            )
        };
        assert!(apply(json!({"kind": "copy"})).is_some());
        assert!(apply(json!({"kind": "sheet", "sheet": "销售明细"})).is_some());
        assert!(apply(json!({"kind": "cell", "sheet": "汇总", "address": "E2", "value": "85"})).is_some());
        assert!(apply(json!({"kind": "cell", "sheet": "S", "address": "XFD1048576", "value": "-5.5"})).is_some());
        assert!(apply(json!({"kind": "cell", "sheet": "S", "address": "E2", "value": "x".repeat(1024)})).is_some());
        // Sending, mail, printing and macros have no shape at all.
        for kind in [
            "share", "mail", "print", "macro", "menu", "script", "keys", "click", "formula", "saveAs",
            "runVB", "visualBasic", "pivot", "chart", "delete", "insert", "format", "link", "export",
        ] {
            assert!(apply(json!({"kind": kind})).is_none(), "{kind}");
            assert!(apply(json!({"kind": kind, "sheet": "S", "address": "E2", "value": "85"})).is_none(), "{kind}");
        }
        for step in [
            json!({"kind": "cell", "sheet": "S", "address": "E2", "value": "=1+1"}),
            json!({"kind": "cell", "sheet": "S", "address": "E2", "value": "+A1"}),
            json!({"kind": "cell", "sheet": "S", "address": "E2", "value": "@SUM(A1)"}),
            json!({"kind": "cell", "sheet": "S", "address": "E2", "value": "-A1"}),
            json!({"kind": "cell", "sheet": "S", "address": "E2", "value": "-"}),
            json!({"kind": "cell", "sheet": "S", "address": "E2", "value": ""}),
            json!({"kind": "cell", "sheet": "S", "address": "E2", "value": "x".repeat(1025)}),
            json!({"kind": "cell", "sheet": "S", "address": "E2", "value": "a\nb"}),
            json!({"kind": "cell", "sheet": "S", "address": "E2", "value": 85}),
            json!({"kind": "cell", "sheet": "S", "address": "E2"}),
            json!({"kind": "cell", "sheet": "S", "address": "e2", "value": "85"}),
            json!({"kind": "cell", "sheet": "S", "address": "A0", "value": "85"}),
            json!({"kind": "cell", "sheet": "S", "address": "E02", "value": "85"}),
            json!({"kind": "cell", "sheet": "S", "address": "AAAA1", "value": "85"}),
            json!({"kind": "cell", "sheet": "S", "address": "XFE1", "value": "85"}),
            json!({"kind": "cell", "sheet": "S", "address": "A1048577", "value": "85"}),
            json!({"kind": "cell", "sheet": "S", "address": "E2:E3", "value": "85"}),
            json!({"kind": "cell", "sheet": "S", "address": "'E2'", "value": "85"}),
            json!({"kind": "cell", "sheet": "a/b", "address": "E2", "value": "85"}),
            json!({"kind": "cell", "sheet": "a\\b", "address": "E2", "value": "85"}),
            json!({"kind": "cell", "sheet": "a:b", "address": "E2", "value": "85"}),
            json!({"kind": "cell", "sheet": "a?b", "address": "E2", "value": "85"}),
            json!({"kind": "cell", "sheet": "a*b", "address": "E2", "value": "85"}),
            json!({"kind": "cell", "sheet": "a[b]", "address": "E2", "value": "85"}),
            json!({"kind": "cell", "sheet": "", "address": "E2", "value": "85"}),
            json!({"kind": "cell", "sheet": "12345678901234567890123456789012", "address": "E2", "value": "85"}),
            json!({"kind": "cell", "sheet": "S", "address": "E2", "value": "85", "kind2": "copy"}),
            json!({"kind": "cell", "sheet": "S", "address": "E2", "value": "85", "path": COPY}),
            json!({"kind": "copy", "path": COPY}),
            json!({"kind": "copy", "fileName": "report.xlsx"}),
            json!({"kind": "sheet"}),
            json!({"kind": "sheet", "sheet": "S", "index": 2}),
            json!({"kind": "sheet", "sheet": ["S"]}),
            json!("cell"),
            json!(["cell"]),
            json!({"kind": "CELL", "sheet": "S", "address": "E2", "value": "85"}),
            json!({"kind": "cell ", "sheet": "S", "address": "E2", "value": "85"}),
        ] {
            assert!(apply(step.clone()).is_none(), "{step}");
        }
    }

    /// Every shell wait must end before its host budget, or the host would give
    /// up on a reply that is still coming and read it as lost.
    #[test]
    fn shell_replay_waits_stay_under_the_host_budget() {
        let seconds = |source: &str, name: &str| -> f64 {
            let line = source
                .lines()
                .find(|line| line.contains(name))
                .unwrap_or_else(|| panic!("{name} is missing"));
            let mut digits = String::new();
            for c in line.trim_start().chars().skip_while(|c| !c.is_ascii_digit()) {
                if c.is_ascii_digit() || c == '.' || c == '_' {
                    digits.push(c);
                } else {
                    break;
                }
            }
            digits.replace('_', "").parse().unwrap_or_else(|e| panic!("{name}: {digits} {e}"))
        };
        let shell = include_str!("demo_replay.m");
        let host = include_str!("../../src/shared/constants/timeouts.ts");
        let (launch, open, step, settle) = (
            seconds(shell, "launchLimit ="), seconds(shell, "openLimit ="),
            seconds(shell, "stepLimit ="), seconds(shell, "settleLimit ="),
        );
        let budget = |name: &str| seconds(host, name) / 1000.0;
        // open: two name checks (copy + result), launch, the open itself, then focus settling.
        assert!(budget("openMs:") > 2.0 * step + launch + open + settle, "open");
        // apply: identify, the step, a save.
        assert!(budget("stepMs:") > 3.0 * step, "step");
        // check: identify.
        assert!(budget("checkMs:") > step, "check");
        // close: the close, then waiting for the window to go.
        assert!(budget("closeMs:") > step + settle, "close");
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
