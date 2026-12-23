import type { BuildOptions } from "esbuild";
import { fileURLToPath } from "node:url";

const script = (entry: string, format: "esm" | "iife", whole = false): BuildOptions => ({
  entryPoints: [fileURLToPath(new URL(entry, import.meta.url))], bundle: true, minify: true, target: "es2019", format, legalComments: "none", banner: { js: "/* FrondSight, MIT */" }, define: { WHOLE: String(whole) },
});
/** How each file of the script is built. scripts/build-tracker.mjs and the tests take it from here, so both speak of the same bytes. */
export const SCRIPTS = {
  // "esm" only means that nothing is put around it. The script already keeps its names to itself.
  "f.js": script("tracker.ts", "esm"),
  "f-more.js": script("more.ts", "esm"),
  // Both in one, for sites that pass the script on by themselves.
  "f-all.js": script("tracker.ts", "iife", true),
  // For pages that were written for DataFast. They ask for it with a line of its own.
  "f-moved.js": script("moved.ts", "iife"),
};
/** What /f.js may weigh with brotli. The first 120 of these bytes that a new part needs are kept for links to a checkout. */
export const ROOM = 3_000;
