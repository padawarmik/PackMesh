"""Exercise the local server against the disposable DB created in postgres.sh."""
import bz2
import gzip
import hashlib
import fcntl
import json
import os
import socket
import pty
import select
import time
import subprocess
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from threading import Thread
from urllib.error import HTTPError
from urllib.request import build_opener, HTTPRedirectHandler, ProxyHandler, Request
from urllib.parse import urlsplit
from zoneinfo import ZoneInfo


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


origin = "http://" + sys.argv[1]
http = build_opener(ProxyHandler({}), NoRedirect())
admin = object()
session = ""
server = "target/debug/packmesh-server"


def api(path, token=None, body=None, status=200, method=None, platform=None):
    headers = {"Content-Type": "application/json"}
    if platform:
        headers["X-PackMesh-Platform"] = platform
    if token is admin:
        headers.update({"Cookie": session, "X-PackMesh": "1", "Origin": origin})
    elif token:
        headers["Authorization"] = "Bearer " + token
    data = json.dumps(body).encode() if body is not None else None
    req = Request(origin + path, data=data, headers=headers, method=method)
    try:
        response = http.open(req, timeout=10)
    except HTTPError as error:
        response = error
    with response:
        assert response.status == status, (path, response.status, status)
        if status == 400:
            return response.headers.get('X-PackMesh-Error')
        if status == 200 and path != "/healthz":
            return json.load(response)


state = "/v1/admin/state"
profiles = "/v1/admin/profiles"
pair = "/v1/admin/devices/laptop/pair"
device = "/v1/devices/laptop"
api("/healthz")


def served(path, status=200):
    try:
        response = http.open(origin + path, timeout=10)
    except HTTPError as error:
        response = error
    with response:
        assert response.status == status, (path, response.status, status)
        assert response.headers["X-Content-Type-Options"] == "nosniff"
        assert response.headers["Strict-Transport-Security"] == "max-age=31536000"
        assert response.headers["Permissions-Policy"]
        return response.headers.get_all("Cache-Control")


# Only hashed assets may be cached. A cached 404 would outlive the next release.
asset = next(Path(os.environ["PACKMESH_WEB_DIR"], "assets").glob("*.js")).name
assert served("/assets/" + asset) == ["public, max-age=31536000, immutable"]
assert served("/assets/missing.js", 404) == ["no-store"]
assert served("/favicon.svg") == ["public, max-age=86400"]
assert served("/missing", 404) == ["no-store"]
try:
    http.open(origin + "/missing", timeout=10)
except HTTPError as error:
    assert error.headers.get_content_type() == "text/html" and b'href="/"' in error.read()
assert served("/") == served("/healthz") == served("/v1/admin/state", 401) == ["no-store"]
events = "/v1/admin/events"
api(events, status=401)


def changed(stream):
    assert stream.readline().strip() == b"data: changed"
    label, change = stream.readline().split()
    assert label == b"id:" and stream.readline() == b"\n"
    return int(change)


def subscribe():
    stream = http.open(Request(origin + events, headers={"Cookie": session}), timeout=15)
    assert stream.headers.get_content_type() == "text/event-stream"
    changed(stream)  # Reconcile changes missed before connection or during reconnect.
    return stream


api(state, os.environ["PACKMESH_ADMIN_TOKEN"], status=401)
api(profiles, body={}, method="PUT", status=401)
api(pair, method="POST", status=401)
api(pair.removesuffix("/pair"), method="DELETE", status=401)
api("/v1/admin/revisions/1", status=401)
for key in ("PACKMESH_OIDC_CLIENT_ID", "PACKMESH_PUBLIC_URL", "PACKMESH_OIDC_ISSUER",
            "PACKMESH_OIDC_CLIENT_SECRET", "PACKMESH_OIDC_ADMIN_GROUP", "PACKMESH_OIDC_VIEWER_GROUP"):
    env = os.environ.copy()
    env.pop(key)
    failure = subprocess.run([server, "serve", "0"], env=env, capture_output=True, timeout=5)
    assert failure.returncode and key.encode() in failure.stderr


for override in ({"PACKMESH_PUBLIC_URL": "http://fleet.example.org"},
                 {"PACKMESH_PUBLIC_URL": origin + "/path"},
                 {"PACKMESH_OIDC_ISSUER": "http://provider.example.org"},
                 {"PACKMESH_OIDC_ADMIN_GROUP": "*"},
                 {"PACKMESH_BIND": "0.0.0.0"}):
    failure = subprocess.run([server, "serve", "0"], env=dict(os.environ) | override,
                             capture_output=True, timeout=5)
    assert failure.returncode and b"PACKMESH_" in failure.stderr
    assert os.environ["PACKMESH_OIDC_CLIENT_SECRET"].encode() not in failure.stderr


def auth(url, cookie=None, expected=303, method="GET", extra=None):
    headers = extra or {}
    if cookie:
        headers["Cookie"] = cookie
    try:
        result = http.open(Request(url, headers=headers, method=method), timeout=10)
    except HTTPError as e:
        result = e
    with result:
        assert result.status == expected, (urlsplit(url).path, result.status, expected)
        return result.headers


def begin(mode=""):
    start = auth(origin + "/auth/login")
    assert start["Location"].startswith(os.environ["PACKMESH_OIDC_ISSUER"] + "/authorize?")
    callback = auth(start["Location"] + "&fixture=" + mode, expected=302)["Location"]
    return callback, start["Set-Cookie"].split(";")[0]


for fixture in ("issuer", "audience", "expired", "signature", "nonce", "azp", "future", "outsider"):
    url, flow = begin(fixture)
    auth(url, flow, 403 if fixture == "outsider" else 401)
url, flow = begin()
auth(url, expected=401)
auth(url + "x", flow, 401)
url, flow = begin()
result = auth(url, flow)
assert result["Location"] == "/"
cookies = result.get_all("Set-Cookie")
assert len(cookies) == 2, [item.split("=")[0] for item in cookies]
cookie = next(item for item in cookies if item.startswith("packmesh_session="))
assert "HttpOnly" in cookie and "SameSite=Lax" in cookie
session = cookie.split(";")[0]
auth(url, flow, 401)
auth(origin + pair, session, 403, "POST", {"Origin": origin})
auth(origin + pair, session, 403, "POST", {"Origin": "https://other.invalid", "X-PackMesh": "1"})
assert api(state, admin)["user"] == "test-admin" and api(state, admin)["user_name"] == "Test Admin"
assert api(state, admin)["admin"]
sync_request = pair.removesuffix("pair") + "sync"
admin_session = session
url, flow = begin("viewer")
session = auth(url, flow)["Set-Cookie"].split(";")[0]
assert not api(state, admin)["admin"] and api(state, admin)["user_name"] is None
with subscribe():
    for path, verb in [(profiles, "PUT"), (pair, "POST"), (pair.removesuffix("/pair"), "DELETE"),
                       (sync_request, "POST"), (pair.removesuffix("pair") + "remove", "POST")]:
        api(path, admin, {}, 403, verb)
api("/auth/logout", admin, status=204, method="POST")
api(events, admin, status=401)
session = admin_session
api("/metrics", admin, status=404)
version = api(state, admin)["server_version"]
assert f'version = "{version}"' in Path("Cargo.toml").read_text().split("[dependencies]")[0]
api(state, status=401)
api(state, "invalid", status=401)
assert api(state, admin)["revision"] == 0
api(device + "/packages", status=401)
assert subprocess.check_output([server, "publish", "profiles.example.json"]).strip() == b"1"
original = json.loads(Path("profiles.example.json").read_text())
assert api(state, admin)["profiles"] == original
expired = api(pair, admin, {})["code"]
code = api(pair, admin, {})["code"]
api("/v1/pair", body={"device": "laptop", "code": expired}, status=401)
api("/v1/pair", body={"device": "desktop", "code": code}, status=401)
credentials = {"device": "laptop", "code": code}
# A client leaving mid-request must not return a connection with an open transaction to the pool.
address = urlsplit(origin)
for i in range(200):
    with socket.create_connection((address.hostname, address.port)) as client:
        client.sendall(f"GET {state} HTTP/1.1\r\nHost: {address.netloc}\r\nCookie: {session}\r\n\r\n".encode())
        time.sleep(i % 40 / 10000)
    # A plain query in a leaked transaction makes the next request on that connection fail.
    for path in ["/healthz"] * 5 + [state] * 5:
        api(path, admin)
before_pairing = api(state, admin)["change"]
with subscribe() as stream:
    paired = api("/v1/pair", body=credentials)
    token = paired["token"]
    assert changed(stream) == api(state, admin)["change"] > before_pairing
assert paired["rollout_key"] == api(state, admin)["rollout_key"]
assert api(device + "/rollout-key", token) == paired["rollout_key"]
api(device + "/rollout-key", status=401)
api("/v1/devices/desktop/rollout-key", token, status=401)
api("/v1/pair", body=credentials, status=401)
api(state, token, status=401)
api("/v1/devices/desktop/plan", token, status=401)
assert api(device + "/packages", token) == ["firefox", "git", "mpv"]
plan = api(device + "/plan", token)
assert plan["protocol"] == 1 and plan["server_version"] == version and plan["auto_update"] is False
assert plan["revision"] == 1 and not plan["files"]
assert plan["mode"] == "read_only" and plan["flatpak_auto"] is False


def sql(statement):
    subprocess.run(["docker", "exec", sys.argv[2], "psql", "-v", "ON_ERROR_STOP=1", "-U", "postgres", "-c", statement], check=True)


def laptop_state():
    return next(d for d in api(state, admin)["devices"] if d["name"] == "laptop")


def metrics():
    port = os.environ["PACKMESH_METRICS_PORT"]
    with http.open(f"http://127.0.0.1:{port}/metrics", timeout=5) as response:
        return response.read().decode()


assert laptop_state()["connection"] == "never"
assert 'last_report_timestamp_seconds{' not in metrics()
op = api(sync_request, admin, {})
assert api(sync_request, admin, {}) == op
api("/v1/devices/desktop/claim", token, {"scheduled": True}, 401)
assert api(device + "/claim", token, {"scheduled": True}) == op
assert api(device + "/claim", token, {"scheduled": True}) is None
assert api(sync_request, admin, {}) == op
failure = {"operation_id": op, "apply_failed": True, "missing": ["git"], "revision": 1, "agent_version": version}
api(device + "/report", token, failure, 204)
first = laptop_state()
api(device + "/report", token, failure, 204)
assert laptop_state()["last_seen"] == first["last_seen"]
history = api(state, admin)["operations"]
assert all(secret not in json.dumps(history) for secret in [code, token, session])
assert history[0]["id"] == op and history[0]["result"] == "apply_failed"
assert history[0]["actor"] == "test-admin" and history[0]["device"] == "laptop"
assert history[0]["requested_at"] and history[0]["started_at"] and history[0]["finished_at"]
lines = metrics().splitlines()
assert not any("git" in line for line in lines)
for metric, value in [("last_report_timestamp_seconds", int(first["last_seen"])), ("missing_packages", 1),
                      ("apply_failures_total", 1), ("sync_interval_seconds", 900)]:
    assert f'packmesh_device_{metric}{{device="laptop"}} {value}' in lines
assert f'packmesh_device_info{{device="laptop",mode="unknown",agent_version="{version}"}} 1' in lines
assert [line for line in lines if line.startswith("packmesh_device_group{")] == [
    f'packmesh_device_group{{device="laptop",group="{group}"}} 1' for group in ("base", "development")]
sql("UPDATE device_access SET last_seen=now()-interval '29 minutes'")
assert laptop_state()["connection"] == "online"
sql("UPDATE device_access SET last_seen=now()-interval '31 minutes'")
assert laptop_state()["connection"] == "offline"
op = api(sync_request, admin, {})
with subscribe() as stream:
    sql(f"UPDATE operations SET requested_at=now()-interval '6 minutes' WHERE id={op}")
    changed(stream)
assert laptop_state()["operation"]["result"] == "expired"
# The rule behind model/: a closed operation accepts no late result and is not handed out again.
op = api(sync_request, admin, {})
assert api(device + "/claim", token, {"scheduled": True}) == op
with subscribe() as stream:
    sql(f"UPDATE operations SET started_at=now()-interval '61 minutes' WHERE id={op}")
    changed(stream)
api(device + "/report", token, failure | {"operation_id": op, "apply_failed": False}, 409)
api(device + "/failure", token, {"operation_id": op, "reason": "apply_failed"}, 409)
assert api(device + "/claim", token, {"scheduled": True}) is None
assert laptop_state()["operation"] | {"id": op, "result": "timeout"} == laptop_state()["operation"]
# Proxies close quiet streams, so an idle one must still send something.
with subscribe() as stream:
    started = time.monotonic()
    while (line := stream.readline()) and not line.startswith(b":"):
        pass
    assert line.startswith(b":") and time.monotonic() - started < 14
print("Operations: roles, SSE, claims, expiry, history, isolated metrics and idempotent retry passed")


def reported_mode():
    return next(d for d in api(state, admin)["devices"] if d["name"] == "laptop")["reported_mode"]


assert reported_mode() is None
api(device + "/report", token, {"revision": 1, "missing": ["unexpected"]}, 400)
system = {"os": "Linux", "kernel": "6.18", "kind": "laptop", "packages": 500}
for invalid in ({"kernel": "a" * 101}, {"kind": "unsupported"}, {"os": "one\ntwo"}):
    api(device + "/report", token, {"revision": 1, "missing": [], "system": system | invalid}, 400)
with subscribe() as stream:
    api(device + "/report", token, {"revision": 1, "missing": ["git"], "system": system}, 204)
    changed(stream)
laptop = next(d for d in api(state, admin)["devices"] if d["name"] == "laptop")
assert laptop["missing"] == ["git"] and laptop["last_seen"] and laptop["paired"]
assert laptop["connection"] == "online"
assert laptop["system"] == system
assert laptop["agent_version"] is None
assert laptop["flatpak_status"] is None
assert laptop["update_status"] is None
for status in ("updated", "failed", "blocked", "waiting", "current"):
    api(device + "/report", token, {"revision": 1, "missing": [], "update_status": status}, 204)
    assert laptop_state()["update_status"] == status
api(device + "/report", token, {"revision": 1, "missing": [], "update_status": "bad"}, 400)
api(device + "/report", token, {"revision": 1, "missing": [], "flatpak_status": "bad"}, 400)
api(device + "/report", token, {"revision": 1, "missing": [], "flatpak_status": "blocked"}, 204)
assert next(d for d in api(state, admin)["devices"] if d["name"] == "laptop")["flatpak_status"] == "blocked"
for invalid_version in ["", "1.0\n", "x" * 65]:
    api(device + "/report", token, {"revision": 1, "missing": [], "agent_version": invalid_version}, 400)
inventory = "/v1/admin/devices/laptop/inventory"
api(inventory, status=401)
api(inventory, token, status=401)
assert api(inventory, admin)["inventory"] is None
entry = {"name": "vim", "version": "1:9.1-1", "source": "pacman", "dependency": False}
items = [entry, entry | {"name": "custom-lib", "source": "foreign", "dependency": True},
         entry | {"name": "org.example.App", "source": "flatpak", "version": ""}]
snapshot = {"revision": 1, "missing": ["git"], "inventory": items, "mode": "read_only"}
api(device + "/report", token, snapshot, 204)
assert api(inventory, admin)["inventory"] == items
maintenance = {"starts": 1893456000, "ends": 1893463200}
api(device + "/report", token, snapshot | {"maintenance": maintenance}, 204)
assert laptop_state()["maintenance"] == maintenance
central = {"device": "laptop", "public_key": api(state, admin)["rollout_key"]}
assert len(central["public_key"]) == 64
api(device + "/report", token, snapshot | {"maintenance": central}, 204)
assert laptop_state()["maintenance"] == central
api(device + "/report", token, snapshot | {"maintenance": central | maintenance}, 422)
api(device + "/report", token, snapshot | {"maintenance": {"starts": 2, "ends": 1}}, 400)
assert api(inventory, admin)["last_seen"]
assert reported_mode() == "read_only"
api(device + "/report", token, snapshot | {"mode": "auto", "inventory": []}, 400)
api(device + "/report", token, snapshot | {"mode": "invalid"}, 422)
assert reported_mode() == "read_only"
assert "inventory" not in next(d for d in api(state, admin)["devices"] if d["name"] == "laptop")
assert "inventory" not in api(device + "/plan", token)
for invalid in ([entry, entry | {"source": "foreign"}], [entry | {"source": "unknown"}],
                [entry | {"name": "aur:evil"}], [entry | {"name": "-bad"}],
                [entry | {"source": "flatpak"}], [entry | {"version": "x\n"}],
                [entry | {"version": "v" * 257}], [entry | {"name": "a" * 256}]):
    api(device + "/report", token, snapshot | {"inventory": invalid}, 400)
assert api(inventory, admin)["inventory"] == items
api(device + "/report", token, snapshot | {"inventory": []}, 204)
assert api(inventory, admin)["inventory"] == []
# A large fleet report can exceed Axum's default 2 MiB limit.
large = [entry | {"name": f"pkg-{n}", "version": "a" * 32} for n in range(25000)]
api(device + "/report", token, snapshot | {"inventory": large}, 204)
api(device + "/report", token, snapshot | {"inventory": large + [entry]}, 400)
assert len(api(inventory, admin)["inventory"]) == len(large)
api(device + "/report", token, {"revision": 1, "missing": ["git"]}, 204)
assert next(d for d in api(state, admin)["devices"] if d["name"] == "laptop")["system"] is None
assert api(inventory, admin)["inventory"] is None
assert reported_mode() is None
api(device + "/report", token, snapshot, 204)
assert reported_mode() == "read_only"
credentials["code"] = api(pair, admin, {})["code"]
token = api("/v1/pair", body=credentials)["token"]
assert api(inventory, admin) == {"inventory": None, "last_seen": None}
assert laptop_state()["maintenance"] is None
updated = api(state, admin)["profiles"]
assert reported_mode() is None
api(device + "/report", token, snapshot, 204)
api(device + "/plan", token, status=400, platform="unknown")
assert api(device + "/plan", token, platform="windows")["packages"] == []
api(device + "/report", token, {"revision": 1, "missing": [], "inventory": [
    entry | {"source": "registry", "name": "Example: Editor (x64)"}]}, 204, platform="windows")
apt_snapshot = snapshot | {"inventory": [entry | {"source": "apt"}, entry | {"source": "apt", "name": "libc6:i386"}, items[2]]}
api(device + "/report", token, apt_snapshot, 400)
api(device + "/report", token, snapshot, 400, platform="debian")
for family in ("ubuntu", "debian"):
    patch_status = {"source": "apt", "status": "partial", "patches": [{"name": entry["name"], "fixed": "2:1.0-1"}]}
    api(device + "/report", token, apt_snapshot | {"system": system | {"security": patch_status}}, 204, platform=family)
    assert laptop_state()["system"]["security"] == patch_status
api(device + "/report", token, apt_snapshot, 204, platform="debian")
before_change = laptop_state()
assert before_change["platform"] == "debian"
updated["mappings"] = {"firefox": {"debian": "firefox-esr", "ubuntu": "firefox"}}
updated["groups"]["tools"] = ["vim", "aur:custom-lib", "flatpak:org.example.App", "rustup", "nano"]
updated["devices"]["laptop"]["groups"].append("tools")
updated["devices"]["laptop"].update(include=["vim"], files={"editor": "set number"}, mode="manual")
change = {"revision": 1, "profiles": updated}
with subscribe() as stream:
    assert api(profiles, admin, change, method="PUT")["revision"] == 2
    changed(stream)
projected = laptop_state()
assert projected["missing"] == ["firefox-esr", "git", "nano"] and projected["projected"]
for family, browser in [("debian", "firefox-esr"), ("ubuntu", "firefox")]:
    apt_plan = api(device + "/plan", token, platform=family)
    assert apt_plan["platform"] == family and apt_plan["auto_update"] is False
    assert apt_plan["security_reports"] is True
    assert apt_plan["packages"] == [browser, "flatpak:org.example.App", "git", "nano", "vim"]
    assert api(device + "/packages", token, platform=family) == apt_plan["packages"]
assert projected["revision"] == 1 and projected["last_seen"] == before_change["last_seen"]
assert projected["reported_mode"] == "read_only" and "inventory" not in projected
assert not next(d for d in api(state, admin)["devices"] if d["name"] == "desktop").get("projected")
api(profiles, admin, change, 409, "PUT")
api(device + "/report", token, {"revision": 1, "missing": []}, 409)
assert api(device + "/plan", token)["files"] == {"editor": "set number"}
assert api(device + "/plan", token)["mode"] == "manual"
api(device + "/report", token, snapshot | {"revision": 2}, 400)
api(device + "/report", token, snapshot | {"revision": 2, "mode": "manual"}, 204)
assert reported_mode() == "manual"
assert api(device + "/packages", token) == ["aur:custom-lib", "firefox", "flatpak:org.example.App", "git", "nano", "vim"]
assert api("/v1/admin/revisions/1", admin) == original
assert api(state, admin)["history"] == [2, 1]
updated["groups"].pop("base")
change["revision"] = 2
api(profiles, admin, change, 400, "PUT")
assert api(state, admin)["revision"] == 2
pending = api(pair, admin, {})["code"]
with subscribe() as stream:
    api(pair.removesuffix("/pair"), admin, status=204, method="DELETE")
    changed(stream)
api(inventory, admin, status=404)
api("/v1/pair", body={"device": "laptop", "code": pending}, status=401)
api(device + "/plan", token, status=401)
with tempfile.TemporaryDirectory() as tmp:
    path = Path(tmp) / "profile.json"
    path.write_text(json.dumps(updated))
    assert subprocess.run([server, "publish", path], capture_output=True).returncode != 0
    for invalid in ({"groups": {}, "devices": {"pc": [[]]}}, [{}, {}]):
        path.write_text(json.dumps(invalid))
        assert subprocess.run([server, "publish", path], capture_output=True).returncode != 0, invalid
        assert api(state, admin)["revision"] == 2
        api(profiles, admin, {"revision": 2, "profiles": invalid}, 400, "PUT")
        assert api(state, admin)["revision"] == 2
    path.write_bytes(subprocess.check_output([server, "export", "1"]))
    assert json.loads(path.read_text()) == original
    assert subprocess.check_output([server, "publish", path]).strip() == b"3"
    credentials["code"] = api(pair, admin, {})["code"]
    token = api("/v1/pair", body=credentials)["token"]
    updated = api(state, admin)["profiles"]
    updated["devices"]["work"] = updated["devices"].pop("laptop")
    path.write_text(json.dumps(updated))
    assert subprocess.check_output([server, "publish", path]).strip() == b"4"
    assert subprocess.check_output([server, "publish", "profiles.example.json"]).strip() == b"5"
    api(device + "/plan", token, status=401)
    # A real agent with an isolated home and deterministic inventory, no admin or DB credentials.
    pacman = Path(tmp) / "pacman"
    pacman.write_text('''#!/bin/sh
case "$1" in
    -Qq) echo git;;
    -Q) echo 'git 2.50-1';;
    -Qmq|-Qdq) exit 1;;
    *) exit 2;;
esac
''')
    pacman.chmod(0o700)
    env = {"HOME": tmp, "PATH": tmp, "PACKMESH_TEST_PLATFORM": "arch"}
    agent = "target/debug/packmesh-agent"
    code = api(pair, admin, {})["code"]
    subprocess.run([agent, "pair", origin, "laptop"], input=code.encode(), env=env, check=True)
    # Exercise the actual no-argument terminal UI against the paired test server.
    if os.getuid() != 0:
        settings = Path(tmp) / '.config/packmesh/agent.env'
        original_env = f'# keep\nPACKMESH_URL={origin}\nPACKMESH_DEVICE=laptop\nOTHER=hidden-value\n'
        settings.write_text(original_env)
        ctl = Path(tmp) / 'systemctl'
        ctl.write_text(f'''#!{sys.executable}
import fcntl, os, sys
with open(os.path.join(os.environ['HOME'], 'calls'), 'a') as calls:
    print(*sys.argv[1:], file=calls)
    if sys.argv[1:] == ['--user', 'enable', '--now', 'packmesh-agent.timer']:
        fd = os.open({str(settings.parent)!r}, os.O_RDONLY | os.O_DIRECTORY)
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            print('enable: lock contended', file=calls)
        finally:
            os.close(fd)
print('enabled' if sys.argv[2] == 'is-enabled' else 'active')
''')
        ctl.chmod(0o700)
        master, slave = pty.openpty()
        with subprocess.Popen([agent], env={**env, 'PACKMESH_LANG': 'pl'}, stdin=slave, stdout=slave, stderr=slave) as ui:
            os.close(slave)
            def screen():
                output = b''
                while 'Wybór ›'.encode() not in output:
                    assert select.select([master], [], [], 10)[0], 'agent menu timeout'
                    output += os.read(master, 8192)
                assert b'hidden-value' not in output
                return output.decode()
            try:
                first = screen()
                assert 'Połączono' in first and 'aktywny' in first
                assert settings.read_text() == original_env
                assert 'nie · ustawienie z panelu' in first
                os.write(master, b'3\n\n')
                screen()
                assert settings.read_text() == original_env
                os.write(master, b'3\nt\n')
                assert 'Zapisano' in screen()
                assert 'PACKMESH_REPORT_HEALTH=1' in settings.read_text()
                os.write(master, b'3\nn\n')
                assert 'nie · ustawienie lokalne' in screen() and 'PACKMESH_REPORT_HEALTH=0' in settings.read_text()
                os.write(master, b'3\np\n')
                screen()
                assert 'PACKMESH_REPORT_HEALTH' not in settings.read_text()
                os.write(master, b'3\nt\n')
                screen()
                os.write(master, b'2\nt\n')
                screen()
                saved = settings.read_text()
                assert 'PACKMESH_REPORT_HEALTH' not in saved and 'PACKMESH_REPORT_SYSTEM=0' in saved
                assert '# keep\nOTHER=hidden-value\n' in saved and settings.stat().st_mode & 0o777 == 0o600
                os.write(master, b'1\nhttps://bad.example/path\n')
                assert 'Nieprawidłowy adres' in screen() and settings.read_text() == saved
                os.write(master, b'1\n' + origin.encode() + b'\nother\nt\nn\n')
                assert 'Sparować kodem' in screen() and settings.read_text() == saved
                settings.unlink()
                os.write(master, b'r\n')
                assert 'Brak konfiguracji' in screen()
                os.write(master, b'1\n' + origin.encode() + b'\nlaptop\nt\n')
                assert 'Połączono' in screen() and 'PACKMESH_DEVICE=laptop' in settings.read_text()
                os.write(master, b'4\nt\n')
                assert 'Zmieniono ustawienie timera' in screen()
                assert 'enable: lock contended' in (Path(tmp) / 'calls').read_text()
                # The menu is still open, but the timer operation has finished.
                fd = os.open(settings.parent, os.O_RDONLY | os.O_DIRECTORY)
                try:
                    fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                finally:
                    os.close(fd)
                os.write(master, b'5\nt\n')
                screen()
                assert '--user disable --now packmesh-agent.timer' in (Path(tmp) / 'calls').read_text()
                os.write(master, b'q\n')
                assert ui.wait(timeout=5) == 0
            finally:
                os.close(master)
                if ui.poll() is None:
                    ui.kill()
        assert next(d for d in api(state, admin)['devices'] if d['name']=='laptop')['revision'] is None
        print('Terminal: authenticated read-only status, edits, cancellation and timer passed')
        # Repair a token-only installation without a code, then recover from a real 401.
        settings.unlink()
        provision = [agent, 'provision', origin, 'laptop']
        subprocess.run(provision, input=b'', env=env, check=True)
        assert settings.stat().st_mode & 0o777 == 0o600
        first = laptop_state()
        assert first['revision'] == 5 and first['reported_mode'] is None
        assert first['agent_version'] == version and first['connection'] == 'online'
        assert [row['name'] for row in api(inventory, admin)['inventory']] == ['git']
        api(pair.removesuffix('/pair'), admin, status=204, method='DELETE')
        code = api(pair, admin, {})['code']
        settings.write_text(saved)
        subprocess.run(provision, input=code.encode(), env=env, check=True)
        assert settings.read_text() == saved
        assert laptop_state()['revision'] == 5 and laptop_state()['system'] is None
        print('Provision: authenticated retry, confirmed inventory and revoked token recovery passed')
    sync = [agent, "sync", origin, "laptop"]
    for exe, output in [("dpkg", "amd64"), ("dpkg-query", "install ok installed\tgit\tamd64\t1.0\tgit\t1.0\ninstall ok installed\tlibc6\ti386\t2.0\tglibc\t2.0"), ("apt-mark", "libc6:i386")]:
        stub = Path(tmp) / exe
        stub.write_text(f"#!/bin/sh\necho '{output}'\n")
        stub.chmod(0o700)
    for family in ["debian", "ubuntu"]:
        subprocess.run(sync, env=env | {"PACKMESH_TEST_PLATFORM": family, "PACKMESH_REPORT_SYSTEM": "0"}, check=True)
        assert laptop_state()["platform"] == family and laptop_state()["system"] is None
        assert [(i["source"], i["name"], i["dependency"]) for i in api(inventory, admin)["inventory"]] == [
            ("apt", "git", False), ("apt", "libc6:i386", True)]
    poll = [agent, "poll", origin, "laptop"]
    assert json.loads(subprocess.check_output(poll, env=env)) == ["firefox", "mpv"]
    report = next(d for d in api(state, admin)["devices"] if d["name"] == "laptop")
    assert report["revision"] == 5 and report["missing"] == ["firefox", "mpv"]
    assert report["reported_mode"] == "read_only"
    assert report["agent_version"] == version
    if os.environ.get("BROWSER_TEST") == "1":
        browser_env = {k: v for k, v in os.environ.items() if not k.startswith("PACKMESH_") and k != "DATABASE_URL"}
        subprocess.run(["node", "tests/dashboard.cjs", origin, tmp], check=True, env=browser_env)
    assert not subprocess.check_output(poll, env=env)
    # Exercise the real client across separate timer invocations.
    cursor = next((Path(tmp) / '.config/packmesh').glob('*.poll'))
    stamp = json.loads(cursor.read_text())
    assert stamp['revision'] == 5 and stamp['server_version'] == version
    for field, stale in [('revision', 4), ('server_version', '0.0.1'), ('update_generation', 99)]:
        cursor.write_text(json.dumps(stamp | {field: stale}))
        assert json.loads(subprocess.check_output(poll, env=env)) == ['firefox', 'mpv']
        assert not subprocess.check_output(poll, env=env)
    cursor.write_text(json.dumps(stamp | {'revision': 4}))
    subprocess.check_output(sync, env=env)
    assert json.loads(cursor.read_text())['revision'] == 4
    assert json.loads(subprocess.check_output(poll, env=env)) == ['firefox', 'mpv']
    # A newer version, so the server does not also offer an update and wake the agent again.
    sql("UPDATE device_access SET agent_version='99.0.0' WHERE name='laptop'")
    assert json.loads(subprocess.check_output(poll, env=env)) == ["firefox", "mpv"]
    assert laptop_state()["agent_version"] == version
    assert not subprocess.check_output(poll, env=env)
    op = api(sync_request, admin, {})
    assert json.loads(subprocess.check_output(poll, env=env)) == ["firefox", "mpv"]
    assert laptop_state()["operation"]["id"] == op and laptop_state()["operation"]["result"] == "ok"
    assert not subprocess.check_output(poll, env=env)
    assert api(inventory, admin)["inventory"] == [
        {"name": "git", "version": "2.50-1", "source": "pacman", "dependency": False}
    ]
    assert 'pending_updates{device="laptop"}' not in metrics()
    (Path(tmp) / "timeout").symlink_to("/usr/bin/timeout")
    audit = [{"packages": ["git"], "issues": ["CVE-2025-1234"], "severity": "High", "fixed": "2.52-1"}]
    for tool, cmd in [
        ("checkupdates", 'test -d "$CHECKUPDATES_DB" || exit 1; echo "git 2.50-1 -> 2.51-1"'),
        ("arch-audit", f'''test "$1" = --json || exit 1; echo '{json.dumps(audit)}' '''),
    ]:
        stub = Path(tmp) / tool
        stub.write_text("#!/bin/sh\n" + cmd + "\n")
        stub.chmod(0o700)
    env.update(PACKMESH_REPORT_HEALTH="1", TMPDIR=tmp)
    subprocess.check_output(sync, env=env)
    pkg = api(inventory, admin)["inventory"][0]
    assert pkg["update"] == "2.51-1" and pkg["vulnerable"]
    assert pkg["advisories"] == [{"cve": "CVE-2025-1234", "severity": "High", "fixed": "2.52-1"}]
    assert not list(Path(tmp).glob("packmesh-*"))
    for metric in ("pending_updates", "vulnerable_packages"):
        assert "packmesh_device_" + metric + '{device="laptop"} 1\n' in metrics()
    cursor.write_text(json.dumps(stamp | {'revision': 4}))
    pacman.rename(Path(tmp) / 'hidden')
    assert subprocess.run(poll, env=env, capture_output=True).returncode != 0
    assert not subprocess.check_output(poll, env=env)
    (Path(tmp) / 'hidden').rename(pacman)
    sql("UPDATE device_access SET last_seen=now()-interval '31 minutes', last_attempt=NULL")
    pacman.unlink()
    assert subprocess.run(poll, env=env, capture_output=True).returncode != 0
    assert laptop_state()["operation"]["result"] == "inventory_failed"
    assert not subprocess.check_output(poll, env=env)
    op = api(sync_request, admin, {})
    api(pair.removesuffix("/pair"), admin, status=204, method="DELETE")
    assert laptop_state()["operation"]["id"] == op and laptop_state()["operation"]["result"] == "access_changed"
    assert subprocess.run(sync, env=env, capture_output=True).returncode != 0
print("Fleet API and agent: auth, pairing, reporting, revocation, validation and restore passed")

# Rollouts use actual device credentials and the packaged agent protocol, never a host installer.

rollouts = '/v1/admin/rollouts'
api(rollouts, body={}, status=401)
api(rollouts, status=401)
assert api(rollouts, admin) == []
names = ['pc5', 'pc4', 'pc3', 'pc2', 'pc1', 'pc0']
window = {'starts': int(time.time()) - 10, 'ends': int(time.time()) + 600}
schedule = window | {'devices': names}
api(rollouts, admin, window | {'devices': ['laptop']}, 400)
fleet: dict[str, dict[str, dict[str, object]]] = {'groups': {}, 'devices': {n: {'mode': 'auto', 'groups': []} for n in names}}
fleet['mappings'] = {'browser': {'windows': 'winget:Mozilla.Firefox'}}
fleet['devices']['pc4'].update(include=['linux-only', 'browser', 'choco:Git'])
api(profiles, admin, {'revision': 5, 'profiles': fleet}, method='PUT')
api(rollouts, admin, schedule, 400)


def enroll(name):
    code = api(f'/v1/admin/devices/{name}/pair', admin, {})['code']
    return api('/v1/pair', body={'device': name, 'code': code})['token']


tokens = [enroll(n) for n in names]
win = '/v1/devices/pc4'
win_plan = api(win + '/plan', tokens[1], platform='windows')
assert win_plan['platform'] == 'windows' and win_plan['packages'] == ['choco:Git', 'winget:Mozilla.Firefox']
assert win_plan['security_reports'] is True
assert win_plan['auto_update'] is False and not any(win_plan[k] for k in ('rollouts', 'central_rollouts', 'flatpak_auto'))
win_items = [entry | {'source': source, 'name': name} for source, name in
             [('winget', 'Microsoft.VCRedist.2015+.x64'), ('winget', 'Microsoft.VCRedist.2015+.x86'),
              ('winget', 'mozilla.FIREFOX'), ('choco', 'vim'), ('registry', 'Example App (x64)'), ('registry', 'VLC')]]
win_report = {'revision': 6, 'inventory': win_items, 'missing': ['choco:git']}
api(win + '/report', tokens[1], win_report, 400)
for invalid in [{'inventory': items}, {'inventory': win_items + [win_items[0] | {'name': 'Mozilla.Firefox'}]},
                {'update_status': 'other'}, {'missing': ['git']}, {'maintenance': maintenance}]:
    api(win + '/report', tokens[1], win_report | invalid, 400, platform='windows')
api(win + '/report', tokens[1], win_report, 204, platform='windows')
installs = {'panel_winget': False, 'blocked': ['choco:Git']}
api(win + '/report', tokens[1], win_report | {'installs': installs | {'blocked': ['winget:Mozilla.Firefox']}}, 400, platform='windows')
api(win + '/report', tokens[1], win_report | {'installs': installs}, 204, platform='windows')
assert next(d for d in api(state, admin)['devices'] if d['name'] == 'pc4')['installs'] == installs
api(win + '/report', tokens[1], win_report, 204, platform='windows')
assert next(d for d in api(state, admin)['devices'] if d['name'] == 'pc4')['installs'] is None
security = {'source': 'windows_update', 'status': 'partial', 'patches': [
    {'name': 'KB1234567', 'severity': 'High', 'cves': ['CVE-2025-1234']}]}
for invalid in [security | {'status': 'error'}, security | {'source': 'apt'},
                security | {'patches': [{'name': 'KB', 'cves': ['invalid']}]},
                security | {'patches': [{'name': 'X'}] * 513}]:
    api(win + '/report', tokens[1], win_report | {'system': system | {'security': invalid}}, 400, platform='windows')
api(win + '/report', tokens[1], win_report | {'system': system | {'security': security}}, 204, platform='windows')
assert next(d for d in api(state, admin)['devices'] if d['name'] == 'pc4')['system']['security'] == security
assert api('/v1/admin/devices/pc4/inventory', admin)['inventory'] == win_items
for bad in ['Vendor.App --force', 'Vendor..App', 'Vendor.App/extra', 'Vendor.App:extra']:
    invalid = win_report | {'inventory': [win_items[0] | {'name': bad}]}
    assert api(win + '/report', tokens[1], invalid, 400, platform='windows') == 'invalid-inventory'
assert api(win + '/report', tokens[1], win_report | {'missing': ['winget:Microsoft.VCRedist.2015+.x64']},
           400, platform='windows') == 'invalid-report'
assert next(d for d in api(state, admin)['devices'] if d['name'] == 'pc4')['missing'] == ['choco:Git']
api(rollouts, admin, schedule, 400)
api(win + '/rollouts/claim', tokens[1], {}, 401)
# Windows upgrades its packages through the same jobs, from agent 0.20.0.
assert win_plan['upgrades'] is True
win_window = window | {'devices': ['pc4']}
api(win + '/report', tokens[1], win_report | {'agent_version': '0.19.1'}, 204, platform='windows')
api(rollouts, admin, win_window, 400)
win_new = win_report | {'agent_version': '0.20.0', 'inventory': [win_items[2] | {'update': '2.0'}]}
api(win + '/report', tokens[1], win_new, 204, platform='windows')
assert api('/v1/admin/devices/pc4/inventory', admin)['inventory'][0]['update'] == '2.0'
for ok in [True, False]:
    win_id = api(rollouts, admin, win_window)[0]['id']
    woken = api(win + '/claim', tokens[1], {'scheduled': True, 'agent_version': '0.20.0'}, platform='windows')
    assert woken is not None, 'a rollout should wake an idle Windows agent'
    api(win + '/report', tokens[1], win_new | {'operation_id': woken}, 204, platform='windows')
    api(win + '/rollouts/claim', tokens[1], {}, 401)  # The platform must match the last report.
    assert api(win + '/rollouts/claim', tokens[1], {}, platform='windows') == {'id': win_id, **window}
    assert api(win + '/rollouts/claim', tokens[1], {}, platform='windows') is None
    api(f'{win}/rollouts/{win_id}', tokens[1], {'success': ok}, 409)
    api(f'{win}/rollouts/{win_id}', tokens[1], {'success': ok}, 204, platform='windows')
    assert api(rollouts, admin)[0] == window | {
        'id': win_id, 'device': 'pc4', 'status': 'success' if ok else 'failed', 'snapshot': None}
tokens[1] = enroll('pc4')
# Not reported yet: there is nothing to do, which is not an error.
assert api(win + '/rollouts/claim', tokens[1], {}, platform='windows') is None
api(rollouts, admin, schedule | {'devices': names * 2}, 400)
api(rollouts, admin, schedule | {'starts': 1, 'ends': 2}, 400)


def claim(i):
    return api(f'/v1/devices/{names[i]}/rollouts/claim', tokens[i], {})


def finish(i, ok=True, status=204):
    api(f'/v1/devices/{names[i]}/rollouts/{jobs[names[i]]}', tokens[i], {'success': ok, 'snapshot': 42}, status)


def plan_jobs(body):
    created = {job['device']: job['id'] for job in api(rollouts, admin, body)}
    assert set(created) == set(body['devices']) and len(set(created.values())) == len(created)
    return created


def statuses():
    return {job['device']: job['status'] for job in api(rollouts, admin) if job['id'] == jobs.get(job['device'])}


api(f'/v1/devices/{names[0]}/report', tokens[0], {'revision': 6, 'missing': []}, 204)
def scheduled_poll(i):
    return api(f'/v1/devices/{names[i]}/claim', tokens[i], {'scheduled': True})


assert scheduled_poll(0) is None
jobs = plan_jobs(schedule)
audit = {op['device']: op for op in api(state, admin)['operations'][:len(names)]}
for name in names:
    assert (audit[name]['action'], audit[name]['actor'], audit[name]['result']) == (
        f'rollout #{jobs[name]}', api(state, admin)['user'], 'ok')
api('/v1/devices/pc5/rollouts/claim', tokens[0], {}, 401, platform='windows')
started = scheduled_poll(0)
assert started is not None, 'eligible rollout should wake an idle agent'
api(f'/v1/devices/{names[0]}/report', tokens[0], {'revision': 6, 'missing': [], 'operation_id': started}, 204)
assert scheduled_poll(0) is None
api("/v1/devices/pc5/rollouts/claim", tokens[1], {}, 401)
assert set(statuses().values()) == {'pending'}
finish(1, status=409)
with ThreadPoolExecutor(2) as pool:
    claims = list(pool.map(claim, [0, 0]))
    assert claims.count(None) == 1 and {'id': jobs['pc5'], **window} in claims
# Nobody waits for the first device, and its failure changes nothing for the others.
assert claim(1)['id'] == jobs['pc4']
finish(0, False)
finish(0, status=409)
assert claim(2)['id'] == jobs['pc3']
finish(1)
finish(2)
assert statuses() == {'pc5': 'failed', 'pc4': 'success', 'pc3': 'success',
                      'pc2': 'pending', 'pc1': 'pending', 'pc0': 'pending'}
# A device takes one job at a time. One busy device rejects the whole request.
api(rollouts, admin, schedule | {'devices': ['pc5', 'pc2']}, 409)
assert statuses()['pc5'] == 'failed'
jobs |= plan_jobs(schedule | {'devices': ['pc5']})
assert claim(0)['id'] == jobs['pc5']
finish(0)
# Only a job that has not started can be canceled, and only for its own device.
cancel = f"{rollouts}/{jobs['pc2']}"
api(cancel + '/pc2', status=401, method='DELETE')
api(cancel + '/pc1', admin, status=409, method='DELETE')
api(cancel + '/pc2', admin, status=204, method='DELETE')
api(cancel + '/pc2', admin, status=409, method='DELETE')
audit = api(state, admin)['operations'][0]
assert (audit['action'], audit['device']) == (f"cancel rollout #{jobs['pc2']}", 'pc2')
assert audit in api('/v1/admin/operations?kind=rollouts', admin)
assert statuses()['pc2'] == 'canceled' and claim(3) is None
assert claim(4)
api(f"{rollouts}/{jobs['pc1']}/pc1", admin, status=409, method='DELETE')
finish(4)
jobs |= plan_jobs(schedule | {'devices': ['pc2']})
for i in (3, 5):
    assert claim(i)
    finish(i)
assert set(statuses().values()) == {'success'}

with tempfile.TemporaryDirectory() as tmp, socket.socket(socket.AF_UNIX) as listener:
    sock = str(Path(tmp) / 'install.sock')
    listener.bind(sock)
    listener.listen()
    listener.settimeout(5)
    env = {'HOME': tmp, 'PATH': tmp, 'PACKMESH_TEST_PLATFORM': 'arch', 'PACKMESH_INSTALL_SOCKET': sock}
    pacman = Path(tmp) / 'pacman'
    pacman.write_text('#!/bin/sh\ncase "$1" in -Q) echo "git 1";; -Qq) echo git;; *) exit 1;; esac\n')
    pacman.chmod(0o700)
    code = api('/v1/admin/devices/pc5/pair', admin, {})['code']
    subprocess.run([agent, 'pair', origin, 'pc5'], input=code.encode(), env=env, check=True)
    for success in [True, False]:
        jobs = plan_jobs(schedule | {'devices': ['pc5']})
        rid = jobs['pc5']
        with subprocess.Popen([agent, 'sync', origin, 'pc5'], env=env, stdout=subprocess.PIPE,
                              stderr=subprocess.PIPE) as proc:
            with listener.accept()[0] as conn:
                job = json.load(conn.makefile())
                signature = Path(tmp) / 'signature'
                signature.write_bytes(bytes.fromhex(job.pop('signature')))
                public = Path(tmp) / 'public.der'
                public.write_bytes(bytes.fromhex('302a300506032b6570032100' + central['public_key']))
                message = Path(tmp) / 'message'
                message.write_text(f"packmesh:system-upgrade:v1:pc5:{rid}:{window['starts']}:{window['ends']}")
                subprocess.run(['openssl', 'pkeyutl', '-verify', '-pubin', '-keyform', 'DER', '-inkey', public,
                                '-rawin', '-in', message, '-sigfile', signature], check=True)
                assert job == {'id': rid, **window}
                conn.sendall(json.dumps({'success': success, 'snapshot': 12}).encode()
                             + (b'' if success else b'ERROR\nupgrade failed\nconflicting files'))
            proc.communicate(timeout=10)
            assert (proc.returncode == 0) == success
        assert api(rollouts, admin)[0] == window | {
            'id': rid, 'device': 'pc5', 'status': 'success' if success else 'failed', 'snapshot': 12}
    # The real agent sent the installer's reason through the failure endpoint.
    problem = api('/v1/admin/devices/pc5/problems', admin)[0]
    assert (problem['summary'], problem['details'], problem['current']) == ('upgrade failed', 'conflicting files', True)

jobs = plan_jobs(schedule | {"devices": [names[1]], "ends": int(time.time()) + 2})
tokens[1] = enroll(names[1])
assert claim(1) is None
time.sleep(2)
assert statuses() == {names[1]: "expired"}
jobs = plan_jobs(schedule | {"devices": [names[1]], "starts": window["ends"] - 10})
assert claim(1) is None
# Many newer finished jobs must not hide one that can still start.
sql("INSERT INTO rollout_targets(rollout,starts,ends,name,enrollment,state) "
    "SELECT 1000000+n,1,2,'pc0','','success' FROM generate_series(1,600) n")
assert len(api(rollouts, admin)) == 500 and statuses() == {names[1]: 'pending'}
sql("DELETE FROM rollout_targets WHERE rollout > 1000000")
# Agent updates are independent of package rollout mode. A legacy report without
# update_status is not evidence that the agent understands self-updates.
fleet['devices']['pc5']['auto_update'] = False  # Ignored: updates cannot be turned off.
fleet['devices']['pc1']['mode'] = 'read_only'
fleet['devices']['pc2']['mode'] = 'manual'
fleet['devices']['absent'] = {'groups': []}
api(win + '/report', tokens[1], win_report, 204, platform='windows')
fleet['devices']['pc4']['include'] = ['browser', 'choco:Git', 'winget:New.App', 'choco:vlc']
api(profiles, admin, {'revision': 6, 'profiles': fleet}, method='PUT')
projected_win = next(d for d in api(state, admin)['devices'] if d['name'] == 'pc4')
assert projected_win['projected'] and projected_win['missing'] == ['choco:Git', 'winget:New.App']
keys = {name: enroll(name) for name in names}


def update_report(name, installed='0.0.1', status='waiting'):
    body = {'revision': 7, 'missing': [], 'agent_version': installed}
    if status:
        body['update_status'] = status
    api(f'/v1/devices/{name}/report', keys[name], body, 204)


def offered(name):
    return api(f'/v1/devices/{name}/plan', keys[name])['auto_update']


assert not any(map(offered, names))
update_report('pc0', status=None)
update_report('pc1')
update_report('pc2')
update_report('pc3', '9999.0.0')
update_report('pc4', version, 'current')
update_report('pc5')
# Every outdated device gets the offer at once, without waiting for another one.
with ThreadPoolExecutor(6) as pool:
    offers = dict(zip(names, pool.map(offered, names)))
assert {name for name, offer in offers.items() if offer} == {'pc1', 'pc2', 'pc5'}, offers
update_report('pc1', status='failed')
assert offered('pc1') and offered('pc2')  # A failure neither blocks a retry nor other devices.
update_report('pc1', version, 'current')
assert not offered('pc1') and offered('pc2')
# A new pairing must report updater support again.
keys['pc5'] = enroll('pc5')
assert not offered('pc5')


def generation_poll(since):
    return api('/v1/devices/pc2/claim', keys['pc2'],
               {'scheduled': True, 'agent_version': '0.0.1', 'since': since})


# A new server version wakes an idle device once, at its next poll.
before = {'revision': 7, 'server_version': '0.0.1', 'update_generation': 1}
after = generation_poll(before)
assert after['server_version'] == version and after['operation_id']
assert generation_poll(before)['operation_id'] is None

# Windows, Debian and Ubuntu follow the same rule.
for name, platform in [('pc3', 'windows'), ('pc4', 'windows'), ('pc0', 'debian'), ('pc1', 'ubuntu')]:
    for status, expected in [({}, False), ({'update_status': 'waiting'}, True)]:
        api(f'/v1/devices/{name}/report', keys[name],
            {'revision': 7, 'missing': [], 'agent_version': '0.0.1'} | status, 204, platform=platform)
        assert api(f'/v1/devices/{name}/plan', keys[name], platform=platform)['auto_update'] is expected
print('Agent updates: independent offers, retries, wake-up and updater support passed')
api(profiles, admin, {'revision': 7, 'profiles': json.loads(Path('profiles.example.json').read_text())}, method='PUT')
if os.environ.get("BROWSER_TEST") == "1":
    key = enroll("laptop")
    api(device + "/report", key, {"revision": 8, "missing": ["firefox", "mpv"],
        "inventory": [entry | {"name": "git"}, entry | {"name": "vlc"}]}, 204)
    subprocess.run(["node", "tests/projection.cjs", origin], check=True, env=browser_env)
    assert laptop_state()["revision"] == 8 and laptop_state()["projected"]
print('Rollouts: windows, concurrent claims, independent jobs, cancellation, reports and agent socket passed')
# A removal is a single, version-bound operation, not a profile edit.
# Problems: one row per summary, current until a report without it, and only for administrators.
problems = '/v1/admin/devices/trouble/problems'
document = api(state, admin)
document['profiles']['devices']['trouble'] = {'groups': []}
trouble_revision = api(profiles, admin, {'revision': document['revision'], 'profiles': document['profiles']}, method='PUT')['revision']
key = enroll('trouble')


def trouble_state():
    return next(d for d in api(state, admin)['devices'] if d['name'] == 'trouble')['problems']


def trouble(*found):
    api('/v1/devices/trouble/report', key, {'revision': trouble_revision, 'missing': [], 'problems': list(found)}, 204)


def trouble_fail(*found):
    operation = api('/v1/devices/trouble/claim', key, {'scheduled': False})
    body = {'operation_id': operation, 'reason': 'plan_failed', 'problems': list(found)}
    for _ in range(2):  # A repeated request is not a second occurrence.
        api('/v1/devices/trouble/failure', key, body, 204)


trouble_fail('no plan')  # Before the first report.
assert trouble_state() == 1
trouble('broken\nfirst', 'other', 'bad\0 \x1b[31mtext')
trouble('broken\nGET https://user:hunter2@example.org/x')
rows = api(problems, admin)
assert [(r['summary'], r['count'], r['current']) for r in rows] == [
    ('broken', 2, True), ('bad text', 1, False), ('other', 1, False), ('no plan', 1, False)], rows
assert rows[0]['details'] == 'GET https://[REDACTED]@example.org/x'
assert trouble_state() == 1
trouble()
assert trouble_state() == 0 and not api(problems, admin)[0]['current']
trouble_fail('no plan')
assert trouble_state() == 1 and api(problems, admin)[0] | {'count': 2, 'current': True} == api(problems, admin)[0]
for i in range(6):
    trouble(*(f'flood {i} {n}' for n in range(30)))
assert len(api(problems, admin)) == 100 and trouble_state() == 20
api(problems, status=401)
api('/v1/admin/devices/trouble', admin, status=204, method='DELETE')
assert trouble_state() == 0 and not any(p['current'] for p in api(problems, admin)), 'a revoked device has no current problems'
key = enroll('trouble')
assert api(problems, admin) == [] and trouble_state() == 0
print('Agent problems: deduplication, recovery, cleaning, limits and re-pairing passed')
snapshot = api(state, admin)
policy = snapshot['profiles']
policy['devices']['laptop'] = {'groups': [], 'mode': 'auto', 'include': ['git']}
api(profiles, admin, {'revision': snapshot['revision'], 'profiles': policy}, method='PUT')
key = enroll('laptop')
remove = '/v1/admin/devices/laptop/remove'
target = {'name': 'vlc', 'source': 'pacman', 'version': '1'}
report = {'revision': api(state, admin)['revision'], 'missing': [], 'mode': 'auto',
          'inventory': [target | {'dependency': False}, target | {'name': 'git', 'dependency': False},
                        target | {'name': 'libfoo', 'dependency': True},
                        target | {'name': 'polkit', 'dependency': False}]}
api(device + '/report', key, report, 204)
api(remove, admin, target, 409)
poll = {'scheduled': True, 'since': before, 'removal': True}
first = api(device + '/claim', key, poll)
if first['operation_id']:
    api(device + '/report', key, report | {'operation_id': first['operation_id']}, 204)
assert laptop_state()['removal_supported']
api(remove, key, target, 401)
for invalid in [{'name': 'git'}, {'name': 'libfoo'}, {'name': 'polkit'}, {'version': '2'}, {'source': 'foreign'}]:
    api(remove, admin, target | invalid, 409)
op = api(remove, admin, target)
api(remove, admin, target, 409)
api(sync_request, admin, {}, 409)
assert api(device + '/claim', key, {'scheduled': True}) is None
claim = api(device + '/claim', key, poll)
assert claim['operation_id'] == op and claim['removal'] == target
assert 'removal' not in api(device + '/claim', key, poll)
api(device + '/report', key, report | {'operation_id': op}, 409)
assert laptop_state()['operation']['result'] == 'running'
api(device + '/report', key, report | {'operation_id': op, 'inventory': report['inventory'][1:]}, 204)
assert laptop_state()['operation']['result'] == 'ok'
api(remove, admin, target, 409)
# Several packages run one after another, each on the inventory of the previous report.
removals = '/v1/admin/devices/laptop/removals'
several = [target | {'name': name} for name in ['mc', 'nano', 'tree']]


def holding(*names, **extra):
    items = [item for item in several if item['name'] in names]
    return report | {'inventory': report['inventory'] + [item | {'dependency': False} for item in items]} | extra


api(device + '/report', key, holding('mc', 'nano', 'tree'), 204)
api(removals, key, several, 401)
for invalid, code in [([], 400), (several + several[:1], 400), ([target | {'name': f'p{n}'} for n in range(51)], 400),
                      (several + [target | {'name': 'git'}], 409)]:
    api(removals, admin, invalid, code)
op = api(removals, admin, several)
api(remove, admin, target, 409)
claim = api(device + '/claim', key, poll)
assert claim['operation_id'] == op and claim['removal'] == several[0]
# A package that cannot be removed does not stop the others.
api(device + '/report', key, holding('mc', 'nano', 'tree', operation_id=op, apply_failed=True), 204)
claim = api(device + '/claim', key, poll)
assert claim['operation_id'] > op and claim['removal'] == several[1]
assert laptop_state()['operation']['removal_next'] == several[2:] and laptop_state()['operation']['removal_failed'] == ['mc']
for _ in range(2):  # A repeated report does not queue the next package twice.
    api(device + '/report', key, holding('mc', 'tree', operation_id=claim['operation_id']), 204)
claim = api(device + '/claim', key, poll)
assert claim['removal'] == several[2] and laptop_state()['operation']['removal_next'] is None
assert laptop_state()['uninstall'] == laptop_state()['operation'] and laptop_state()['uninstall']['removal_failed'] == ['mc']
api(device + '/report', key, holding('mc', operation_id=claim['operation_id']), 204)
assert laptop_state()['operation'] | {'id': claim['operation_id'], 'result': 'ok'} == laptop_state()['operation']
# A profile change invalidates the queued request before the next poll.
api(device + '/report', key, report, 204)
api(remove, admin, target)
policy['devices']['laptop']['mode'] = 'read_only'
api(profiles, admin, {'revision': report['revision'], 'profiles': policy}, method='PUT')
assert 'removal' not in api(device + '/claim', key, poll)
api(remove, admin, target, 409)
# It also stops the packages that have not started.
policy['devices']['laptop']['mode'] = 'auto'
api(profiles, admin, {'revision': api(state, admin)['revision'], 'profiles': policy}, method='PUT')
key = enroll('laptop')
first = api(device + '/claim', key, poll)
api(device + '/report', key, holding('mc', 'tree', revision=api(state, admin)['revision'], operation_id=first['operation_id']), 204)
op = api(removals, admin, [several[0], several[2]])
assert api(device + '/claim', key, poll)['removal'] == several[0]
api(profiles, admin, {'revision': api(state, admin)['revision'], 'profiles': policy}, method='PUT')
api(device + '/failure', key, {'operation_id': op, 'reason': 'plan_failed'}, 204)
assert laptop_state()['operation']['id'] == op and laptop_state()['operation']['removal_next'] == several[2:]
# A later synchronization does not hide the result.
api(sync_request, admin, {})
assert laptop_state()['operation']['action'] == 'sync' and laptop_state()['uninstall']['id'] == op
print('Removal queue: order, failures, repeated reports and profile changes passed')
# APT marks ordinary programs as automatically installed. Agents remove them since 0.21.0.
policy['devices']['laptop'] = {'groups': [], 'mode': 'auto', 'include': ['git']}
api(profiles, admin, {'revision': api(state, admin)['revision'], 'profiles': policy}, method='PUT')
key = enroll('laptop')
apt_target = {'name': 'libreoffice', 'source': 'apt', 'version': '1'}
apt_report = {'revision': api(state, admin)['revision'], 'missing': [], 'mode': 'auto',
              'inventory': [apt_target | {'dependency': True}, apt_target | {'name': 'systemd', 'dependency': True}]}
for installed, expected in [('0.20.0', 409), ('0.21.0', 200)]:
    first = api(device + '/claim', key, poll | {'agent_version': installed}, platform='debian')
    api(device + '/report', key, apt_report | {'agent_version': installed, 'operation_id': (first or {}).get('operation_id')}, 204, platform='debian')
    api(remove, admin, apt_target | {'name': 'systemd'}, 409)
    api(remove, admin, apt_target, expected)
assert api(device + '/claim', key, poll | {'agent_version': '0.21.0'}, platform='debian')['removal'] == apt_target
print('Removal: capability, inventory, profile, exclusive claim and completion passed')
policy['devices']['laptop'] = {'groups': [], 'mode': 'auto', 'include': ['winget:Git.Git']}
api(profiles, admin, {'revision': api(state, admin)['revision'], 'profiles': policy}, method='PUT')
key = enroll('laptop')
assert api(device + '/plan', key, platform='windows')['removals']
win_target = {'name': 'Vendor.App', 'source': 'winget', 'version': '2.0'}
win_items = [win_target | {'dependency': False, 'removable': True},
             win_target | {'dependency': False, 'source': 'registry'},
             win_target | {'dependency': False, 'source': 'choco', 'name': 'git.git', 'removable': True},
             win_target | {'dependency': False, 'source': 'choco', 'name': 'vlc'}]
win_poll = api(device + '/claim', key, poll, platform='windows')
win_body = {'revision': api(state, admin)['revision'], 'mode': 'auto', 'inventory': win_items, 'missing': []}
api(device + '/report', key, win_body | {'operation_id': win_poll['operation_id']}, 204, platform='windows')
for blocked in win_items[1:]:
    api(remove, admin, {field: blocked[field] for field in win_target}, 409)
if os.environ.get('BROWSER_TEST') == '1':
    subprocess.run(['node', 'tests/windows-removal.cjs', origin], check=True, env=browser_env)
    op = laptop_state()['operation']['id']
else:
    op = api(remove, admin, win_target)
assert api(device + '/claim', key, poll, platform='windows')['removal'] == win_target
api(device + '/report', key, win_body | {'operation_id': op, 'inventory': win_items[1:]}, 204, platform='windows')
assert laptop_state()['operation']['result'] == 'ok'
print('Windows removal: reported capability, manager identity and registry exclusion passed')
# Drift, package history and group maintenance windows share one enrolled Arch device.
policy['groups'].update(prod=['git'], lab=[])
policy['devices']['laptop'] = {'groups': ['prod', 'lab'], 'mode': 'auto', 'include': ['aur:paru']}


def publish_policy():
    current = api(state, admin)['revision']
    return api(profiles, admin, {'revision': current, 'profiles': policy}, method='PUT')['revision']


def installed(name, version='1', **extra):
    return {'name': name, 'version': version, 'source': 'pacman', 'dependency': False} | extra


def send(*rows, **extra):
    body = {'revision': api(state, admin)['revision'], 'mode': 'auto', 'missing': [], 'inventory': list(rows)}
    api(device + '/report', key, body | extra, 204)


publish_policy()
key = enroll('laptop')
changes = '/v1/admin/devices/laptop/changes'
api(changes, status=401)
api(changes, key, status=401)
assert laptop_state()['unmanaged'] is None
known = [row['id'] for row in api(changes, admin)]
base = [installed('git'), installed('paru', source='foreign'), installed('linux'),
        installed('htop'), installed('lib', dependency=True)]
send(*base)
assert [row['id'] for row in api(changes, admin)] == known, 'the first inventory is a baseline'
assert laptop_state()['unmanaged'] == 1
assert api(inventory, admin)['unmanaged'] == ['htop']
send(installed('git', '2'), installed('paru'), installed('linux'), installed('lib', dependency=True),
     installed('org.example.App', '', source='flatpak'))
rows = [row for row in api(changes, admin) if row['id'] not in known]
assert sorted((r['name'], r['source'], r['old'], r['new']) for r in rows) == [
    ('git', 'pacman', '1', '2'), ('htop', 'pacman', '1', None), ('org.example.App', 'flatpak', None, '')]
assert all(r['at'] for r in rows)
known = [row['id'] for row in api(changes, admin)]
# A rejected or duplicate report must not add history. Neither must a missing scan.
api(device + '/report', key, {'revision': 1, 'missing': [], 'inventory': []}, 409)
api(device + '/report', key, {'revision': api(state, admin)['revision'], 'missing': []}, 204)
send(*base)
assert [row['id'] for row in api(changes, admin)] == known
key = enroll('laptop')
send(installed('git'))
assert [row['id'] for row in api(changes, admin)] == known, 're-pairing starts a new baseline'
send(installed('git'), *[installed(f'bulk-{n}') for n in range(150)])
page = api(changes, admin)
older = api(f"{changes}?before={page[-1]['id']}", admin)
assert len(page) == 100 and [r['id'] for r in page] == sorted((r['id'] for r in page), reverse=True)
assert older[0]['id'] < page[-1]['id'] and len({r['name'] for r in page + older[:50]}) == 150
# Publishing a profile updates drift without waiting for the agent.
policy['groups']['lab'] = [f'bulk-{n}' for n in range(149)]
publish_policy()
assert laptop_state()['projected'] and laptop_state()['unmanaged'] == 1
print('Drift and history: baseline, changes, rejected reports, re-pairing and paging passed')

operations = '/v1/admin/operations'
api(operations, status=401)
api(operations, key, status=401)
url, flow = begin("viewer")
session = auth(url, flow)["Set-Cookie"].split(";")[0]
api(operations, admin)
viewer_session = session
api('/v1/admin/notifications/test', admin, {}, 403)
api(problems, admin, status=403)  # Installer output is for administrators.
session = admin_session
for bad in ['kind=typo', 'status=typo', 'before=x', 'routine=x']:
    api(f'{operations}?{bad}', admin, status=400)
sql("INSERT INTO operations(device,actor,action,result,finished_at) "
    "SELECT 'busy','agent','scheduled',CASE n WHEN 7 THEN 'report_failed' ELSE 'ok' END,now() FROM generate_series(1,120) n")
# Routine syncs fill the plain list. The default view must still reach older events.
assert {op['device'] for op in api(operations + '?routine=true', admin)} == {'busy'}
latest = api(operations, admin)
assert [op['result'] for op in latest if op['device'] == 'busy'] == ['report_failed']
assert any(op['action'].startswith('publish #') for op in latest)
paged, before = [], ''
while page := api(f'{operations}?routine=true&device=busy{before}', admin):
    assert len(page) <= 50
    paged += page
    before = f"&before={page[-1]['id']}"
ids = [op['id'] for op in paged]
assert len(ids) == 120 and ids == sorted(set(ids), reverse=True)
def actions(query):
    return {op['action'].split(' #')[0] for op in api(f'{operations}?{query}', admin)}


assert actions('kind=profiles') == {'publish'}
assert actions('kind=access') <= {'pair', 'revoke', 'issue code'} and 'pair' in actions('kind=access')
# Servers before 0.21.1 recorded canaries. They stay in the history.
sql("INSERT INTO operations(device,actor,action,canary_version,result,finished_at) "
    "VALUES('busy','server','agent canary','0.0.1','confirmed',now())")
assert actions('kind=agent') == {'agent canary'}
assert actions('kind=sync') <= {'sync', 'cli', 'scheduled'}
outcomes = {status: {op['result'] for op in api(f'{operations}?status={status}', admin)} for status in ['ok', 'failed', 'active']}
assert outcomes['ok'] <= {'ok', 'confirmed'} and 'report_failed' in outcomes['failed']
assert not outcomes['failed'] & {'ok', 'confirmed', 'queued', 'running', 'selected', 'offered'}
assert outcomes['active'] <= {'queued', 'running', 'selected', 'offered'}
print('Operation history: access, filters, routine syncs and paging passed')


def checks_header():
    request = Request(origin + device + '/packages', headers={'Authorization': 'Bearer ' + key})
    with http.open(request, timeout=10) as reply:
        return reply.headers['X-PackMesh-Security-Checks']


# The dashboard setting reaches the plan and the read-only status check alike.
assert api(device + '/plan', key)['security_checks'] is False and checks_header() == '0'
policy['security_checks'] = ['prod']
publish_policy()
assert api(device + '/plan', key)['security_checks'] is True and checks_header() == '1'
policy['devices']['laptop']['security_checks'] = False
publish_policy()
assert api(device + '/plan', key)['security_checks'] is False and checks_header() == '0'
del policy['devices']['laptop']['security_checks']
publish_policy()
bad = policy | {'security_checks': ['typo']}
api(profiles, admin, {'revision': api(state, admin)['revision'], 'profiles': bad}, 400, 'PUT')
summary = {'os': 'Arch Linux', 'kernel': '7.0', 'kind': 'desktop', 'packages': 1}
refused = {'source': 'arch_audit', 'status': 'disabled_locally', 'patches': []}
send(installed('git'), system=summary | {'security': refused})
assert laptop_state()['system']['security'] == refused
print('Security checks: group setting, device override, validation and local opt-out passed')
# Application configs: an administrator fetches files from a device and publishes them for others.
propose, drafts = device + '/configs/kitty', '/v1/admin/devices/laptop/configs'
requests = '/v1/admin/devices/laptop/config-requests'
kitty = {'kitty.conf': 'font_size 11', 'themes/dark.conf': 'background #000'}


def proposal(files, **extra):
    return {'files': files} | extra


def ask(action='fetch', app='kitty', status=204):
    api(f'{requests}/{app}', admin, {'action': action}, status)


send(installed('git'))
api(propose, 'invalid', proposal(kitty), 401)
api(propose, key, proposal(kitty), 409)  # Only files that were asked for.
ask('typo', status=422)
ask(app='packmesh', status=400)
ask('replace', status=409)  # Not assigned.
session = viewer_session
ask(status=403)
session = admin_session
ask()
assert laptop_state()['operation']['result'] == 'queued', 'the device must act at its next poll'
assert api(device + '/plan', key)['config_requests'] == {'kitty': 'fetch'}
assert api(device + '/plan', key, platform='windows')['config_requests'] == {}
running = api(device + '/claim', key, {'scheduled': True})
ask(app='nvim', status=409)  # This sync may already have its plan.
assert list(laptop_state()['config_requests']) == ['kitty']
for bad in ({}, {'../x': 'a'}, {'local.conf': 'a'}, {'a': 'x' * 65537}, {'a': 'x\0'}):
    api(propose, key, proposal(bad), 400)
api(propose, key, proposal(kitty, skipped=['icon.png: binary\n']), 204)
send(installed('git'), operation_id=running, config_requests={'kitty': '', 'other': 'x'})
assert laptop_state()['config_requests'] == {} and laptop_state()['drafts'] == ['kitty']
draft = api(drafts, admin)['kitty']
assert draft['files'] == kitty and draft['skipped'] == ['icon.png: binary']
assert api(device + '/plan', key)['configs'] == {}, 'fetched files must not reach any device'
session = viewer_session
api(drafts, admin, status=403)
api(drafts + '/kitty', admin, status=403, method='DELETE')
api(requests + '/kitty', admin, status=403, method='DELETE')
session = admin_session
# A failed request stays visible, but is not repeated on every sync.
ask(app='nvim')
send(installed('git'), config_requests={'nvim': 'cannot read'})
assert laptop_state()['config_requests'] == {'nvim': {'action': 'fetch', 'error': 'cannot read'}}
assert api(device + '/plan', key)['config_requests'] == {}
session = viewer_session
assert laptop_state()['config_requests'] == {}, 'error texts are for administrators'
session = admin_session
# Closing a failed request keeps the files fetched earlier, and the other way round.
ask()
send(installed('git'), config_requests={'kitty': 'cannot read'})
api(requests + '/kitty', admin, status=204, method='DELETE')
assert laptop_state()['drafts'] == ['kitty'] and list(laptop_state()['config_requests']) == ['nvim']
api(drafts + '/kitty', admin, status=204, method='DELETE')
assert list(laptop_state()['config_requests']) == ['nvim']
api(requests + '/nvim', admin, status=204, method='DELETE')
assert {op['action'] for op in api(state, admin)['operations']} >= {'fetch config #kitty', 'fetch config #nvim'}
assert laptop_state()['drafts'] == [] and laptop_state()['config_requests'] == {}
ask()
api(propose, key, proposal(kitty), 204)
policy['configs'] = {'kitty': {'files': kitty | {'kitty.conf': 'other'}, 'groups': ['prod']}}
publish_policy()
assert laptop_state()['drafts'] == ['kitty'], 'different files are still waiting'
# Serde also reads arrays as structs, which would bypass the hiding in MCP.
bad = policy | {'configs': {'kitty': [kitty, [], []]}}
api(profiles, admin, {'revision': api(state, admin)['revision'], 'profiles': bad}, 400, 'PUT')
policy['configs']['kitty']['files'] = kitty
publish_policy()
assert laptop_state()['drafts'] == []
assert api(device + '/plan', key)['configs'] == {'kitty': kitty}
assert api(device + '/plan', key, platform='windows')['configs'] is None
for app, action in (('kitty', 'replace'), ('nvim', 'fetch')):
    ask(action, app)
unassigned = policy['configs']['kitty'].pop('groups')
publish_policy()
assert list(laptop_state()['config_requests']) == ['nvim'], 'nothing to replace with any more'
policy['configs']['kitty']['groups'] = unassigned
policy['devices']['laptop']['mode'] = 'manual'
publish_policy()
assert laptop_state()['config_requests'] == {}, 'an old request must not run when Auto returns'
api(propose, key, proposal(kitty), 409)
ask(status=409)
assert api(device + '/plan', key)['config_requests'] == {}
policy['devices']['laptop']['mode'] = 'auto'
publish_policy()
api(drafts + '/kitty', admin, status=204, method='DELETE')
# The real agent, driven only from the dashboard.
with tempfile.TemporaryDirectory() as home:
    own, app = Path(home, '.config/packmesh'), Path(home, '.config/kitty')
    for directory in (own.parent, own, app):
        directory.mkdir(mode=0o700)
    token_file = own / (hashlib.sha256(f'{origin}/laptop'.encode()).hexdigest() + '.token')
    token_file.write_text(key)
    token_file.chmod(0o600)
    Path(home, 'pacman').write_text('#!/bin/sh\n[ "$1" = -Qmq ] || [ "$1" = -Qdq ] || echo git 1\n')
    Path(home, 'pacman').chmod(0o700)
    Path(home, 'notify-send').write_text('#!/bin/sh\necho "$*" >> "$HOME/shown"\n')
    Path(home, 'notify-send').chmod(0o700)

    def shown():
        path = Path(home, 'shown')
        lines = path.read_text().splitlines() if path.exists() else []
        path.unlink(missing_ok=True)
        return lines

    def poll():
        subprocess.run([Path('target/debug/packmesh-agent').resolve(), 'poll', origin, 'laptop'], capture_output=True, timeout=60, env={
            'HOME': home, 'PATH': home, 'PACKMESH_TEST_PLATFORM': 'arch', 'PACKMESH_INSTALL_SOCKET': home + '/none'})

    (app / 'kitty.conf').write_text('font_size 12')
    (app / 'kitty.conf').chmod(0o600)
    ask()
    poll()
    assert api(drafts, admin)['kitty']['files'] == {'kitty.conf': 'font_size 12'}
    assert laptop_state()['configs'] == {'kitty': 'conflict'} and not (app / 'themes').exists()
    note, = shown()
    assert 'config conflict' in note and 'kitty' in note
    ask('replace')
    poll()
    assert laptop_state()['configs'] == {'kitty': 'ok'} and laptop_state()['config_requests'] == {}
    assert (app / 'kitty.conf').read_text() == 'font_size 11' and (app / 'themes/dark.conf').exists()

    # Local changes are published only if the config allows it.
    def edit(text):
        (app / 'kitty.conf').write_text(text)
        api('/v1/admin/devices/laptop/sync', admin, method='POST')
        poll()
        current = api(state, admin)
        return current['revision'], current['profiles']['configs']['kitty']['files'], laptop_state()['configs']['kitty']

    def publish_changes(files, status, token=key, **extra):
        body = {'revision': api(state, admin)['revision'], 'files': files} | extra
        return api(propose + '/publish', token, body, status)

    assert api(device + '/plan', key)['config_sources'] == []
    publish_changes({'kitty.conf': 'x'}, 409)
    before = api(state, admin)['revision']
    assert edit('font_size 13') == (before, kitty, 'conflict'), 'off by default'
    assert len(shown()) == 1
    assert edit('font_size 13.5')[2] == 'conflict' and not shown(), 'one notification per conflict'
    (app / 'kitty.conf').write_text('font_size 11')
    policy['configs']['kitty']['auto_publish'] = True
    before = publish_policy()
    assert api(device + '/plan', key)['config_sources'] == ['kitty']
    (app / 'new.conf').write_text('token')
    published = kitty | {'kitty.conf': 'font_size 13'}
    assert edit('font_size 13') == (before + 1, published, 'ok')
    assert any(op['actor'] == 'agent laptop' and op['action'] == f'publish #{before + 1}' for op in api(state, admin)['operations'])
    assert edit('font_size 13')[0] == before + 1, 'nothing new to publish'
    assert edit('') == (before + 1, published, 'conflict'), 'an empty file is not published'
    assert len(shown()) == 1
    (app / 'kitty.conf').write_text('font_size 13')
    for bad in ({}, {'new.conf': 'token'}, {'kitty.conf': 'x\0'}):
        publish_changes(bad, 400)
    publish_changes({'kitty.conf': 'x'}, 401, token='invalid')
    publish_changes({'kitty.conf': 'x'}, 409, revision=before)
    # Files waiting for review get the newer contents, so publishing them loses nothing.
    ask()
    poll()
    assert api(drafts, admin)['kitty']['files'] == published | {'new.conf': 'token'}
    published['kitty.conf'] = 'font_size 15'
    assert edit('font_size 15') == (before + 2, published, 'ok')
    assert api(drafts, admin)['kitty']['files'] == published | {'new.conf': 'token'}
    api(drafts + '/kitty', admin, status=204, method='DELETE')
    # A waiting uninstall is not cancelled by a saved file.
    sql("INSERT INTO operations(device,actor,action,result,removal) VALUES('other','test','remove','queued','{}')")
    (app / 'kitty.conf').write_text('font_size 16')
    poll()
    api('/v1/admin/devices/laptop/sync', admin, method='POST')
    poll()
    assert api(state, admin)['revision'] == before + 2 and laptop_state()['configs'] in (None, {})
    assert not shown(), 'waiting for publishing is not a conflict'
    sql("DELETE FROM operations WHERE device='other' AND action='remove'")
    # A config that cannot be read does not stop the next one.
    broken = app.parent / 'alacritty'
    broken.mkdir(mode=0o700)
    (broken / 'a.toml').symlink_to('/dev/null')
    policy['configs']['kitty']['files'] = published
    policy['configs']['alacritty'] = {'files': {'a.toml': 'a'}, 'groups': ['prod'], 'auto_publish': True}
    before = publish_policy()
    published = published | {'kitty.conf': 'font_size 17'}
    assert edit('font_size 17') == (before + 1, published, 'ok')
    assert laptop_state()['configs']['alacritty'] == 'failed'
    del policy['configs']['alacritty']
    # The answer to a publication got lost, and an administrator restored the older version.
    saved = json.loads((own / 'configs.json').read_text())
    digest = lambda text: hashlib.sha256(text.encode()).hexdigest()
    saved |= {'kitty/kitty.conf': digest('font_size 15'), '?kitty/kitty.conf': f"{digest('font_size 17')}:{before}"}
    (own / 'configs.json').write_text(json.dumps(saved))
    before = publish_policy()
    assert edit('font_size 17') == (before, policy['configs']['kitty']['files'], 'conflict'), 'the restore stays'
    # Another device changed a different file: both changes stay.
    (app / 'kitty.conf').write_text('font_size 15')
    edit('font_size 15')
    shown()
    policy['configs']['kitty']['files'] = published = policy['configs']['kitty']['files'] | {'themes/dark.conf': 'background #111'}
    before = publish_policy()
    published = published | {'kitty.conf': 'font_size 18'}
    assert edit('font_size 18') == (before + 1, published, 'ok') and not shown()
    assert (app / 'themes/dark.conf').read_text() == 'background #111'
    # Both changed the same file: the administrator decides.
    policy['configs']['kitty']['files'] = kitty | {'kitty.conf': 'font_size 20'}
    before = publish_policy()
    assert edit('font_size 14') == (before, policy['configs']['kitty']['files'], 'conflict')
    assert len(shown()) == 1
    # Meanwhile another file was published. Keeping the local version must not roll it back.
    policy['configs']['kitty']['files'] = policy['configs']['kitty']['files'] | {'themes/dark.conf': 'background #222'}
    before = publish_policy()
    assert edit('font_size 14')[2] == 'conflict' and not shown()
    assert (app / 'themes/dark.conf').read_text() == 'background #111'
    ask()
    poll()
    assert api(drafts, admin)['kitty']['files'] == {'kitty.conf': 'font_size 14', 'themes/dark.conf': 'background #222', 'new.conf': 'token'}
    api(drafts + '/kitty', admin, status=204, method='DELETE')
    # An unreadable file does not hide the known conflict.
    (app / 'themes/dark.conf').chmod(0o666)
    assert edit('font_size 14')[2] == 'failed'
    (app / 'themes/dark.conf').chmod(0o600)
    assert edit('font_size 14')[2] == 'conflict' and not shown(), 'the same conflict'
    # The answer got lost, but the server has the change. A later edit is not a conflict.
    saved = json.loads((own / 'configs.json').read_text())
    saved['?kitty/kitty.conf'] = f"{digest('font_size 20')}:{before - 1}"
    (own / 'configs.json').write_text(json.dumps(saved))
    revision, files, status = edit('font_size 21')
    assert (revision, files['kitty.conf'], status) == (before + 1, 'font_size 21', 'ok')
    assert (app / 'themes/dark.conf').read_text() == 'background #222'

    def sent(text, revision):
        saved = json.loads((own / 'configs.json').read_text())
        saved['?kitty/kitty.conf'] = f'{digest(text)}:{revision}'
        (own / 'configs.json').write_text(json.dumps(saved))

    # Files read before the last publication are refused.
    ask()
    api(propose, key, proposal(files, revision=revision - 1), 409)
    api(propose, key, proposal(files, revision=revision), 204)
    api(drafts + '/kitty', admin, status=204, method='DELETE')
    api(requests + '/kitty', admin, status=204, method='DELETE')
    # An unanswered change was restored and given up. When it is published again, it stays.
    shown()
    sent('font_size 30', revision - 1)
    assert edit('font_size 30')[2] == 'conflict'
    ask('replace')
    poll()
    assert (app / 'kitty.conf').read_text() == 'font_size 21'
    policy['configs']['kitty']['files'] = files = files | {'kitty.conf': 'font_size 30'}
    before = publish_policy()
    assert edit('font_size 21') == (before, files, 'ok')
    assert (app / 'kitty.conf').read_text() == 'font_size 30'
    # Publishing one config does not turn an unanswered change of another into a conflict.
    (broken / 'a.toml').unlink()
    policy['configs']['alacritty'] = {'files': {'a.toml': 'a'}, 'groups': ['prod'], 'auto_publish': True}
    before = publish_policy()
    edit('font_size 30')
    shown()
    (broken / 'a.toml').write_text('b')
    sent('font_size 31', before)
    files = files | {'kitty.conf': 'font_size 31'}
    assert edit('font_size 31') == (before + 2, files, 'ok') and not shown()
    del policy['configs']['alacritty']
    policy['configs']['kitty']['files'] = files
    policy['devices']['laptop']['mode'] = 'manual'
    publish_policy()
    assert api(device + '/plan', key)['config_sources'] == []
    publish_changes({'kitty.conf': 'x'}, 409)
    policy['devices']['laptop']['mode'] = 'auto'
    policy['configs']['kitty']['auto_publish'] = 'yes'
    api(profiles, admin, {'revision': api(state, admin)['revision'], 'profiles': policy}, 400, 'PUT')
    del policy['configs']['kitty']['auto_publish']
    publish_policy()
send(installed('git'), configs={'kitty': 'conflict'})
assert laptop_state()['configs'] == {'kitty': 'conflict'}
at_revision = {'revision': api(state, admin)['revision'], 'missing': []}
for bad in ({'kitty': 'typo'}, {'nvim': 'ok'}):
    api(device + '/report', key, at_revision | {'configs': bad}, 400)
for n in range(20):
    ask(app=f'app{n}')
ask(status=409)
sql("UPDATE device_access SET config_drafts='{}', config_requests='{}'")
sql("UPDATE operations SET result='ok',finished_at=now() WHERE device='laptop' AND finished_at IS NULL")
del policy['configs']
publish_policy()
print('Application configs: requests, drafts, roles, limits, real agent and reported state passed')
# Group names are free text, so the metric must escape them.
policy['groups']['a"b\\c\nd'] = []
policy['devices']['laptop']['groups'].append('a"b\\c\nd')
publish_policy()
assert r'packmesh_device_group{device="laptop",group="a\"b\\c\nd"} 1' in metrics().splitlines()
policy['devices']['laptop']['groups'].pop()
del policy['groups']['a"b\\c\nd']
publish_policy()


def hhmm(offset):
    return datetime.fromtimestamp(time.time() + offset, timezone.utc).strftime('%H:%M')


def group_window(starts, ends, days=('mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'), tz='UTC'):
    return {'timezone': tz, 'days': list(days), 'start': starts, 'end': ends}


def upgrade(length, status=200):
    period = {'starts': int(time.time()) - 5, 'ends': int(time.time()) + length}
    return period, api(rollouts, admin, period | {'devices': ['laptop']}, status)


def claim_upgrade():
    return api(device + '/rollouts/claim', key, {})


sql("UPDATE rollout_targets SET state='failed' WHERE state='pending'")  # Left over from the cases above.
assert 'next_window' not in laptop_state()
before_publish = api(state, admin)['revision']
policy['maintenance'] = {'prod': group_window('02:00', '04:00', tz='Mars/Olympus')}
api(profiles, admin, {'revision': before_publish, 'profiles': policy}, 400, 'PUT')
assert api(state, admin)['revision'] == before_publish
policy['maintenance'] = {'prod': ['UTC', ['sun'], '02:00', '04:00']}
api(profiles, admin, {'revision': before_publish, 'profiles': policy}, 400, 'PUT')
# Clocks skip 02:00-03:00 on the last Sunday of March, so that window does not open.
policy['maintenance'] = {'prod': group_window('02:00', '03:00', ['sun'], 'Europe/Warsaw')}
publish_policy()
skipped = datetime(datetime.now(timezone.utc).year + 1, 3, 31, tzinfo=timezone.utc)
skipped -= timedelta(days=(skipped.weekday() + 1) % 7)
for day, status in [(skipped, 412), (skipped + timedelta(days=7), 200)]:
    start = int(day.timestamp()) - 3600
    api(rollouts, admin, {'starts': start, 'ends': start + 14400, 'devices': ['laptop']}, status)
sql("UPDATE rollout_targets SET state='failed' WHERE state='pending'")
# Local wall-clock time, including a window that ends on the next day.
for start, end, hours in [('02:00', '04:00', 2), ('23:00', '01:00', 2)]:
    policy['maintenance'] = {'prod': group_window(start, end, ['wed'], 'Europe/Warsaw')}
    publish_policy()
    starts, ends = laptop_state()['next_window']
    local = datetime.fromtimestamp(starts, ZoneInfo('Europe/Warsaw'))
    assert (local.weekday(), local.strftime('%H:%M')) == (2, start) and ends - starts == hours * 3600
    assert ends > time.time() and starts < time.time() + 8 * 86400
policy['maintenance'] = {'prod': group_window(hhmm(10800), hhmm(14400))}
publish_policy()
upgrade(600, 412)
period, job = upgrade(18000)
rid = job[0]['id']
assert claim_upgrade() is None
# A closed window must not spend the one-time wake-up.
send(installed('git'))
closed_poll = api(device + '/claim', key, {'scheduled': True})
assert closed_poll is None, closed_poll
# Every group with a window must allow the upgrade.
policy['maintenance'] = {'prod': group_window(hhmm(-3600), hhmm(3600)), 'lab': group_window(hhmm(10800), hhmm(14400))}
publish_policy()
assert laptop_state()['next_window'] is None and claim_upgrade() is None
policy['maintenance']['lab'] = group_window(hhmm(-7200), hhmm(1800))
publish_policy()
send(installed('git'))
woken = api(device + '/claim', key, {'scheduled': True})
assert woken, 'an open window should wake the agent'
send(installed('git'), operation_id=woken)
job = claim_upgrade()
assert job['id'] == rid and job['starts'] == period['starts']
assert job['ends'] == laptop_state()['next_window'][1] < period['ends'], 'authorization must end with the window'
api(f"{device}/rollouts/{rid}", key, {'success': True}, 204)
assert api(rollouts, admin)[0]['status'] == 'success'
del policy['maintenance']
publish_policy()
assert 'next_window' not in laptop_state()
print('Group maintenance: time zones, overnight, intersection, claims and signed deadline passed')

tokens, mcp = '/v1/admin/mcp-tokens', '/mcp'


def rpc(token, method, status=200, extra=None, **params):
    headers = {'Content-Type': 'application/json', 'Accept': 'application/json, text/event-stream'} | (extra or {})
    if token:
        headers['Authorization'] = 'Bearer ' + token
    body = json.dumps({'jsonrpc': '2.0', 'id': 7, 'method': method, 'params': params}).encode()
    try:
        response = http.open(Request(origin + mcp, data=body, headers=headers), timeout=10)
    except HTTPError as error:
        response = error
    with response:
        assert response.status == status, (method, response.status, status)
        return json.load(response) if status == 200 else response.headers


def tool(token, name, **args):
    result = rpc(token, 'tools/call', name=name, arguments=args)['result']
    text = result['content'][0]['text']
    return text if result['isError'] else json.loads(text)


api(tokens, status=401)
api(tokens, key, status=401)
url, flow = begin('viewer')
session = auth(url, flow)['Set-Cookie'].split(';')[0]
api(tokens, admin, status=403)
api(tokens, admin, {'name': 'x', 'scopes': [], 'days': 1}, 403)
session = admin_session
for bad in [{'name': 'a b'}, {'name': 'a' * 65}, {'days': 0}, {'days': 366}, {'scopes': ['write']}]:
    api(tokens, admin, {'name': 'reader', 'scopes': [], 'days': 1} | bad, 400)
every = ['diagnose', 'sync', 'profiles', 'mode']
reader, writer = (api(tokens, admin, {'name': name, 'scopes': scopes, 'days': 30})['token']
                  for name, scopes in [('reader', []), ('writer', every[::-1])])
api(tokens, admin, {'name': 'reader', 'scopes': every, 'days': 30}, 409)
listed = {row['name']: row for row in api(tokens, admin)}
assert set(listed) == {'reader', 'writer'} and listed['writer']['last_used'] is None
assert (listed['reader']['scopes'], listed['writer']['scopes']) == ([], every)
assert writer not in json.dumps(listed)
sql(f"DO $$ BEGIN ASSERT NOT EXISTS (SELECT FROM mcp_tokens t WHERE t::text LIKE '%{writer}%'); END $$")
# Tokens, device keys and sessions never work in place of each other.
assert rpc(None, 'ping', 401)['WWW-Authenticate'] == 'Bearer'
rpc(key, 'ping', 401)
rpc(None, 'ping', 401, {'Cookie': session, 'X-PackMesh': '1', 'Origin': origin})
rpc(writer, 'ping', 403, {'Origin': 'https://other.invalid'})
rpc(writer, 'ping', 400, {'MCP-Protocol-Version': '1999-01-01'})
api(state, writer, status=401)
api(device + '/packages', writer, status=401)
api(mcp, writer, status=405)
hello = rpc(reader, 'initialize', protocolVersion='2025-06-18', capabilities={}, clientInfo={'name': 't', 'version': '1'})['result']
assert hello['protocolVersion'] == '2025-06-18' and hello['serverInfo'] == {'name': 'packmesh', 'version': version}
assert rpc(reader, 'initialize', protocolVersion='1999-01-01')['result']['protocolVersion'] == '2025-11-25'
note = Request(origin + mcp, data=b'{"jsonrpc":"2.0","method":"notifications/initialized"}', headers={'Authorization': 'Bearer ' + reader})
with http.open(note, timeout=10) as response:
    assert response.status == 202 and response.read() == b''
assert rpc(reader, 'nope')['error']['code'] == -32601
# Access matrix: a tool that is not listed cannot be called either.
guarded = {'list_problems': {'diagnose'}, 'sync_device': {'sync'}, 'update_profiles': {'profiles', 'mode'}}
scoped = {s: api(tokens, admin, {'name': s, 'scopes': [s], 'days': 30})['token'] for s in every}
common = {t['name'] for t in rpc(reader, 'tools/list')['result']['tools']}
assert not common & set(guarded)
for token, scopes in [(reader, set()), (writer, set(every))] + [(scoped[s], {s}) for s in every]:
    allowed = {name for name, needs in guarded.items() if needs & scopes}
    assert {t['name'] for t in rpc(token, 'tools/list')['result']['tools']} == common | allowed, scopes
    for name in guarded:
        # An unknown argument stops an allowed call before it does anything.
        answer = rpc(token, 'tools/call', name=name, arguments={'typo': 1})
        if name in allowed:
            assert answer['result']['content'][0]['text'] == 'Unknown argument: typo', (scopes, name)
        else:
            assert answer['error']['code'] == -32602, (scopes, name)
sql("DO $$ BEGIN ASSERT (SELECT array_agg(name) FROM mcp_tokens WHERE write) = '{writer}'; END $$")

private = policy | {'devices': policy['devices'] | {'laptop': policy['devices']['laptop'] | {'files': {'rc': 'private text'}, 'local_files': []}}}
revision = api(profiles, admin, {'revision': api(state, admin)['revision'], 'profiles': private}, method='PUT')['revision']
seen = tool(reader, 'get_fleet')
assert seen['revision'] == revision and {'laptop'} <= {d['name'] for d in seen['devices']}
assert not {'user', 'operations', 'rollout_key'} & set(seen)
for text in [json.dumps(seen), json.dumps(tool(reader, 'get_revision', revision=revision))]:
    assert 'private text' not in text and '[hidden]' in text
assert tool(reader, 'get_revision', revision=999999).startswith('Not found')
send(installed('git'), installed('jq'))
listing = tool(reader, 'list_packages', device='laptop', query='jq')
assert listing['total'] == 1 and listing['packages'][0]['name'] == 'jq'
assert isinstance(tool(reader, 'list_package_changes', device='laptop'), list)

# One search covers every paired device. Exact names come first.
found = api('/v1/admin/packages?q=JQ', admin)
assert found == tool(reader, 'find_package', q='jq') and not found['more']
assert {'device': 'laptop', 'source': 'pacman', 'name': 'jq'}.items() <= found['packages'][0].items(), found
assert all('jq' in p['name'].lower() for p in found['packages'])
assert api('/v1/admin/packages?q=%25%25', admin) == {'packages': [], 'more': False}, 'wildcards are plain text'
api('/v1/admin/packages?q=j', admin, status=400)
api('/v1/admin/packages', admin, status=400)
send(installed('git'), installed('jq') | {'update': '9'})
pending = api('/v1/admin/packages?updates=true', admin)['packages']
assert {'jq'} <= {p['name'] for p in pending} and all(p['update'] for p in pending), pending
assert [p['name'] for p in api('/v1/admin/packages?q=jq&updates=true', admin)['packages']] == ['jq']
assert api('/v1/admin/packages?q=git&updates=true', admin)['packages'] == []
api('/v1/admin/packages?q=jq%00x', admin, status=400)
api('/v1/admin/packages?q=jq', status=401)
assert {op['device'] for op in tool(reader, 'list_operations', device='busy', routine=True)} == {'busy'}
assert tool(reader, 'list_operations', typo=1) == 'Unknown argument: typo'
assert tool(reader, 'list_operations', kind='typo').startswith('Invalid arguments')
assert tool(reader, 'list_packages').startswith('Invalid arguments')

groups = seen['profiles']['groups']
with subscribe() as stream:
    update = tool(writer, 'update_profiles', revision=revision, patch={'groups': {'agents': ['jq']}})
    changed(stream)
assert update == {'revision': update['revision'], 'changed': True} and update['revision'] > revision
published = api(state, admin)['profiles']
assert published == private | {'groups': groups | {'agents': ['jq']}}, 'only the patched key may change'
assert 'has changed' in tool(writer, 'update_profiles', revision=revision, patch={'groups': {'late': []}})
revision = update['revision']
assert tool(writer, 'update_profiles', revision=revision, patch={}) == {'revision': revision, 'changed': False}
for patch, reason in [({'devices': {'laptop': None}}, 'revoke'), ({'devices': {'laptop': {'files': {'rc': 'private text'}}}}, 'Managed files'),
                      ({'devices': {'laptop': {'local_files': ['other']}}}, 'Managed files'),
                      ({'devices': {'laptop': {'groups': ['ghost']}}}, 'unknown group'), ({'groups': {'agents': ['bad name']}}, 'invalid package'),
                      ({'maintenance': {'agents': group_window('02:00', '04:00', tz='Mars/Olympus')}}, 'Invalid')]:
    assert reason in tool(writer, 'update_profiles', revision=revision, patch=patch), patch
assert api(state, admin)['revision'] == revision
# Profile edits and mode changes are separate, also when one patch mixes them.
mode = {'devices': {'laptop': {'mode': 'manual' if policy['devices']['laptop'].get('mode') == 'auto' else 'auto'}}}
edit = {'groups': {'agents': ['jq', 'git']}}
for scope, patch, reason in [('profiles', mode, 'no mode access'), ('profiles', edit | mode, 'no mode access'),
                             ('mode', edit, 'no profiles access'), ('mode', edit | mode, 'no profiles access')]:
    assert reason in tool(scoped[scope], 'update_profiles', revision=revision, patch=patch), (scope, patch)
assert api(state, admin)['revision'] == revision
before = api(state, admin)['profiles']
for scope, patch in [('profiles', edit), ('mode', mode)]:
    revision = tool(scoped[scope], 'update_profiles', revision=revision, patch=patch)['revision']
changed_profiles = api(state, admin)['profiles']
assert changed_profiles['groups']['agents'] == ['jq', 'git'] and changed_profiles['devices']['laptop'] == before['devices']['laptop'] | mode['devices']['laptop']
revision = api(profiles, admin, {'revision': revision, 'profiles': before}, method='PUT')['revision']
api(device + '/packages', key)
queued = tool(writer, 'sync_device', device='laptop')['operation_id']
history = {op['id']: op for op in api(operations, admin)}
assert history[queued]['actor'] == 'mcp:writer'
assert ('mcp:writer', f"publish #{update['revision']}") in {(op['actor'], op['action']) for op in history.values()}
assert {'issue token'} <= actions('kind=access')
assert tool(writer, 'sync_device', device='ghost').startswith('Not found')
assert tool(reader, 'list_operations', device='a\0') == 'Invalid device name.'
trouble_revision = api(state, admin)['revision']
laptop_key, key = key, enroll('trouble')
trouble('old')
trouble('new\n' + 'x' * 5000 + 'end')
found = tool(writer, 'list_problems', device='trouble')
assert [(p['summary'], len(p['details'])) for p in found] == [('new', 2000)] and found[0]['details'].endswith('end'), found
assert {p['summary'] for p in tool(writer, 'list_problems', device='trouble', all=True)} == {'old', 'new'}
assert tool(scoped['diagnose'], 'list_problems', device='trouble') == found
key = laptop_key

listed = {row['name']: row for row in api(tokens, admin)}
assert listed['writer']['last_used']
api(f"{tokens}/{listed['writer']['id']}", admin, status=204, method='DELETE')
api(f"{tokens}/{listed['writer']['id']}", admin, status=404, method='DELETE')
rpc(writer, 'ping', 401)
audited = {op['action'] for op in api(operations + '?kind=access', admin)}
assert {f"{verb} token #{listed['writer']['id']} writer ({', '.join(every)})" for verb in ['issue', 'revoke']} <= audited
assert f"issue token #{listed['reader']['id']} reader (read)" in audited
sql("UPDATE mcp_tokens SET expires_at=now() WHERE name='reader'")
rpc(reader, 'ping', 401)
print('MCP: token scopes, isolation, expiry, hidden files, guarded updates and audit passed')
# Notifications. Nothing has listened so far, so everything still true must arrive now.
sent, answer = [], 200


class Ntfy(BaseHTTPRequestHandler):
    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        assert self.path == '/' and body['topic'] == 'fleet'
        assert self.headers['Authorization'] == f"Bearer {os.environ['PACKMESH_NTFY_TOKEN']}"
        if answer == 200:
            sent.append(body)
        self.send_response(answer)
        self.end_headers()

    def log_message(self, *args):
        pass


def titled(title, seconds=20):
    """Wait for messages with this title and return their texts."""
    end = time.time() + seconds
    while time.time() < end and not any(m['title'] == title for m in sent):
        time.sleep(0.1)
    return [m['message'] for m in sent if m['title'] == title]


document = api(state, admin)
for name, groups in [('noisy', []), ('box', ['server']), ('pc', ['server']), ('desk', [])]:
    document['profiles']['groups'].setdefault('server', [])
    document['profiles']['devices'][name] = {'groups': groups}
document['profiles']['devices']['gap'] = {'groups': [], 'mode': 'auto', 'include': ['stuck', 'fresh']}
revision = api(profiles, admin, {'revision': document['revision'], 'profiles': document['profiles']}, method='PUT')['revision']
keys = {name: enroll(name) for name in ['noisy', 'box', 'pc', 'desk', 'gap']}


def tell(name, platform=None, **extra):
    api(f'/v1/devices/{name}/report', keys[name], {'revision': revision, 'missing': []} | extra, 204, platform=platform)


affected = entry | {'name': 'openssl', 'source': 'pacman', 'vulnerable': True, 'advisories': [
    {'cve': 'CVE-2026-1111', 'severity': 'Critical'}, {'cve': 'CVE-2026-2222', 'severity': 'High'}]}
for name in keys:
    tell(name)
tell('noisy', problems=['install failed\nprivate output', 'once'])
tell('noisy', problems=['install failed\nprivate output', 'new'], inventory=[affected])
Thread(target=HTTPServer(('127.0.0.1', int(os.environ['NTFY_PORT'])), Ntfy).serve_forever, daemon=True).start()
assert titled('noisy: agent problems') == ['install failed'], 'single failures and output stay on the server'
assert titled('noisy: critical vulnerabilities') == ['CVE-2026-1111 (openssl)']
assert next(m for m in sent if m['title'] == 'noisy: agent problems')['click'] == origin + '/#device/noisy/problems'
api('/v1/admin/notifications/test', admin, {}, 204)
assert titled('PackMesh test')
tell('noisy')  # No security data: the vulnerability is not known to be gone.
assert titled('noisy: problems resolved')
tell('noisy', problems=['install failed'])
time.sleep(3)
for answer in [403, 308]:
    sent.clear()
    api('/v1/admin/notifications/test', admin, {}, 502)
    tell('noisy')
    time.sleep(3)
    answer = 200
    assert titled('noisy: problems resolved'), 'an undelivered message is sent again'
    tell('noisy', problems=['install failed'])
    assert titled('noisy: agent problems')
sent.clear()
tell('noisy', inventory=[affected])
# Only servers are expected to run all the time. The first half minute is quiet.
sql("UPDATE device_access SET last_seen=now()-interval '2 days' WHERE name='desk'")
sql("UPDATE device_access SET last_seen=now()-interval '2 hours' WHERE name IN ('box','pc')")
assert titled('box stopped reporting', 60)
assert titled('pc stopped reporting')
time.sleep(3)
assert not any(m['title'] == 'desk stopped reporting' for m in sent), 'a computer may be off'
tell('box')
assert titled('box reports again')
api('/v1/admin/devices/pc', admin, status=204, method='DELETE')
time.sleep(3)
titles = [m['title'] for m in sent]
assert 'pc reports again' not in titles, 'a revoked device did not come back'
for title in set(titles) - {'PackMesh test'}:
    assert titles.count(title) == 1, (title, titles)
assert 'noisy: critical vulnerabilities' not in titles, 'a failed scan does not repeat a known vulnerability'
clean = {'os': 'Arch Linux', 'kernel': 'linux', 'kind': 'desktop', 'packages': 1, 'vulnerable_packages': 0}
tell('noisy', system=clean)
time.sleep(3)
tell('noisy', inventory=[affected])
assert titled('noisy: critical vulnerabilities'), 'a vulnerability can come back after a clean scan'
# A package counts as missing from the first report without it, and only in Auto mode.
sent.clear()
gap = ['stuck', 'fresh']


def backdate():
    sql("UPDATE device_access SET missing_since=missing_since || jsonb_build_object('stuck', extract(epoch FROM now())-90000) WHERE name='gap'")


tell('gap', mode='auto', missing=gap)
backdate()
# Agents leave out the mode when an installation failed, which is when this matters most.
tell('gap', missing=gap)
assert titled('gap: packages still missing') == ['stuck']
for mode in ['auto', None]:
    tell('gap', mode=mode, missing=gap)
    time.sleep(3)
assert len(sent) == 1, sent
tell('gap', mode='auto', missing=['fresh'])
tell('gap', mode='auto', missing=gap)
sql("DO $$ BEGIN ASSERT (SELECT (missing_since->>'stuck')::float8 > extract(epoch FROM now())-600 FROM device_access WHERE name='gap'); END $$")
# Days in another mode do not count after a switch to Auto.
document = api(state, admin)
document['profiles']['devices']['gap']['mode'] = 'manual'
revision = api(profiles, admin, {'revision': document['revision'], 'profiles': document['profiles']}, method='PUT')['revision']
tell('gap', mode='manual', missing=gap)
sql("DO $$ BEGIN ASSERT (SELECT missing_since='{}' FROM device_access WHERE name='gap'); END $$")
print('Notifications: delayed delivery, retries, thresholds, recovery and privacy passed')
# The server looks up Debian and Ubuntu vulnerabilities by source package.
oval = '''<oval_definitions>
<definition id="d" class="vulnerability">
<title>CVE-2026-3333 on Ubuntu 24.04 LTS (noble) - critical</title>
<severity>Critical</severity>
<criterion test_ref="t" comment="openssl source package in noble, is affected and has been fixed (note: '3.0.13-0ubuntu3.9')." />
</definition>
<definition id="e" class="vulnerability">
<title>CVE-2026-5555 on Ubuntu 24.04 LTS (noble) - critical</title>
<severity>Critical</severity>
<criterion test_ref="t" comment="openssl source package in noble, might be affected and may need fixing." />
</definition>
</oval_definitions>
'''
tracker = {'openssl': {'CVE-2026-4444': {'releases': {'trixie': {'status': 'open', 'urgency': 'not yet assigned'}}}}}
feeds = {'/noble': bz2.compress(oval.encode()), '/debian': gzip.compress(json.dumps(tracker).encode())}
fetched = []


class Feeds(BaseHTTPRequestHandler):
    def do_GET(self):
        fetched.append(self.path)
        body = feeds[self.path]
        self.send_response(200)
        if self.path == '/debian':
            self.send_header('Content-Encoding', 'gzip')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass


def scan(name, platform, os_name, version, agent_version='0.21.0', status='partial', binary='libssl3t64'):
    package = {'name': binary, 'version': version, 'source': 'apt', 'dependency': True,
               'origin': {'name': 'openssl', 'version': version}}
    system = {'os': os_name, 'kernel': 'linux', 'kind': 'desktop', 'packages': 1,
              'security': {'source': 'apt', 'status': status, 'patches': []}}
    tell(name, platform=platform, agent_version=agent_version, system=system, inventory=[package])
    count = next(d for d in api(state, admin)['devices'] if d['name'] == name)['system'].get('vulnerable_packages')
    return count, api(f'/v1/admin/devices/{name}/inventory', admin)['inventory'][0].get('advisories')


sent.clear()
unfixed = {'cve': 'CVE-2026-5555', 'severity': 'Critical'}  # Listed, but without an alert until there is a fix.
noble = ('desk', 'ubuntu', 'Ubuntu 24.04.3 LTS')
trixie = ('box', 'debian', 'Debian GNU/Linux 13 (trixie)')
assert scan(*noble, '3.0.13-0ubuntu3.8') == (None, None), 'no data is not the same as no vulnerabilities'
scan(*trixie, '3.5.1-1')
Thread(target=HTTPServer(('127.0.0.1', int(os.environ['CVE_PORT'])), Feeds).serve_forever, daemon=True).start()
end = time.time() + 20
while scan(*noble, '3.0.13-0ubuntu3.8')[0] is None or scan(*trixie, '3.5.1-1')[0] is None:
    assert time.time() < end, fetched
    time.sleep(0.5)
assert scan(*noble, '3.0.13-0ubuntu3.8') == (1, [{'cve': 'CVE-2026-3333', 'severity': 'Critical', 'fixed': '3.0.13-0ubuntu3.9'}, unfixed])
assert scan(*trixie, '3.5.1-1') == (1, [{'cve': 'CVE-2026-4444', 'severity': 'Unknown'}])
assert titled('desk: critical vulnerabilities') == ['CVE-2026-3333 (openssl)']
# Without a result the vulnerability is not known to be gone, so it is not reported twice.
# The agent's own check of patches and the binary package with the details do not matter.
for status in ['partial', 'unsupported', 'error']:
    assert scan(*noble, '3.0.13-0ubuntu3.8', agent_version='0.20.0', status=status) == (None, None)
    time.sleep(3)
    assert scan(*noble, '3.0.13-0ubuntu3.8', status=status, binary='openssl')[0] == 1
    time.sleep(3)
assert len(titled('desk: critical vulnerabilities')) == 1, sent
assert scan(*noble, '3.0.13-0ubuntu3.8', status='disabled') == (None, None)
assert scan(*noble, '3.0.13-0ubuntu3.9') == (1, [unfixed])
assert sorted(fetched) == ['/debian', '/noble'], fetched
print('Vulnerabilities: Debian and Ubuntu data, missing data, old agents and alerts passed')
auth(origin + "/auth/logout", session, 403, "POST")
with subscribe() as stream:
    api("/auth/logout", admin, status=204, method="POST")
    assert stream.read() == b""
api(state, admin, status=401)
print("OIDC: required configuration, signed claims, PKCE, session, CSRF and logout passed")
