import { plural } from "@/lib/core/sites.ts";
import { count } from "@/lib/format.ts";
import type { Silent } from "@/lib/query/accounts.ts";
import { filterLabel, groupOf, type FilterKey } from "@/lib/query/filters.ts";
import { ui } from "./ui";

const list = new Intl.ListFormat("en-GB", { type: "conjunction" });
/** What an account lacks, in words. Where it came from is all known or not at all, by whether its first visit is. */
const lacks = (keys: FilterKey[]) => list.format([...new Set(keys.map(key => (groupOf(key) === "from" || key === "entry" ? "visit that brought them" : filterLabel(key).toLowerCase())))]);

/** Beside numbers that go by accounts: of how many nobody knows what the filters ask. Without this they would seem to be somewhere else. */
export function UnknownAccounts({ silent, noun }: { silent: Silent | null; noun: string }) {
  if (!silent) return null;
  return <p className={ui.hint}>{silent.accounts === silent.of ? `Nobody knows the ${lacks(silent.keys)} for any of your ${plural(noun)}, so none can be shown here.`
    : `For ${count(silent.accounts)} of ${count(silent.of)} ${plural(noun)} nobody knows the ${lacks(silent.keys)}, so they are left out.`}</p>;
}
