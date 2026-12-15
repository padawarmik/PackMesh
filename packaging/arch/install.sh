#!/usr/bin/env bash
set -euo pipefail
fail() { printf '%s\n' "$1" >&2; exit 1; }
(( EUID != 0 )) || fail 'Run as your regular user, without sudo.'
[[ $(uname -m) == x86_64 ]] || fail 'Only x86_64 is supported.'
for cmd in pacman pacman-conf pacman-key sudo curl gpg; do
    command -v "$cmd" >/dev/null || fail "Missing command: $cmd"
done
url=https://github.com/padawarmik/PackMesh/releases/latest/download
fingerprint=1153E6C17239FDBD4D37627FF00879426E21ADC1
check_repo() {
    [[ $(pacman-conf -r packmesh Server) == "$url" &&
       $(pacman-conf -r packmesh SigLevel) == $'PackageRequired\nPackageTrustedOnly\nDatabaseRequired\nDatabaseTrustedOnly' ]] ||
        fail 'Unexpected [packmesh] server or signature policy. Check /etc/pacman.conf.'
}
repos=$(pacman-conf --repo-list)
if grep -qx packmesh <<< "$repos"; then check_repo; fi
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
key=$work/packmesh.asc
curl -fsSLo "$key" --proto '=https' --proto-redir '=https' "$url/packmesh-signing-key.asc"
actual=$(gpg --homedir "$work" --batch --show-keys --with-colons "$key" | awk -F: '$1=="fpr" {print $10}')
[[ $actual == "$fingerprint" ]] || fail 'Unexpected PackMesh signing key.'
echo 'Trusting the PackMesh signing key and enabling its repository for a full system upgrade.'
sudo pacman-key --add "$key"
sudo pacman-key --lsign-key "$fingerprint"
if ! grep -qx packmesh <<< "$repos"; then
    printf '\n[packmesh]\nSigLevel = Required TrustedOnly\nServer = %s\n' "$url" | sudo tee -a /etc/pacman.conf >/dev/null
fi
check_repo
sudo pacman -Syu --needed packmesh/packmesh-agent
if [[ -e $HOME/.config/packmesh/agent.env ]]; then
    echo 'Keeping existing configuration.'
else
    packmesh-setup
fi
