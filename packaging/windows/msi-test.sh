#!/usr/bin/env bash
set -euo pipefail
work=$(mktemp -d 'msi test.XXXXXXXX')
trap 'rm -rf -- "$work"' EXIT
for name in agent installer poll gui; do
    printf 'fixture: %s\n' "$name" > "$work/packmesh-$name.exe"
done
bash packaging/windows/build-msi.sh "$work"
msi="$work/packmesh-agent-x64.msi"
msiinfo suminfo "$msi" | grep 'Template: x64;'
msiinfo export "$msi" Property | tr -d '\r' | grep -Fx $'ProductVersion\t0.18.0'
msiinfo export "$msi" Property | tr -d '\r' | grep -Fx $'ALLUSERS\t1'
msiinfo export "$msi" Directory | tr -d '\r' | grep -Fx $'PackMeshDir\tProgramFiles64Folder\tPackMesh'
msiinfo export "$msi" InstallExecuteSequence | tr -d '\r' | grep -Fx $'RemoveExistingProducts\t\t1501'
msiinfo export "$msi" Shortcut | grep -F 'packmesh-gui.exe'
msiinfo export "$msi" Registry | grep -F 'CurrentVersion\Run' | grep -F '"[PackMeshDir]packmesh-gui.exe" --tray-auto'
msiinfo export "$msi" LaunchCondition | grep 'DOWNGRADE'
msiextract -C "$work/out" "$msi"
[[ $(find "$work/out" -type f | wc -l) == 4 ]]
for exe in "$work"/*.exe; do
    cmp "$exe" "$work/out/PackMesh/${exe##*/}"
done
: > "$work/packmesh-poll.exe"
if bash packaging/windows/build-msi.sh "$work"; then
    echo 'Accepted empty executable' >&2
    exit 1
fi
