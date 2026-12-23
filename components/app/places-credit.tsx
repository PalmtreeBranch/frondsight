import { Fragment } from "react";
import { placesShown } from "@/lib/places/credit.ts";
import { HOW_SURE } from "@/lib/places/show.ts";
import { ui } from "./ui";

/**
 * Where regions and cities come from, for every page that names one. The licence of the file ends on a page without the link.
 * `short` is the link alone. On an install that knows only countries it is nothing. `by` is for a list that can be by many
 * things: only places have a credit, and countries out of the file need the link as well, but no word about an estimate.
 */
export async function PlacesCredit({ short, by }: { short?: boolean; by?: string }) {
  if (by !== undefined && !["country", "region", "city"].includes(by)) return null;
  const credits = await placesShown(), links = credits?.map(({ text, href }) => <Fragment key={href}> <a className={ui.link} href={href} target="_blank" rel="noreferrer">{text}</a></Fragment>);
  if (short || by === "country") return links?.length ? short ? <>{links}</> : <p className={ui.hint}>{links}</p> : null;
  return credits && <p className={ui.hint}><span title={HOW_SURE}>Regions and cities are estimated from the network of a visitor.</span>{links}</p>;
}
