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
grep -Fq "\$version = 'v$version'" "$work/install.ps1"
grep -Fq "https://github.com/padawarmik/PackMesh/releases/download/\$version" "$work/install.ps1"
grep -Fq "Version=\"$version\"" packaging/windows/packmesh.wxs
grep -Fq "($base/packmesh-agent-x64.msi)" "$work/notes.md"
grep -Fq "($base/packmesh-agent_${version}-1_amd64.deb)" "$work/notes.md"
rel=$(awk -F= '/^pkgrel=/{print $2}' packaging/arch/PKGBUILD)
grep -Fq "($base/packmesh-agent-$version-$rel-x86_64.pkg.tar.zst)" "$work/notes.md"
base=https://github.com/padawarmik/PackMesh/releases/latest/download
grep -Fq "$base/install.sh" web/src/main.tsx
grep -Fq "/releases/download/v$version/install.ps1" web/src/windows-install.ts
grep -Fq "PACKMESH_RELEASE_TAG=v$version" "$work/install.sh"
grep -Fq "arch_sha=$(sha256sum packaging/arch/install.sh | cut -d' ' -f1)" "$work/install.sh"
if grep -Fq 'performs a full system upgrade' "$work/notes.md"; then exit 1; fi
# Exercise the generated bootstrap without touching a package manager.
printf 'ID=cachyos\n' > "$work/os-release"
printf '%s\n' 'printf "%s\\n" "$PACKMESH_RELEASE_TAG" "$@" > "$HOME/args"' > "$work/fixture"
fixture_sha=$(sha256sum "$work/fixture" | cut -d' ' -f1)
sed -e 's|/etc/os-release|"$HOME/os-release"|' -e "s/arch_sha=.*/arch_sha=$fixture_sha/" "$work/install.sh" > "$work/bootstrap"
curl() {
    [[ ${!#} == "https://raw.githubusercontent.com/padawarmik/PackMesh/v$version/packaging/arch/install.sh" ]] || exit 1
    cp "$HOME/fixture" "$2"
}
export -f curl
export version
HOME=$work bash "$work/bootstrap" https://mesh.example.org BEAST </dev/null
[[ $(<"$work/args") == "v$version"$'\nhttps://mesh.example.org\nBEAST' ]]
