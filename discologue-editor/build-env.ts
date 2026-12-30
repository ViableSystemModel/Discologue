import { createEnv } from "@t3-oss/env-core";
import * as v from "valibot";
import { siteVariables } from "./src/env-variables.ts";

const ADDRESS = "has to be an address, such as https://us.i.posthog.com";

/**
 * What the site needs, so that one that can't work is never built, and what only building it uses,
 * which is secret in part. All of the latter is optional, but a mistake in it stops the build too.
 * See docs/error-reporting.md.
 */
export const readBuildEnv = (variables: Record<string, string>) => createEnv({
  runtimeEnv: variables,
  emptyStringAsUndefined: true,
  clientPrefix: "VITE_",
  client: {
    ...siteVariables,
    VITE_POSTHOG_HOST: v.optional(v.pipe(v.string(), v.url(ADDRESS), v.regex(/^https?:/, ADDRESS))),
  },
  server: {
    POSTHOG_SOURCE_MAP_UPLOAD_KEY: v.optional(v.string()),
    POSTHOG_PROJECT_ID: v.optional(v.pipe(v.string(), v.digits("has to be a number"))),
  },
  onValidationError: (issues) => {
    const name = (path: (typeof issues)[number]["path"]) => path?.map((part) => String(typeof part === "object" ? part.key : part)).join(".");
    throw new Error(`The site can't be built with these settings. ${issues.map(({ path, message }) => `${name(path)} ${message}.`).join(" ")}`);
  },
});
