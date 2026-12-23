import { Fragment } from "react";
import { placesShown } from "@/lib/places/credit.ts";
import { HOW_SURE } from "@/lib/places/show.ts";
import { ui } from "./ui";

/**
 * Where regions and cities come from, for every page that names one. The licence of the file ends on a page without the link.
 * `short` is the link alone. On an install that knows only countries it is nothing.
 */
export async function PlacesCredit({ short }: { short?: boolean }) {
  const credits = await placesShown(), links = credits?.map(({ text, href }) => <Fragment key={href}> <a className={ui.link} href={href} target="_blank" rel="noreferrer">{text}</a></Fragment>);
  return short ? links?.length ? <>{links}</> : null : credits && <p className={ui.hint}><span title={HOW_SURE}>Regions and cities are estimated from the network of a visitor.</span>{links}</p>;
}
