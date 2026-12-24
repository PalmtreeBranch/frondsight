import { reading } from "@/components/public/docs/reading.ts";
import { contents, library, markdown } from "@/lib/docs/read.ts";

/**
 * A page of the documentation as Markdown, for assistants and other programs. Its address is that of the page with `.md` at the
 * end, which next.config.ts leads here, so the links between the files work from one to the next. Whoever may read the page may read this.
 */
export async function GET(_request: Request, { params }: { params: Promise<{ path: string[] }> }) {
  const path = (await params).path.join("/"), { filling } = await reading(), one = library().all.get(path), text = path === "README" ? contents(filling) : one && markdown(one, filling);
  const headers = { "content-type": "text/markdown; charset=utf-8", "cache-control": "private, max-age=300" };
  if (!text) return new Response(`# There is no such page\n\n[The list of all pages](${filling.address}/docs/README.md) names those that there are.\n`, { status: 404, headers });
  // Search engines keep the page itself, and not this copy.
  return new Response(text, { headers: { ...headers, link: `<${filling.address}/docs${one ? `/${path}` : ""}>; rel="canonical"` } });
}
