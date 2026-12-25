import { build } from "esbuild";
import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { brotliCompressSync, constants, gzipSync } from "node:zlib";
import { SCRIPTS } from "../tracker/files.ts";
import { PROGRAM } from "../cli/file.ts";

for (const [name, options] of Object.entries(SCRIPTS)) {
  await build({ ...options, outfile: `public/${name}` });
  // Neither Next.js nor the usual proxies pack this tightly, so next.config.ts hands out this one to every browser that takes it.
  const file = readFileSync(`public/${name}`), packed = brotliCompressSync(file, { params: { [constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_SIZE_HINT]: file.length } });
  writeFileSync(`public/${name}.br`, packed);
  console.log(`public/${name} ${file.length} bytes, ${gzipSync(file).length} gzipped, ${packed.length} with brotli`);
}
await build({ ...PROGRAM, outfile: "public/frondsight.cjs" });
console.log(`public/frondsight.cjs ${readFileSync("public/frondsight.cjs").length} bytes`);
cpSync("sdk", "public/sdk", { recursive: true });
