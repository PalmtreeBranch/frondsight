/** Notes stand under the charts and say what happened on a day. Used on the page and on the server. */
export const KINDS = { note: "Note", release: "Release", commit: "Commit", mention: "Mention", source: "New site" } as const;
export type NoteKind = keyof typeof KINDS;
export const isKind = (value: unknown): value is NoteKind => typeof value === "string" && Object.hasOwn(KINDS, value);

/** Where notes can come from by themselves. */
export const SOURCES = { github: "GitHub", gitlab: "GitLab", feed: "Feed", hackernews: "Hacker News", bluesky: "Bluesky", posts: "Links from elsewhere" } as const;
export type SourceKind = keyof typeof SOURCES;
export const isSourceKind = (value: unknown): value is SourceKind => typeof value === "string" && Object.hasOwn(SOURCES, value);

/** Who wrote a note: somebody here, a program with a key, a connected app such as an assistant, one of the sources, or FrondSight itself. */
export type MadeBy = "person" | "key" | "app" | "source" | "self";

/** What a person writes by hand has to fit under a chart. A program may say a little more. */
export const TEXT = { person: 280, other: 500 } as const;
/** Of any text from outside, no more than this is looked at. */
export const READ = 2_000;

/** Something that a source found, before anybody looked whether it is there already. */
export interface Found {
  kind: Exclude<NoteKind, "source">;
  /** When it happened. Null when nobody said, which means now. */ at: Date | null;
  text: string; /** In the one form that `linkOf` gives it. */ link: string | null;
  /** What tells it from every other one. Without it the link does, or else its time and its words. */ key?: string;
  /** The word that found it. */ word?: string;
}

export interface Note {
  id: number; kind: NoteKind;
  /** The date it belongs to, in the time zone of the site. */ day: string; /** The moment, or null when it is about the whole day. */ at: string | null;
  text: string; link: string | null; /** Where the link leads, such as "Bluesky", or a host. */ service: string | null;
  /** What to write where there is little room: the text, or else what it is. */ title: string;
  by: MadeBy; /** The address of whoever wrote it, as long as they are in the workspace. Members who are in for every site see it, nobody else. */ author: string | null;
  source: SourceKind | null; word: string | null; hidden: boolean;
  /** The saved campaign link that the post holds. */ linkId: string | null;
  created: string;
}
