#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
cmp packmesh-agent.timer ../../deploy/systemd/packmesh-agent.timer
grep -Fxq 'OnUnitActiveSec=30s' packmesh-agent.timer
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
export HOME=$work
packmesh-agent() {
    [[ $* == 'provision https://mesh.example.org laptop' && ! -v FAIL_PROVISION ]] || exit 1
    echo called >> "$HOME/calls"
}
systemctl() { [[ $* == '--user show-environment' && ! -v NO_SESSION ]]; }
loginctl() {
    case $1 in
        show-user) if [[ -e $HOME/linger ]]; then echo yes; else return 1; fi ;;
        enable-linger) [[ $2 == "$EUID" ]] && : > "$HOME/linger" ;;
    esac
}
export -f packmesh-agent systemctl loginctl
output=$(printf 'https://mesh.example.org\nlaptop\n' | bash packmesh-setup)
[[ $output == *'installed package'* ]]
mkdir -p "$HOME/.config/packmesh"
printf '# existing\n' > "$HOME/.config/packmesh/agent.env"
bash packmesh-setup https://mesh.example.org laptop </dev/null
[[ $(<"$HOME/.config/packmesh/agent.env") == '# existing' ]]
if FAIL_PROVISION=1 bash packmesh-setup https://mesh.example.org laptop; then exit 1; fi
for args in 'https://mesh.example.org' 'http://mesh.example.org laptop' 'https://mesh.example.org ../bad'; do
    if bash packmesh-setup $args </dev/null; then exit 1; fi
done
[[ $(wc -l < "$HOME/calls") == 2 ]]
# A missing session is reported before the pairing code is used.
if output=$(NO_SESSION=1 bash packmesh-setup https://mesh.example.org laptop 2>&1 </dev/null); then exit 1; fi
[[ $output == *'enable-linger'* && $(wc -l < "$HOME/calls") == 2 ]]
# The question needs a terminal, so piped input is never taken for an answer.
[[ ! -e $HOME/linger ]]
python3 - <<'EOF'
import os, pty
pid, terminal = pty.fork()
if pid == 0:
    os.execvp('bash', ['bash', 'packmesh-setup', 'https://mesh.example.org', 'laptop'])
output = b''
while b'[y/N]' not in output:
    output += os.read(terminal, 4096)
os.write(terminal, b'y\n')
assert os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1]) == 0
EOF
[[ -e $HOME/linger && $(wc -l < "$HOME/calls") == 3 ]]
output=$(bash packmesh-setup https://mesh.example.org laptop </dev/null)
[[ $output != *'sign out'* ]]
echo 'PASS: installer target, interactive setup, provisioning failures, retries and sign-out behavior'
