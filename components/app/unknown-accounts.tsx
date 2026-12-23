import { silentWords, type Silent } from "@/lib/query/accounts.ts";
import { ui } from "./ui";

/** Beside numbers that go by accounts, or by what a server says about them: of how many nobody knows what the filters ask. `noun` is what they are. */
export const UnknownAccounts = ({ silent, noun }: { silent: Silent | null; noun: string }) => silent && <p className={ui.hint}>{silentWords(silent, noun)}</p>;
