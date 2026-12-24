import { watch } from "./seen.ts";

/**
 * /f-moved.js, for sites that come from DataFast. With this one line more in the page, what their code and their pages say to that
 * script counts here as well, and nothing has to be written anew. Neither of the other two files ever loads it.
 *
 * While their script is still there, both hear every call, whichever comes first, so the two can be held against each other.
 */
(() => {
  const w = window as any;
  if (w.datafast && w.datafast.moved) return;
  // Whoever forgot the first of the two lines loses nothing.
  w.frondsight ||= function () { (w.frondsight.q ||= []).push(arguments); };

  const goal = (name: unknown, props?: object) => { if (typeof name === "string" && name.trim()) w.frondsight("track", name.trim(), props); };
  const heard = (name: unknown, given?: any) => {
    // A payment is told by whoever took it, together with the amount.
    if (name === "payment") return;
    if (name !== "identify") return goal(name, given);
    // Names, pictures and email addresses stay in the browser. Nothing here would keep them.
    const { user_id: userId, name: _name, image: _image, email: _email, ...rest } = given || {};
    if (userId) w.frondsight("identify", { userId, userProps: Object.keys(rest).length ? rest : undefined });
  };

  /** Their script, or the line that keeps calls until it is there. */
  let theirs: ((...args: unknown[]) => unknown) | undefined;
  const both: any = (...args: [unknown]) => {
    try { heard(...args); } catch { /* Theirs hears it all the same. */ }
    const answer = theirs ? theirs(...args) : void (both.q ||= []).push(args);
    // Once their script is gone, nobody comes for these any more.
    if (both.q && both.q.length > 100) both.q.shift();
    return answer;
  };
  // Theirs takes the calls that wait from this very place, and then puts itself there.
  const adopt = (given: any) => { if (given !== both) { theirs = typeof given === "function" ? given : undefined; Object.assign(both, given); } };
  adopt(w.datafast);
  both.moved = true;
  try { Object.defineProperty(w, "datafast", { configurable: true, get: () => both, set: adopt }); } catch { w.datafast = both; }
  for (const args of [...(both.q || [])]) try { heard(...(args as [unknown])); } catch { /* the next one */ }

  /** data-fast-goal-plan-type="pro" becomes plan_type: "pro". */
  const details = (element: Element, start: string) => {
    const props: Record<string, string> = {};
    for (const { name, value } of element.attributes) if (name.startsWith(start) && !/^data-fast-scroll-(threshold|delay)$/.test(name)) props[name.slice(start.length).replace(/-/g, "_")] = value;
    return props;
  };
  // An element that has our mark already says itself what it is called here.
  addEventListener("click", event => {
    const target = event.target as Element, marked = target.closest && target.closest("[data-fast-goal]");
    if (marked && !marked.hasAttribute("data-frondsight-event")) goal(marked.getAttribute("data-fast-goal"), details(marked, "data-fast-goal-"));
  }, true);
  const parts = watch("[data-fast-scroll]:not([data-frondsight-seen])", element => {
    const share = parseFloat(element.getAttribute("data-fast-scroll-threshold")!), after = parseInt(element.getAttribute("data-fast-scroll-delay")!, 10);
    return { share: share >= 0 && share <= 1 ? share : 0.5, after: after > 0 ? after : 0 };
  }, element => goal(element.getAttribute("data-fast-scroll"), details(element, "data-fast-scroll-")));
  let planned: any, visit = w.frondsight.visit;
  new MutationObserver(() => {
    planned ||= setTimeout(() => {
      planned = 0;
      const before = visit; visit = w.frondsight.visit;
      // Another page view, so each part can count again. The first one is no other one: it can come after what was in sight from the start.
      if (before && visit !== before) parts.anew(); else parts.look();
    }, 500);
  }).observe(document, { childList: true, subtree: true });
})();
