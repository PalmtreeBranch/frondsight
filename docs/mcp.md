# AI & MCP

FrondSight exposes a stateless Streamable HTTP MCP server at `/api/mcp` with OAuth 2.1 + PKCE (`S256`), Dynamic Client Registration (RFC 7591), Protected Resource Metadata (RFC 9728), and Bearer read-key fallback (`fs_read_...`).

It speaks both the **`2026-07-28`** MCP specification (`server/discover`, `resultType: "complete"`, header validation, `structuredContent`) and **`2025-11-25`..`2024-11-05`** (`initialize`, `ping`).

Open **Settings → AI & MCP** in FrondSight for pre-filled copy-paste configs and connected app management.

## Supported clients

| Client | Setup |
| --- | --- |
| **Claude (Web / Desktop)** | Add `https://analytics.example.com/api/mcp` under Connectors → Add custom connector. |
| **Claude Code** | `claude mcp add --transport http frondsight https://analytics.example.com/api/mcp` |
| **ChatGPT** | Settings → Apps & Connectors → Add MCP Server URL (`https://analytics.example.com/api/mcp`). |
| **GitHub Copilot / VS Code** | Add `"frondsight": { "type": "http", "url": "https://analytics.example.com/api/mcp" }` to `.vscode/mcp.json`. |
| **Cursor** | Add `"frondsight": { "url": "https://analytics.example.com/api/mcp" }` to `.cursor/mcp.json` or use the 1-click button in **Settings → AI & MCP**. |
| **Antigravity** | Add `"frondsight": { "serverUrl": "https://analytics.example.com/api/mcp" }` to `mcp_config.json`. |
| **Headless / CI** | Create a site read key (`fs_read_...`) in **Settings → AI & MCP** and pass `Authorization: Bearer fs_read_...`. |

## Capabilities

- **Tools**: All analytics reports listed in [the report catalog](claude.md#the-same-reports-over-http), plus `list_sites` (with `surface`, `product_group`, `route_rules`, `paired_site_id`), `compare_surfaces`, and `surface_install_guide`. Every tool returns both `content` and JSON `structuredContent`.
- **Resources**:
  - `frondsight://sites` — JSON list of accessible sites.
  - `frondsight://sites/{siteId}/summary` — 30-day overview, product totals, and data status.
  - `frondsight://sites/{siteId}/events` — Known event names and recent activity.
  - `frondsight://sites/{siteId}/install` — Live tracking snippet, proxy route, server SDK, and CSP directives (unified Marketing + Portal guide when paired).
- **Prompts**:
  - `weekly_review` — Weekly executive review across traffic, sources, revenue, retention, alerts, and notes.
  - `diagnose_drop` — Root-cause checklist for drops in traffic, signups, or revenue.
  - `marketing_to_portal_audit` — Cross-surface audit across paired Marketing and Product Portal sites.
  - `setup_tracking` — Generates and applies cookie-free tracking and server SDK instrumentation safely.

## Security model

- Default OAuth 2.1 grants (`reports` scope) and `fs_read_*` keys are strictly **read-only**.
- The optional `create_product_sites` tool is never exposed or callable unless an admin OAuth grant explicitly carries the `sites:write` scope.
