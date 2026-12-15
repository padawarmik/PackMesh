# Deploy the PackMesh server

The image contains the server and Vite dashboard, not PostgreSQL or the device
agent. No image is published yet. From a clean checkout at the repository root,
build and publish to a registry your cluster can pull from. Replace the example
repository and use a new immutable tag per build.

```sh
repo=registry.example.org/platform/packmesh-server
tag=$(git rev-parse HEAD)
docker build -t "$repo:$tag" .
docker push "$repo:$tag"
```

The runtime runs as UID/GID 10001. Its entrypoint is `packmesh-server`; the
default arguments are `serve 8080`. Outside Helm, run the same image with
`migrate` first and wait for success. Inject secrets at runtime only. Never
publish port 8080 to an external interface.

## Prepare the namespace

Provision PostgreSQL and a `packmesh` namespace separately. Use your secret
manager to provision an **existing Kubernetes Secret** named `packmesh-server`
(or override `existingSecret`) in that namespace. Required keys:

- `DATABASE_URL`: complete PostgreSQL URL with percent-encoded credentials.
  Use `sslmode=verify-full` and a certificate trusted by the image for remote
  connections. The database role needs schema migration and application access;
  scope it to a dedicated database.
- `PACKMESH_ADMIN_TOKEN`: a unique, high-entropy random token. Keep it out of
  Git, Helm values, dashboard builds and shell arguments.

The chart creates no Secrets. If registry authentication is needed, provision
an image pull Secret and set `imagePullSecrets: [{name: registry-credentials}]`.
Restrict access to the namespace and allow only trusted traffic to the pods:
the internal ClusterIP and the proxy-to-pod hop use HTTP on port 8080.

## Helm

```sh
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
The single replica uses `Recreate`, so upgrades cause downtime. Back up the
database first: rolling back the image does not undo migrations. Restart the
Deployment after rotating Secret values; environment variables are read at start.

For a local check, run `kubectl -n packmesh port-forward --address 127.0.0.1 service/packmesh 8080:8080` as one command. In another terminal, run
`curl -fsS http://127.0.0.1:8080/healthz` (the readiness probe) and open
`http://127.0.0.1:8080/` for the dashboard.

## Optional HTTPS ingress

Ingress is off by default. The supplied Ingress targets Traefik with a TLS-only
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

## Argo CD alternative

Use [the example Application](../deploy/argocd/application.yaml) instead of
managing the same release with Helm. Replace the Git URL, commit SHA, image
repository and tag, and adjust the project and namespaces to match your cluster.
Use an Argo CD version supporting `helm.valuesObject`. Provision the namespace,
Secrets and registry access before the first sync. Review the rendered diff and
sync manually; the example does not enable automatic sync or pruning.
