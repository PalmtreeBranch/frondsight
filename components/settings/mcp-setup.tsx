"use client";
import { useState } from "react";
import { Alert } from "@/components/arc/alert/alert";
import { CodeBlock } from "@/components/arc/code-block/code-block";
import SegmentedControl from "@/components/arc/segmented-control/segmented-control";
import { cx, ui } from "@/components/app/ui";

type ClientTab = "claude" | "chatgpt" | "vscode" | "cursor" | "antigravity" | "bearer";

const CLIENT_TABS: { value: ClientTab; label: string }[] = [
  { value: "claude", label: "Claude" },
  { value: "chatgpt", label: "ChatGPT" },
  { value: "vscode", label: "Copilot / VS Code" },
  { value: "cursor", label: "Cursor" },
  { value: "antigravity", label: "Antigravity" },
  { value: "bearer", label: "API Key" },
];

export function McpSetup({ address, isPublic }: { address: string; isPublic: boolean }) {
  const [client, setClient] = useState<ClientTab>("claude");

  const vscodeJson = JSON.stringify({ servers: { frondsight: { type: "http", url: address } } }, null, 2);
  const cursorConfig = { url: address };
  const cursorJson = JSON.stringify({ mcpServers: { frondsight: cursorConfig } }, null, 2);
  const cursorDeeplink = `cursor://anysphere.cursor-deeplink/mcp/install?name=frondsight&config=${encodeURIComponent(typeof btoa === "function" ? btoa(JSON.stringify(cursorConfig)) : Buffer.from(JSON.stringify(cursorConfig)).toString("base64"))}`;
  const antigravityJson = JSON.stringify({ mcpServers: { frondsight: { serverUrl: address } } }, null, 2);
  const bearerJson = JSON.stringify({ mcpServers: { frondsight: { serverUrl: address, headers: { Authorization: "Bearer fs_read_..." } } } }, null, 2);

  return <div className={ui.stack}>
    <SegmentedControl
      label="AI client"
      value={client}
      onValueChange={v => setClient(v as ClientTab)}
      options={CLIENT_TABS}
    />

    {!isPublic && (client === "claude" || client === "chatgpt") && (
      <Alert tone="info" title="Cloud AI clients need a public https address">
        {client === "claude" ? "claude.ai" : "ChatGPT"} connects from the internet and needs an https URL. Local clients like Claude Code, VS Code, Cursor, and Antigravity can use this address directly.
      </Alert>
    )}

    {client === "claude" && <>
      <ol className={cx(ui.card, ui.numbered)}>
        <li>Copy this MCP server address:<CodeBlock language="text" filename="MCP Server URL" code={address} /></li>
        <li>In Claude, open <a className={ui.link} href="https://claude.ai/customize/connectors" target="_blank" rel="noreferrer">Connectors</a>, choose <strong>Add</strong> → <strong>Add custom connector</strong>, and paste it. On Team or Enterprise plans, an owner adds it once for the organization.</li>
        <li>Press <strong>Connect</strong> to sign in with OAuth 2.1 and pick which sites Claude may read.</li>
      </ol>
      <p className={ui.hint}>In Claude Code, run this command, then type <span className={ui.code}>/mcp</span> to sign in:</p>
      <CodeBlock language="bash" filename="Claude Code" code={`claude mcp add --transport http frondsight ${address}`} />
    </>}

    {client === "chatgpt" && (
      <ol className={cx(ui.card, ui.numbered)}>
        <li>Copy this MCP server URL:<CodeBlock language="text" filename="MCP Server URL" code={address} /></li>
        <li>In ChatGPT, open <strong>Settings → Apps &amp; Connectors → Create / Add MCP Server</strong> and paste the URL above.</li>
        <li>Choose <strong>OAuth</strong> authentication (discovered automatically via RFC 9728 / OAuth 2.1 PKCE) and approve the sites ChatGPT may read.</li>
      </ol>
    )}

    {client === "vscode" && <>
      <p className={ui.hint}>Add this to <span className={ui.code}>.vscode/mcp.json</span> in your workspace (or user MCP settings). GitHub Copilot / VS Code signs in via OAuth 2.1 automatically.</p>
      <CodeBlock language="json" filename=".vscode/mcp.json" code={vscodeJson} />
    </>}

    {client === "cursor" && <>
      <div className={cx(ui.card, ui.row, ui.between)}>
        <div className={ui.itemText}>
          <strong>Install in Cursor</strong>
          <span className={ui.hint}>Opens Cursor and adds FrondSight with OAuth 2.1 sign-in.</span>
        </div>
        <a className={ui.link} href={cursorDeeplink}>Open in Cursor →</a>
      </div>
      <p className={ui.hint}>Or add manually to <span className={ui.code}>.cursor/mcp.json</span>:</p>
      <CodeBlock language="json" filename=".cursor/mcp.json" code={cursorJson} />
    </>}

    {client === "antigravity" && <>
      <p className={ui.hint}>Add FrondSight to your Antigravity <span className={ui.code}>mcp_config.json</span>. Antigravity uses OAuth 2.1 with PKCE automatically:</p>
      <CodeBlock language="json" filename="mcp_config.json" code={antigravityJson} />
    </>}

    {client === "bearer" && <>
      <p className={ui.hint}>For headless scripts, CI, or MCP clients without OAuth sign-in, create a read key below and send it as a Bearer token. A read key opens this site only.</p>
      <CodeBlock language="bash" filename="Claude Code / CLI with read key" code={`claude mcp add --transport http frondsight ${address} --header "Authorization: Bearer fs_read_..."`} />
      <CodeBlock language="json" filename="mcp_config.json (Bearer fallback)" code={bearerJson} />
    </>}
  </div>;
}
