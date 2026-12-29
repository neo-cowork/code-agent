#!/usr/bin/env python3
"""Local-only auth and packaged Dev regression. Run from a fresh Supabase CLI project."""
import argparse
from datetime import datetime, timedelta, timezone
from decimal import Decimal
import http.client
import json
import os
from pathlib import Path
import secrets
import subprocess

HOST = "127.0.0.1"
API = "http://127.0.0.1:54321"


def require(ok, check):
    if not ok:
        raise RuntimeError(check)


def call(port, path, headers, data=None, method=None):
    # No redirects, environment proxy or caller-provided URLs. Never log response bodies.
    conn = http.client.HTTPConnection(HOST, port, timeout=25)
    try:
        conn.request(method or ("GET" if data is None else "POST"), path,
                     None if data is None else json.dumps(data),
                     {"Content-Type": "application/json", **headers})
        res = conn.getresponse()
        body = res.read()
        return res.status, json.loads(body) if body else None
    finally:
        conn.close()


def status():
    require(not Path("supabase/.temp/project-ref").exists(), "linked projects prohibited")
    cfg = json.loads(subprocess.check_output(["supabase", "status", "-o", "json"],
                                             stderr=subprocess.DEVNULL, timeout=30))
    require(cfg["API_URL"] == API and cfg["ANON_KEY"] != cfg["SERVICE_ROLE_KEY"], "local config")
    return cfg


def headers(key, token=None):
    return {"apikey": key, "Authorization": "Bearer " + (token or key)}


def setup(root):
    cfg = status()
    service = headers(cfg["SERVICE_ROLE_KEY"])
    code, profiles = call(54321, "/rest/v1/profiles?select=id&limit=1", service)
    require(code == 200 and profiles == [], "use a fresh isolated project")
    anon = cfg["ANON_KEY"]
    root.mkdir(mode=0o700)
    data_dir = root / ".code-agent-dev"
    data_dir.mkdir(mode=0o700)
    users = {}
    for role in ("member", "admin"):
        account = dict(email=f"neo-{role}-{secrets.token_hex(6)}@example.com",
                       password=secrets.token_urlsafe(24))
        code, created = call(54321, "/auth/v1/admin/users", service, dict(account, email_confirm=True))
        require(code in (200, 201), f"create {role} HTTP {code}")
        uid = created["id"]
        users[role] = dict(account, id=uid)
        if role == "admin":
            code, rows = call(54321, "/rest/v1/profiles?id=eq." + uid,
                              {**service, "Prefer": "return=representation"}, {"is_admin": True}, "PATCH")
            require(code == 200 and len(rows) == 1 and rows[0]["is_admin"] is True, "seed role")
        code, login = call(54321, "/auth/v1/token?grant_type=password", headers(anon), account)
        require(code == 200 and login["user"]["id"] == uid, "password login")
        session = headers(anon, login["access_token"])
        code, result = call(54321, "/rest/v1/rpc/is_code_agent_admin", session, {})
        require(code == 200 and result is (role == "admin"), "role binding")
        code, result = call(54321, "/rest/v1/rpc/admin_create_invite_code", session,
                            dict(p_code=secrets.token_hex(8).upper(), p_max_uses=1))
        if role == "admin":
            require(code == 200 and isinstance(result, str) and result, "admin RPC")
        else:
            require(code == 403 and result.get("code") == "42501", "member RPC denial")
        print(role, "password login and RPC", code)
    today = datetime.now(timezone.utc).date()
    rows = [dict(day=str(today - timedelta(days=i)), calls=7+i, est_cost_usd=0.037)
            for i in (0, 13, 14)]
    code, _ = call(54321, "/rest/v1/jev_judge_global_usage", service, rows)
    require(code == 201, f"seed new isolated daily counters HTTP {code}")
    (root / "accounts.json").write_text(json.dumps(users))
    (data_dir / ".env").write_text(f"SUPABASE_URL={API}\nSUPABASE_ANON_KEY={anon}\n")
    print("Local fixtures ready. No service key written.")


def packaged(root, slot, inspect=None):
    cfg = status()
    directory = root / ".code-agent-dev"
    require((directory / ".env").read_text() ==
            f"SUPABASE_URL={API}\nSUPABASE_ANON_KEY={cfg['ANON_KEY']}\n", "Dev config mismatch")
    token = (directory / ".dev-token").read_text().strip()
    require(len(token) >= 16, "missing Dev token")
    code, detail = call(8180 + slot, "/api/health/detail", {"Authorization": "Bearer " + token})
    name = "Agent Neo Dev" + (f" {slot}" if slot > 1 else "")
    app = Path("/Applications") / (name + ".app")
    require(code == 200 and detail.get("tauriBootConfigured") is True and
            Path(detail["serverRoot"]).resolve().is_relative_to(app), "wrong packaged Dev slot")
    info = json.loads((app / "Contents/Resources/build-info.json").read_text())
    commit = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=Path(__file__).resolve().parent,
                                     text=True).strip()
    require(info.get("commit") == commit and info.get("appName") == name, "slot commit mismatch")
    print("packaged", name, commit, "PID", detail["pid"])
    accounts = json.loads((root / "accounts.json").read_text())

    def ipc(domain, action, payload=None, denied=False):
        code, response = call(8180 + slot, f"/api/domain/{domain}/{action}",
                              {"Authorization": "Bearer " + token}, {} if payload is None else dict(payload=payload))
        if isinstance(response, dict) and response.get("success") is False:
            error = response.get("error")
            print(action, code, error.get("code") if isinstance(error, dict) else "untyped error")
        if denied:
            require(code in (200, 403) and response.get("success") is False and
                    response["error"]["code"] == "FORBIDDEN", action + " expected explicit FORBIDDEN")
            return
        require(code == 200 and response.get("success") is True, f"{action} failed HTTP {code}")
        return response.get("data")

    if inspect:
        ipc("auth", "signOut")
    for role in ([inspect] if inspect else ("member", "admin")):
        user = accounts[role]
        leave_open = False
        auth = ipc("auth", "signInEmail", dict(email=user["email"], password=user["password"]))
        try:
            require(auth["success"] and auth["user"]["id"] == user["id"] and
                    auth["user"]["isAdmin"] is (role == "admin"), role + " login")
            current = ipc("auth", "getStatus")
            require(current["sessionTrustState"] == "verified" and
                    current["user"]["id"] == user["id"], "unverified account")
            print(role, "Neo login OK")
            if inspect:
                leave_open = True
                print("Ready for manual Dev UI checks. Run packaged without --inspect to test and sign out.")
                return
            invite = dict(code=secrets.token_hex(6).upper(), maxUses=1, expiresAt=None)
            ipc("admin", "createInviteCode", invite, denied=role == "member")
            data = ipc("admin", "listSettingsUsers", denied=role == "member")
            if role == "admin":
                codes = ipc("admin", "listInviteCodes")["inviteCodes"]
                require(any(row["code"] == invite["code"] and row["maxUses"] == 1
                            for row in codes), "invite readback")
                usage = data["usage"]
                require(usage["status"] == "ok" and usage["today"]["calls"] == 7 and
                        Decimal(str(usage["today"]["costUsd"])) == Decimal("0.037") and
                        sorted(int(row["total_calls"]) for row in usage["rows"]) == [7, 20],
                        "Jev 14-day UTC window or amount")
                print("admin one-use invite readback and Jev UTC window OK")

                def change_role(enabled):
                    code, rows = call(54321, "/rest/v1/profiles?id=eq." + user["id"],
                                      {**headers(cfg["SERVICE_ROLE_KEY"]), "Prefer": "return=representation"},
                                      {"is_admin": enabled}, "PATCH")
                    require(code == 200 and len(rows) == 1 and rows[0]["is_admin"] is enabled, "change role")

                change_role(False)
                try:
                    ipc("admin", "listSettingsUsers", denied=True)
                    print("revocation enforced during active session")
                finally:
                    change_role(True)
        finally:
            if not leave_open:
                ipc("auth", "signOut")


if __name__ == "__main__":
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("step", choices=["setup", "packaged"])
    parser.add_argument("--slot", type=int, choices=range(1, 10))
    parser.add_argument("--inspect", choices=["admin", "member"], help="leave test user signed in for UI checks")
    args = parser.parse_args()
    home = Path.cwd() / "neo-admin-test"
    if args.step == "setup":
        setup(home)
    else:
        require(args.slot is not None, "select the isolated Dev slot")
        packaged(home, args.slot, args.inspect)
