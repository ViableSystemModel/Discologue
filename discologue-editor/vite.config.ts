import { defineConfig } from "vitest/config";
import { fileURLToPath, URL } from "node:url";
import solid from "@solidjs/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import { nitro } from "nitro/vite";
import { loadEnv, type Plugin } from "vite";
import posthog from "@posthog/rollup-plugin";
import { readBuildEnv } from "./build-env.ts";

export default defineConfig(({ command, mode }) => ({
  test: {
    include: ["src/**/*.test.{ts,tsx}"],
    // There's no site to load it from.
    alias: [{ find: /discologue_rules\.wasm\?url$/, replacement: "inline.mjs" }],
  },
  resolve: {
    tsconfigPaths: true,
    alias: {
      "~": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  // While developing. The rules for playing are built there.
  server: { fs: { allow: [".", "../discologue-rules/web"] } },
  plugins: [
    tailwindcss(),
    solid({ start: true, ssr: true }),
    nitro({ serverEntry: false }),
    command === "build" && uploadSourceMaps(readBuildEnv(loadEnv(mode, process.cwd(), ["POSTHOG_", "VITE_"]))),
  ],
}));

/** So that the stack traces of reported errors can be read. See docs/error-reporting.md. */
function uploadSourceMaps(env: ReturnType<typeof readBuildEnv>): Plugin | undefined {
  if (!env.POSTHOG_SOURCE_MAP_UPLOAD_KEY || !env.POSTHOG_PROJECT_ID || !env.VITE_POSTHOG_HOST) return;
  return {
    ...posthog({
      personalApiKey: env.POSTHOG_SOURCE_MAP_UPLOAD_KEY,
      projectId: env.POSTHOG_PROJECT_ID,
      host: env.VITE_POSTHOG_HOST,
      // The site can go out without them.
      sourcemaps: { failOnError: false, releaseMode: "symbol-set" },
    }),
    // Only what's sent to browsers.
    applyToEnvironment: ({ name }: { name: string }) => name === "client",
  } as unknown as Plugin; // It's typed for Rollup, whose plugins Vite takes too.
}
