// Which files the built module is from, so that a test can tell when it's older than them. It isn't
// built where the editor is, as that has no Rust.

import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const rules = new URL("../", import.meta.url);
const record = new URL("built-from.txt", import.meta.url);

const filesIn = (folder) =>
  readdirSync(new URL(folder, rules), { recursive: true }).filter((name) => name.endsWith(".rs")).map((name) => folder + name);

/** One for each file that decides what's built, and the built one itself. */
export const now = () =>
  ["Cargo.toml", ...filesIn("src/"), "web/Cargo.toml", "web/Cargo.lock", ...filesIn("web/src/"), "web/discologue_rules.wasm"]
    .sort()
    .map((name) => `${createHash("sha256").update(readFileSync(new URL(name, rules))).digest("hex")}  ${name}\n`)
    .join("");

export const recorded = () => readFileSync(record, "utf8");

if (process.argv[1] === fileURLToPath(import.meta.url)) writeFileSync(record, now());
