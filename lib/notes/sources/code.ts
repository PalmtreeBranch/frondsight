import { instant, isMerge, line, subject, typeOf } from "../texts.ts";
import type { Found } from "../types.ts";
import { dig, list, text } from "./shape.ts";

/**
 * What GitHub and GitLab say about a project, with those that speak like GitHub: Gitea and Forgejo. Their messages are full of
 * names, mail addresses and pictures. Nothing of that is read here, and only the default branch counts.
 */
export interface Wanted { commits: boolean; releases: boolean; deployments: boolean; /** Only commits that begin with one of these, such as "feat" for "feat: a new page". Empty for all of them. */ only: readonly string[] }
/** `name` is the project, to show that the two are connected. `found` can be empty, because most of what happens is no note. */
export interface Told { name: string; found: Found[] }

/** More commits at once than this are one note. */
const MANY = 20;
const isWanted = (message: string, only: readonly string[]) => { if (!only.length) return true; const type = typeOf(message); return !!type && only.includes(type); };
function commitsOf(all: { message: string; link: string }[], { total, at, compare, only }: { total: number; at: Date; compare: string; only: readonly string[] }): Found[] {
  const found: Found[] = all.flatMap(({ message, link }) => { const words = subject(message); return words && isWanted(words, only) ? [{ kind: "commit", at, text: words, link }] : []; });
  const many = only.length ? found.length : Math.max(found.length, total);
  return many > MANY && found.length ? [{ kind: "commit", at, text: `${many} commits`, link: compare }] : found;
}
/** A preview of every branch is deployed as well. Only what the visitors see is worth a note. */
const deployed = (place: string, key: string, at: Date, link: string): Found => ({ kind: "release", at, text: line(`Deployed to ${place || "production"}`, 200), link: link || null, key });
const isLive = (place: string) => /^(?:prod|live\b)/i.test(place);

export function fromGitHub(event: string, body: unknown, wanted: Wanted, arrived: Date): Told {
  const name = line(text(body, "repository", "full_name"), 200), told = (found: Found[] = []): Told => ({ name, found });
  if (event === "release" && wanted.releases && dig(body, "action") === "published") {
    const release = dig(body, "release");
    return told([{ kind: "release", at: instant(dig(release, "published_at")) ?? arrived, text: line(text(release, "name") || text(release, "tag_name"), 200), link: text(release, "html_url") }]);
  }
  if (event === "deployment_status" && wanted.deployments && dig(body, "deployment_status", "state") === "success") {
    const place = text(body, "deployment", "environment"), id = text(body, "deployment", "id");
    return told(id && (dig(body, "deployment", "production_environment") === true || isLive(place)) ? [deployed(place, `github:${name}:${id}`, instant(dig(body, "deployment_status", "created_at")) ?? arrived, text(body, "deployment_status", "environment_url"))] : []);
  }
  if (event !== "push" || !wanted.commits || dig(body, "deleted") === true || text(body, "ref") !== `refs/heads/${text(body, "repository", "default_branch")}`) return told();
  // GitHub says which commits are new to it. Gitea and Forgejo do not, and send the newest five with the number of all.
  const commits = list(body, "commits").filter(commit => dig(commit, "distinct") !== false).map(commit => ({ message: text(commit, "message"), link: text(commit, "url") }));
  return told(commitsOf(commits, { total: Number(text(body, "total_commits")) || 0, at: instant(dig(body, "repository", "pushed_at")) ?? arrived, compare: text(body, "compare") || text(body, "compare_url"), only: wanted.only }));
}

/** `sent` is when the message left, which only newer versions say. */
export function fromGitLab(body: unknown, wanted: Wanted, sent: Date | null, arrived: Date): Told {
  const kind = text(body, "object_kind"), project = dig(body, "project"), address = text(project, "web_url"), told = (found: Found[] = []): Told => ({ name: line(text(project, "path_with_namespace"), 200), found }), at = sent ?? arrived;
  if (kind === "release" && wanted.releases && dig(body, "action") === "create") return told([{ kind: "release", at: instant(dig(body, "released_at")) ?? at, text: line(text(body, "name") || text(body, "tag"), 200), link: text(body, "url") }]);
  if (kind === "deployment" && wanted.deployments && dig(body, "status") === "success") {
    const place = text(body, "environment"), id = text(body, "deployment_id");
    return told(id && (text(body, "environment_tier") === "production" || isLive(place)) ? [deployed(place, `gitlab:${text(project, "path_with_namespace")}:${id}`, at, text(body, "environment_external_url"))] : []);
  }
  const all = list(body, "commits"), before = text(body, "before");
  if (kind !== "push" || !wanted.commits || text(body, "ref") !== `refs/heads/${text(project, "default_branch")}`) return told();
  const after = text(body, "after");
  // The button for a test sends the newest commits again, and only there one of them is also what came before. Out of an empty project it sends an example.
  if (all.some(commit => text(commit, "id") === before) || /^https?:\/\/test\.example\.com\//.test(address)) return told();
  const commits = all.map(commit => ({ message: text(commit, "message"), link: text(commit, "url") }));
  // It does not say which commits are new to it either, so a merge brings a whole branch along. Then the merge speaks for all of them.
  const merges = commits.filter(({ message }) => isMerge(message) && subject(message));
  return told(commitsOf(merges.length ? merges : commits, { total: merges.length ? 0 : Number(text(body, "total_commits_count")) || 0, at, /* Before the first push there is nothing to compare with. */ compare: /^0*$/.test(before) ? `${address}/-/commits/${after}` : `${address}/-/compare/${before}...${after}`, only: wanted.only }));
}
