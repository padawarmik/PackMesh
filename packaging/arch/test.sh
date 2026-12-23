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
grep -qx "version = \"$version\"" "$root/agent-gui/Cargo.toml" || { echo 'agent-gui version mismatch'; exit 1; }
cd "$root/packaging/arch"
cmp packmesh.svg "$root/web/public/favicon.svg"
grep -qx 'NoNewPrivileges=yes' packmesh-agent.service
grep -qx 'SocketGroup=wheel' packmesh-install.socket
grep -qx 'SocketMode=0660' packmesh-install.socket
grep -qx 'ExecStart=/usr/bin/packmesh-agent install-request' packmesh-install@.service
# Package lifecycle must work on upgrade and skip inactive system managers.
(
    source packmesh-agent.install
    systemctl() { printf '%s\n' "$*"; }
    if [[ -d /run/systemd/system ]]; then
        [[ $(post_upgrade 0.3.0-1 0.2.1-1) == $'daemon-reload\nstart packmesh-install.socket' ]]
        [[ $(pre_remove) == 'stop packmesh-install.socket' ]]
    else
        [[ -z $(post_install) && -z $(pre_remove) ]]
    fi
)
