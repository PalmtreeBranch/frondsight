import type { MetadataRoute } from "next";
import { notFound } from "next/navigation";
import { PUBLIC_PAGES } from "@/components/public/pages.ts";
import { PUBLIC_BOTS } from "@/lib/bots/public.ts";
import { hosted } from "@/lib/core/env.ts";
import { releases } from "@/lib/docs/news.ts";
import { library } from "@/lib/docs/read.ts";
import { shelf } from "@/lib/guides.ts";
import { signupOpen } from "@/lib/operator.ts";
import { requestOrigin } from "@/lib/origin.ts";

export const dynamic = "force-dynamic";
/** Empty while something is still missing, because no page may be listed until then. */
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  if (!hosted()) notFound();
  const origin = await requestOrigin();
  if (!signupOpen()) return [];
  // Only of these is it known when their pages changed last.
  return [...[...PUBLIC_PAGES, ...[...library().all.keys()].map(path => `/docs/${path}`), ...PUBLIC_BOTS.map(({ id }) => `/bots/${id}`)].map(path => ({ url: origin + path })), ...[...shelf("guides"), ...shelf("compare")].map(({ path, day }) => ({ url: origin + path, lastModified: day })), ...releases().map(({ version, day }) => ({ url: `${origin}/news/${version}`, ...(day && { lastModified: day }) }))];
}
