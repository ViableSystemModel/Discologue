import { expect, it } from "vitest";
import { readBuildEnv } from "../build-env";

const SITE = { VITE_CLERK_PUBLISHABLE_KEY: "pk", VITE_SPACETIME_DATABASE: "db", VITE_SPACETIME_URI: "https://example.com" };
const problemWith = (variables: Record<string, string>) => {
  try {
    readBuildEnv(variables);
    return "";
  } catch (error) {
    return String(error);
  }
};

it("needs nothing but what the site can't do without", () => {
  expect(readBuildEnv({ ...SITE, POSTHOG_SOURCE_MAP_UPLOAD_KEY: "", POSTHOG_PROJECT_ID: "12" })).toMatchObject({ POSTHOG_SOURCE_MAP_UPLOAD_KEY: undefined, POSTHOG_PROJECT_ID: "12" });
  const problem = problemWith({ VITE_SPACETIME_DATABASE: "" });
  for (const name of Object.keys(SITE)) expect(problem).toContain(`${name} is missing.`);
});

it.each([
  [{ VITE_SPACETIME_URI: "secret" }, "VITE_SPACETIME_URI has to be an address."],
  [{ VITE_SPACETIME_URI: "secret.example.com:3000" }, "VITE_SPACETIME_URI has to begin with https:// or http://."],
  [{ POSTHOG_PROJECT_ID: "secret" }, "POSTHOG_PROJECT_ID has to be a number."],
  [{ VITE_POSTHOG_HOST: "secret" }, "VITE_POSTHOG_HOST has to be an address"],
  [{ VITE_POSTHOG_HOST: "secret.posthog.com:443" }, "VITE_POSTHOG_HOST has to be an address"],
])("says what's wrong without the value, which may be a secret in the wrong place", (wrong, message) => {
  const problem = problemWith({ ...SITE, ...wrong });
  expect(problem).toContain(message);
  expect(problem).not.toContain("secret");
});
