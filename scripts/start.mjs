/**
 * Starts FrondSight without Docker, after a build. It listens on this machine only until BIND says otherwise, and keeps
 * its data in the project folder, not in the build, which the next build replaces.
 */
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url)), server = resolve(root, ".next/standalone/server.js"), settings = resolve(root, ".env");
if (!existsSync(server)) { console.error("There is no build yet. Run: npm run build"); process.exit(1); }
if (existsSync(settings)) process.loadEnvFile(settings);
process.env.DATA_DIR = resolve(root, process.env.DATA_DIR || ".data");
// Most shells and hosts set HOSTNAME to the name of the machine. Next would listen on that name alone.
process.env.HOSTNAME = process.env.BIND || "127.0.0.1";
process.env.PORT ||= "3000";
await import(pathToFileURL(server).href);
