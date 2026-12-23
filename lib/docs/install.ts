/** The guide of each platform as a page, so that somebody sees before signing up how FrondSight gets into what they have. */
import { GUIDES, type Guide } from "../install.ts";

const ADDRESS = "https://analytics.example.com", SITE = "your-site-id";
/** Tags in a sentence are code, or a page would show half of them. */
const tags = (text: string) => text.replace(/<\/?\w+ ?\/?>/g, "`$&`");
const lines = ({ key, label, file, language, where, note, code }: Guide) => `# Add FrondSight to ${key === "html" ? "any website" : label}

${key === "html" ? "These two lines work on every website, whatever it was made with." : key === "builder" ? "The assistant that builds your site can put FrondSight into it. It needs to be told once." : `Two lines put FrondSight on a site that is made with ${label}. Nothing has to be installed.`}

**${key === "builder" ? "What to do." : "Where they go."}** ${tags(where)}

**${file}**

\`\`\`${language}
${code(ADDRESS, SITE, {})}
\`\`\`
${note ? `\n${tags(note)}\n` : ""}
\`${SITE}\` is the id of your site. In FrondSight, **Settings → Tracking** has the same lines with your id in them. There you can also switch on what else the script should count: leads, clicks to other sites, downloads, sent forms and payment links.

## See whether it works

Open your site in a new tab. The visit is on the page **Live** within seconds. If it is not, [this is what usually keeps it away](../tracking.md#when-nothing-arrives).

## What comes next

- [Say who is signed in](../tracking.md#say-who-is-signed-in), so that a visit, a signup and a payment belong together.
- [How do you sell?](../selling.md) leads to the lines that tie a payment to the visit it came from.
- [Count what people do](../tracking.md#events) with events of your own.
`;
export const guideSheets = () => GUIDES.map(guide => ({ path: `install/${guide.key}`, name: guide.label, text: lines(guide), source: "lib/install.ts", description: `Where the script of FrondSight goes in ${guide.key === "html" ? "a plain website or anything else" : guide.label}, the lines to paste, and how to see that it works.` }));
/** All of them as a list, for the chapter that leads to them. */
export const GUIDE_LINES = () => GUIDES.map(guide => `- [${guide.label}](install/${guide.key}.md)`).join("\n");
