import { createEnv } from "@t3-oss/env-core";
import * as v from "valibot";

/**
 * What only building the site uses, which is secret in part. `src/env.ts` has what the site itself
 * uses. Everything here is optional, but a mistake stops the build. See docs/error-reporting.md.
 */
export const readBuildEnv = (variables: Record<string, string>) => createEnv({
  runtimeEnv: variables,
  emptyStringAsUndefined: true,
  clientPrefix: "VITE_",
  client: {
    VITE_POSTHOG_HOST: v.optional(v.pipe(v.string(), v.url())),
  },
  server: {
    POSTHOG_API_KEY: v.optional(v.pipe(v.string(), v.minLength(1))),
    POSTHOG_PROJECT_ID: v.optional(v.pipe(v.string(), v.digits())),
  },
});
