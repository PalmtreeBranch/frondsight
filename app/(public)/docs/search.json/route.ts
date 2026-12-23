import { mayAsk } from "@/components/public/docs/found";
import { visitor } from "@/components/public/signed-in.ts";
import { json } from "@/lib/api/http.ts";
import { hosted } from "@/lib/core/env.ts";
import { search } from "@/lib/docs/search.ts";

/** What fits while somebody types in the field. On an install of one's own the documentation is for whoever is signed in. */
export async function GET(request: Request) {
  if (!hosted() && !(await visitor())) return json({ error: "Sign in again." }, 401);
  if (!mayAsk(request.headers)) return json({ error: "That was a lot of searches in a short time. Wait a minute, then go on." }, 429, { "retry-after": "10" });
  return json({ found: search(new URL(request.url).searchParams.get("q") ?? "") }, 200, { "cache-control": "private, max-age=300" });
}
