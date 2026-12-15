#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
export HOME=$work
conf=$work/pacman.conf
printf '[options]\nArchitecture = auto\nSigLevel = Required TrustAll\n' > "$conf"
log=$work/actions
fingerprint=1153E6C17239FDBD4D37627FF00879426E21ADC1
pacman-conf() { command pacman-conf -c "$conf" "$@"; }
curl() { printf 'fixture' > "$2"; }
gpg() { printf 'fpr:::::::::%s:\n' "$expected"; }
sudo() {
    echo "$*" >> "$log"
    case $1 in
        tee) cat >> "$conf" ;;
        pacman-key|pacman) return 0 ;;
        *) return 1 ;;
    esac
}
packmesh-setup() { echo setup >> "$log"; }
export -f pacman-conf curl gpg sudo packmesh-setup
export log conf expected=wrong
[[ -f install.sh ]] || { echo 'Missing installer'; exit 1; }
if bash install.sh; then exit 1; fi
[[ ! -e $log ]]
export expected=$fingerprint
bash install.sh
grep -qx 'pacman -Syu --needed packmesh/packmesh-agent' "$log"
grep -qx setup "$log"
mkdir -p "$HOME/.config/packmesh"
touch "$HOME/.config/packmesh/agent.env"
bash install.sh
[[ $(grep -cx setup "$log") == 1 && $(grep -c '^tee ' "$log") == 1 ]]
printf 'SigLevel = Never\n' >> "$conf"
if bash install.sh; then exit 1; fi
[[ $(grep -c '^pacman ' "$log") == 2 ]]
echo 'PASS: fingerprint, install, pairing, rerun, unsafe repository'
