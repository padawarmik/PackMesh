#!/usr/bin/env bash
set -euo pipefail
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
version=$(awk -F'"' '/^version = /{print $2;exit}' Cargo.toml)
base="https://github.com/padawarmik/PackMesh/releases/download/v$version"
bash packaging/downloads.sh "$work" padawarmik/PackMesh
for file in install.sh install.ps1; do
    test -s "$work/$file"
    grep -Fq "($base/$file)" "$work/notes.md"
done
bash -n "$work/install.sh"
grep -Fq "$base" "$work/install.sh"
grep -Fq "$base" "$work/install.ps1"
grep -Fq "Version=\"$version\"" packaging/windows/packmesh.wxs
grep -Fq "($base/packmesh-agent-x64.msi)" "$work/notes.md"
grep -Fq "($base/packmesh-agent_${version}-1_amd64.deb)" "$work/notes.md"
rel=$(awk -F= '/^pkgrel=/{print $2}' packaging/arch/PKGBUILD)
grep -Fq "($base/packmesh-agent-$version-$rel-x86_64.pkg.tar.zst)" "$work/notes.md"
base=https://github.com/padawarmik/PackMesh/releases/latest/download
grep -Fq "$base/install.sh" web/src/main.tsx
grep -Fq "$base/install.ps1" web/src/main.tsx
