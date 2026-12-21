# PatchMon MCP Server

Connects to your PatchMon instance via API key authentication (`pmk_...` keys).

## Remote setup (recommended — nothing to run locally)

The backend serves the MCP tools over **Streamable HTTP** at:

```
<PATCHMON_URL>/api/v1/mcp
```

Authenticate with an API key in the `Authorization` header.

1. In PatchMon go to **Settings → API Keys** (or the MCP tab) and create a key.
2. Register the server with your MCP client:

```bash
vivus mcp add --transport http patchmon https://updates.zedhosting.gg/api/v1/mcp \
  --header "Authorization: Bearer pmk_xxxx"
```

Or add it to any MCP client's JSON config:

```json
{
  "mcpServers": {
    "patchmon": {
      "type": "http",
      "url": "https://updates.zedhosting.gg/api/v1/mcp",
      "headers": { "Authorization": "Bearer pmk_xxxx" }
    }
  }
}
```

The endpoint is stateless (POST only). Each request runs with the key owner's
role/permissions, and tool calls are recorded in the audit log.

## Local stdio setup (optional)

If your client only supports stdio, you can still run the server yourself:

```bash
export PATCHMON_URL=http://172.16.21.31:3380
export PATCHMON_API_KEY=pmk_xxxx
node backend/src/mcp/server.js
```

Tool definitions live in `tools.js` and are shared by both transports.

## Available Tools

| Tool | Description |
|------|-------------|
| `patchmon_list_hosts` | List all hosts (filterable by OS type) |
| `patchmon_diagnose_windows_hosts` | Diagnose all Windows agents for auto-update issues |
| `patchmon_get_agent_version` | Global agent version info + host details |
| `patchmon_dashboard_stats` | Dashboard overview: totals, online/offline, OS breakdown |
| `patchmon_pending_updates` | Packages needing updates, with security flags |
| `patchmon_compliance_status` | CIS compliance dashboard: latest scan per host |
| `patchmon_trigger_compliance_scan` | Trigger a compliance scan on a host |
| `patchmon_get_host_logs` | Recent agent logs for a host |
| `patchmon_validate` | Validate the API key and show owner/role |

## Environment Variables

Backend (remote endpoint):

| Variable | Default | Description |
|----------|---------|-------------|
| `MCP_INTERNAL_API_URL` | `http://127.0.0.1:$PORT` | REST API base the tools call (loopback) |
| `MCP_PUBLIC_URL` | derived from request | Public URL shown by `patchmon_configure` |

Local stdio server:

| Variable | Default | Description |
|----------|---------|-------------|
| `PATCHMON_URL` | `http://localhost:3000` | Base URL of your PatchMon server |
| `PATCHMON_API_KEY` | (required) | `pmk_...` key from the API Keys tab |
