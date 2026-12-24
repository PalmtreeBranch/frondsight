import { allSilent, silentWords, type Silent } from "@/lib/query/accounts.ts";
import { ui } from "./ui";

/** Beside numbers that go by accounts, or by what a server says about them: of how many nobody knows what the filters ask. `noun` is what they are. Where the page is `empty`, `NothingFits` says it when that goes for all of them, and `so` is what follows on a page of sums. */
export const UnknownAccounts = ({ silent, noun, empty, so }: { silent: Silent | null; noun: string; empty?: boolean; so?: string }) => silent && !(empty && allSilent(silent)) && <p className={ui.hint}>{silentWords(silent, noun, so)}</p>;
