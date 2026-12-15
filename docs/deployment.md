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

All six keys are mandatory for the server. There are no fallback values.
Keep credentials out of Git, Helm values, frontend builds and shell arguments.

The chart creates no Secrets. If registry authentication is needed, provision
an image pull Secret and set `imagePullSecrets: [{name: registry-credentials}]`.
Restrict access to the namespace and allow only trusted traffic to the pods:
the internal ClusterIP and the proxy-to-pod hop use HTTP on port 8080.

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
and sign everyone out. Back up the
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
The Secure, HttpOnly session cookie grants admin access for at most one hour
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
