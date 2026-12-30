import { Effect } from "effect";
import { Module } from "./module";
import { createRules } from "./rules";

/** For tests that need no more than the rules. */
export const loadRules = () => Effect.runPromise(Effect.provide(Module.use((module) => Effect.succeed(createRules(module))), Module.layer));
