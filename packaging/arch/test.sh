#!/usr/bin/env bash
set -euo pipefail
root=$(cd "$(dirname "$0")/../.." && pwd)
version=$(bash "$root/packaging/arch/version.sh" "$@")
pkgver=$(sed -n 's/^pkgver=//p' "$root/packaging/arch/PKGBUILD")
pkgrel=$(sed -n 's/^pkgrel=//p' "$root/packaging/arch/PKGBUILD")
# The pre-release local build must upgrade cleanly with pacman -Syu.
old=0.1.0.r306acf1-1
result=$(vercmp "$old" "$pkgver-$pkgrel")
[[ $result -lt 0 ]] || { echo "vercmp $old $pkgver-$pkgrel = $result"; exit 1; }
printf 'PASS version=%s pkgrel=%s vercmp(%s,%s-%s)=%s\n' "$version" "$pkgrel" "$old" "$pkgver" "$pkgrel" "$result"
cd "$root/packaging/arch"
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
