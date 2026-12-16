"""Print a new stable release tag, or nothing for non-release pushes."""
import re
import subprocess
import sys
import tomllib
from pathlib import Path


def stable(version):
    if re.fullmatch(r"(?:0|[1-9][0-9]*)(?:\.(?:0|[1-9][0-9]*)){2}", version):
        return tuple(map(int, version.split(".")))
    return ()


def advances(previous, version):
    if not isinstance(previous, str):
        return False
    base, plus, build = previous.partition("+")
    core, dash, prerelease = base.partition("-")
    if plus and not re.fullmatch(r"[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*", build):
        return False
    if dash:
        for part in prerelease.split("."):
            if not re.fullmatch(r"[0-9A-Za-z-]+", part):
                return False
            if part.isdigit() and len(part) > 1 and part.startswith("0"):
                return False
    prior = stable(core)
    # The candidate is always stable, so only a prerelease can lose a tie.
    return bool(prior) and (version > prior or (version == prior and bool(dash)))


def candidate(previous, current, tags):
    version = stable(current)
    if not version or not advances(previous, version):
        return None
    if any(stable(tag[1:]) >= version for tag in tags if tag.startswith("v")):
        return None
    return f"v{current}"


def git(*args):
    return subprocess.check_output(["git", *args], text=True)


if __name__ == "__main__":
    previous = tomllib.loads(git("show", f"{sys.argv[1]}:Cargo.toml"))["package"]["version"]
    package = tomllib.loads(Path("Cargo.toml").read_text())["package"]
    tag = candidate(previous, package["version"], git("tag", "-l", "v*").splitlines())
    if tag:
        locked = tomllib.loads(Path("Cargo.lock").read_text())["package"]
        pkgbuild = Path("packaging/arch/PKGBUILD").read_text().splitlines()
        versions = [p["version"] for p in locked if p["name"] == package["name"]]
        if versions != [package["version"]] or f'pkgver={package["version"]}' not in pkgbuild:
            sys.exit("Cargo.toml, Cargo.lock and PKGBUILD versions must match")
        print(tag)
