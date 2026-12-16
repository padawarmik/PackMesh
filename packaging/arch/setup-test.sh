#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
packmesh-agent() { [[ $1 == pair ]]; }
systemctl() { :; }
export -f packmesh-agent systemctl
for reply in '' n y; do
    export HOME="$work/home-$reply"
    mkdir -p "$HOME/.config/packmesh"
    printf 'https://mesh.example.org\nlaptop\n%s\n' "$reply" | bash packmesh-setup
    cfg=$HOME/.config/packmesh/agent.env
    if [[ $reply == y ]]; then
        grep -qx PACKMESH_REPORT_INVENTORY=1 "$cfg"
    elif grep -q PACKMESH_REPORT_INVENTORY "$cfg"; then
        exit 1
    fi
done
echo 'PASS: inventory requires explicit consent'
