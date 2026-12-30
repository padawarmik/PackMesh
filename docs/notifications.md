# Notifications through ntfy (0.19.0+)

The server can push messages to a topic of [ntfy](https://ntfy.sh), hosted or your own.

## Set up

1. Choose a topic. On a public server anyone who knows its name can read it, so
   use a long random name or a protected topic.
2. Set these variables on the server and restart it. Helm reads optional keys of
   the same names from `existingSecret`.

| Variable | Value |
| --- | --- |
| `PACKMESH_NTFY_URL` | Server and topic, like `https://ntfy.example.org/packmesh` |
| `PACKMESH_NTFY_TOKEN` | Access token with write permission, for a protected topic |

3. Allow the server to reach that address. Use plain HTTP only inside a trusted
   network, because it exposes the token.
4. In the dashboard, open **Notifications (ntfy)** at the bottom of the sidebar
   (administrators only) and send a test.

## What is sent

| Message | When | Also when it ends |
| --- | --- | --- |
| Stopped reporting | No report for an hour from a device in the `server` group. Other devices may be off | yes |
| Agent problems | The same problem, such as a failed agent update, occurred at least twice and is still current | yes |
| Packages still missing | A device in Auto mode reports the same profile package missing for at least a day (0.22.0+). Failed installations count; time without reports or in another mode does not. AUR packages are included, because Auto never installs them | no |
| Critical vulnerabilities | A new critical CVE on Arch, one with a published fix on Ubuntu, or a pending critical patch on Windows. Debian rates almost no vulnerabilities | no |
| System upgrade failed | A device failed in a scheduled rollout | no |

Each condition is sent once, and new items of one device share a message. If ntfy
is unavailable, the server tries again at the next check, a minute later. A crash
right after sending can repeat a message. For half an hour after a start the server
does not report silent devices, because after its own outage all of them look silent.

Messages are in English. They contain device names, package names, CVE IDs and the
first line of a problem, but no installer output. A message opens the dashboard.
The server log shows failed deliveries without the address.

PackMesh cannot report its own outage. Monitor `/healthz` separately.
