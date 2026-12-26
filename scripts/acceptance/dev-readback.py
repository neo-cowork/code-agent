#!/usr/bin/env python3
"""Read-only Sentry CLI, PostHog query API and Supabase management checks."""
import argparse
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import time
import uuid

SENTRY = Path(__file__).resolve().parents[2] / "node_modules/.bin/sentry"
PRIVATE = re.compile(r"(?i)[\w.+-]+@[\w.-]+\.[a-z]{2,}|/(?:Users|home)/[^/\s]+/|[A-Z]:[\\]+Users[\\]+|"
                     r"(?:bearer\s+|phx_|sk-|sntrys_)[a-z0-9_-]{10,}")


class Unverified(Exception):
    pass


def check(ok, name):
    if not ok:
        raise Unverified(name)


def cli(*args):
    result = subprocess.run(args, capture_output=True, timeout=35)
    check(result.returncode == 0, Path(args[0]).name + " read unavailable")
    return json.loads(result.stdout)


def project(ref):
    check(re.fullmatch("[a-z0-9]{20}", ref), "invalid project")
    hits = [p for p in cli("supabase", "projects", "list", "-o", "json") if p["id"] == ref]
    check(len(hits) == 1 and hits[0].get("status") == "ACTIVE_HEALTHY", "Supabase project not ready")
    return {"project": ref, "status": hits[0]["status"]}


def identity(receipt):
    run, bundle = receipt["run"], receipt["bundle"]
    check(re.fullmatch(r"[0-9]{13}-[0-9a-f]{32}", run), "invalid launch")
    check(re.fullmatch(r"com\.linchen\.code-agent\.dev[2-9]?", bundle), "wrong slot")
    check(re.fullmatch(r"[a-f0-9]{32}", receipt["eventId"]), "invalid event")
    check(0 <= receipt["started"] - int(run[:13]) <= 120000, "stale launch")
    return run, bundle


def verify(receipt, sentry_id, event, rows):
    run, bundle = identity(receipt)
    check(event["eventID"] == receipt["eventId"] and str(event["projectID"]) == sentry_id,
          "Sentry event or project mismatch")
    user = event.get("user") or {}
    check(not any(user.get(k) for k in ("id", "name", "email", "username")), "Sentry user identity")
    for tag in event["tags"]:
        # Sentry derives this exact synthetic tag from the SDK's masked address.
        if (tag["key"] == "user" and tag.get("value") == "ip:0.0.0.0"
                and user.get("ip_address") == "0.0.0.0"):
            continue
        check(not (tag["key"].lower() in {"server_name", "hostname", "user", "email", "ip_address"}
                   and tag.get("value")), "identifying Sentry tag")
    tags = {t["key"]: t["value"] for t in event["tags"]}
    check(tags.get("environment") == "dev" and tags.get("neo_acceptance") == run and
          tags.get("neo_bundle") == bundle and event.get("type") == "error", "Sentry tags or type")
    check(len(rows) == 1, "PostHog event missing or ambiguous")
    name, distinct, timestamp, props, event_id = rows[0]
    if isinstance(props, str):
        props = json.loads(props)
    check(name == "neo_dev_acceptance" and distinct == "neo-dev-" + run and event_id and
          props.get("neo_acceptance") == run and props.get("neo_bundle") == bundle and
          props.get("environment") == "dev", "PostHog identity")
    def seconds(ts):
        parsed = datetime.fromisoformat(ts.replace("Z", "+00:00"))
        check(parsed.tzinfo is not None, "missing timezone")
        return parsed.timestamp()

    # Compare local SDK timestamps to the SDK trigger, and backend timestamps
    # to a unique PostHog clock sample taken before starting the Dev process.
    check(props.get("neo_trigger_ms") == receipt["started"], "PostHog trigger")
    local = receipt["started"] / 1000
    server = seconds(receipt["serverStart"])
    for ts in (event["dateCreated"], props["$sent_at"]):
        check(0 <= seconds(ts) - local <= 120, "outside client window")
    for ts in (event["dateReceived"], timestamp):
        check(0 < seconds(ts) - server <= 120, "outside server window")
    check(not PRIVATE.search(json.dumps([event, props], ensure_ascii=False)), "possible private content")
    def nested(data):
        if isinstance(data, dict):
            yield {k.lower(): v for k, v in data.items()}
            for child in data.values():
                yield from nested(child)
        elif isinstance(data, list):
            for child in data:
                yield from nested(child)
    check(not any(((event.get("user") or {}).get("geo") or {}).values()), "geolocation")
    check(props.get("$geoip_disable") is True and props.get("$process_person_profile") is False, "profiling")
    for data in nested([event, props]):
        for key in ("$ip", "ip_address"):
            check(data.get(key) in (None, "", "0.0.0.0"), "source address")
        check(not any(data.get(k) for k in ("server_name", "hostname", "email", "username", "$email", "prompt",
                                              "authorization", "password")), "private field")
    return {"sentryProject": sentry_id, "started": receipt["started"], "run": run, "bundle": bundle, "sentry": event["eventID"], "posthog": str(uuid.UUID(event_id)),
            "serverStart": receipt["serverStart"], "timestamps": [event["dateCreated"], event["dateReceived"], timestamp, props["$sent_at"]], "status": "ready_for_review"}


def readback(receipt, org, sentry_id, posthog_id):
    run, _ = identity(receipt)
    check(re.fullmatch("[a-zA-Z0-9_-]+", org) and sentry_id.isdecimal() and posthog_id.isdecimal(),
          "invalid project binding")
    event = cli(str(SENTRY), "api", f"projects/{org}/{sentry_id}/events/{receipt['eventId']}/")
    query = ("select event, distinct_id, timestamp, properties, uuid from events "
             f"where event = 'neo_dev_acceptance' and properties.neo_acceptance = '{run}' "
             f"and distinct_id = 'neo-dev-{run}' and now() >= timestamp limit 2")
    return dict(verify(receipt, sentry_id, event, hog(posthog_id, query)), posthogProject=posthog_id)


def hog(posthog_id, query):
    check(posthog_id.isdecimal(), "invalid project")
    # Use only this project's renewable OAuth login, never an ambient ingestion key.
    env = {k: os.environ[k] for k in ("PATH", "HOME", "TMPDIR") if k in os.environ}
    env.update(HOG_HOST="https://us.posthog.com", HOG_PROJECT_ID=posthog_id)
    result = subprocess.run(["hog", "--output", "json", "query", "run", query],
                            capture_output=True, env=env, timeout=80, cwd="/")
    check(result.returncode == 0, "PostHog read unavailable")
    body = json.loads(result.stdout)
    check(body.get("hasMore") is False, "incomplete PostHog response")
    return body["rows"]


def marker(posthog_id):
    run = f"{int(time.time()*1000)}-{uuid.uuid4().hex}"
    # A distinct query per launch prevents reuse of a cached server clock.
    [(clock, echoed)] = hog(posthog_id, f"select now(), '{run}'")
    check(echoed == run, "stale clock")
    return dict(run=run, serverStart=clock, posthogProject=posthog_id)


def receipt_from_log(path, run):
    matches = []
    with path.open(encoding="utf8") as lines:
        for line in lines:
            if run not in line or "Dev telemetry submitted" not in line:
                continue
            row = json.loads(line)
            if row.get("context") == "WebServer" and row.get("message") == "Dev telemetry submitted":
                matches.extend(x for x in row["data"] if x.get("run") == run)
    check(len(matches) == 1, "missing or ambiguous Dev launch")
    return matches[0]


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    modes = parser.add_mutually_exclusive_group(required=True)
    modes.add_argument("--marker", action="store_true")
    modes.add_argument("--supabase-ref")
    modes.add_argument("--log", type=Path)
    parser.add_argument("--launch", type=Path)
    args = parser.parse_args()
    try:
        if args.marker:
            print(json.dumps(marker(os.environ["POSTHOG_PROJECT_ID"])))
        elif args.supabase_ref:
            print(json.dumps(project(args.supabase_ref)))
        else:
            launch = json.loads(args.launch.read_text())
            check(launch["posthogProject"] == os.environ["POSTHOG_PROJECT_ID"], "launch project")
            receipt = receipt_from_log(args.log, launch["run"])
            receipt["serverStart"] = launch["serverStart"]
            print(json.dumps(readback(receipt, os.environ["SENTRY_ORG"],
                                      os.environ["SENTRY_PROJECT_ID"], os.environ["POSTHOG_PROJECT_ID"])))
    except Unverified as exc:
        sys.exit("BLOCKED: " + str(exc))
    except Exception as exc:
        # SDK errors and raw response bodies can contain personal data.
        sys.exit("BLOCKED: " + type(exc).__name__)
