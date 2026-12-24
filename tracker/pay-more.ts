import { lend } from "./lend.ts";

/** Nothing, or a visit that we wrote there. Everything else is the shop's own, and stays. */
const OURS = /^(fs_visit_.*)?$/;

/**
 * What opens a checkout and is no link: the buttons of Polar and Paddle, Stripe's button and its table, and forms. They take along who
 * comes, as the links do in the first file, which knows whether that is an account or the visit. Nobody ever waits for this: where the
 * file is late or blocked, people buy as before, and only the visit is missing. Gives back what to do when somebody else is there, or
 * something new is on the page.
 */
export function checkouts(w: any): () => void {
  const tried = <T>(what: () => T): T | undefined => { try { return what(); } catch { /* there is none then */ } };
  const pay = (link: string, whose?: string): string => w.frondsight("pay", link, whose) || link;

  // The scripts of Polar and Paddle look at the button when it is pressed, and hear of that after this does.
  addEventListener("click", event => {
    const target = event.target as Element, near = (what: string) => (target.closest ? target.closest(what) : null), polar = near("[data-polar-checkout]");
    for (const name of ["href", "data-polar-checkout"]) lend(polar, name, link => (/^http/.test(link) ? pay(link, "polar") : undefined));
    lend(near(".paddle_button"), "data-custom-data", said => {
      const own = /^\s*(\{|$)/.test(said) && JSON.parse(said || "{}"), visit = w.frondsight.visit;
      return own && visit && OURS.test(own.frondsight_visit || "") ? JSON.stringify({ ...own, frondsight_visit: visit }) : undefined;
    });
  }, true);

  addEventListener("submit", event => tried(() => {
    const form = event.target as HTMLFormElement, by = (event as SubmitEvent).submitter, whose = form.dataset.frondsightPay, to = new URL((by && by.getAttribute("formaction")) || form.getAttribute("action")!, document.baseURI);
    if (whose == null && !/^buy\.stripe\.com$|\.polar\.sh$/.test(to.hostname)) return;
    // A browser puts the fields of the form in the place of whatever stands behind the ? of its address, so this has to be a field too.
    to.search = "";
    const [[name, who]] = new URL(pay(to.href, whose)).searchParams, own = form.querySelector<HTMLInputElement>(`[name=${name}]`);
    if (own) { if (OURS.test(own.value)) own.value = who; return; }
    const field = document.createElement("input");
    field.type = "hidden"; field.name = name; field.value = who; form.append(field);
    setTimeout(() => field.remove(), 1_000);
  }), true);

  // Stripe's two take it as an attribute, also after they were drawn.
  const wrote = new WeakMap<Element, string>();
  const mark = () => {
    const who = tried(() => new URL(pay("https://buy.stripe.com/")).searchParams.get("client_reference_id")) || w.frondsight.visit;
    if (who) for (const element of document.querySelectorAll("stripe-buy-button,stripe-pricing-table")) {
      const is = element.getAttribute("client-reference-id") || "";
      if (is !== who && (OURS.test(is) || is === wrote.get(element))) { wrote.set(element, who); element.setAttribute("client-reference-id", who); }
    }
  };
  mark();
  return mark;
}
