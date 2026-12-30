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
  // Effect's errors have one, and may also have a field called name.
  if ("_tag" in error) return typeof error._tag === "string" && /^\w{1,60}$/.test(error._tag) ? error._tag : "Error";
  if (!(error instanceof Error)) return "object";
  return /^[A-Z]\w{0,60}(Error|Exception)$/.test(error.name) ? error.name : "Error";
}

/** Chrome puts the message above the stack trace, and lines of it can look like part of that. */
const ownStack = (error: Error) => (error.stack ?? "").replace(`: ${error.message}`, () => "");

/**
 * The places in a stack trace that are in a file of the built app, the last call first. The page's
 * own address can be one of the places, and has the token in it on the invite page. Names of
 * functions aren't needed, as the source map has them.
 */
export function framesIn(stack: string): Frame[] {
  return stack.split("\n").flatMap((line) => {
    const [, address, row, column] = /(https?:\/\/[^\s()]+):(\d+):(\d+)\)?$/.exec(line) ?? [];
    if (!address || !URL.canParse(address)) return [];
    const { origin, pathname } = new URL(address);
    if (origin !== globalThis.location?.origin || !/^\/assets\/[\w.-]+\.js$/.test(pathname)) return [];
    return [{ file: origin + pathname, line: Number(row), column: Number(column) }];
  }).slice(0, MAX_FRAMES);
}
