#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
deb=$(realpath "${1:?expected a .deb}")
root=$(mktemp -d)
trap 'rm -rf -- "$root"' EXIT
version=$(sed -n 's/^version = "\(.*\)"$/\1/p' Cargo.toml)
[[ ${deb##*/} == packmesh-agent_"$version"-1_amd64.deb ]]
[[ $(dpkg-deb -f "$deb" Package) == packmesh-agent ]]
[[ $(dpkg-deb -f "$deb" Version) == "$version-1" ]]
[[ $(dpkg-deb -f "$deb" Architecture) == amd64 ]]
dpkg-deb -R "$deb" "$root"
for script in postinst prerm postrm; do
    test -x "$root/DEBIAN/$script"
    sh -n "$root/DEBIAN/$script"
done
units=$root/usr/lib/systemd
for unit in packmesh-agent.service packmesh-agent.timer; do
    cmp "packaging/arch/$unit" "$units/user/$unit"
done
grep -Fxq 'SocketGroup=sudo' "$units/system/packmesh-install.socket"
grep -Fxq 'SocketMode=0660' "$units/system/packmesh-install.socket"
grep -Fxq 'WantedBy=sockets.target' "$units/system/packmesh-install.socket"
grep -Fxq 'ExecStart=/usr/bin/packmesh-agent install-request' "$units/system/packmesh-install@.service"
# Exercise Debian's real enablement logic against an extracted tree only.
export DPKG_ROOT=$root
export DPKG_MAINTSCRIPT_PACKAGE=packmesh-agent
deb-systemd-helper --quiet was-enabled packmesh-install.socket
deb-systemd-helper enable packmesh-install.socket
test -L "$root/etc/systemd/system/sockets.target.wants/packmesh-install.socket"
deb-systemd-helper purge packmesh-install.socket
test ! -L "$root/etc/systemd/system/sockets.target.wants/packmesh-install.socket"
test ! -e "$root/usr/share/packmesh/pacman.conf"
test -x "$root/usr/bin/packmesh-setup"
bash -n "$root/usr/bin/packmesh-setup"
grep -q 'sudo group members' "$root/usr/bin/packmesh-setup"
ldd "$root/usr/bin/packmesh-agent"
# The desktop app loads its display libraries at run time, so servers need none.
! ldd "$root/usr/bin/packmesh-gui" | grep -E 'not found|libGL|libwayland|libX11'
[[ $("$root/usr/bin/packmesh-gui" --version) == "packmesh-gui $version" ]]
test -s "$root/usr/share/applications/packmesh.desktop"
test -s "$root/usr/share/icons/hicolor/scalable/apps/packmesh.svg"
if "$root/usr/bin/packmesh-agent" invalid-command >"$root/log" 2>&1; then exit 1; fi
grep -qi 'usage' "$root/log"
