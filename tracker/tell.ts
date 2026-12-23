/** How the first file asks the second: what is going on, and whatever belongs to it. The answer is what the first file goes on with. */
export type More = (what: Tell | string, ...given: any[]) => any;
/** What the first file tells. As numbers they take little room and are never mistaken for something that the page says, such as frondsight("link", address). */
export const enum Tell {
  /** Asks for the page to count: its path and what stands after #. */ Path,
  /** Something was not sent. */ Quiet,
  /** A message is about to leave, from this address. */ Message,
  /** What came back for a message, or nothing. */ Answer,
  /** A page view was counted. */ View,
  /** Somebody follows a link. Answered with nothing, it does not count as one that leads away. */ Away,
  /** Something was added to the page, or it is there for the first time. */ Look,
}
/**
 * What stands in the address in front of the id of a visitor who agreed, on its way to another host of the site: #frondsight_id_.
 * No page has a part of that name, and a script that looks up the part behind # can read it. It comes last, so apps that read their
 * page from there still find it. Some of them make a page of it, with a slash.
 */
export const HANDED = /#!?\/?frondsight_id_/;
