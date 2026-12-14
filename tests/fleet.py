"""Exercise the local server against the disposable DB created in postgres.sh."""
import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import build_opener, ProxyHandler, Request

origin = "http://" + sys.argv[1]
http = build_opener(ProxyHandler({}))
admin = os.environ["PACKMESH_ADMIN_TOKEN"]
server = "target/debug/packmesh-server"


def api(path, token=None, body=None, status=200, method=None):
    headers = {"Content-Type": "application/json"}
    if token:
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
for value in (None, "too-short"):
    env = os.environ.copy()
    env.pop("PACKMESH_ADMIN_TOKEN")
    if value:
        env["PACKMESH_ADMIN_TOKEN"] = value
    failure = subprocess.run([server, "serve", "0"], env=env, capture_output=True, timeout=5)
    assert failure.returncode and b"PACKMESH_ADMIN_TOKEN" in failure.stderr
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
token = api("/v1/pair", body=credentials)["token"]
api("/v1/pair", body=credentials, status=401)
api(state, token, status=401)
api("/v1/devices/desktop/plan", token, status=401)
assert api(device + "/packages", token) == ["firefox", "git", "mpv"]
plan = api(device + "/plan", token)
assert plan["revision"] == 1 and not plan["files"]
api(device + "/report", token, {"revision": 1, "missing": ["unexpected"]}, 400)
api(device + "/report", token, {"revision": 1, "missing": ["git"]}, 204)
laptop = next(d for d in api(state, admin)["devices"] if d["name"] == "laptop")
assert laptop["missing"] == ["git"] and laptop["last_seen"] and laptop["paired"]
updated = api(state, admin)["profiles"]
updated["devices"]["laptop"].update(include=["vim"], files={"editor": "set number"})
change = {"revision": 1, "profiles": updated}
assert api(profiles, admin, change, method="PUT")["revision"] == 2
api(profiles, admin, change, 409, "PUT")
api(device + "/report", token, {"revision": 1, "missing": []}, 409)
assert api(device + "/plan", token)["files"] == {"editor": "set number"}
assert api(device + "/packages", token) == ["firefox", "git", "vim"]
assert api("/v1/admin/revisions/1", admin) == original
assert api(state, admin)["history"] == [2, 1]
updated["groups"].pop("base")
change["revision"] = 2
api(profiles, admin, change, 400, "PUT")
assert api(state, admin)["revision"] == 2
pending = api(pair, admin, {})["code"]
api(pair.removesuffix("/pair"), admin, status=204, method="DELETE")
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
    pacman.write_text('#!/bin/sh\n[ "$*" = -Qq ] || exit 1\necho git\n')
    pacman.chmod(0o700)
    env = {"HOME": tmp, "PATH": tmp}
    agent = "target/debug/packmesh-agent"
    code = api(pair, admin, {})["code"]
    subprocess.run([agent, "pair", origin, "laptop"], input=code.encode(), env=env, check=True)
    sync = [agent, "sync", origin, "laptop"]
    assert json.loads(subprocess.check_output(sync, env=env)) == ["firefox", "mpv"]
    report = next(d for d in api(state, admin)["devices"] if d["name"] == "laptop")
    assert report["revision"] == 5 and report["missing"] == ["firefox", "mpv"]
    api(pair.removesuffix("/pair"), admin, status=204, method="DELETE")
    assert subprocess.run(sync, env=env, capture_output=True).returncode != 0
print("Fleet API and agent: auth, pairing, reporting, revocation, validation and restore passed")
