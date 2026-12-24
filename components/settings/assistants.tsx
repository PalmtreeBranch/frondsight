"use client";
import { useState, type ReactNode } from "react";
import { cx, ui } from "@/components/app/ui";
import { CodeBlock } from "@/components/arc/code-block/code-block";
import SegmentedControl from "@/components/arc/segmented-control/segmented-control";

const Link = ({ to, children }: { to: string; children: ReactNode }) => <a className={ui.link} href={to} target="_blank" rel="noreferrer">{children}</a>;
const UNTRIED = "We have not tried this ourselves yet. Tell us if a step is wrong.";
/** How each assistant is connected, with the address of this install in what is copied. docs/claude.md says the same at more length. */
const GUIDES: { value: string; label: string; steps: (address: string) => ReactNode[]; tried: string }[] = [
  { value: "claude", label: "Claude", tried: "", steps: address => [
    <>Copy this address:<CodeBlock language="text" filename="Address" code={address} /></>,
    <>In Claude, open <Link to="https://claude.ai/customize/connectors">Connectors</Link>, choose Add, then Add custom connector, and paste it. On a Team or Enterprise plan an owner does this for everybody, in the settings of the organization.</>,
    "Press Connect. You come back here and choose the sites and what it may do."] },
  { value: "claude-code", label: "Claude Code", tried: "Tried on 23 December 2026 with version 2.1.", steps: address => [
    <>Run this in your terminal:<CodeBlock language="bash" filename="Terminal" code={`claude mcp add --transport http frondsight ${address}`} /></>,
    <>Type <span className={ui.code}>/mcp</span> in Claude Code, pick frondsight and sign in. Your browser asks for the sites and what it may do.</>] },
  { value: "chatgpt", label: "ChatGPT", tried: UNTRIED, steps: address => [
    <>Open <Link to="https://chatgpt.com/plugins">Plugins</Link> in a browser, press the plus and choose Add custom MCP server.</>,
    <>Call it FrondSight, and paste this as the Server URL:<CodeBlock language="text" filename="Address" code={address} /></>,
    "Choose OAuth, accept the warning about risks and press Create as a plugin.",
    "Install the plugin, sign in here, and choose the sites and what it may do. In a conversation, type @ and pick FrondSight. OpenAI offers this in Business, Enterprise and Edu."] },
  { value: "codex", label: "Codex", tried: "Tried on 23 December 2026 with version 0.180.", steps: address => [
    <>Run this in your terminal:<CodeBlock language="bash" filename="Terminal" code={`codex mcp add frondsight --url ${address}`} /></>,
    <>Your browser opens. Sign in, and choose the sites and what it may do. After that, <span className={ui.code}>/mcp</span> in Codex lists what it can ask.</>] },
  { value: "cursor", label: "Cursor", tried: UNTRIED, steps: address => [
    <>Put this into the file <span className={ui.code}>.cursor/mcp.json</span> in your home folder, or in a project if only that one should have it:<CodeBlock language="json" filename="mcp.json" code={JSON.stringify({ mcpServers: { frondsight: { url: address } } }, null, 2)} /></>,
    "Cursor finds out by itself that it has to sign in, and opens your browser."] },
  { value: "other", label: "Something else", tried: "", steps: address => [
    <>Whatever speaks MCP over HTTP and signs in with OAuth takes the address as it is:<CodeBlock language="text" filename="Address" code={address} /></>,
    <>A program that can only start others on your computer runs this, which signs in for it:<CodeBlock language="bash" filename="Command" code={`npx -y mcp-remote ${address}`} /></>,
    <>One that cannot sign in sends a key as a header. Make one below:<CodeBlock language="text" filename="Header" code="Authorization: Bearer fs_..." /></>] },
];

export function Assistants({ address }: { address: string }) {
  const [chosen, choose] = useState("claude"), guide = GUIDES.find(({ value }) => value === chosen)!;
  return <div className={ui.stack}>
    <div className={ui.tableScroll}><SegmentedControl label="Which assistant" options={GUIDES.map(({ value, label }) => ({ value, label }))} value={chosen} onValueChange={choose} /></div>
    <div className={cx(ui.card, ui.stack)}><ol className={ui.numbered}>{guide.steps(address).map((step, i) => <li key={`${chosen}${i}`}>{step}</li>)}</ol>{guide.tried && <p className={ui.hint}>{guide.tried}</p>}</div>
  </div>;
}
