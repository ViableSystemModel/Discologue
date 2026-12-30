import { createEnv } from "@t3-oss/env-core";
import { siteVariables } from "./env-variables";

export const env = createEnv({
  runtimeEnv: import.meta.env,
  emptyStringAsUndefined: true,
  clientPrefix: "VITE_",
  client: siteVariables,
});
