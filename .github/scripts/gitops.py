"""Propose a stable PackMesh image after release and image publication.

Run python3 .github/scripts/gitops.py with PyYAML, gh, GITHUB_REF_NAME=vX.Y.Z
and GH_TOKEN (argoRepo-only App installation: contents and pull requests RW).
"""

import base64
import json
import os
import re
import subprocess
import sys
from urllib.request import Request, urlopen

import yaml

REPO = "padawarmik/argoRepo"
FILE = "values/tools/packmesh.yaml"
IMAGE = "padawarmik/packmesh-server"
BASE = "main"
STABLE = r"(?:0|[1-9][0-9]*)(?:\.(?:0|[1-9][0-9]*)){2}"


def version(tag):
    if not re.fullmatch(STABLE, tag):
        raise ValueError("Expected a stable X.Y.Z image tag")
    return tuple(map(int, tag.split(".")))


def mapping(node):
    if not isinstance(node, yaml.MappingNode):
        raise ValueError("Expected a values mapping")
    result = {}
    for key, value in node.value:
        if not isinstance(key, yaml.ScalarNode) or key.value in result or key.value == "<<":
            raise ValueError("Ambiguous values mapping")
        result[key.value] = value
    return result


def pin(text):
    # Use source marks rather than dumping YAML: preserve comments and unrelated values.
    if any(isinstance(token, yaml.AliasToken) for token in yaml.scan(text)):
        raise ValueError("Cannot safely edit aliased values")
    try:
        root = mapping(yaml.compose(text, Loader=yaml.SafeLoader))
        main = mapping(mapping(root["controllers"])["main"])
        image = mapping(mapping(main["defaultContainerOptions"])["image"])
        if image["repository"].value != f"ghcr.io/{IMAGE}" or "digest" in image:
            raise ValueError("Unexpected default image")
        for group, name in (("containers", "main"), ("initContainers", "migrate")):
            container = mapping(mapping(main[group])[name])
            if "image" in container or ("enabled" in container and container["enabled"].value != "true"):
                raise ValueError(f"Expected {name} to inherit the shared image")
        tag = image["tag"]
    except KeyError as exc:
        raise ValueError("Missing PackMesh image or container") from exc
    if not isinstance(tag, yaml.ScalarNode) or tag.style not in (None, "'", '"'):
        raise ValueError("Expected a simple image tag")
    return tag


def bump(text, target):
    tag = pin(text)
    if version(target) <= version(tag.value):
        return text
    quote = tag.style or ""
    updated = text[:tag.start_mark.index] + quote + target + quote + text[tag.end_mark.index:]
    if pin(updated).value != target:
        raise ValueError("Image pin verification failed")
    return updated


def manifest(target):
    # Never send the GitHub App credential to the registry.
    url = f"https://ghcr.io/token?service=ghcr.io&scope=repository:{IMAGE}:pull"
    with urlopen(url, timeout=30) as response:
        token = json.load(response)["token"]
    request = Request(f"https://ghcr.io/v2/{IMAGE}/manifests/{target}", method="HEAD", headers={
        "Authorization": f"Bearer {token}",
        "Accept": "application/vnd.oci.image.index.v1+json, application/vnd.oci.image.manifest.v1+json, "
                  "application/vnd.docker.distribution.manifest.list.v2+json, "
                  "application/vnd.docker.distribution.manifest.v2+json",
    })
    with urlopen(request, timeout=30) as response:
        digest = response.headers.get("Docker-Content-Digest", "")
        if response.status != 200 or not re.fullmatch(r"sha256:[0-9a-f]{64}", digest):
            raise RuntimeError("Cannot confirm GHCR manifest digest")
        return digest


def api(path, method="GET", **data):
    command = ["gh", "api", "--hostname", "github.com", "--method", method, f"repos/{REPO}/{path}"]
    if data:
        command.extend(["--input", "-"])
    result = subprocess.run(command, input=json.dumps(data) if data else None,
                            text=True, capture_output=True, timeout=60)
    if result.returncode:
        raise RuntimeError(f"GitHub {method} {path.split('?')[0]} failed")
    return json.loads(result.stdout)


def values(sha):
    item = api(f"contents/{FILE}?ref={sha}")
    return base64.b64decode(item["content"]).decode(), item["sha"]


def branch_sha(branch):
    refs = api(f"git/matching-refs/heads/{branch}")
    return next((r["object"]["sha"] for r in refs if r["ref"] == f"refs/heads/{branch}"), None)


def newer_pending(target):
    page = 1
    while True:
        pulls = api(f"pulls?state=open&base={BASE}&per_page=100&page={page}")
        for pr in pulls:
            head = pr["head"]
            if (head.get("repo") or {}).get("full_name") != REPO:
                continue
            match = re.fullmatch(f"release/packmesh-v({STABLE})", head["ref"])
            if match and version(match[1]) > version(target):
                return True
        if len(pulls) < 100:
            return False
        page += 1


def main():
    ref = os.environ.get("GITHUB_REF_NAME", "")
    if not re.fullmatch("v" + STABLE, ref):
        raise ValueError("Expected GITHUB_REF_NAME=vX.Y.Z")
    if not os.environ.get("GH_TOKEN", "").strip():
        raise ValueError("GH_TOKEN is required")
    target = ref[1:]
    branch = f"release/packmesh-{ref}"
    base = api(f"git/ref/heads/{BASE}")["object"]["sha"]
    original, blob = values(base)
    updated = bump(original, target)
    if updated == original:
        print("PackMesh is already pinned to this release or newer.")
        return

    pulls = api(f"pulls?state=all&head=padawarmik:{branch}")
    if pulls and pulls[0]["state"] == "closed":
        print("A PR for this release was already closed; not recreating it.")
        return
    if newer_pending(target):
        print("A newer PackMesh release PR is already open.")
        return
    digest = manifest(target)
    title = f"chore(packmesh): deploy {ref}"
    head = branch_sha(branch)
    if head is None and not pulls:
        api("git/refs", "POST", ref=f"refs/heads/{branch}", sha=base)
        head = branch_sha(branch)
    if not head:
        raise RuntimeError("Missing release branch")
    if head == base and not pulls:
        commit = api(f"contents/{FILE}", "PUT", branch=branch, message=title, sha=blob,
                     content=base64.b64encode(updated.encode()).decode())
        head = commit["commit"]["sha"]

    # Recover interrupted attempts only if the entire proposed diff is expected.
    files = api(f"compare/{base}...{head}")["files"]
    if (len(files) != 1 or files[0]["filename"] != FILE or files[0]["status"] != "modified"
            or values(head)[0] != updated or branch_sha(branch) != head):
        raise RuntimeError("Unexpected release branch contents; refusing to proceed")
    if api(f"git/ref/heads/{BASE}")["object"]["sha"] != base:
        raise RuntimeError("Base changed; retry with the current pin")
    if not pulls:
        if newer_pending(target):
            print("A newer PackMesh release PR opened during preparation.")
            return
        body = (f"Update the server and migration init container to `ghcr.io/{IMAGE}:{target}`.\n\n"
                f"Verified manifest: `{digest}`. Review migrations and allow for Recreate downtime.\n\n"
                f"https://github.com/padawarmik/PackMesh/releases/tag/{ref}")
        pulls = [api("pulls", "POST", head=branch, base=BASE, title=title, body=body)]
    number = pulls[0]["number"]
    pr = api(f"pulls/{number}")
    if (pr["state"] != "open" or pr["base"]["ref"] != BASE or pr["head"]["ref"] != branch
            or pr["head"]["sha"] != head or pr["head"]["repo"]["full_name"] != REPO):
        raise RuntimeError("PR verification failed")
    print(f"https://github.com/{REPO}/pull/{number}")


if __name__ == "__main__":
    if len(sys.argv) != 1:
        sys.exit("Expected no arguments")
    try:
        main()
    except RuntimeError as error:
        sys.exit(str(error))
    except (OSError, subprocess.SubprocessError, KeyError, ValueError, yaml.YAMLError) as error:
        # Never print values, registry credentials or gh response bodies.
        sys.exit(f"GitOps verification failed ({type(error).__name__})")
