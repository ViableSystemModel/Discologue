import * as v from "valibot";

const required = v.string("is missing");

/**
 * What the site can't do without, and where it reports errors. `env.ts` checks this when the site
 * starts, and `build-env.ts` when it's built. The messages come after the name, and never have the
 * value, which could be a secret in the wrong place.
 */
export const siteVariables = {
  VITE_CLERK_PUBLISHABLE_KEY: required,
  /** Where errors are reported. Without both, they're only logged. See docs/error-reporting.md. */
  // Only checked when building, as a mistake in it shouldn't keep the site from starting.
  VITE_POSTHOG_HOST: v.optional(v.string()),
  VITE_POSTHOG_KEY: v.optional(v.string()),
  VITE_SPACETIME_DATABASE: required,
  VITE_SPACETIME_URI: v.pipe(required, v.url("has to be an address"), v.regex(/^(https?|wss?):/, "has to begin with https:// or http://")),
};
