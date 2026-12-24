import type { ReactNode } from "react";
import { facts } from "@/lib/legal/facts.ts";
import { billingReady, operator, statusPage, supportEmail } from "@/lib/operator.ts";
import { Answer, Answers } from "./answers";

/**
 * What people ask about the product before they sign up. What they ask about the contract stands beside the prices. An answer that is
 * not true on this install is missing together with its question, and what a claim says comes from `facts`, like everywhere else.
 */
export function Questions() {
  const fact = facts(), paid = billingReady(), who = operator(), email = supportEmail(), status = statusPage();
  const all: [question: string, answer: ReactNode, asked?: boolean][] = [
    ["Do I have to write code?", <>Not for visits, sources and payments. They take one script tag, and a key from your payment provider. {fact.ties} From then on you see accounts too.</>],
    ["Is there a free plan?", <>No. {fact.trial} {fact.selfhost}</>, paid],
    ["Do my reports close when I get too many visitors?", <>No. {fact.over} {fact.ceiling} <a href="/pricing#more">What happens when you send more</a></>, paid],
    ["Can my history come along?", <>Yes, as sums for each day, from DataFast, Plausible, Umami, Google Analytics or a table of your own. We have not tried DataFast and Google Analytics with a real account yet. Payments come from your payment provider, back to the first one. <a href="/docs/history">How to bring it</a></>],
    ["What if a browser blocks the script?", <>Then the visit is missing. The customer is not, once your server, your database or your payment provider tells us about them. Fewer browsers block the script when it comes from your own domain. <a href="/docs/own-domain">How that works</a></>],
    ["Do I need a cookie banner?", <>The script sets no cookies, and it keeps nothing in the browser of a visitor until you tell it that they agreed. Whether you have to ask them for anything else depends on your country and on what you send. <a href="/docs/privacy">What is stored</a></>],
    ["Do you record sessions?", <>No. You see the way of a visit from page to page, but no mouse, and nothing that somebody types.</>],
    ["Does it slow my site down?", <>The script is about 3 kB and loads beside your page. When we do not answer, your page opens and works all the same. <a href="/docs/tracking">How it loads</a></>],
    ["Does it work across subdomains?", <>Yes. Subdomains belong to your site, and so do other domains once you add them. Whoever goes from one to another on the same day is one visitor.</>],
    ["Can a customer or an investor look at it?", <>Yes. Invite them to a single site, to read only. Or send them a link that shows the numbers you choose, and no single visit. <a href="/docs/sharing">How to share</a></>],
    ["I have no company. Can I sign up?", <>If you work for yourself, yes. {fact.alone}</>],
    ["What does it not have?", <>Recordings of visits, names and faces of your visitors, an app in the stores, and a search for who mentions you on X or Reddit.</>],
    ["Who runs this, and who helps?", <>{who?.name} runs it. {fact.support}</>, !!who && !!fact.support],
    ["Does it work right now?", <>The <a href={status} rel="noreferrer">status page</a> says so. It stands somewhere else, so it answers when we do not.</>, !!status],
  ];
  return <Answers id="questions" title="Before you ask">
    {all.filter(([, , asked = true]) => asked).map(([question, answer]) => <Answer key={question} to={question}><p>{answer}</p></Answer>)}
    <p>The <a href="/docs">docs</a> explain every page and every setting.{email && <> Your question is not here? <a href={`mailto:${email}`}>Write to us</a>.</>}</p>
  </Answers>;
}
