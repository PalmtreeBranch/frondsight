import { QUEUE_HASH } from "./snippet.ts";

/**
 * How a site with a content security policy lets the script in, for each place where such a policy stands. The app shows them
 * with the address that the script comes from, and docs/policy.md has the same ones for everybody.
 */
export interface Policy { key: string; label: string; file: string; language: string; where: string; code: (origin: string) => string }

/** The two additions, for whoever has a policy already. */
export const additions = (origin: string) => `script-src   '${QUEUE_HASH}' ${origin}
connect-src  ${origin}`;
/** `open` is for what writes scripts of its own into its pages. Beside a hash, browsers no longer heed 'unsafe-inline', and those would stop. */
const rule = (origin: string, open = false) => `script-src 'self' ${open ? "'unsafe-inline'" : `'${QUEUE_HASH}'`} ${origin}; connect-src 'self' ${origin}`;

export const POLICIES: Policy[] = [
  {
    key: "next", label: "Next.js", file: "next.config.ts", language: "ts", where: "In the headers of the configuration. If proxy.ts makes a nonce for each page, give it to both script tags as well, with nonce={nonce}, and add only the address.",
    code: origin => `const policy = "${rule(origin, true)}";

export default {
  async headers() {
    return [{ source: "/(.*)", headers: [{ key: "Content-Security-Policy", value: policy }] }];
  },
};`,
  },
  {
    key: "vercel", label: "Vercel", file: "vercel.json", language: "json", where: "In the root of the project.",
    code: origin => `{
  "headers": [
    {
      "source": "/(.*)",
      "headers": [
        { "key": "Content-Security-Policy", "value": "${rule(origin)}" }
      ]
    }
  ]
}`,
  },
  { key: "netlify", label: "Netlify", file: "_headers", language: "text", where: "In the folder that is published. Cloudflare Pages reads the same file.", code: origin => `/*\n  Content-Security-Policy: ${rule(origin)}` },
  { key: "meta", label: "A tag in the page", file: "index.html", language: "html", where: "In the head, above every script. If the server sends a policy too, both have to let the script in.", code: origin => `<meta http-equiv="Content-Security-Policy" content="${rule(origin)}">` },
  { key: "nginx", label: "Nginx", file: "nginx.conf", language: "nginx", where: "In the server block of the site. A location with an add_header of its own needs the line as well.", code: origin => `add_header Content-Security-Policy "${rule(origin)}" always;` },
  { key: "apache", label: "Apache", file: ".htaccess", language: "apache", where: "In the root of the site, or in its virtual host. It needs mod_headers.", code: origin => `Header always set Content-Security-Policy "${rule(origin)}"` },
  {
    key: "wordpress", label: "WordPress", file: "functions.php", language: "php", where: "If a security plugin sends the policy, add the address there. If your theme does, it stands in functions.php.",
    code: origin => `add_action('send_headers', function () {
  header("Content-Security-Policy: ${rule(origin, true)}");
});`,
  },
];
