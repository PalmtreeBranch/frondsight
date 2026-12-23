import { heardOf } from "@/lib/bots/take.ts";
import { botState } from "@/lib/query/bots.ts";
import { forMember } from "../../access.ts";

/** Whether visits of bots arrive, for the settings that wait for the first one. */
export const GET = (_: Request, { params }: { params: Promise<{ site: string }> }) => forMember(params, async site => {
  const { first, last, latest, proxy, quiet } = await botState(site), heard = heardOf(site.id);
  return { first, last, latest: latest.slice(0, 1).map(({ name, proof, path }) => ({ name, proof, path })), proxy: proxy || !!heard?.proxy, quiet, heard: heard && { visits: heard.visits, left: heard.left, hosts: heard.hosts } };
}, { free: true });
