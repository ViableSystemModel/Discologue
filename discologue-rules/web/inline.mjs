import { readFileSync } from "node:fs";
import { join } from "node:path";

/** The address of the built module for tests, which have no site to load it from. */
export default `data:application/wasm;base64,${readFileSync(join(import.meta.dirname, "discologue_rules.wasm"), "base64")}`;
