/** How long the server lets a name be. */
export const MAX_CHECK_NAME_LENGTH = 64;
/** Leaves room for a number. */
const MAX_BASE_LENGTH = MAX_CHECK_NAME_LENGTH - 8;

/** This one, or with a number after it when it's taken. The server does the same when two people are at it. */
export function freeName(name: string, taken: ReadonlyArray<string>): string {
  const isTaken = (each: string) => taken.some((other) => other.toLowerCase() === each.toLowerCase());
  if (!isTaken(name)) return name;
  const base = numberedBase(name);
  let number = 2;
  while (isTaken(`${base}${number}`)) number++;
  return `${base}${number}`;
}

const numberedBase = (name: string) => {
  const base = name.slice(0, MAX_BASE_LENGTH);
  return /\d$/.test(base) ? `${base}_` : base;
};

/** Whether it's what someone gets who asks for a name that's taken. */
export const isNumbered = (name: string, asked: string): boolean =>
  name.startsWith(numberedBase(asked)) && /^\d+$/.test(name.slice(numberedBase(asked).length));

/** What someone typed, made into something that can be a name in code. Empty when nothing's left of it. */
export function nameInCode(typed: string): string {
  const name = typed.trim().replace(/['’]/g, "").replace(/[^A-Za-z0-9_]+/g, "_").replace(/^_+$/, "");
  return (/^\d/.test(name) ? `_${name}` : name).slice(0, MAX_CHECK_NAME_LENGTH);
}
