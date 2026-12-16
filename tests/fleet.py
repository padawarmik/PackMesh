"""Exercise the local server against the disposable DB created in postgres.sh."""
import json
import os
import socket
import time
import subprocess
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import build_opener, HTTPRedirectHandler, ProxyHandler, Request
from urllib.parse import urlsplit


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


origin = "http://" + sys.argv[1]
http = build_opener(ProxyHandler({}), NoRedirect())
admin = object()
session = ""
server = "target/debug/packmesh-server"


def api(path, token=None, body=None, status=200, method=None):
    headers = {"Content-Type": "application/json"}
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
        if status == 200 and path != "/healthz":
            return json.load(response)


state = "/v1/admin/state"
profiles = "/v1/admin/profiles"
pair = "/v1/admin/devices/laptop/pair"
device = "/v1/devices/laptop"
api("/healthz")
events = "/v1/admin/events"
api(events, status=401)


def changed(stream):
    assert stream.readline().strip() == b"data: changed"
    assert stream.readline() == b"\n"


def subscribe():
    stream = http.open(Request(origin + events, headers={"Cookie": session}), timeout=5)
    assert stream.headers.get_content_type() == "text/event-stream"
    changed(stream)  # Reconcile changes missed before connection or during reconnect.
    return stream


api(state, os.environ["PACKMESH_ADMIN_TOKEN"], status=401)
api(profiles, body={}, method="PUT", status=401)
api(pair, method="POST", status=401)
api(pair.removesuffix("/pair"), method="DELETE", status=401)
api("/v1/admin/revisions/1", status=401)
for key in ("PACKMESH_OIDC_CLIENT_ID", "PACKMESH_PUBLIC_URL", "PACKMESH_OIDC_ISSUER",
            "PACKMESH_OIDC_CLIENT_SECRET", "PACKMESH_OIDC_ADMIN_SUBJECTS"):
    env = os.environ.copy()
    env.pop(key)
    failure = subprocess.run([server, "serve", "0"], env=env, capture_output=True, timeout=5)
    assert failure.returncode and key.encode() in failure.stderr


for override in ({"PACKMESH_PUBLIC_URL": "http://fleet.example.org"},
                 {"PACKMESH_PUBLIC_URL": origin + "/path"},
                 {"PACKMESH_OIDC_ISSUER": "http://provider.example.org"},
                 {"PACKMESH_OIDC_ADMIN_SUBJECTS": "*"},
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
assert api(state, admin)["user"] == "test-admin"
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
with subscribe() as stream:
    token = api("/v1/pair", body=credentials)["token"]
    changed(stream)
api("/v1/pair", body=credentials, status=401)
api(state, token, status=401)
api("/v1/devices/desktop/plan", token, status=401)
assert api(device + "/packages", token) == ["firefox", "git", "mpv"]
plan = api(device + "/plan", token)
assert plan["revision"] == 1 and not plan["files"]
assert plan["mode"] == "read_only" and plan["flatpak_auto"] is False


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
assert laptop["system"] == system
assert laptop["agent_version"] is None
assert laptop["flatpak_status"] is None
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
updated = api(state, admin)["profiles"]
assert reported_mode() is None
updated["devices"]["laptop"].update(include=["vim"], files={"editor": "set number"}, mode="manual")
change = {"revision": 1, "profiles": updated}
with subscribe() as stream:
    assert api(profiles, admin, change, method="PUT")["revision"] == 2
    changed(stream)
api(profiles, admin, change, 409, "PUT")
api(device + "/report", token, {"revision": 1, "missing": []}, 409)
assert api(device + "/plan", token)["files"] == {"editor": "set number"}
assert api(device + "/plan", token)["mode"] == "manual"
api(device + "/report", token, snapshot | {"revision": 2}, 400)
api(device + "/report", token, snapshot | {"revision": 2, "mode": "manual"}, 204)
assert reported_mode() == "manual"
assert api(device + "/packages", token) == ["firefox", "git", "vim"]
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
    env = {"HOME": tmp, "PATH": tmp}
    agent = "target/debug/packmesh-agent"
    code = api(pair, admin, {})["code"]
    subprocess.run([agent, "pair", origin, "laptop"], input=code.encode(), env=env, check=True)
    sync = [agent, "sync", origin, "laptop"]
    assert json.loads(subprocess.check_output(sync, env=env)) == ["firefox", "mpv"]
    report = next(d for d in api(state, admin)["devices"] if d["name"] == "laptop")
    assert report["revision"] == 5 and report["missing"] == ["firefox", "mpv"]
    assert report["reported_mode"] == "read_only"
    assert report["agent_version"] == version
    assert api(inventory, admin)["inventory"] == [
        {"name": "git", "version": "2.50-1", "source": "pacman", "dependency": False}
    ]
    api(pair.removesuffix("/pair"), admin, status=204, method="DELETE")
    assert subprocess.run(sync, env=env, capture_output=True).returncode != 0
print("Fleet API and agent: auth, pairing, reporting, revocation, validation and restore passed")

# Rollouts use actual device credentials and the packaged agent protocol, never a host installer.

rollouts = '/v1/admin/rollouts'
api(rollouts, body={}, status=401)
names = ['pc5', 'pc4', 'pc3', 'pc2', 'pc1', 'pc0']
window = {'starts': int(time.time()) - 10, 'ends': int(time.time()) + 600}
schedule = window | {'devices': names}
api(rollouts, admin, window | {'devices': ['laptop']}, 400)
fleet = {'groups': {}, 'devices': {n: {'mode': 'auto', 'groups': []} for n in names}}
api(profiles, admin, {'revision': 5, 'profiles': fleet}, method='PUT')
api(rollouts, admin, schedule, 400)


def enroll(name):
    code = api(f'/v1/admin/devices/{name}/pair', admin, {})['code']
    return api('/v1/pair', body={'device': name, 'code': code})['token']


tokens = [enroll(n) for n in names]
api(rollouts, admin, schedule | {'devices': names * 2}, 400)
api(rollouts, admin, schedule | {'starts': 1, 'ends': 2}, 400)


def claim(i):
    return api(f'/v1/devices/{names[i]}/claim', tokens[i], {})


def finish(i, ok=True, status=204):
    api(f'/v1/devices/{names[i]}/rollouts/{rid}', tokens[i], {'success': ok, 'snapshot': 42}, status)


def waves():
    return api(f'{rollouts}/{rid}', admin)


rid = api(rollouts, admin, schedule)['id']
api(rollouts, admin, schedule, 409)
api("/v1/devices/pc5/claim", tokens[1], {}, 401)
api(f"{rollouts}/{rid}", status=401)
assert not waves()['final'] and claim(1) is None
finish(1, status=409)
with ThreadPoolExecutor(2) as pool:
    jobs = list(pool.map(claim, [0, 0]))
    assert jobs.count(None) == 1 and {'id': rid, **window} in jobs
assert claim(1) is None
finish(0)
finish(0, status=409)
assert claim(1) and claim(2)
finish(1, False)
assert claim(3) is None and claim(4) is None and not waves()['final']
finish(2)
report = waves()
assert report['final'] and [len(w['devices']) for w in report['waves']] == [1, 3, 2]
assert report['waves'][0]['devices'][0]['snapshot'] == 42
assert sorted(d['status'] for w in report['waves'] for d in w['devices']) == [
    'failed', 'skipped', 'skipped', 'skipped', 'success', 'success']

rid = api(rollouts, admin, schedule)['id']
for i in range(6):
    if i < 4:
        assert claim(4) is None
    assert claim(i)['id'] == rid
    finish(i)
assert waves()['final'] and all(w['final'] for w in waves()['waves'])

with tempfile.TemporaryDirectory() as tmp, socket.socket(socket.AF_UNIX) as listener:
    sock = str(Path(tmp) / 'install.sock')
    listener.bind(sock)
    listener.listen()
    listener.settimeout(5)
    env = {'HOME': tmp, 'PATH': tmp, 'PACKMESH_INSTALL_SOCKET': sock}
    pacman = Path(tmp) / 'pacman'
    pacman.write_text('#!/bin/sh\ncase "$1" in -Q) echo "git 1";; -Qq) echo git;; *) exit 1;; esac\n')
    pacman.chmod(0o700)
    code = api('/v1/admin/devices/pc5/pair', admin, {})['code']
    subprocess.run([agent, 'pair', origin, 'pc5'], input=code.encode(), env=env, check=True)
    for success in [True, False]:
        rid = api(rollouts, admin, schedule | {'devices': ['pc5']})['id']
        with subprocess.Popen([agent, 'sync', origin, 'pc5'], env=env, stdout=subprocess.PIPE,
                              stderr=subprocess.PIPE) as proc:
            with listener.accept()[0] as conn:
                assert json.load(conn.makefile()) == {'id': rid, **window}
                conn.sendall(json.dumps({'success': success, 'snapshot': 12}).encode())
            proc.communicate(timeout=10)
            assert (proc.returncode == 0) == success
        assert waves()['waves'][0]['devices'][0]['status'] == ('success' if success else 'failed')

rid = api(rollouts, admin, schedule | {"devices": [names[1]], "ends": int(time.time()) + 2})["id"]
tokens[1] = enroll(names[1])
assert claim(1) is None
time.sleep(2)
assert waves()["final"] and waves()["waves"][0]["devices"][0]["status"] == "expired"
rid = api(rollouts, admin, schedule | {"devices": [names[1]], "starts": window["ends"] - 10})["id"]
assert claim(1) is None
api(profiles, admin, {'revision': 6, 'profiles': json.loads(Path('profiles.example.json').read_text())}, method='PUT')
print('Rollouts: windows, concurrent claims, waves, failure barrier, reports and agent socket passed')
auth(origin + "/auth/logout", session, 403, "POST")
with subscribe() as stream:
    api("/auth/logout", admin, status=204, method="POST")
    assert stream.read() == b""
api(state, admin, status=401)
print("OIDC: required configuration, signed claims, PKCE, session, CSRF and logout passed")
