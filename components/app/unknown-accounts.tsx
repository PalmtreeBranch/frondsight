import { silentWords, type Silent } from "@/lib/query/accounts.ts";
import { ui } from "./ui";

/** Beside numbers that go by accounts: of how many nobody knows what the filters ask. */
export const UnknownAccounts = ({ silent, noun }: { silent: Silent | null; noun: string }) => silent && <p className={ui.hint}>{silentWords(silent, noun)}</p>;
