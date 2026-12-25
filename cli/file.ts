import type { BuildOptions } from "esbuild";
import { fileURLToPath } from "node:url";
import { VERSION } from "../lib/version.ts";

/**
 * One file that runs by itself. An older Node has to read it as far as the sentence that says so, hence the old target. The
 * function around it brings `require`: without an ending, and in a folder of modules, Node reads the file as a module, which has none.
 */
export const PROGRAM: BuildOptions = {
  entryPoints: [fileURLToPath(new URL("main.ts", import.meta.url))], bundle: true, minify: true, platform: "node", format: "cjs", target: "node12", legalComments: "none", charset: "utf8", tsconfigRaw: "{}",
  banner: { js: `#!/usr/bin/env node
/* FrondSight ${VERSION}, MIT. Your numbers in a terminal: node frondsight.cjs help */
if (parseInt(process.versions.node, 10) < 22) { console.error("This needs Node 22 or later. Here is " + process.versions.node + "."); process.exit(2); }
(function (require) {` },
  footer: { js: `})(typeof require === "function" ? require : process.getBuiltinModule("node:module").createRequire(process.cwd() + "/"));` },
};
