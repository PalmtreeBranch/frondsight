import { after } from "next/server";
import { arrive } from "@/lib/accounts/signin.ts";
import { drop, enter, keep, kept, knows } from "@/lib/auth/browser.ts";
import { googleReady } from "@/lib/auth/google.ts";
import { currentMember } from "@/lib/auth/session.ts";

/** Google sends people back to here, with a code that is good once. The browser is sent on at once, because every page could read it in this address. */
export async function GET(request: Request) {
  if (!googleReady()) return new Response(null, { status: 404 });
  const go = (location: string) => new Response(null, { status: 303, headers: { location, "cache-control": "no-store" } });
  const away = await kept("away"), here = await arrive(new URL(request.url).searchParams, away, { me: await currentMember(), headers: request.headers, known: knows }, after);
  // Whoever comes back twice with the same address did not start here the second time.
  await drop("away");
  if (here.as === "member") { await enter(here.member, "google"); return go(here.next ?? "/"); }
  if (here.as === "back") { await keep("back", here.back); return go("/login/google"); }
  if (here.as === "asked") { await keep("ask", here.ask); return go("/login/code"); }
  return go(here.to);
}
