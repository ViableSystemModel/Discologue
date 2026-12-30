import { Data } from "effect";

/** Where in our own code something happened. */
export type Frame = { file: string; line: number; column: number };
/** What may be known about an error outside of the browser. */
export type Description = { type: string; frames: Frame[] };

const MAX_CAUSES = 5;
const MAX_FRAMES = 50;

/**
 * An error and what caused it, in terms that can't contain what someone wrote. Messages can, and a
 * stack trace repeats the message, so everything here is picked out by what it has to look like.
 */
export function describe(error: unknown): Description[] {
  const found = new Set<unknown>();
  for (let next = error; next != null && !found.has(next) && found.size < MAX_CAUSES;) {
    found.add(next);
    next = next instanceof Error ? next.cause : undefined;
  }
  if (found.size === 0) found.add(error);
  return [...found].map((each) => ({ type: typeOf(each), frames: each instanceof Error ? framesIn(ownStack(each)) : [] }));
}

function typeOf(error: unknown): string {
  if (typeof error !== "object" || error === null) return typeof error;
  // These are named in code by their tag, and may have a field called name. On anything else, a tag can be data.
  if (error instanceof Data.Error && "_tag" in error) {
    return typeof error._tag === "string" && /^\w{1,60}$/.test(error._tag) ? error._tag : "Error";
  }
  if (!(error instanceof Error)) return "object";
  return /^[A-Z]\w{0,60}(Error|Exception)$/.test(error.name) ? error.name : "Error";
}

/**
 * The stack trace without the message that Chrome puts above it, as lines of a message can look like
 * part of the trace. Chrome keeps the message from when the error was made. If that isn't the one
 * it has now, there's no telling where it ends, so nothing is left.
 */
function ownStack({ stack = "", message }: Error): string {
  const isCall = (line: string) => /^\s+at /.test(line);
  const lines = stack.split("\n");
  // Firefox and Safari have only the calls, which look different.
  if (!lines[0].includes(": ") && !lines.some(isCall)) return stack;
  const [name] = /^[^\n:]*/.exec(stack)!;
  const header = [`${name}: ${message}\n`, ...(message ? [] : [`${name}\n`])].find((each) => stack.startsWith(each));
  const calls = header ? stack.slice(header.length) : "";
  return calls.split("\n").every(isCall) ? calls : "";
}

/**
 * The places in a stack trace that are in a file of the built app, the last call first. The page's
 * own address can be one of the places, and has the token in it on the invite page. Names of
 * functions aren't needed, as the source map has them.
 */
export function framesIn(stack: string): Frame[] {
  const assets = `${globalThis.location?.origin}/assets/`;
  return stack.split("\n").flatMap((line) => {
    const [, file, row, column] =
      /(?:^|[\s(@])(https?:\/\/[^\s()/]+\/assets\/[\w.-]+\.js)(?:[?#][^\s()]*)?:(\d+):(\d+)\)?$/.exec(line) ?? [];
    return file?.startsWith(assets) ? [{ file, line: Number(row), column: Number(column) }] : [];
  }).slice(0, MAX_FRAMES);
}
