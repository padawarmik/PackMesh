#!/usr/bin/env bash
# Stage the two bootstraps and the introduction to GitHub's generated notes.
set -euo pipefail
out=$1
repo=$2
version=$(awk -F'"' '/^version = /{print $2;exit}' Cargo.toml)
rel=$(awk -F= '/^pkgrel=/{print $2}' packaging/arch/PKGBUILD)
base="https://github.com/$repo/releases/download/v$version"
mkdir -p "$out"
sed "s|unset PACKMESH_RELEASE_TAG|export PACKMESH_RELEASE_TAG=v$version|;s|/PackMesh/main/packaging/arch|/PackMesh/v$version/packaging/arch|;s|/releases/latest/download|/releases/download/v$version|" packaging/install.sh > "$out/install.sh"
cp packaging/windows/setup.ps1 "$out/install.ps1"
cat > "$out/notes.md" <<EOF
## Download the agent (x64)

| Platform | Start here | Native package |
| --- | --- | --- |
| Windows | [install.ps1]($base/install.ps1) · [Setup instructions](https://github.com/$repo/tree/v$version/packaging/windows) | [MSI]($base/packmesh-agent-x64.msi) |
| Arch / CachyOS | [install.sh]($base/install.sh) | [Pacman]($base/packmesh-agent-$version-$rel-x86_64.pkg.tar.zst) |
| Debian / Ubuntu | [install.sh]($base/install.sh) | [DEB]($base/packmesh-agent_${version}-1_amd64.deb) |

Use the Windows script for service configuration and pairing. On Linux, use the dashboard command to install or repair the agent and enable background sync without a system upgrade.

[Checksums]($base/SHA256SUMS) · [Signing key]($base/packmesh-signing-key.asc) · Windows setup verifies the [MSI signature]($base/packmesh-agent-x64.msi.rsa) with .NET. Use the dashboard command to verify install.ps1. OpenPGP .sig files remain available.

Signing fingerprint: 1153E6C17239FDBD4D37627FF00879426E21ADC1

EOF
