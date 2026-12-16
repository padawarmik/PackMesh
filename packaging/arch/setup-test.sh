#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
cmp packmesh-agent.timer ../../deploy/systemd/packmesh-agent.timer
grep -Fxq 'OnUnitActiveSec=15min' packmesh-agent.timer
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
packmesh-agent() { [[ $1 == pair ]]; }
systemctl() { :; }
export -f packmesh-agent systemctl
export HOME="$work/home"
mkdir -p "$HOME/.config/packmesh"
output=$(printf 'https://mesh.example.org\nlaptop\n' | bash packmesh-setup)
[[ $output == *'installed package'* ]]
[[ $(<"$HOME/.config/packmesh/agent.env") == $'PACKMESH_URL=https://mesh.example.org\nPACKMESH_DEVICE=laptop' ]]
echo 'PASS: automatic inventory disclosed without extra settings'
