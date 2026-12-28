import { createEnv } from "@t3-oss/env-core";
import * as v from "valibot";

export const env = createEnv({
  runtimeEnv: import.meta.env,
  emptyStringAsUndefined: true,
  clientPrefix: "VITE_",
  client: {
    VITE_CLERK_PUBLISHABLE_KEY: v.pipe(v.string(), v.minLength(1)),
    VITE_SPACETIME_DATABASE: v.optional(v.pipe(v.string(), v.minLength(1)), "discologue"),
    VITE_SPACETIME_URI: v.optional(v.pipe(v.string(), v.url()), "ws://127.0.0.1:3001"),
    VITE_CONVERSATION_ID: v.optional(v.pipe(v.string(), v.regex(/^\d+$/)), "1"),
  },
});
