import { createEnv } from "@t3-oss/env-core";
import * as v from "valibot";

const ADDRESS = "has to be an address, such as https://us.i.posthog.com";

/**
 * What only building the site uses, which is secret in part. `src/env.ts` has what the site itself
 * uses. Everything here is optional, but a mistake stops the build. See docs/error-reporting.md.
 */
export const readBuildEnv = (variables: Record<string, string>) => createEnv({
  runtimeEnv: variables,
  emptyStringAsUndefined: true,
  clientPrefix: "VITE_",
  client: {
    VITE_POSTHOG_HOST: v.optional(v.pipe(v.string(), v.url(ADDRESS), v.regex(/^https?:/, ADDRESS))),
  },
  server: {
    POSTHOG_API_KEY: v.optional(v.string()),
    POSTHOG_PROJECT_ID: v.optional(v.pipe(v.string(), v.digits("has to be a number"))),
  },
  // Never says what the value was, as someone may have put the secret one in the wrong place.
  onValidationError: (issues) => {
    const name = (path: (typeof issues)[number]["path"]) => path?.map((part) => String(typeof part === "object" ? part.key : part)).join(".");
    throw new Error(`A setting for building the site is wrong. ${issues.map(({ path, message }) => `${name(path)} ${message}.`).join(" ")}`);
  },
});
