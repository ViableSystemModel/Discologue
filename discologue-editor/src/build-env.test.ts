import { expect, it } from "vitest";
import { readBuildEnv } from "../build-env";

it("takes settings that are missing or empty", () => {
  expect(readBuildEnv({ POSTHOG_API_KEY: "", POSTHOG_PROJECT_ID: "12" })).toMatchObject({ POSTHOG_API_KEY: undefined, POSTHOG_PROJECT_ID: "12" });
});

it.each([
  [{ POSTHOG_PROJECT_ID: "phx_secret" }, "POSTHOG_PROJECT_ID has to be a number."],
  [{ VITE_POSTHOG_HOST: "phx_secret" }, "VITE_POSTHOG_HOST has to be an address"],
  [{ VITE_POSTHOG_HOST: "secret.posthog.com:443" }, "VITE_POSTHOG_HOST has to be an address"],
])("says what's wrong without the value, which may be a secret in the wrong place", (variables, message) => {
  let error = "";
  try {
    readBuildEnv(variables);
  } catch (thrown) {
    error = String(thrown);
  }
  expect(error).toContain(message);
  expect(error).not.toContain("secret");
});
