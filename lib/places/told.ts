import { placesShown, type Credit } from "./credit.ts";
import { HOW_SURE } from "./show.ts";

/** What stands beside numbers that are narrowed to a place, and below places to choose from. */
export interface PlacesTold { /** How sure a region and a city are. Null where only countries are meant, which are almost always right. */ sure: string | null; /** Whose file they are out of. Its licence ends without the link. */ credits: Credit[] }

/** `names` are filters, such as `country` or `city.not`. Null where nothing has to be said: no place is among them, or this install never knew more than the clock of a visitor says. */
export async function placesTold(names: string[]): Promise<PlacesTold | null> {
  const keys = names.map(name => name.split(".")[0]), guess = keys.includes("region") || keys.includes("city");
  if (!guess && !keys.includes("country")) return null;
  const credits = await placesShown();
  return credits && (guess || credits.length) ? { sure: guess ? HOW_SURE : null, credits } : null;
}
