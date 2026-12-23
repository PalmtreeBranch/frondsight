import { ui } from "@/components/app/ui";

/** "EUR 12 a month", with the amount as the part that is seen first. */
export function Price({ text }: { text: string }) {
  const [currency, amount, ...every] = text.split(" ");
  return <p className={ui.price}><b style={{ whiteSpace: "nowrap" }}>{currency} {amount}</b> {every.join(" ")}</p>;
}
