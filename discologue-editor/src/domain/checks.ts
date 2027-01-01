import {
  type ConditionExpr, type Outcome, type PassageNode, type ResponseOption, type Check, type StateMutation, checksOf, newStoredId,
} from "./schema";

/** How long the server lets a name be. */
export const MAX_CHECK_NAME_LENGTH = 64;
/** Leaves room for a number. */
const MAX_BASE_LENGTH = MAX_CHECK_NAME_LENGTH - 8;
const WORDS = 4;

/** The names of a Conversation's Checks, which no other in it can have. */
export const checkNames = (nodes: ReadonlyArray<PassageNode>, exceptId?: string): string[] =>
  checksOf(nodes).filter(({ id }) => id !== exceptId).map(({ name }) => name);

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
 * A new one, named after what the player says to attempt it. Without a Response Option, it's
 * the Passage's own.
 */
export function newCheck(passage: PassageNode, option: ResponseOption | undefined, taken: ReadonlyArray<string>): Check {
  const nameFrom = (text: string) =>
    nameInCode(text.toLowerCase()).split("_").filter(Boolean).slice(0, WORDS).join("_").slice(0, MAX_BASE_LENGTH);
  const [name] = [option?.text ?? "", passage.title].map(nameFrom).filter(Boolean);
  return {
    id: newStoredId(),
    name: freeName(nameInCode(name ?? "check"), taken),
    voiceId: null,
    difficulty: 10,
    success: { mutations: [], signals: [] },
    failure: { mutations: [], signals: [] },
    ...(option ? { failureTargetId: null } : { passive: true }),
  };
}

/**
 * The Checks, the Alternates and the Response Options for copies of several Passages, with ids of their own, and
 * names too. What led from one of them to another leads to its copy, and what referred to one of their Checks
 * refers to the copied one. What led anywhere else still does. `copyIds` holds the id of each copy, by the original's.
 */
export function copyPassagesContents(
  passages: ReadonlyArray<PassageNode>,
  copyIds: ReadonlyMap<string, string>,
  taken: ReadonlyArray<string>,
): Array<Pick<PassageNode, "check" | "alternates" | "options">> {
  const names = [...taken];
  /** The ids of the copies of Checks, by those of the originals. */
  const copies = new Map<string, string>();
  const copied = <Id extends string | null | undefined>(targetId: Id) =>
    typeof targetId === "string" ? (copyIds.get(targetId) ?? targetId) : targetId;
  const copyCheck = (check: Check | undefined): Check | undefined => {
    if (!check) return undefined;
    const [id, name] = [newStoredId(), freeName(check.name, names)];
    names.push(name);
    copies.set(check.id, id);
    return { ...check, id, name, failureTargetId: copied(check.failureTargetId), successTargetId: copied(check.successTargetId) };
  };
  const drafts = passages.map((passage) => {
    const { check, alternates, options } =
      structuredClone({ check: passage.check, alternates: passage.alternates, options: passage.options });
    return {
      check: copyCheck(check),
      alternates,
      options: options.map((option) => ({ ...option, id: newStoredId(), targetId: copied(option.targetId), check: copyCheck(option.check) })),
    };
  });

  // Once every copy has its id.
  const inMutation = (mutation: StateMutation): StateMutation =>
    "checkId" in mutation ? { ...mutation, checkId: copies.get(mutation.checkId) ?? mutation.checkId } : mutation;
  const inRule = (rule: ConditionExpr): ConditionExpr =>
    rule.kind === "group" ? { ...rule, rules: rule.rules.map(inRule) }
    : rule.kind === "check" ? { ...rule, checkId: copies.get(rule.checkId) ?? rule.checkId }
    : rule;
  const inOutcome = <Kind extends Outcome>(outcome: Kind): Kind => ({ ...outcome, mutations: outcome.mutations.map(inMutation) });
  const inCheck = (check: Check | undefined) =>
    check && { ...check, success: inOutcome(check.success), failure: inOutcome(check.failure) };
  return drafts.map(({ check, alternates, options }) => ({
    check: inCheck(check),
    alternates: alternates?.map((alternate) =>
      ({ ...alternate, id: newStoredId(), condition: alternate.condition && inRule(alternate.condition) })),
    options: options.map((option) => ({
      ...inOutcome(option),
      condition: option.condition && inRule(option.condition),
      check: inCheck(option.check),
    })),
  }));
}

/** The Check, the Alternates and the Response Options for a copy of one Passage. See copyPassagesContents. */
export function copyContents(passage: PassageNode, copyId: string, taken: ReadonlyArray<string>): Pick<PassageNode, "check" | "alternates" | "options"> {
  return copyPassagesContents([passage], new Map([[passage.id, copyId]]), taken)[0];
}

/**
 * What someone can lead to another Passage on the canvas. Without a Response Option, it's the Passage's
 * own Check: its success when it isn't failure.
 */
export type LinkSource = { optionId?: string; failure: boolean };

/** Makes a Response Option, or success or failure of a Check, lead somewhere else, or nowhere. */
export function relink(passage: PassageNode, { optionId, failure }: LinkSource, targetId: string | null): PassageNode {
  const failing = (check: Check | undefined, target: string | undefined | null) => check && { ...check, failureTargetId: target };
  if (optionId === undefined && !failure) {
    return { ...passage, check: passage.check && { ...passage.check, successTargetId: targetId ?? undefined } };
  }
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
