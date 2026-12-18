"""Offline tests: no GitHub credentials, git checkout or registry required."""

import base64
import io
import os
import unittest
from unittest.mock import MagicMock, patch

import gitops

VALUES = """controllers:
  main:
    defaultContainerOptions:
      image:
        repository: ghcr.io/padawarmik/packmesh-server
        tag: "0.8.0" # preserve
    initContainers:
      migrate:
        args: [migrate]
    containers:
      main:
        args: [serve, '8080']
other: {tag: '0.8.0'}
"""
UPDATED = VALUES.replace('"0.8.0"', '"0.10.0"')


class Pins(unittest.TestCase):
    def test_only_shared_pin_changes(self):
        self.assertEqual(gitops.bump(VALUES, "0.10.0"), UPDATED)
        for version in ("0.10.0", "0.9.9"):
            self.assertEqual(gitops.bump(UPDATED, version), UPDATED)

    def test_fail_closed_on_drift(self):
        for old, new in [("packmesh-server", "another"), ("0.8.0", "latest"),
                         ("tag:", "tag: 1.0.0\n        tag:"), ("migrate:", "missing:"),
                         ("args: [serve", "image: {tag: 1.0.0}\n        args: [serve"),
                         ("args: [migrate]", "image: {repository: other}")]:
            with self.subTest(new=new), self.assertRaises(ValueError):
                gitops.bump(VALUES.replace(old, new, 1), "0.10.0")


BRANCH = "release/packmesh-v0.10.0"
DIGEST = "sha256:" + "a" * 64


class Release(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch.dict(os.environ, GH_TOKEN="app-only", GITHUB_REF_NAME="v0.10.0"))
        self.enterContext(patch("builtins.print"))
        self.pending = []
        self.head = None
        self.pulls: list[dict] = []
        self.writes = []
        self.base = VALUES
        self.changed = UPDATED
        self.registry = self.enterContext(patch.object(gitops, "manifest", return_value=DIGEST))
        self.enterContext(patch.object(gitops, "api", self.api))

    def api(self, path, method="GET", **data):
        if method != "GET":
            self.registry.assert_called_once_with("0.10.0")
            self.writes.append((method, path))
        if path == "git/ref/heads/main":
            return {"object": {"sha": "base"}}
        if path.startswith("contents/") and method == "GET":
            text = {"base": self.base, "new": self.changed}[path.split("=")[1]]
            return {"sha": "blob", "content": base64.b64encode(text.encode()).decode()}
        if path.startswith("pulls?state=open&base=main"):
            return self.pending
        if path.startswith("pulls?"):
            return self.pulls
        if path == f"git/matching-refs/heads/{BRANCH}":
            return [] if not self.head else [{"ref": f"refs/heads/{BRANCH}", "object": {"sha": self.head}}]
        if path == "git/refs" and method == "POST":
            self.assertEqual(data, {"ref": f"refs/heads/{BRANCH}", "sha": "base"})
            self.head = "base"
            return {}
        if path == "contents/values/tools/packmesh.yaml" and method == "PUT":
            self.assertEqual((data["branch"], data["sha"]), (BRANCH, "blob"))
            self.assertEqual(base64.b64decode(data["content"]).decode(), UPDATED)
            self.head = "new"
            return {"commit": {"sha": self.head}}
        if path == "compare/base...new":
            return {"files": [{"filename": gitops.FILE, "status": "modified"}]}
        if path == "pulls" and method == "POST":
            self.assertEqual((data["base"], data["head"]), ("main", BRANCH))
            self.pulls.append({"number": 1, "state": "open", "base": {"ref": "main"},
                               "head": {"ref": BRANCH, "sha": self.head,
                                        "repo": {"full_name": gitops.REPO}}})
            return {"number": 1}
        if path == "pulls/1":
            return self.pulls[0]
        self.fail(path)

    def test_create_once(self):
        gitops.main()
        gitops.main()
        self.assertEqual(self.writes, [("POST", "git/refs"), ("PUT", "contents/" + gitops.FILE),
                                       ("POST", "pulls")])

    def test_resume_after_commit(self):
        self.head = "new"
        gitops.main()
        self.assertEqual(self.writes, [("POST", "pulls")])

    def test_unrelated_branch_change(self):
        self.head = "new"
        self.changed += "# unrelated\n"
        with self.assertRaises(RuntimeError):
            gitops.main()
        self.assertFalse(self.writes)

    def test_missing_image(self):
        self.registry.side_effect = OSError
        with self.assertRaises(OSError):
            gitops.main()
        self.assertFalse(self.writes)

    def test_skip_old_release(self):
        self.base = UPDATED.replace("0.10.0", "1.0.0")
        gitops.main()
        self.assertFalse(self.writes)

    def test_newer_pending_release(self):
        self.pending = [{"head": {"ref": "release/packmesh-v0.11.0",
                                  "repo": {"full_name": gitops.REPO}}}]
        gitops.main()
        self.assertFalse(self.writes)

    def test_closed_pr_stays_closed(self):
        self.pulls = [{"state": "closed"}]
        gitops.main()
        self.assertFalse(self.writes)

    def test_missing_token(self):
        os.environ["GH_TOKEN"] = ""
        with self.assertRaises(ValueError):
            gitops.main()
        self.assertFalse(self.writes)

    def test_bad_ref(self):
        for ref in ("main", "1.0.0", "v1.0.0-rc1", "v01.0.0", "v1.0.0+build"):
            os.environ["GITHUB_REF_NAME"] = ref
            with self.assertRaises(ValueError):
                gitops.main()
        self.registry.assert_not_called()
        self.assertFalse(self.writes)


class Transport(unittest.TestCase):
    @patch.dict(os.environ, GH_TOKEN="app-only")
    @patch.object(gitops, "urlopen")
    def test_public_manifest(self, fetch):
        response = MagicMock()
        response.__enter__.return_value = response
        response.status = 200
        response.headers = {"Docker-Content-Digest": DIGEST}
        fetch.side_effect = [io.BytesIO(b'{"token":"anonymous"}'), response]
        self.assertEqual(gitops.manifest("0.10.0"), DIGEST)
        request = fetch.call_args.args[0]
        self.assertEqual(request.full_url, "https://ghcr.io/v2/padawarmik/packmesh-server/manifests/0.10.0")
        self.assertEqual(request.get_header("Authorization"), "Bearer anonymous")

    @patch.object(gitops.subprocess, "run")
    def test_api_uses_stdin_and_redacts_errors(self, run):
        run.return_value.returncode = 1
        run.return_value.stderr = "private"
        with self.assertRaises(RuntimeError) as error:
            gitops.api("pulls", "POST", body="private")
        command = run.call_args.args[0]
        self.assertEqual(command[:2], ["gh", "api"])
        self.assertIn("repos/padawarmik/argoRepo/pulls", command)
        self.assertNotIn("private", str(command) + str(error.exception))
        self.assertIn("private", run.call_args.kwargs["input"])


if __name__ == "__main__":
    unittest.main()
