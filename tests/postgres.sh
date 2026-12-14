#!/usr/bin/env bash
# Exercise the compiled binaries against an isolated, disposable database.
set -euo pipefail
work=$(mktemp -d)
cleanup() {
    if [[ -n ${pid:-} ]]; then kill "$pid" 2>/dev/null || true; wait "$pid" || true; fi
    if [[ -n ${db:-} ]]; then docker stop -t 10 "$db" >/dev/null; docker rm -v "$db" >/dev/null; fi
    rm -rf -- "$work"
}
pid=''
db=''
trap cleanup EXIT
POSTGRES_PASSWORD=$(openssl rand -hex 32)
export POSTGRES_PASSWORD
# Keep the server off the network; only the private parent can access the socket.
mkdir -m 1777 "$work/socket"
db=$(docker run -d --network none -e POSTGRES_PASSWORD \
    -v "$work/socket:/var/run/postgresql" postgres:17.7-alpine postgres -c listen_addresses=)
export DATABASE_URL="postgresql://postgres:${POSTGRES_PASSWORD}@localhost/postgres?host=$work/socket&sslmode=disable"
unset POSTGRES_PASSWORD
for _ in {1..60}; do
    [[ $(docker inspect -f '{{.State.Running}}' "$db") == true ]] || exit 1
    if docker exec "$db" sh -c '[ "$(cat /proc/1/comm)" = postgres ] && pg_isready -U postgres' >/dev/null; then break; fi
    sleep 1
done
server=target/debug/packmesh-server
agent=target/debug/packmesh-agent
"$server" migrate
"$server" migrate
"$server" serve 0 >"$work/address" &
pid=$!
for _ in {1..100}; do
    if [[ -s $work/address ]]; then break; fi
    sleep 0.1
done
read -r address <"$work/address"
preview() { env -u DATABASE_URL "$agent" "$address" "$1" tests/installed.txt; }
[[ $(curl -s -o /dev/null -w '%{http_code}' "http://$address/v1/devices/laptop/packages") == 404 ]]
[[ $("$server" publish profiles.example.json) == 1 ]]
[[ $(preview laptop) == '["firefox","mpv"]' ]]
jq '.devices.work = .devices.laptop | del(.devices.laptop) | .devices.work.include = ["vim"]' profiles.example.json >"$work/new.json"
[[ $("$server" publish "$work/new.json") == 2 ]]
[[ $(preview work) == '["firefox","vim"]' ]]
[[ $(curl -s -o /dev/null -w '%{http_code}' "http://$address/v1/devices/laptop/packages") == 404 ]]
jq 'del(.groups.base)' profiles.example.json >"$work/bad.json"
if "$server" publish "$work/bad.json" 2>/dev/null; then exit 1; fi
[[ $(preview work) == '["firefox","vim"]' ]]
"$server" export 1 >"$work/old.json"
diff <(jq -S . profiles.example.json) <(jq -S . "$work/old.json")
[[ $("$server" publish "$work/old.json") == 3 ]]
[[ $(preview laptop) == '["firefox","mpv"]' ]]
printf 'PostgreSQL migration, device changes, validation and rollback passed.\n'
