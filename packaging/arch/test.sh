#!/usr/bin/env bash
set -euo pipefail
root=$(cd "$(dirname "$0")/../.." && pwd)
version=$(sed -n 's/^version = "\([^"]*\)"/\1/p' "$root/Cargo.toml" | head -1)
pkgver=$(sed -n 's/^pkgver=//p' "$root/packaging/arch/PKGBUILD")
pkgrel=$(sed -n 's/^pkgrel=//p' "$root/packaging/arch/PKGBUILD")
epoch=$(sed -n 's/^epoch=//p' "$root/packaging/arch/PKGBUILD")
[[ $version == 0.1.0 && $pkgver == "$version" && $epoch -ge 1 && $pkgrel -ge 1 ]]
old=0.1.0.r306acf1
new="$epoch:$pkgver"
result=$(/usr/sbin/vercmp "$old" "$new")
[[ $result -lt 0 ]]
printf 'PASS version=%s pkgrel=%s vercmp(%s,%s)=%s\n' "$version" "$pkgrel" "$old" "$new" "$result"
