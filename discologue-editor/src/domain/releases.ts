import { type ConversationGraph, type Definitions, type GraphDiagnostic, buildVariableMap } from "./schema";

type SharedKind = NonNullable<GraphDiagnostic["about"]>["of"];

/**
 * The Voices, and the global and character-scoped State Variables, that a Game has a single version
 * of. No Team Release has any of its own.
 */
export type SharedDefinitions = Definitions & {
  /** When each last changed or was deleted, by id, in milliseconds since 1970. */
  readonly changedAt: Readonly<Record<SharedKind, ReadonlyMap<string, number>>>;
};

/** A released Conversation as it works with what the Game has now. */
export const withShared = (released: ConversationGraph, shared: SharedDefinitions): ConversationGraph => ({
  ...released,
  voices: shared.voices,
  stateVariables: [...shared.stateVariables, ...released.stateVariables],
});

/** A Voice or State Variable that changed after a release was made, so that the release no longer fits it. */
export type Misfit = {
  readonly of: SharedKind;
  readonly id: string;
  readonly name: string;
  readonly deleted: boolean;
  /** In milliseconds since 1970. */
  readonly changedAt: number;
  /** What's wrong because of it, and in which Conversation. */
  readonly problems: ReadonlyArray<{ readonly conversation: string; readonly message: string }>;
};

/**
 * Sorts what `GraphValidator` finds in a release now by what caused it. Leaves out what was wrong
 * when it was made, as whoever made it was told.
 */
export function findMisfits(
  found: ReadonlyArray<{ readonly conversation: string; readonly diagnostics: ReadonlyArray<GraphDiagnostic> }>,
  shared: SharedDefinitions,
  madeAt: number,
): Misfit[] {
  const variables = buildVariableMap(shared);
  const voices = new Map(shared.voices.map((voice) => [voice.id, voice]));
  /** A State Variable that went away with its Voice changed when that did. */
  const lookUp = ({ of, id }: NonNullable<GraphDiagnostic["about"]>): Omit<Misfit, "problems"> | undefined => {
    const variable = of === "stateVariable" ? variables.get(id) : undefined;
    const known = of === "voice" ? voices.get(id) : variable && { name: variable.label, deleted: variable.deleted };
    const changedAt = variable?.deleted === "voice"
      ? shared.changedAt.voice.get(variable.voiceId!)
      : shared.changedAt[of].get(id);
    return known && changedAt !== undefined ? { of, id, name: known.name, deleted: !!known.deleted, changedAt } : undefined;
  };

  const misfits = new Map<string, Misfit>();
  for (const { conversation, diagnostics } of found) {
    for (const { about, message } of diagnostics) {
      const cause = about && lookUp(about);
      if (!cause || cause.changedAt <= madeAt) continue;
      const key = `${cause.of} ${cause.id}`;
      const problems = misfits.get(key)?.problems ?? [];
      misfits.set(key, { ...cause, problems: [...problems, { conversation, message }] });
    }
  }
  return [...misfits.values()].sort((a, b) => b.changedAt - a.changedAt);
}
