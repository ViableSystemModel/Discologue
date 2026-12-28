import { defineConfig } from "vitest/config";

/** Checks the editor's connection code against a real server. Run with `./discocli check-live`. */
export default defineConfig({
  test: {
    include: ["live/**/*.test.ts"],
    globalSetup: "./live/server.ts",
    testTimeout: 20_000,
  },
});
