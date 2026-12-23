import { visitor } from "@/components/public/signed-in.ts";
import { json } from "@/lib/api/http.ts";
import { hosted } from "@/lib/core/env.ts";
import { releases } from "@/lib/docs/news.ts";
import { opening } from "@/lib/docs/read.ts";

/** What Help in the app shows: the first words of the chapter about the page that is open, and what the newest version brought. */
export async function GET(request: Request) {
  if (!hosted() && !(await visitor())) return json({ error: "Sign in again." }, 401);
  const [newest] = releases();
  return json({
    about: opening(new URL(request.url).searchParams.get("at") ?? "") ?? null,
    news: newest ? { version: newest.version, names: newest.names } : null,
  }, 200, { "cache-control": "private, max-age=300" });
}
