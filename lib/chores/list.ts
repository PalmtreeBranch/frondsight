import { adsChores } from "./ads.ts";
import { alerts } from "./alerts.ts";
import { alone, brought } from "./arrivals.ts";
import { BOT_CHORES } from "./bots.ts";
import { demoChore } from "./demo.ts";
import { history } from "./history.ts";
import { icons } from "./icons.ts";
import { imports } from "./imports.ts";
import { messages } from "./messages.ts";
import { mornings } from "./mornings.ts";
import { names } from "./names.ts";
import { noteChores } from "./notes.ts";
import { paid } from "./paid.ts";
import { payments } from "./payments.ts";
import { places } from "./places.ts";
import { money, rates } from "./rates.ts";
import { remove } from "./remove.ts";
import { scores } from "./scores.ts";
import { searchChores } from "./search.ts";
import { shield } from "./shield.ts";
import { tidy } from "./tidy.ts";
import { traffic } from "./traffic.ts";
import { twice } from "./twice.ts";
import type { Chore } from "./types.ts";
import { usage } from "./usage.ts";

/** All small work in the background. Each belongs to a part of the product, and this is the only place that knows them all. */
export const CHORES: Chore[] = [tidy, places, messages, payments, rates, money, imports, ...noteChores, ...adsChores, ...searchChores, scores as Chore, ...BOT_CHORES, icons, alerts, traffic as Chore, mornings, paid, twice, brought as Chore, alone as Chore, names, usage as Chore, demoChore as Chore, shield as Chore, remove, history];
