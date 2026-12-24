import type { BuildOptions } from "esbuild";
import { fileURLToPath } from "node:url";

const script = (entry: string, format: "esm" | "iife", whole = false): BuildOptions => ({
  entryPoints: [fileURLToPath(new URL(entry, import.meta.url))], bundle: true, minify: true, target: "es2019", format, legalComments: "none", banner: { js: "/* FrondSight, MIT */;" }, define: { WHOLE: String(whole) },
  // Without the settings of this project, which put "use strict" in front. Some pages lock what we want to hear from, such as history.pushState. With that word the script would stop there and count nothing.
  tsconfigRaw: "{}",
});
/** How each file of the script is built. scripts/build-tracker.mjs and the tests take it from here, so both speak of the same bytes. */
export const SCRIPTS = {
  // "iife" puts a function around it. Without one, its short names would be names of the page as well, and could take the place of theirs.
  "f.js": script("tag.ts", "iife"),
  "f-more.js": script("more.ts", "esm"),
  // Both in one, for sites that pass the script on by themselves.
  "f-all.js": script("tag.ts", "iife", true),
  // For pages that were written for DataFast. They ask for it with a line of its own.
  "f-moved.js": script("moved.ts", "iife"),
};
/** What /f.js may weigh with brotli. Where a new part does not fit, it belongs into more.ts, or something else has to go there. */
export const ROOM = 3_072;
