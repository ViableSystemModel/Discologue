import { type PassageNode, type ResponseOption, type SkillCheck, newStoredId } from "./schema";

/** How long the server lets a name be. */
export const MAX_CHECK_NAME_LENGTH = 64;
/** Leaves room for a number. */
const MAX_BASE_LENGTH = MAX_CHECK_NAME_LENGTH - 8;
const WORDS = 4;

/** The names of a Conversation's Skill Checks, which no other in it can have. */
export const checkNames = (nodes: ReadonlyArray<PassageNode>, exceptId?: string): string[] =>
  nodes.flatMap((node) => node.options).flatMap(({ check }) => (check && check.id !== exceptId ? [check.name] : []));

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

/** An unfinished one, named after what the player says to attempt it. */
export function newCheck(option: ResponseOption, passage: PassageNode, taken: ReadonlyArray<string>): SkillCheck {
  const nameFrom = (text: string) =>
    nameInCode(text.toLowerCase()).split("_").filter(Boolean).slice(0, WORDS).join("_").slice(0, MAX_BASE_LENGTH);
  const [name] = [option.text, passage.title].map(nameFrom).filter(Boolean);
  return {
    id: newStoredId(),
    name: freeName(nameInCode(name ?? "check"), taken),
    skillId: null,
    difficulty: 10,
    success: { mutations: [], signals: [] },
    failure: { mutations: [], signals: [] },
    failureTargetId: null,
  };
}

/**
 * Copies for a copy of their Passage, with ids of their own, and names too. What led back to the
 * Passage leads back to the copy.
 */
export function copyOptions(passage: PassageNode, copyId: string, taken: ReadonlyArray<string>): ResponseOption[] {
  const names = [...taken];
  const copied = (targetId: string | null) => (targetId === passage.id ? copyId : targetId);
  return structuredClone(passage.options).map((option) => {
    const copy = { ...option, id: newStoredId(), targetId: copied(option.targetId) };
    if (!option.check) return copy;
    const name = freeName(option.check.name, names);
    names.push(name);
    return { ...copy, check: { ...option.check, id: newStoredId(), name, failureTargetId: copied(option.check.failureTargetId) } };
  });
}

/** Makes a Response Option, or failure of its Skill Check, lead somewhere else. */
export function relink(option: ResponseOption, failure: boolean, targetId: string | null): ResponseOption {
  if (!failure) return { ...option, targetId };
  return option.check ? { ...option, check: { ...option.check, failureTargetId: targetId } } : option;
}
