# Deploy the PackMesh server

The image contains the server and Vite dashboard, not PostgreSQL or the device
agent. CI publishes `ghcr.io/padawarmik/packmesh-server`
(`.github/workflows/publish.yml`):

| Git ref | Image tags |
|---|---|
| push to `main` | `main`, full commit SHA |
| stable tag `vX.Y.Z` (must equal `Cargo.toml`) | `X.Y.Z`, full SHA, plus `X.Y` and `latest` only when it is the highest release in that line / overall |
| prerelease tag `vX.Y.Z-rc.N` | `X.Y.Z-rc.N`, full SHA; never `X.Y` or `latest` |

Tagging an older patch never moves `X.Y`/`latest` back. The same rule picks the
GitHub Release marked "latest" for the Arch package. The rules live in
`.github/scripts/image-tags.sh`; `image-tags-test.sh` covers them, and pull
requests build the image with the release tags they would get, without pushing.

The runtime runs as UID/GID 10001. Its entrypoint is `packmesh-server`; the
default arguments are `serve 8080`. Outside Helm, run the same image with
`migrate` first and wait for success. Inject secrets at runtime only. Never
publish port 8080 to an external interface.

## Configure OpenID Connect

Choose one public HTTPS origin, e.g. `https://fleet.example.org`. Register a
confidential web client with your identity provider. Set the redirect URI to
**exactly** `PACKMESH_PUBLIC_URL` followed by `/auth/callback`, e.g.
`https://fleet.example.org/auth/callback`. Do not add a trailing slash or use
wildcards. Enable the authorization code flow with S256 PKCE, `openid` scope,
`client_secret_basic` token endpoint authentication and RS256 ID token signing.
Allow the server to reach discovery, token and signing-key endpoints over
trusted HTTPS. The browser must be able to reach the authorization endpoint.

On upgrade, configure the client and populate the Secret before switching
images. Static admin tokens no longer grant access. Remove the obsolete token
from the Secret and retire it. Agents keep their own device credentials.

## Prepare the namespace

Provision PostgreSQL and a `packmesh` namespace separately. Use your secret
manager to provision an **existing Kubernetes Secret** named `packmesh-server`
(or override `existingSecret`) in that namespace. Required keys:

- `DATABASE_URL`: complete PostgreSQL URL with percent-encoded credentials.
  Use `sslmode=verify-full` and a certificate trusted by the image for remote
  connections. The database role needs schema migration and application access;
  scope it to a dedicated database.
- `PACKMESH_PUBLIC_URL`: absolute HTTPS origin matching the ingress, with no
  path, trailing slash, query or fragment.
- `PACKMESH_OIDC_ISSUER`: exact HTTPS issuer URL used for discovery, not the
  discovery document URL.
- `PACKMESH_OIDC_CLIENT_ID`: registered confidential client ID.
- `PACKMESH_OIDC_CLIENT_SECRET`: its client secret.
- `PACKMESH_OIDC_ADMIN_SUBJECTS`: comma-separated allowlist of exact `sub`
  claims. Obtain the subjects for this client from the provider; they may be
  client-specific. Do not substitute emails, group names or wildcards.

The server requests the `openid` and `profile` scopes. The dashboard shows the
`name`, `preferred_username` or `email` claim from the signed ID token, or the
`sub` value when none is present. These claims never affect access.

For Pocket ID roles set Helm `groupRoles: true` and supply
`PACKMESH_OIDC_ADMIN_GROUP` and `PACKMESH_OIDC_VIEWER_GROUP` **instead of**
`PACKMESH_OIDC_ADMIN_SUBJECTS`. Configure the `groups` scope and a string-array
`groups` claim in the signed ID token. Names must be distinct and exact. Admin
wins if both match. Neither group means no access; the subject list cannot
bypass group checks. Viewers can read the entire fleet, including inventory,
profile files and revisions. Only admins can publish, issue codes, revoke access
or queue syncs. Without group configuration the existing subject list is required.
Keep credentials out of Git, Helm values, frontend builds and shell arguments.

The chart creates no Secrets. If registry authentication is needed, provision
an image pull Secret and set `imagePullSecrets: [{name: registry-credentials}]`.
Restrict access to the namespace and allow only trusted traffic to the pods:
the internal ClusterIP and the proxy-to-pod hop use HTTP on port 8080.

## Operations and metrics (0.4.0)

Package history needs migration 0020. If runtime and migration roles differ,
grant the runtime role SELECT and INSERT on `package_changes` and USAGE on its
identity sequence. AI agent access needs migration 0022 and its
[grants](mcp.md#security); `/healthz` fails without them.
Agent problems (0.18.0) need migration 0023 and SELECT, INSERT, UPDATE and DELETE
on `agent_problems`. [Notifications](notifications.md) (0.19.0) need migration
0024 and SELECT, INSERT and DELETE on `notifications`, even when they are off.
Server 0.22.0 needs migrations 0025 and 0026. They only add columns, so there are no new
grants and an older server still works with the migrated database.
Migration 0029 (0.26.0) adds columns for application configs, without new grants.
Migration 0027 adds [token scopes](mcp.md#security) in the same way. Run it before
the server that needs it starts; `/healthz` fails without it.

Upgrade the server before agents. Run migration 0009; if runtime and migration
roles differ, grant the runtime role SELECT, INSERT and UPDATE on `operations`
and USAGE on its identity sequence. History loads 50
operations at a time and leaves out successful scheduled syncs by default.
The server keeps operation rows for audit and failure counts. Use one replica
for session storage and SSE. Disable proxy buffering and the response time limit on
`/v1/admin/events`. The stream sends a comment every 10 seconds, which only helps
against idle timeouts. Envoy, for example, ends any response after 15 seconds unless
the route sets `timeout: 0s` (`timeouts.request: 0s` in an HTTPRoute).

Only scrape `http://packmesh:9090/metrics` inside the cluster (Service port
`metrics`; standalone override `PACKMESH_METRICS_PORT`). There is no ingress
or HTTPRoute to this unauthenticated listener. Restrict it to Prometheus with
NetworkPolicy before rollout. Keep public routes on `http` only. Paired devices
export `packmesh_device_missing_packages`, `packmesh_device_sync_interval_seconds`,
`packmesh_device_apply_failures_total` and `packmesh_device_info` (mode and
agent version from the last report, `unknown` when absent). Never-reported
devices omit the timestamp so they cannot trigger this offline condition:

```promql
time() - packmesh_device_last_report_timestamp_seconds > 2 * packmesh_device_sync_interval_seconds
```

From server 0.23.0 `packmesh_device_group` has one series with the value 1 for each
group of a device in the current profile. Use it to skip machines that are often off:

```promql
(time() - packmesh_device_last_report_timestamp_seconds > 2 * packmesh_device_sync_interval_seconds)
  unless on (device) packmesh_device_group{group="desktop"}
```

Alert on `increase(packmesh_device_apply_failures_total[30m]) > 0`. The counter
counts failed operations, not individual packages or HTTP attempts.

## Helm

Pin an exact release in production; `latest`, `X.Y` and `main` move:

```yaml
image:
  repository: ghcr.io/padawarmik/packmesh-server
  tag: "0.1.1"   # or the full commit SHA for a main build
```

Or on the command line:

```sh
repo=ghcr.io/padawarmik/packmesh-server
tag=0.1.1
chart=deploy/helm/packmesh
helm lint --strict "$chart"
helm template packmesh "$chart" -n packmesh \
  --set-string image.repository="$repo",image.tag="$tag"
# After reviewing the output:
helm upgrade --install packmesh "$chart" -n packmesh --wait \
  --set-string image.repository="$repo",image.tag="$tag"
```

The default image is deliberately non-resolvable. Each new pod runs `migrate`
as an init container with only `DATABASE_URL`. Failure blocks startup; inspect
`kubectl -n packmesh logs deployment/packmesh -c migrate` before retrying.
Keep one replica: sessions are in memory. `Recreate` upgrades cause downtime
and sign everyone out. On SIGTERM the server finishes open requests for up to
5 seconds, then exits. Storage failures return 503 and log the source location
with an SQLSTATE or error kind, never connection settings or row values. Back up the
database first: rolling back the image does not undo migrations. Restart the
Deployment after changing any Secret value (including the allowlist); environment variables are read at start.

For a local check, run `kubectl -n packmesh port-forward --address 127.0.0.1 service/packmesh 8080:8080` as one command. In another terminal, run
`curl -fsS http://127.0.0.1:8080/healthz` (the readiness probe). This checks
schema access, not OIDC. Use the public HTTPS origin for browser login.

## HTTPS ingress

The chart defaults to no Ingress. Provide your own HTTPS proxy or enable the
chart Ingress before signing in. The supplied Ingress targets Traefik with a TLS-only
`websecure` entry point. Provision a matching TLS Secret in the same namespace,
configure DNS, and expose **only TCP 443** at the edge. Do not rely on an HTTP
redirect to protect credentials. Add these values to Helm or Argo CD:

```yaml
ingress:
  enabled: true
  className: traefik
  host: fleet.example.org
  tlsSecretName: fleet-tls
```

Use a class handled by that Traefik controller. Other controllers may ignore
its TLS annotations; leave ingress disabled unless HTTPS-only routing is enforced.
Verify that `curl -fsS https://fleet.example.org/healthz` succeeds with normal
certificate verification and that port 80 is unreachable before sending tokens.

Route `/` including `/auth/*` unchanged. Disable logging of query strings
(the callback contains a code), cookies, authorization headers and request or
response bodies. Open `https://fleet.example.org/auth/login` and verify that an
allowlisted user returns to the dashboard and an unlisted account cannot enter.
The Secure, HttpOnly session cookie grants the assigned role for at most one hour
or until the ID token expires, whichever comes first. `POST /auth/logout`
ends only the PackMesh session; the provider may still sign the user back in.

## Argo CD alternative

Use [the example Application](../deploy/argocd/application.yaml) instead of
managing the same release with Helm. Replace the Git URL, commit SHA, image
repository and tag, and adjust the project and namespaces to match your cluster.
The example enables Traefik ingress: replace the host and TLS Secret name or
turn it off if using your own HTTPS proxy. Use an Argo CD version supporting `helm.valuesObject`. Provision the namespace,
Secrets and registry access before the first sync. Review the rendered diff and
sync manually; the example does not enable automatic sync or pruning.
