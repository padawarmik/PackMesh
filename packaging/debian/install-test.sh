#!/usr/bin/env bash
# Run unprivileged with an actual .deb; no network, package manager or pairing.
set -euo pipefail
(( EUID != 0 ))
cd "$(dirname "$0")/../.."
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
export HOME=$work GNUPGHOME=$work/gpg PATH=$work:$PATH
mkdir -m700 "$GNUPGHOME" "$work/assets"
deb=${1##*/}
args=()
if [[ $deb =~ ^packmesh-agent_([0-9.]+)~rc\.([0-9]+)-1_amd64\.deb$ ]]; then
    args=(--channel beta --version "${BASH_REMATCH[1]}-rc.${BASH_REMATCH[2]}")
fi
cp "$1" "$work/assets/"
cp packaging/arch/install.sh "$work/assets/install.sh"
grep -Fxq "$(grep '^fingerprint=' packaging/arch/install.sh)" packaging/install.sh
gpg --batch --generate-key <<'EOF'
%no-protection
Key-Type: eddsa
Key-Curve: ed25519
Key-Usage: sign
Name-Real: PackMesh Test
Expire-Date: 0
%commit
EOF
pin=$(gpg --list-keys --with-colons | awk -F: '$1=="fpr" {print $10}')
gpg --armor --export "$pin" > "$work/assets/packmesh-signing-key.asc"
gpg --batch --detach-sign "$work/assets/$deb"
(cd "$work/assets" && sha256sum ./*.deb* > SHA256SUMS)
cat > "$work/curl" <<'EOF'
#!/bin/bash
set -eu
url=${!#}
cp "$HOME/assets/${url##*/}" "$2"
EOF
cat > "$work/sudo" <<'EOF'
#!/bin/bash
echo "$*" >> "$HOME/calls"
[[ $* == 'apt-get --no-remove install '* && -f $4 && ! -v FAIL_APT ]]
EOF
dpkg-deb -x "$1" "$work/root"
cp "$work/root/usr/bin/packmesh-setup" "$work/"
cat > "$work/packmesh-agent" <<'EOF'
#!/bin/bash
[[ $* == 'pair https://mesh.example.org laptop' ]] || exit 1
mkdir -p "$HOME/.config/packmesh"
echo setup >> "$HOME/calls"
EOF
cat > "$work/systemctl" <<'EOF'
#!/bin/bash
echo "$*" >> "$HOME/units"
EOF
chmod +x "$work/"{sudo,curl,packmesh-agent,systemctl}
# Substitute fixtures only in a private copy. Production has no pin/OS override.
sed 's|/etc/os-release|"$HOME/os-release"|' packaging/install.sh > "$work/install"
printf 'ID=linuxmint\nID_LIKE="ubuntu debian"\n' > "$work/os-release"
if bash "$work/install" "${args[@]}"; then exit 1; fi
[[ ! -e $work/calls ]]
sed -i "s/^fingerprint=.*/fingerprint=$pin/" "$work/install"
printf 'https://mesh.example.org\nlaptop\n' | bash "$work/install" "${args[@]}"
[[ $(tail -1 "$work/calls") == setup ]]
grep -Fxq -- '--user enable --now packmesh-agent.timer' "$HOME/units"
grep -Fxq -- '--user start packmesh-agent.service' "$HOME/units"
grep -Fxq PACKMESH_DEVICE=laptop "$HOME/.config/packmesh/agent.env"
: > "$work/calls"
bash "$work/install" "${args[@]}"
[[ $(wc -l < "$work/calls") == 1 ]]
rm "$HOME/.config/packmesh/agent.env"
if FAIL_APT=1 bash "$work/install" "${args[@]}"; then exit 1; fi
[[ $(wc -l < "$work/calls") == 2 ]]
rm "$work/calls"
printf tampered >> "$work/assets/$deb"
(cd "$work/assets" && sha256sum ./*.deb* > SHA256SUMS)
if bash "$work/install" "${args[@]}"; then exit 1; fi
[[ ! -e $work/calls ]]
printf 'ID=fedora\n' > "$work/os-release"
if bash "$work/install"; then exit 1; fi
printf 'ID=cachyos\nID_LIKE=arch\n' > "$work/os-release"
# Stop the genuine Arch installer at its first prerequisite.
if bash "$work/install" > "$work/log" 2>&1; then exit 1; fi
grep -Fxq 'Missing command: pacman' "$work/log"
[[ ! -e $work/calls ]]
