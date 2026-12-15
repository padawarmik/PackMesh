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
unset PACKMESH_BIND PACKMESH_WEB_DIR
"$server" migrate
"$server" migrate
# Keep the runtime and publishing role unable to modify historical snapshots.
docker exec "$db" psql -v ON_ERROR_STOP=1 -U postgres -c '
    CREATE ROLE packmesh LOGIN;
    GRANT SELECT, INSERT ON profile_revisions TO packmesh;
    GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO packmesh;
    GRANT SELECT, INSERT, UPDATE, DELETE ON device_access TO packmesh;' >/dev/null
export DATABASE_URL="postgresql://packmesh@localhost/postgres?host=$work/socket&sslmode=disable"
export PACKMESH_ADMIN_TOKEN
PACKMESH_ADMIN_TOKEN=$(openssl rand -hex 32)
"$server" serve 0 >"$work/address" &
pid=$!
for _ in {1..100}; do
    if [[ -s $work/address ]]; then break; fi
    sleep 0.1
done
read -r address <"$work/address"
python3 tests/fleet.py "$address"
# Simulate a missing migration after startup. Do not mistake storage failure for an empty fleet.
docker exec "$db" psql -U postgres -c 'DROP TABLE device_access' >/dev/null
[[ $(curl --noproxy '*' -s -o /dev/null -w '%{http_code}' "http://$address/healthz") == 503 ]]
