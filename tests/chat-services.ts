import { createHmac } from "node:crypto";
import { createServer, type IncomingHttpHeaders, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

/** What somebody in the channel sees of a message: the words, where links lead, and whatever a sign did that should have been a letter. */
export interface Seen { text: string; links: string[]; signs: string[] }
/** Marks that nobody sees, and that end the guess of a program at an address. */
export const plain = (text: string) => text.replaceAll("\u200c", "");

/** Discord: a backslash before a sign makes it a letter, and any other of these signs means something. */
export function readDiscord(text: string): Seen {
  const links: string[] = [], signs: string[] = [];
  const seen = text.replace(/\\([^\p{L}\p{N}\s])|\[((?:\\.|[^\]\\])*)\]\(<([^>]*)>\)|^[^\S\n]*(?:[-+]|\d+\.)(?=\s)|[*_~`|<>#@[\]]|https?:/gmu, (all, letter, label, url) => { if (letter) return letter; if (url) { links.push(url); return label.replace(/\\(.)/g, "$1"); } signs.push(all); return all; });
  return { text: plain(seen), links, signs };
}
/** Slack: pieces have names. Only those with a name of their own ping somebody. */
export function readSlack(body: any): Seen {
  const seen: Seen = { text: "", links: [], signs: [] };
  const walk = (piece: any) => {
    if (piece.type === "rich_text_section") { piece.elements.forEach(walk); seen.text += "\n"; }
    else if (piece.elements) piece.elements.forEach(walk);
    else if (piece.type === "text" || piece.type === "link") { if (typeof piece.text !== "string" || !piece.text) throw new Error("invalid_blocks"); seen.text += piece.text; if (piece.type === "link") seen.links.push(new URL(piece.url).href); }
    else seen.signs.push(piece.type);
  };
  if (body.blocks) body.blocks.forEach(walk); else seen.text = body.text.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
  // What stands in "text" is read for signs of Slack's own, also when it is only shown on a phone.
  seen.signs.push(...(body.text.match(/<[^>]*>/g) ?? []));
  return { ...seen, text: plain(seen.text).trimEnd() };
}
/** Teams: text in a `TextRun` stays text, but for dates in two braces. In a `TextBlock` it would be Markdown. */
export function readTeams(body: any): Seen {
  const seen: Seen = { text: "", links: [], signs: [] }, { content, contentType } = body.attachments[0];
  if (body.type !== "message" || contentType !== "application/vnd.microsoft.card.adaptive" || content.type !== "AdaptiveCard" || content.version !== "1.2") throw new Error("not a card");
  for (const block of content.body) {
    if (block.type !== "RichTextBlock") { seen.signs.push(block.type); continue; }
    for (const run of block.inlines) { if (run.type !== "TextRun" || !run.text) throw new Error("not a run"); seen.text += run.text; seen.signs.push(...(run.text.match(/\{\{/g) ?? [])); if (run.selectAction) seen.links.push(run.selectAction.url); }
    seen.text += "\n";
  }
  return { ...seen, text: plain(seen.text).trimEnd() };
}

export interface Channel { url: string; /** What a reader sees. */ seen: Seen[]; /** What came over the wire, also what was turned away. */ came: { path: string; headers: IncomingHttpHeaders; body: string }[]; answer?: (response: ServerResponse, nth: number) => void; /** For a program of one's own: what its signatures are made with. */ secret?: string }

/** Slack, Discord, Teams and programs of customers, made up from what their pages say. */
export async function openChats() {
  const channels = new Map<string, Channel>();
  let made = 0;
  const server = createServer(async (request, response) => {
    const parts: Buffer[] = [];
    for await (const part of request) parts.push(part as Buffer);
    const [, host, ...rest] = request.url!.split("/"), path = `/${rest.join("/")}`, body = Buffer.concat(parts).toString(), channel = channels.get(`${host}${path.split("?")[0]}`), text = (status: number, said = "") => response.writeHead(status, { "content-type": "text/plain" }).end(said), json = (status: number, said: object) => response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(said));
    if (!channel) return host === "discord.com" ? json(404, { message: "Unknown Webhook", code: 10015 }) : host.startsWith("hooks.slack") ? text(404, "no_service") : text(404);
    channel.came.push({ path, headers: request.headers, body });
    if (channel.answer) { const { came } = channel; channel.answer(response, came.length); if (response.headersSent || response.destroyed || channel.answer.length < 2) return; }
    if (request.method !== "POST" || request.headers["content-type"] !== "application/json") return text(400, "invalid_payload");
    let given: any;
    try { given = JSON.parse(body); } catch { return text(400, "invalid_payload"); }
    try {
      if (host === "hooks.slack.com") {
        if (!given.text) return text(400, "no_text");
        if (given.parse !== "none" || given.mrkdwn !== false || given.link_names) return text(400, "it would look for signs");
        channel.seen.push(readSlack(given)); return text(200, "ok");
      }
      if (host === "discord.com") {
        const { content = "", embeds = [], allowed_mentions: allowed } = given, whole = [content, ...embeds.map((embed: any) => embed.description)];
        if (!whole.join("")) return json(400, { message: "Cannot send an empty message", code: 50006 });
        if (content.length > 2_000 || embeds.some((embed: any) => !embed.description || embed.description.length > 4_096) || whole.join("").length > 6_000) return json(400, { message: "Invalid Form Body", code: 50035, errors: {} });
        // Unless it is told not to, it looks for people and channels to ping, whatever stands there this time.
        const read = whole.map(readDiscord), pings = Array.isArray(allowed?.parse) && !allowed.parse.length && Object.keys(allowed).length === 1 ? [] : ["it may ping"];
        // The two stars around the subject are ours.
        read[0].signs = read[0].signs.filter(sign => sign !== "*"); read[0].text = read[0].text.replace(/^\*\*|\*\*$/g, "");
        channel.seen.push({ text: read.map(one => one.text).join("\n"), links: read.flatMap(one => one.links), signs: [...read.flatMap(one => one.signs), ...pings] });
        return json(200, { id: "1" });
      }
      if (/logic\.azure|powerplatform/.test(host)) { if (Buffer.byteLength(body) > 28_000) return text(413); channel.seen.push(readTeams(given)); return text(202); }
      const { "webhook-id": id, "webhook-timestamp": time, "webhook-signature": signed } = request.headers as Record<string, string>;
      const right = `v1,${createHmac("sha256", Buffer.from(channel.secret!.slice(6), "base64")).update(`${id}.${time}.${body}`).digest("base64")}`;
      if (!signed?.split(" ").includes(right) || Math.abs(Number(time) - Date.now() / 1000) > 300) return text(401, "wrong signature");
      channel.seen.push({ text: given.data.message?.text ?? "", links: [], signs: [] }); return text(204);
    } catch (error) { return text(400, (error as Error).message); }
  });
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    /** For `__frondsightOutside`: every call to these comes here. A host that nobody opened is called as it is. */
    instead: (to: URL) => ([...channels.keys()].some(key => key.startsWith(`${to.hostname}/`)) || /^(hooks\.slack|discord)\.com$/.test(to.hostname) ? `${base}/${to.hostname}` : undefined),
    channel(url: string, secret?: string): Channel { const at = new URL(url), channel: Channel = { url, seen: [], came: [], secret }; channels.set(`${at.hostname}${at.pathname}`, channel); return channel; },
    /** Addresses that look like real ones, put together here so that no search for lost secrets stops at them. */
    slack(name = `n${++made}`) { return this.channel(["https://hooks.slack.com/services", "T0TEST", "B0TEST", name].join("/")); },
    discord(name = `n${++made}`) { return this.channel(["https://discord.com/api/webhooks", "1234567890", `token-${name}`].join("/")); },
    teams(name = `n${++made}`) { return this.channel(`https://prod-01.westeurope.logic.azure.com/workflows/${name}/triggers/manual/paths/invoke?api-version=2016-06-01&sig=${name}`); },
    close: () => new Promise<void>(done => { server.closeAllConnections(); server.close(() => done()); }),
  };
}
