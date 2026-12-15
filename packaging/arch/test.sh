#!/usr/bin/env bash
set -euo pipefail
root=$(cd "$(dirname "$0")/../.." && pwd)
version=$(sed -n 's/^version = "\([^"]*\)"/\1/p' "$root/Cargo.toml" | head -1)
lock=$(grep -A1 '^name = "packmesh"$' "$root/Cargo.lock" | sed -n 's/^version = "\(.*\)"/\1/p')
pkgver=$(sed -n 's/^pkgver=//p' "$root/packaging/arch/PKGBUILD")
pkgrel=$(sed -n 's/^pkgrel=//p' "$root/packaging/arch/PKGBUILD")
[[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "not SemVer: $version"; exit 1; }
[[ $lock == "$version" && $pkgver == "$version" && $pkgrel -ge 1 ]] || { echo "version mismatch: Cargo=$version lock=$lock pkgver=$pkgver pkgrel=$pkgrel"; exit 1; }
! grep -q '^epoch=' "$root/packaging/arch/PKGBUILD" || { echo 'epoch breaks GitHub Release asset names (":")'; exit 1; }
# The pre-release local build must upgrade cleanly with pacman -Syu.
old=0.1.0.r306acf1-1
result=$(vercmp "$old" "$pkgver-$pkgrel")
[[ $result -lt 0 ]] || { echo "vercmp $old $pkgver-$pkgrel = $result"; exit 1; }
printf 'PASS version=%s pkgrel=%s vercmp(%s,%s-%s)=%s\n' "$version" "$pkgrel" "$old" "$pkgver" "$pkgrel" "$result"
