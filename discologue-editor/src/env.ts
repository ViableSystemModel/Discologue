import { createEnv } from "@t3-oss/env-core";
import * as v from "valibot";

export const env = createEnv({
  runtimeEnv: import.meta.env,
  emptyStringAsUndefined: true,
  clientPrefix: "VITE_",
  client: {
    VITE_CLERK_PUBLISHABLE_KEY: v.pipe(v.string(), v.minLength(1)),
    /** Where errors are reported. Without both, they're only logged. See docs/error-reporting.md. */
    // Not checked here, as a mistake in it shouldn't keep the site from starting.
    VITE_POSTHOG_HOST: v.optional(v.string()),
    VITE_POSTHOG_KEY: v.optional(v.pipe(v.string(), v.minLength(1))),
    VITE_SPACETIME_DATABASE: v.pipe(v.string(), v.minLength(1)),
    VITE_SPACETIME_URI: v.pipe(v.string(), v.url()),
  },
});
