#!/usr/bin/env bash
# Run from the repository root in rust:1-bookworm (amd64).
set -euo pipefail
[[ $(dpkg --print-architecture) == amd64 && $(getconf GNU_LIBC_VERSION) == 'glibc 2.36' ]] || {
    echo 'Build on Debian Bookworm amd64.' >&2; exit 1;
}
out=${1:-target/debian}
mkdir -p "$out"
cargo build --locked --release --bin packmesh-agent
cargo build --locked --release --manifest-path agent-gui/Cargo.toml
id=$(cargo pkgid --locked -p packmesh)
version=${id##*@}
[[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
root=$(mktemp -d)
trap 'rm -rf -- "$root"' EXIT
chmod 755 "$root"
arch=packaging/arch
units=$root/usr/lib/systemd
install -Dm755 -t "$root/usr/bin" "${CARGO_TARGET_DIR:-target}/release/packmesh-agent" "$arch/packmesh-setup" \
    "${CARGO_TARGET_DIR:-agent-gui/target}/release/packmesh-gui"
install -Dm644 -t "$root/usr/share/applications" "$arch/packmesh.desktop"
install -Dm644 -t "$root/etc/xdg/autostart" "$arch/packmesh-tray.desktop"
install -Dm644 -t "$root/usr/share/icons/hicolor/scalable/apps" "$arch/packmesh.svg"
strip --strip-unneeded "$root/usr/bin/packmesh-agent"
sed -i 's/Arch package installation through the local installer for wheel users/APT package installation through the local installer for sudo group members/' "$root/usr/bin/packmesh-setup"
install -Dm644 -t "$units/user" "$arch/packmesh-agent.service" "$arch/packmesh-agent.timer"
install -Dm644 -t "$units/system" "$arch/packmesh-install.socket" "$arch/packmesh-install@.service"
sed -i 's/^SocketGroup=wheel$/SocketGroup=sudo/' "$units/system/packmesh-install.socket"
printf '\n[Install]\nWantedBy=sockets.target\n' >> "$units/system/packmesh-install.socket"
sed -i 's/official Arch packages/APT packages/' "$units/system/packmesh-install@.service"
install -Dm755 -t "$root/DEBIAN" packaging/debian/{postinst,prerm,postrm}
cat > "$root/DEBIAN/control" <<EOF
Package: packmesh-agent
Version: $version-1
Architecture: amd64
Section: admin
Priority: optional
Maintainer: PackMesh maintainers <padawarmik@users.noreply.github.com>
Homepage: https://github.com/padawarmik/PackMesh
Depends: libc6 (>= 2.36), libgcc-s1, apt, bash, coreutils, ca-certificates, curl, gnupg, sudo, systemd, init-system-helpers, libpam-systemd
Suggests: flatpak, libgl1, libegl1, libxkbcommon0, libxkbcommon-x11-0, libwayland-client0, libxcursor1, libxi6, xdg-utils, libnotify-bin
Description: PackMesh Linux agent, desktop app, pairing wizard and per-user sync timer
EOF
dpkg-deb --root-owner-group --build "$root" "$out/"
