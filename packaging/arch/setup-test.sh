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
export -f packmesh-agent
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
echo 'PASS: installer target, interactive setup, provisioning failures and retries'
