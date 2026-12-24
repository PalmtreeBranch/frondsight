import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL(".", import.meta.url)).replace(/\/$/, "") } },
  // The tests talk to a real database. The limit is there for what hangs, and not for a slow or busy computer.
  test: { include: ["tests/**/*.test.ts", "packages/*/tests/**/*.test.ts"], exclude: ["**/node_modules/**"], fileParallelism: false, testTimeout: 120_000, hookTimeout: 120_000, env: { APP_SECRET: "test-secret-test-secret-test-secret-1", TEST_DATABASE_URL: process.env.TEST_DATABASE_URL ?? "postgres://postgres:postgres@127.0.0.1:5432/frondsight_test" } },
});
