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

Every token can read. Everything else needs a scope, chosen when the token is
created. An agent sees only the tools its token may use.

| Tool | Access | Purpose |
| --- | --- | --- |
| `get_fleet` | read | Revision, profiles and the last state of every device |
| `get_revision` | read | Profiles of an earlier revision |
| `list_packages` | read | Installed packages, with filters |
| `find_package` | read | Find a package on all devices, with versions |
| `list_package_changes` | read | Package history of a device |
| `list_operations` | read | Operation history, with filters |
| `search_catalog` | read | Search public package catalogs |
| `list_problems` | `diagnose` | What the agent of a device could not do, with the end of the installer output (0.22.0+) |
| `sync_device` | `sync` | Ask a device to sync now |
| `update_profiles` | `profiles`, `mode` or both | Publish a change to groups, devices or other profile settings |

`update_profiles` takes the current revision and a JSON merge patch. A stale
revision is rejected, so an agent cannot overwrite a change it has not seen.
Changing a device's mode needs `mode`; every other change needs `profiles`. A
patch that does both needs both, also when it adds a device that is not read
only. A token without the right scope gets an error and nothing is published.

## Security

- Read access covers the whole fleet, like the viewer role, but the contents of
  managed files and application configs are hidden.
- `diagnose` changes nothing. It is separate because installer output can contain
  local paths and account names.
- `sync` cannot change a profile. A device in Auto mode still installs what is
  already published for it, only sooner.
- **`profiles` can install software** on devices that are already in Auto mode:
  they install added packages and write the configs of added groups without asking. It cannot turn Auto mode on.
- **`mode` can turn Auto mode on**, and the device then installs what its profile
  already contains. Together with `profiles` it can install packages on any
  device. Give both only to agents you trust with that.
- MCP cannot pair, remove or revoke devices, change managed files or configs, uninstall
  packages, schedule system upgrades or manage tokens.
- History shows changes as `mcp:<token name>`. Earlier revisions can be restored
  in the dashboard.
- Tokens expire after 30, 90 or 365 days and stop working as soon as they are
  revoked. They do **not** depend on the administrator who created them: revoke
  them separately when that person loses access.

Migration 0022 adds the `mcp_tokens` table. If runtime and migration roles
differ, grant the runtime role SELECT, INSERT, UPDATE and DELETE on it and USAGE
on its identity sequence.

### Tokens from before scopes

Migration 0027 replaces the old read and write access. No token gains rights and
no agent needs a new token:

- A read token stays read-only.
- A write token gets all four scopes, which is what it could do before. To limit
  it, create a token with fewer scopes, switch the agent over and revoke the old one.
- After a rollback to an older server, a token with only some scopes is read-only.
  A write token created on the older server is read-only after the next upgrade.
