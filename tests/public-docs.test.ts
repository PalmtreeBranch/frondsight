import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { DocPage, DocsIndex, docPageMetadata, docsIndexMetadata } from "../components/public/docs.tsx";
import { DOCS, parseInline, parseMarkdown, readDoc, slugifyHeading } from "../lib/docs.ts";
import { hostedOn } from "./helpers.ts";

let off = () => {};
afterEach(() => { off(); off = () => {}; });
const service = (over: Record<string, string | undefined> = {}) => { off(); off = hostedOn(over); };

describe("hosted docs parser and catalog", () => {
  it("loads every listed guide from docs/ with a title and body blocks", () => {
    expect(DOCS.length).toBeGreaterThanOrEqual(20);
    for (const meta of DOCS) {
      const parsed = readDoc(meta.slug);
      expect(parsed, meta.slug).toBeDefined();
      expect(parsed!.title.length, meta.slug).toBeGreaterThan(2);
      expect(parsed!.blocks.length, meta.slug).toBeGreaterThan(0);
    }
  });

  it("refuses unknown slugs and path traversal", () => {
    for (const bad of ["", "nope", "../package.json", "../../etc/passwd", "tracking.md", "tracking/extra"]) {
      expect(readDoc(bad), bad).toBeUndefined();
    }
  });

  it("rewrites relative markdown links to /docs/<slug> and repo links to GitHub", () => {
    expect(parseInline("[Track](tracking.md) and [Events](./server.md#batch) and [Compose](../deploy/hosted/compose.yml)")).toEqual([
      { kind: "link", href: "/docs/tracking", external: false, children: ["Track"] },
      " and ",
      { kind: "link", href: "/docs/server#batch", external: false, children: ["Events"] },
      " and ",
      { kind: "link", href: "https://github.com/PalmtreeBranch/frondsight/blob/main/deploy/hosted/compose.yml", external: true, children: ["Compose"] },
    ]);
  });

  it("extracts top-level H1, lead paragraph, headings, tables, and code fences safely", () => {
    const sample = [
      "# Main Guide",
      "",
      "Intro with `code` and **bold** and <script>alert(1)</script>.",
      "",
      "## First Section",
      "",
      "| Col A | Col B |",
      "| --- | --- |",
      "| one | two |",
      "",
      "```ts",
      "const x = 1;",
      "```",
    ].join("\n");
    const parsed = parseMarkdown(sample, DOCS[0]);
    expect(parsed.title).toBe("Main Guide");
    expect(parsed.headings).toEqual([{ level: 2, id: "first-section", text: "First Section" }]);
    expect(parsed.lead.length).toBeGreaterThan(0);
    expect(parsed.blocks.map(b => b.kind)).toEqual(["heading", "table", "code"]);
    expect(slugifyHeading("Hello, World (v2)!")).toBe("hello-world-v2");
  });
});

describe("hosted docs pages", () => {
  const missing = /NEXT_HTTP_ERROR_FALLBACK;404/;

  it("return 404 when self-hosted", () => {
    service({ HOSTED: undefined });
    expect(() => renderToStaticMarkup(createElement(DocsIndex))).toThrow(missing);
    expect(() => renderToStaticMarkup(createElement(DocPage, { slug: "tracking" }))).toThrow(missing);
    expect(() => docsIndexMetadata()).toThrow(missing);
    expect(() => docPageMetadata("tracking")).toThrow(missing);
  });

  it("render the index and every guide cleanly in hosted mode, and 404 unknown slugs", () => {
    service();
    const indexHtml = renderToStaticMarkup(createElement(DocsIndex));
    expect(indexHtml.match(/<h1\b/g)).toHaveLength(1);
    expect(indexHtml).toContain('href="/docs/tracking"');
    expect(indexHtml).toContain("Beta");
    expect(docsIndexMetadata()).toMatchObject({ title: "Documentation", alternates: { canonical: "/docs" } });

    for (const meta of DOCS) {
      const html = renderToStaticMarkup(createElement(DocPage, { slug: meta.slug }));
      expect(html.match(/<h1\b/g), meta.slug).toHaveLength(1);
      expect(html, meta.slug).not.toContain("<script");
      expect(docPageMetadata(meta.slug)).toMatchObject({ title: meta.title, alternates: { canonical: `/docs/${meta.slug}` } });
    }

    expect(() => renderToStaticMarkup(createElement(DocPage, { slug: "does-not-exist" }))).toThrow(missing);
    expect(() => docPageMetadata("does-not-exist")).toThrow(missing);
  });
});
