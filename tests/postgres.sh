#!/usr/bin/env bash
# Exercise the compiled binaries against an isolated, disposable database.
set -euo pipefail
work=$(mktemp -d)
cleanup() {
    if [[ -n $idp ]]; then kill "$idp" 2>/dev/null || true; wait "$idp" || true; fi
    if [[ -n ${pid:-} ]]; then kill "$pid" 2>/dev/null || true; wait "$pid" || true; fi
    if [[ -n ${db:-} ]]; then docker stop -t 10 "$db" >/dev/null; docker rm -v "$db" >/dev/null; fi
    rm -rf -- "$work"
}
pid=''
idp=''
db=''
trap cleanup EXIT
POSTGRES_PASSWORD=$(openssl rand -hex 32)
export POSTGRES_PASSWORD
# Keep the server off the network; only the private parent can access the socket.
mkdir -m 1777 "$work/socket"
db=$(docker run -d --network none -e POSTGRES_PASSWORD \
    -v "$work/socket:/var/run/postgresql" "${POSTGRES_IMAGE:-postgres:17.7-alpine}" postgres -c listen_addresses=)
export DATABASE_URL="postgresql://postgres:${POSTGRES_PASSWORD}@localhost/postgres?host=$work/socket&sslmode=disable"
unset POSTGRES_PASSWORD
for _ in {1..60}; do
    [[ $(docker inspect -f '{{.State.Running}}' "$db") == true ]] || exit 1
    if docker exec "$db" sh -c '[ "$(cat /proc/1/comm)" = postgres ] && pg_isready -U postgres' >/dev/null; then break; fi
    sleep 1
done
server=target/debug/packmesh-server
unset PACKMESH_BIND PACKMESH_WEB_DIR
export PACKMESH_WEB_DIR=$work/web
mkdir -p "$PACKMESH_WEB_DIR/assets"
echo '<!doctype html>' >"$PACKMESH_WEB_DIR/index.html"
echo '//' >"$PACKMESH_WEB_DIR/assets/index-test.js"
cp web/public/404.html web/public/favicon.svg "$PACKMESH_WEB_DIR/"
if [[ ${BROWSER_TEST:-} == 1 ]]; then PACKMESH_WEB_DIR=web/dist; fi
"$server" migrate
"$server" migrate
# Keep the runtime and publishing role unable to modify historical snapshots.
docker exec "$db" psql -v ON_ERROR_STOP=1 -U postgres -c '
    CREATE ROLE packmesh LOGIN;
    GRANT SELECT, INSERT, UPDATE ON operations TO packmesh;
    GRANT SELECT, INSERT ON profile_revisions TO packmesh;
    GRANT SELECT, INSERT, UPDATE ON rollout_targets TO packmesh;
    GRANT SELECT, INSERT ON package_changes TO packmesh;
    GRANT SELECT, INSERT, UPDATE, DELETE ON mcp_tokens TO packmesh;
    GRANT SELECT, INSERT, UPDATE, DELETE ON agent_problems TO packmesh;
    GRANT SELECT, INSERT, DELETE ON notifications TO packmesh;
    GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO packmesh;
    GRANT SELECT, INSERT, UPDATE, DELETE ON device_access TO packmesh;' >/dev/null
export DATABASE_URL="postgresql://packmesh@localhost/postgres?host=$work/socket&sslmode=disable"
export PACKMESH_ADMIN_TOKEN
PACKMESH_ADMIN_TOKEN=$(openssl rand -hex 32)
# Keep a legacy token in the environment to verify that it cannot authorize requests.
port=$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1])')
export PACKMESH_METRICS_PORT
PACKMESH_METRICS_PORT=$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1])')
export PACKMESH_OIDC_ADMIN_GROUP=operators PACKMESH_OIDC_VIEWER_GROUP=readers
export PACKMESH_PUBLIC_URL="http://127.0.0.1:$port"
export PACKMESH_OIDC_CLIENT_ID=packmesh-test PACKMESH_OIDC_ADMIN_SUBJECTS=test-admin
export PACKMESH_OIDC_CLIENT_SECRET PACKMESH_OIDC_ISSUER
PACKMESH_OIDC_CLIENT_SECRET=$(openssl rand -hex 32)
env -u DATABASE_URL -u PACKMESH_ADMIN_TOKEN node tests/issuer.mjs >"$work/issuer" &
idp=$!
for _ in {1..100}; do
    if [[ -s $work/issuer ]]; then break; fi
    sleep 0.1
done
read -r PACKMESH_OIDC_ISSUER <"$work/issuer"
# tests/fleet.py listens here later. Until then messages must wait, not get lost.
NTFY_PORT=$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1])')
export NTFY_PORT PACKMESH_NTFY_URL="http://127.0.0.1:$NTFY_PORT/fleet" PACKMESH_NTFY_TEST_INTERVAL=1
# The same for the vulnerability data of Debian and Ubuntu.
CVE_PORT=$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1])')
export CVE_PORT PACKMESH_CVE_TEST_URL="http://127.0.0.1:$CVE_PORT"
export PACKMESH_NTFY_TOKEN
PACKMESH_NTFY_TOKEN=$(openssl rand -hex 16)
export PACKMESH_ROLLOUT_SIGNING_KEY
PACKMESH_ROLLOUT_SIGNING_KEY=$(openssl rand -hex 32)
"$server" serve "$port" >"$work/address" &
pid=$!
for _ in {1..100}; do
    if [[ -s $work/address ]]; then break; fi
    sleep 0.1
done
read -r address <"$work/address"
python3 tests/fleet.py "$address" "$db"
# The partial index must keep matching the dashboard query as actions are added.
# This table is tiny, so fresh statistics favor the primary key. Hide it: the
# check is whether the index is usable, not which one the planner prefers here.
actions=$(grep -o "action IN ([^)]*)" src/bin/fleet/mod.rs)
docker exec "$db" psql -v ON_ERROR_STOP=1 -U postgres -c 'ANALYZE operations' -c BEGIN \
    -c 'ALTER TABLE operations DROP CONSTRAINT operations_pkey CASCADE' \
    -c 'SET LOCAL enable_seqscan=off' -c 'SET LOCAL enable_bitmapscan=off' \
    -c "EXPLAIN SELECT id FROM operations
    WHERE device='laptop' AND $actions ORDER BY id DESC LIMIT 1" -c ROLLBACK | grep 'using latest_sync'
docker exec "$db" psql -v ON_ERROR_STOP=1 -U postgres -c BEGIN \
    -c 'ALTER TABLE operations DROP CONSTRAINT operations_pkey CASCADE' -c 'DROP INDEX latest_sync' \
    -c 'SET LOCAL enable_seqscan=off' -c 'SET LOCAL enable_bitmapscan=off' \
    -c "EXPLAIN SELECT id FROM operations
    WHERE device='laptop' AND action='remove' ORDER BY id DESC LIMIT 1" -c ROLLBACK | grep 'using latest_removal'
# Exercise the starter migration twice against an existing fleet, then roll back.
{
    printf 'BEGIN; CREATE TEMP TABLE baseline AS SELECT count(*) AS n FROM profile_revisions;\n'
    cat migrations/0007_starter_groups.sql migrations/0007_starter_groups.sql
    cat <<'SQL'
DO $$
DECLARE
    original jsonb := (SELECT profiles FROM profile_revisions ORDER BY revision DESC OFFSET 1 LIMIT 1);
    seeded jsonb := (SELECT profiles FROM profile_revisions ORDER BY revision DESC LIMIT 1);
BEGIN
    ASSERT (SELECT count(*) FROM profile_revisions) = (SELECT n + 1 FROM baseline);
    ASSERT seeded @> original AND seeded->'devices' = original->'devices';
    ASSERT seeded->'groups'->'base' = original->'groups'->'base';
    ASSERT seeded->'groups' ?& ARRAY['base','server','desktop','development','devops','networking','media','gaming'];
END $$;
ROLLBACK;
SQL
} | docker exec -i "$db" psql -v ON_ERROR_STOP=1 -U postgres >/dev/null
# Token scopes: a write token keeps all its rights, a read token gains none.
{
    echo 'BEGIN; ALTER TABLE mcp_tokens DROP COLUMN scopes; DELETE FROM mcp_tokens;'
    echo "INSERT INTO mcp_tokens(name,token_hash,write,created_by,expires_at)
        VALUES('r','r',false,'t',now()),('w','w',true,'t',now());"
    cat migrations/0027_mcp_token_scopes.sql
    cat <<'SQL'
DO $$
BEGIN
    ASSERT (SELECT scopes FROM mcp_tokens WHERE name='r') = '{}';
    ASSERT (SELECT scopes FROM mcp_tokens WHERE name='w') = '{diagnose,sync,profiles,mode}';
END $$;
ROLLBACK;
SQL
} | docker exec -i "$db" psql -v ON_ERROR_STOP=1 -U postgres >/dev/null
# Devices skipped after a failure in an older rollout must not start now. The others still can.
{
    echo 'BEGIN; DELETE FROM rollout_targets; ALTER TABLE rollout_targets DROP CONSTRAINT rollout_targets_state_check,
        ADD CONSTRAINT rollout_targets_state_check CHECK (true);'
    echo "INSERT INTO rollout_targets(rollout,starts,ends,wave,name,enrollment,state)
        VALUES(1,1,2,1,'a','','failed'),(1,1,2,2,'b','','pending'),(2,1,2,1,'c','','success'),(2,1,2,2,'d','','pending');"
    cat migrations/0028_independent_upgrades.sql
    cat <<'SQL'
DO $$
BEGIN
    ASSERT (SELECT string_agg(state, ',' ORDER BY name) FROM rollout_targets) = 'failed,canceled,success,pending';
END $$;
ROLLBACK;
SQL
} | docker exec -i "$db" psql -v ON_ERROR_STOP=1 -U postgres >/dev/null
# Simulate a missing migration after startup. Do not mistake storage failure for an empty fleet.
docker exec "$db" psql -U postgres -c 'DROP TABLE device_access' >/dev/null
[[ $(curl --noproxy '*' -s -o /dev/null -w '%{http_code}' "http://$address/healthz") == 503 ]]
