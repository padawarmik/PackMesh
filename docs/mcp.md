# Configure the fleet from AI agents (MCP)

The server has a [Model Context Protocol](https://modelcontextprotocol.io)
endpoint at `PACKMESH_PUBLIC_URL` followed by `/mcp` (0.15.0+). It uses the
Streamable HTTP transport, keeps no session and answers with plain JSON.

## Connect an agent

1. In the dashboard, open **AI agents (MCP)** at the bottom of the sidebar
   (administrators only). Create a token with its own name for each agent.
2. Copy the token. It is shown once; the server stores only its hash.
3. Add the server to the agent. Keep the token in its secret store.

Claude Code:

```sh
claude mcp add --transport http packmesh https://fleet.example.org/mcp \
  --header "Authorization: Bearer $PACKMESH_MCP_TOKEN"
```

Any other client: Streamable HTTP, the same URL and the header
`Authorization: Bearer <token>`. The agent must be able to reach the server.
A proxy that asks for its own sign-in must let `/mcp` through.

## Tools

| Tool | Access | Purpose |
| --- | --- | --- |
| `get_fleet` | read | Revision, profiles and the last state of every device |
| `get_revision` | read | Profiles of an earlier revision |
| `list_packages` | read | Installed packages, with filters |
| `find_package` | read | Find a package on all devices, with versions |
| `list_package_changes` | read | Package history of a device |
| `list_operations` | read | Operation history, with filters |
| `search_catalog` | read | Search public package catalogs |
| `list_problems` | write | What the agent of a device could not do, with the end of the installer output (0.22.0+) |
| `update_profiles` | write | Publish a change to groups, devices or other profile settings |
| `sync_device` | write | Ask a device to sync now |

`update_profiles` takes the current revision and a JSON merge patch. A stale
revision is rejected, so an agent cannot overwrite a change it has not seen.

## Security

- Read access covers the whole fleet, like the viewer role, but the contents of
  managed files are hidden. Agent problems need a write token, because installer
  output can contain local paths and account names.
- **Write access can install software.** Devices in Auto mode install added
  packages without asking, and a write token can also change a device's mode.
  Give it only to agents you trust with that.
- MCP cannot pair, remove or revoke devices, change managed files, uninstall
  packages, schedule system upgrades or manage tokens.
- History shows changes as `mcp:<token name>`. Earlier revisions can be restored
  in the dashboard.
- Tokens expire after 30, 90 or 365 days and stop working as soon as they are
  revoked. They do **not** depend on the administrator who created them: revoke
  them separately when that person loses access.

Migration 0022 adds the `mcp_tokens` table. If runtime and migration roles
differ, grant the runtime role SELECT, INSERT, UPDATE and DELETE on it and USAGE
on its identity sequence.
