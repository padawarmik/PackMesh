#!/usr/bin/env bash
# No network, root commands, real keyrings, package manager or setup.
set -euo pipefail
cd "$(dirname "$0")"
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
export HOME=$work TMPDIR=$work log=$work/actions
unset PACKMESH_RELEASE_TAG
export base=https://github.com/padawarmik/PackMesh/releases/latest/download
export pin=1153E6C17239FDBD4D37627FF00879426E21ADC1
export pkg=packmesh-agent-1.2.3-1-x86_64.pkg.tar.zst
export expected='packmesh-agent 1.2.3-1 x86_64'
uname() { echo x86_64; }
pacman-conf() { echo forbidden >> "$log"; return 1; }
pacman-key() { echo forbidden >> "$log"; return 1; }
curl() {
    local url=${!#} dest=$3
    [[ $1 == --disable && $2 == -fsSLo && $url == "$base/${dest##*/}" &&
       $dest == "$TMPDIR"/*/* && $(stat -c %a "${dest%/*}") == 700 ]] || exit 1
    case ${dest##*/} in
        SHA256SUMS) printf '%064d  ./%s\n' 0 "${asset-$pkg}" > "$dest" ;;
        packmesh-signing-key.asc|"$pkg"|"$pkg.sig") echo fixture > "$dest" ;;
        *) exit 1 ;;
    esac
}
gpg() {
    [[ $1 == --no-options && $2 == --homedir && $(stat -c %a "$3") == 700 && " $* " == *' --no-auto-key-retrieve '* ]] || exit 1
    case " $* " in
        *' --show-keys '*) echo "fpr:::::::::${key_pin-$pin}:" ;;
        *' --import '*) touch "$3/imported" ;;
        *' --import-ownertrust '*) grep -Fxq "$pin:6:" || exit 1; touch "$3/trusted" ;;
        *' --check-trustdb '*) [[ -f $3/trusted ]] || exit 1 ;;
        *' --verify '*)
            [[ -f $3/imported && ${!#} == */"$pkg" && -f ${!#}.sig && ! -v bad_sig ]] || exit 1
            if [[ $3 == */gnupg ]]; then [[ $* == *"--assert-signer $pin"* ]] || exit 1; return 0; fi
            echo '[GNUPG:] NEWSIG'
            echo "[GNUPG:] VALIDSIG $pin date time 0 4 0 22 8 00 ${signer-$pin}"
            echo verified >> "$log" ;;
        *) exit 1 ;;
    esac
}
pacman() {
    [[ $1 == --config && -f $2 && $3 == --gpgdir && -f $4/imported ]] || exit 1
    [[ $(grep -c '^\[' "$2") == 1 ]] || exit 1
    grep -Fxq 'LocalFileSigLevel = Required TrustedOnly' "$2" || exit 1
    local config=$2 ring=$4
    grep -Fxq no-auto-key-retrieve "$ring/gpg.conf" || exit 1
    [[ $(umask) == 0022 ]] || exit 1
    shift 4
    case $1 in
        -Q) [[ ! -v query_error ]] || exit 1; cat "$HOME/db" ;;
        -Up) grep -qx verified "$log" && [[ $* == "-Up --print-format %n %v %a -- "*/"$pkg" ]] || exit 1
             echo "${plan-$expected}" ;;
        -U)
            [[ $ring == "$HOME/etc/packmesh/gnupg" && -f $ring/trusted && $* == "-U --noconfirm -- "*/"$pkg" && $# == 4 ]] || exit 1
            grep -Fxq 'Operation = Remove' "${config%/*}/hooks/00-packmesh.hook" || exit 1
            if [[ -s $HOME/db ]]; then
                grep -Fxq 'Exec = /usr/bin/test -d /var/lib/pacman/local/packmesh-agent-1.2.2-1' "${config%/*}/hooks/01-version.hook" || exit 1
            else
                grep -Fxq 'Operation = Upgrade' "${config%/*}/hooks/00-packmesh.hook" || exit 1
            fi
            echo install >> "$log"
            [[ ! -v install_error ]] || exit 1
            if [[ ! -v unchanged ]]; then echo 'packmesh-agent 1.2.3-1' > "$HOME/db"; fi ;;
        *) exit 1 ;;
    esac
}
vercmp() {
    case $1 in
        1.2.2-1) echo -1 ;;
        1.2.3-1) echo 0 ;;
        1.2.4-1) echo 1 ;;
        *) exit 1 ;;
    esac
}
sudo() {
    echo sudo >> "$log"
    [[ $1 == bash && $2 == -s && $3 == -- ]] || exit 1
    shift
    bash "$@"
}
packmesh-setup() { echo "setup:$#:$*" >> "$log"; }
export -f uname pacman-conf pacman-key curl gpg pacman vercmp sudo packmesh-setup
# Exercise the privileged script unprivileged against a disposable directory.
mkdir "$work/etc"
sed -e "s|/etc/packmesh|$work/etc/packmesh|g" -e "s/\^0:7/^$(id -u):7/" -e "s/0:700/$(id -u):700/g" install.sh > "$work/install"
: > "$HOME/db"
bash "$work/install"
[[ $(grep -E '^(install|setup|forbidden)' "$log") == $'install\nsetup:0:' ]]
[[ -f $work/etc/packmesh/gnupg/trusted ]]

reject() {
    : > "$log"
    if bash "$work/install" "$@" > "$work/output" 2>&1; then echo "Unexpected success: $*"; exit 1; fi
    if grep -Eq '^(forbidden|install|setup:)' "$log"; then exit 1; fi
}
reject one
reject one two three
PACKMESH_RELEASE_TAG=../v1.2.3 reject
[[ ! -s $log ]]
export base=https://github.com/padawarmik/PackMesh/releases/download/v1.2.3 PACKMESH_RELEASE_TAG=v1.2.3
asset=packmesh-agent-1.2.2-1-x86_64.pkg.tar.zst reject
key_pin=wrong reject
bad_sig=1 reject
signer=wrong reject
asset=packmesh-agent-1.2.3-0-x86_64.pkg.tar.zst reject
asset=packmesh-agent-1.2.3-1-aarch64.pkg.tar.zst reject
asset="$pkg"$'\n0000  ./'"$pkg" reject
[[ ! -s $log ]]
mkdir -p "$HOME/.config/packmesh"
touch "$HOME/.config/packmesh/agent.env"
bash "$work/install" https://mesh.example.org laptop
[[ $(grep -E '^(install|setup|forbidden)' "$log") == 'setup:2:https://mesh.example.org laptop' ]]

for plan in 'other 1.2.3-1 x86_64' 'packmesh-agent 1.2.4-1 x86_64' 'packmesh-agent 1.2.3-1 any' "$expected"$'\nother 1 any'; do
    export plan
    reject
done
unset plan
query_error=1 reject
echo 'packmesh-agent 1.2.4-1' > "$HOME/db"
reject
grep -q 'Refusing to downgrade' "$work/output"
ring=$work/etc/packmesh/gnupg
chmod 777 "$ring"
reject
chmod 700 "$ring"
mv "$ring" "$work/original"
ln -s "$work/original" "$ring"
reject
unlink "$ring"
mv "$work/original" "$ring"
echo 'packmesh-agent 1.2.2-1' > "$HOME/db"
for failure in install_error unchanged; do
    : > "$log"
    if env "$failure=1" bash "$work/install" > "$work/output" 2>&1; then exit 1; fi
    grep -qx install "$log"
    if grep -q '^setup:' "$log"; then exit 1; fi
done
: > "$log"
bash "$work/install"
[[ $(grep -E '^(install|setup|forbidden)' "$log") == $'install\nsetup:0:' ]]
[[ -z $(find "$work" -mindepth 1 -name 'install.*' -type d -o -name 'tmp.*') ]]
echo 'PASS: signed Arch bootstrap, isolated keyring, upgrade guards, setup and rerun'
