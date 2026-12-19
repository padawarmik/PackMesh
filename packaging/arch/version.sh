#!/usr/bin/env bash
set -euo pipefail
root=$(cd "$(dirname "$0")/../.." && pwd)
version=$(sed -n 's/^version = "\([^"]*\)"/\1/p' "$root/Cargo.toml" | head -1)
lock=$(grep -A1 '^name = "packmesh"$' "$root/Cargo.lock" | sed -n 's/^version = "\(.*\)"/\1/p')
pkgver=$(sed -n 's/^pkgver=//p' "$root/packaging/arch/PKGBUILD")
pkgrel=$(sed -n 's/^pkgrel=//p' "$root/packaging/arch/PKGBUILD")
number='(0|[1-9][0-9]*)'
pattern="^$number\.$number\.$number(-rc\.[1-9][0-9]*)?$"
[[ $version =~ $pattern ]] || { echo "Unsupported release version: $version" >&2; exit 1; }
[[ $lock == "$version" && $pkgver == "${version/-rc./rc}" && $pkgrel =~ ^[1-9][0-9]*$ ]] || {
    echo "version mismatch: Cargo=$version lock=$lock pkgver=$pkgver pkgrel=$pkgrel" >&2; exit 1;
}
if [[ $version == *-rc.* && $pkgrel != 1 ]]; then
    echo 'Beta installs require pkgrel=1; increment the RC number instead.' >&2
    exit 1
fi
if (( $# )) && [[ $1 != "v$version" ]]; then
    echo "Tag $1 does not match Cargo v$version" >&2; exit 1
fi
! grep -q '^epoch=' "$root/packaging/arch/PKGBUILD" || { echo 'epoch breaks GitHub Release asset names (":")'; exit 1; }
printf '%s\n' "$version"
