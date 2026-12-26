/** Next leaves these folders out of the standalone server. With them in place, the server runs on its own. */
import { cpSync } from "node:fs";
cpSync("public", ".next/standalone/public", { recursive: true });
cpSync("docs", ".next/standalone/docs", { recursive: true });
cpSync(".next/static", ".next/standalone/.next/static", { recursive: true });
