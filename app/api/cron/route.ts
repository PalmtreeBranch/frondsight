import { json } from "@/lib/api/http.ts";
import { goOnce } from "@/lib/core/scheduler.ts";
import { safeEqual } from "@/lib/core/secret.ts";

export const maxDuration = 300;

/** For hosts without a long-running process. Vercel Cron sends CRON_SECRET in exactly this form. */
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return json({ error: "CRON_SECRET is not set." }, 503);
  if (!safeEqual(request.headers.get("authorization") || "", `Bearer ${secret}`)) return json({ error: "Not allowed." }, 401);
  return json(await goOnce());
}
