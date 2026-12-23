import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { COLORS } from "../lib/colors.ts";
import { Params } from "../lib/core/db.ts";
import { classify } from "../lib/ingest/channel.ts";
import { GROUPS, platformOf, PLATFORMS, serviceLook, serviceName, serviceNamed, serviceOf, SERVICES, serviceSql, sourceName, sourceSql } from "../lib/services.ts";
import { insert, makeSite, reset, sql, stop } from "./helpers.ts";

beforeEach(reset);
afterAll(stop);

/** A host as it arrives: any country becomes one country, and the sign for "this host alone" goes. */
const arrives = (host: string) => { const plain = host.replace(/^=/, ""); return plain.endsWith(".") ? `${plain}se` : plain; };
/** The channels that say what kind of place somebody came from. The others say only that there was a link or a tag. */
const KIND: Record<string, string> = { "Organic search": "search", "Paid search": "search", "Organic social": "social", "Paid social": "social", "AI assistants": "ai", Email: "mail" };
const KINDS = new Set(Object.values(KIND));
/** What lib/ingest/channel.ts knows. A host that is added there needs a name here. */
const KNOWN = `bing.com duckduckgo.com yahoo.com search.yahoo.co.jp ecosia.org yandex.ru ya.ru baidu.com qwant.com startpage.com search.brave.com kagi.com seznam.cz naver.com mojeek.com com.google.android.googlequicksearchbox google.com google.se google.co.uk google.com.au images.google.com lens.google.com
  facebook.com l.facebook.com lm.facebook.com messenger.com instagram.com l.instagram.com linkedin.com lnkd.in t.co x.com twitter.com tiktok.com reddit.com old.reddit.com out.reddit.com youtube.com m.youtube.com youtu.be pinterest.com pinterest.co.uk pl.pinterest.com threads.net threads.com bsky.app mastodon.social snapchat.com news.ycombinator.com t.me telegram.org web.telegram.org whatsapp.com web.whatsapp.com wa.me discord.com com.linkedin.android com.facebook.katana com.instagram.android com.twitter.android com.reddit.frontpage
  chatgpt.com chat.openai.com perplexity.ai claude.ai gemini.google.com notebooklm.google.com copilot.microsoft.com you.com phind.com chat.mistral.ai grok.com meta.ai poe.com chat.deepseek.com
  mail.google.com com.google.android.gm outlook.live.com outlook.office.com outlook.office365.com mail.yahoo.com mail.proton.me`.split(/\s+/);
const TAGS = "facebook fb instagram ig meta linkedin li twitter x tiktok reddit youtube yt pinterest threads snapchat bluesky whatsapp telegram discord google bing duckduckgo yahoo yandex baidu ecosia qwant naver adwords microsoft chatgpt openai perplexity claude gemini copilot grok deepseek mistral".split(" ");
/** Neither is in any list, and some of them are there to be taken for one. */
const STRANGE = ["restaurantnews.example", "spring-sale", "newsletter", "notgoogle.com", "docs.google.com.evil.example", "google.com.evil.example", "yahoo.example", "google.cloud", "netflix.com", "xx.com", "ax.com", "t.co.uk", "com.google.android", "groups.google.com", "ads", "ad", "-ads", "leads", "downloads", "nomads", ".", "..", "...", "a.", ".com", "google.", "google.com.", "constructor", "__proto__", "toString", "x.💥", "google.é", "google.💥", "a'b\"c\\d", "$1", "%", "_", "null", "true", "{}", "x".repeat(300), "ä.ö.com", "127.0.0.1", "[::1]", "localhost", "co.uk", "com.com", "x.com.x.com.example"];

describe("names of services", () => {
  it("gives every host and every tag to its own service", () => {
    for (const { name, hosts, tags } of SERVICES) {
      for (const host of hosts) expect(serviceName(arrives(host)), host).toBe(name);
      for (const tag of tags) expect([serviceName(tag), serviceName(tag.toUpperCase()), serviceName(`${tag}-ads`), serviceName(`${tag}_ad`), serviceName(`${tag}ads`)], tag).toEqual(Array(5).fill(name));
    }
    expect(new Set(SERVICES.map(({ name }) => name)).size).toBe(SERVICES.length);
    const all = SERVICES.flatMap(({ hosts, tags }) => [...hosts, ...tags]);
    expect(all.filter((key, i) => all.indexOf(key) !== i)).toEqual([]);
  });
  it.each([
    ["t.co", "X"], ["x.com", "X"], ["mobile.twitter.com", "X"], ["twitter", "X"], ["l.facebook.com", "Facebook"], ["facebook_ads", "Facebook"], ["google.co.uk", "Google"], ["google.com.br", "Google"], ["www.google.com", "Google"], ["images.google.de", "Google"], ["googleads", "Google"],
    ["search.yahoo.co.jp", "Yahoo"], ["de.search.yahoo.com", "Yahoo"], ["mail.yahoo.com", "Yahoo Mail"], ["eu.mail.yahoo.com", "Yahoo Mail"], ["mail.google.com", "Gmail"], ["gemini.google.com", "Gemini"], ["docs.google.com", "Google Docs"], ["maps.google.fr", "Google Maps"], ["news.google.com", "Google News"], ["play.google.com", "Google Play"],
    ["chatgpt.com", "ChatGPT"], ["openai", "ChatGPT"], ["news.ycombinator.com", "Hacker News"], ["hn", "Hacker News"], ["en.wikipedia.org", "Wikipedia"], ["acme.substack.com", "Substack"], ["capterra.co.uk", "Capterra"], ["Reddit.com", "Reddit"], ["threads", "Threads"], ["threadsads", "Threads"],
  ])("%s is %s", (source, name) => { expect([serviceName(source), sourceName(source), serviceOf(source)?.name]).toEqual([name, name, name]); });
  it("leaves alone what is no service, also when it looks like one", () => {
    for (const source of STRANGE) expect([source, serviceName(source), sourceName(source)]).toEqual([source, null, source]);
    expect([serviceName(null), serviceName(undefined), serviceName(""), serviceOf(null)]).toEqual([null, null, null, null]);
  });
  it("understands a filter in the way people write it", () => {
    expect(["x", " Twitter", "t.co", "hacker news", "HN", "You.com", "spring-sale", "restaurantnews.example"].map(serviceNamed)).toEqual(["X", "X", "X", "Hacker News", "Hacker News", "You.com", "spring-sale", "restaurantnews.example"]);
  });
});

describe("names and channels", () => {
  it("never says one kind of place in the name and another in the channel", () => {
    const against: string[] = [];
    for (const { name, group, hosts, tags } of SERVICES) for (const [touch, said] of [...hosts.map(host => [{ referrerHost: arrives(host) }, host]), ...tags.map(tag => [{ source: tag }, tag])] as [{ referrerHost?: string; source?: string }, string][]) {
      // Email tools know their tag only, and the medium says that it was a mail.
      const kind = KIND[classify(touch)];
      if (kind && kind !== group) against.push(`${said}: ${name} is ${GROUPS[group]}, and the channel is ${classify(touch)}`);
    }
    expect(against).toEqual([]);
  });
  it("has a name of the same kind for everything that a channel is known by", () => {
    for (const host of KNOWN) { const channel = classify({ referrerHost: host }); expect([host, serviceOf(host)?.group]).toEqual([host, KIND[channel]]); }
    for (const tag of TAGS) expect(KINDS.has(serviceOf(tag)!.group), tag).toBe(true);
  });
});

describe("services in the database", () => {
  const inSql = async (sources: string[]) => { const params = new Params(), name = serviceSql(params, "v.source"); return (await sql<{ name: string | null }>(`select ${name} as name from unnest(${params.add(sources)}::text[]) with ordinality v (source, place) order by place`, params.values)).map(row => row.name); };
  it("finds the same name as the page", async () => {
    const plain = SERVICES.flatMap(({ hosts, tags }) => [...hosts.map(arrives), ...hosts.filter(host => host.endsWith(".")).flatMap(host => [`${host.replace("=", "")}co.uk`, `${host.replace("=", "")}com.au`, `m.${host.replace("=", "")}com`]), ...hosts.map(host => `a.b.${arrives(host)}`), ...tags, ...tags.map(tag => `${tag}-ads`), ...tags.map(tag => `${tag}_ad`)]);
    const sources = [...plain, ...KNOWN, ...TAGS, ...STRANGE];
    expect(await inSql(sources)).toEqual(sources.map(sourceName));
    expect(await inSql([null as unknown as string])).toEqual([null]);
  });
  it("counts somebody once who came from two addresses of one service", async () => {
    await makeSite();
    const visit = (visitor_id: string, over: object) => insert("sessions", { id: crypto.randomUUID(), site_id: "s1", visitor_id, started_at: new Date(), last_at: new Date(), entry_path: "/", exit_path: "/", channel: "Organic social", auto_channel: "Organic social", ...over });
    await visit("d1", { referrer_host: "t.co" }); await visit("d1", { referrer_host: "x.com" }); await visit("d1", { utm_source: "twitter", referrer_host: "reddit.com" });
    await visit("d2", { utm_source: "twitter-ads" }); await visit("d3", { referrer_host: "acme.example" }); await visit("d4", {});
    const params = new Params(), name = serviceSql(params, sourceSql("s"));
    expect(await sql(`select ${name} as name, count(distinct s.visitor_id) as visitors, count(*) as visits from frondsight.sessions s where s.site_id = ${params.add("s1")} group by 1 order by 3 desc, 1`, params.values))
      .toEqual([{ name: "X", visitors: 2, visits: 4 }, { name: "acme.example", visitors: 1, visits: 1 }, { name: null, visitors: 1, visits: 1 }]);
  });
});

describe("drawings", () => {
  it("draws a letter on a colour, and no two that stand in one list alike", () => {
    const lists = new Map<string, string[]>();
    for (const { name, group } of SERVICES) { const { letter, color } = serviceLook(name), list = KINDS.has(group) ? "kinds" : group; expect(letter).toMatch(/^[A-Z]$/); expect(COLORS).toHaveProperty(color); lists.set(list, [...(lists.get(list) ?? []), `${letter} ${color}`]); }
    for (const [list, looks] of lists) expect(looks.filter((look, i) => looks.indexOf(look) !== i), list).toEqual([]);
    expect(serviceLook("twitter.com")).toEqual(serviceLook("X"));
  });
  it("draws something for any source, and the same thing every time", () => {
    for (const source of STRANGE) { const look = serviceLook(source); expect(serviceLook(source)).toEqual(look); expect(COLORS).toHaveProperty(look.color); expect([...look.letter]).toHaveLength(1); }
    expect([serviceLook("restaurantnews.example").letter, serviceLook("www.acme.example").letter, serviceLook("örn.example").letter, serviceLook("...").letter, serviceLook("9to5.example").letter]).toEqual(["R", "A", "Ö", "?", "9"]);
    expect(new Set(Array.from({ length: 80 }, (_, i) => serviceLook(`site${i}.example`).color)).size).toBe(8);
  });
});

describe("places where ads are bought", () => {
  it("puts the sources of one platform together", () => {
    expect(["google", "adwords", "googleads", "google_ads", "bing", "microsoft-ads", "facebook", "fb", "meta", "instagram", "ig", "fb_ad", "linkedin", "li", "tiktok", "reddit", "x", "Twitter", "x-ads"].map(platformOf))
      .toEqual(["google", "google", "google", "google", "microsoft", "microsoft", "meta", "meta", "meta", "meta", "meta", "meta", "linkedin", "linkedin", "tiktok", "reddit", "x", "x", "x"]);
    expect(["podcast", "leads", "ads", "", null, undefined, "google.com", "constructor"].map(platformOf)).toEqual(Array(8).fill(null));
    // A tag of a platform is always a tag of a service, or the costs would stand under a name that no visit has.
    for (const { tags } of Object.values(PLATFORMS)) for (const tag of tags) expect(serviceOf(tag)?.tags, tag).toContain(tag);
  });
});
