import type { Opened } from "../auth/keys.ts";
import type { Right } from "../auth/roles.ts";
import type { Site } from "../core/sites.ts";
import type { Viewer } from "../share/view.ts";

/**
 * Everything that can be asked and changed from outside, in one list for the HTTP API, for assistants and for the command line.
 * What stands in here is also what the reference shows, so nothing can be there and not be described.
 */
export interface Schema { type: "object"; properties: Record<string, object>; required?: string[]; additionalProperties: false }
interface Told { name: string; title: string; description: string; input: Schema }

export interface Report extends Told {
  /** What the answer holds, each field with one sentence. */ output: Record<string, unknown>;
  /** What somebody needs to ask it at all. Fields that need more are left out for whoever lacks it, and `leftOut` in the answer names them. */ right: Right;
  /** Why it knows no filters, for a report without that setting. */ everybody?: string;
  /** Never for an assistant: it reads words that strangers made up, and this names people of the workspace or an address that shows its numbers. */ programs?: true;
  scope?: undefined;
  run(site: Site, args: Record<string, unknown>, viewer: Viewer): Promise<unknown>;
}
/** About all sites of a workspace that the asker may see. */
export interface WorkspaceReport extends Omit<Report, "scope" | "run" | "right" | "output"> { right: Right | null; scope: "workspace"; run(place: Place, args: Record<string, unknown>, viewer: Viewer): Promise<unknown> }

/** With `dry` a change says what would happen, and does nothing. `may` says what whoever asks can do beside the right of the change, for the few things that need more, such as to delete for good. Where nobody passes it on, they cannot. */
export interface How { dry: boolean; may?: (right: Right) => boolean }
/** Who makes a change, for the list of changes. */
export interface By { kind: "member" | "key" | "app"; id: string; name: string; /** Whose key or app it is. */ person?: string | null; /** Whether it opens every site, so that it may hear of another one. */ all?: boolean }
export interface Change extends Told {
  right: Right;
  /** Something is gone afterwards, so an assistant asks first. */ destroys?: true; /** Also where the reports are locked, because nobody has to pay to leave. */ evenLocked?: true; /** Never for an assistant, because a text that a stranger made up could ask it for this. */ programs?: true;
  scope?: undefined;
  run(site: Site, args: Record<string, unknown>, by: By, how: How): Promise<unknown>;
}
export interface WorkspaceChange extends Omit<Change, "scope" | "run"> { scope: "workspace"; run(place: Place, args: Record<string, unknown>, by: By, how: How): Promise<unknown> }
/** A workspace, as far as a key or an app may see it: `sites` are those that it opens. */
export interface Place { opened: Opened; sites: Site[] }
