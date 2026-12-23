import type { MetadataRoute } from "next";
import { notFound } from "next/navigation";
import { PUBLIC_PAGES } from "@/components/public/pages.ts";
import { hosted } from "@/lib/core/env.ts";
import { requestOrigin } from "@/lib/origin.ts";

export const dynamic = "force-dynamic";
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  if (!hosted()) notFound();
  const origin = await requestOrigin();
  return PUBLIC_PAGES.map(path => ({ url: origin + path }));
}
