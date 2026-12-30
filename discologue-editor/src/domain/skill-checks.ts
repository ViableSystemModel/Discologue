import { type PassageNode, type ResponseOption, type SkillCheck, newStoredId } from "./schema";

/** How long the server lets a name be. */
export const MAX_CHECK_NAME_LENGTH = 64;
/** Leaves room for a number. */
const MAX_BASE_LENGTH = MAX_CHECK_NAME_LENGTH - 8;
const WORDS = 4;

/** The names of a Conversation's Skill Checks, which no other in it can have. */
export const checkNames = (nodes: ReadonlyArray<PassageNode>, exceptId?: string): string[] =>
  nodes.flatMap((node) => [node, ...node.options]).flatMap(({ check }) => (check && check.id !== exceptId ? [check.name] : []));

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

/**
 * An unfinished one, named after what the player says to attempt it. Without a Response Option, it's
 * the Passage's own.
 */
export function newCheck(passage: PassageNode, option: ResponseOption | undefined, taken: ReadonlyArray<string>): SkillCheck {
  const nameFrom = (text: string) =>
    nameInCode(text.toLowerCase()).split("_").filter(Boolean).slice(0, WORDS).join("_").slice(0, MAX_BASE_LENGTH);
  const [name] = [option?.text ?? "", passage.title].map(nameFrom).filter(Boolean);
  return {
    id: newStoredId(),
    name: freeName(nameInCode(name ?? "check"), taken),
    skillId: null,
    difficulty: 10,
    success: { mutations: [], signals: [] },
    failure: { mutations: [], signals: [] },
    ...(option ? { failureTargetId: null } : { passive: true }),
  };
}

/**
 * The Skill Check and the Response Options for a copy of their Passage, with ids of their own, and
 * names too. What led back to the Passage leads back to the copy.
 */
export function copyContents(passage: PassageNode, copyId: string, taken: ReadonlyArray<string>): Pick<PassageNode, "check" | "options"> {
  const names = [...taken];
  const copied = <Id extends string | null | undefined>(targetId: Id) => (targetId === passage.id ? copyId : targetId);
  const copyCheck = (check: SkillCheck | undefined): SkillCheck | undefined => {
    if (!check) return undefined;
    const name = freeName(check.name, names);
    names.push(name);
    return { ...check, id: newStoredId(), name, failureTargetId: copied(check.failureTargetId) };
  };
  const { check, options } = structuredClone({ check: passage.check, options: passage.options });
  return {
    check: copyCheck(check),
    options: options.map((option) => ({ ...option, id: newStoredId(), targetId: copied(option.targetId), check: copyCheck(option.check) })),
  };
}

/** What someone can lead to another Passage on the canvas. Without a Response Option, it's the Passage's own Skill Check. */
export type LinkSource = { optionId?: string; failure: boolean };

/** Makes a Response Option, or failure of a Skill Check, lead somewhere else, or nowhere. */
export function relink(passage: PassageNode, { optionId, failure }: LinkSource, targetId: string | null): PassageNode {
  const failing = (check: SkillCheck | undefined, target: string | undefined | null) => check && { ...check, failureTargetId: target };
  // Without a Passage to go to, the writer still has to choose.
  if (optionId === undefined) return { ...passage, check: failing(passage.check, targetId ?? undefined) };
  return {
    ...passage,
    options: passage.options.map((option) =>
      option.id !== optionId ? option
      : failure ? { ...option, check: failing(option.check, targetId) }
      : { ...option, targetId }),
  };
}
