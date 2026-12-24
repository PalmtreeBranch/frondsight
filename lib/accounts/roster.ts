import { calledApp } from "../auth/oauth.ts";
import { ownerOf } from "../auth/rights.ts";
import type { Role } from "../auth/roles.ts";
import { pool, sql } from "../core/db.ts";
import { date } from "../format.ts";
import { connectedBy } from "../search/connection.ts";
import type { Left } from "../workspace/beyond.ts";
import { leftIn } from "../workspace/left.ts";
import { peopleOf } from "./people.ts";

/**
 * The people of a workspace the way their list shows them. All of it are plain values, because it goes to the browser of whoever
 * may change them: what things are called and when they were used last, and nothing that opens anything.
 */
export interface Listed {
  id: string; email: string; role: Role; /** The day they came in. */ since: string;
  /** Nobody can remove them or change their role. */ owner: boolean;
  /** Null for every site. The id of a site that is deleted can still stand here. */ sites: string[] | null;
  /** What they made and what goes on without them. */ left: Left[];
  /** Their connected apps. */ apps: string[];
  /** The sites whose search terms come with their Google account. */ terms: string[];
}
export interface Roster {
  people: Listed[];
  /** The sites that somebody can be let in for, the oldest first, each with its first domain. */ sites: { id: string; name: string; host: string | null }[];
  /** The sites that write to Slack. */ slack: string[];
}

/** With `changes` it also says what each of them made. That is for whoever can end it. */
export async function rosterOf(workspaceId: string, changes: boolean): Promise<Roster> {
  const [people, owner, sites] = await Promise.all([peopleOf(workspaceId), ownerOf(workspaceId), sql<Roster["sites"][number] & { slack: boolean }>("select id, name, hostnames[1] as host, slack_webhook_enc is not null as slack from frondsight.sites where workspace_id = $1 and closed_at is null order by created_at, id", [workspaceId])]);
  const [left, apps, terms] = changes ? await Promise.all([leftIn(pool(), workspaceId), sql<{ by: string; name: string; redirect_uri: string }>("select g.member_id as by, c.name, g.redirect_uri from frondsight.oauth_grants g join frondsight.oauth_clients c on c.id = g.client_id where g.workspace_id = $1 and g.turn > 0 and g.refresh_expires_at > now() order by g.created_at, g.id", [workspaceId]), connectedBy(workspaceId)]) : [new Map<string, Left[]>(), [], []];
  return {
    people: people.map(({ id, email, role, sites, since }) => ({
      id, email, role, sites, since: date(since, "UTC"), owner: id === owner?.id, left: left.get(id) ?? [],
      apps: [...new Set(apps.filter(app => app.by === id).map(app => calledApp(app.name, app.redirect_uri)))], terms: terms.filter(one => one.by === id).map(({ site }) => site),
    })),
    sites: sites.map(({ id, name, host }) => ({ id, name, host })), slack: changes ? sites.filter(site => site.slack).map(({ id }) => id) : [],
  };
}
