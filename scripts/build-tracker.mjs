import { build } from "esbuild";
import { gzipSync } from "node:zlib";
import { readFileSync } from "node:fs";

// "esm" only means that nothing is put around it. The script already keeps its names to itself.
await build({ entryPoints: ["tracker/tracker.ts"], outfile: "public/f.js", bundle: true, minify: true, target: "es2019", format: "esm", legalComments: "none", banner: { js: "/* FrondSight, MIT licensed */" } });
import { cpSync } from "node:fs";
cpSync("sdk/frondsight.mjs", "public/sdk/frondsight.mjs");
const file = readFileSync("public/f.js");
console.log(`public/f.js ${file.length} bytes, ${gzipSync(file).length} gzipped`);
