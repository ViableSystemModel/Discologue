import { Clock, Context, Effect, Layer, Ref, Schema } from "effect";
import { type StateValue, StateValueSchema } from "../domain/schema";
import { Module } from "./module";
import {
  type Look,
  type Playthrough,
  type Script,
  BEGINNING,
  clearSignals,
  createRules,
  goBack,
} from "./rules";

/** Its Condition isn't met, its Check is locked, or its Passive one failed. */
export class OptionUnavailable extends Schema.TaggedError<OptionUnavailable>()("OptionUnavailable", {
  optionId: Schema.String,
  /** Such as which part of its Condition isn't met. */
  reason: Schema.String,
}) {}

/** The current Passage doesn't have it, or no longer. */
export class OptionAbsent extends Schema.TaggedError<OptionAbsent>()("OptionAbsent", {
  optionId: Schema.String,
}) {}

/** Nothing can be chosen until the Check that's asked for has a result. */
export class CheckPending extends Schema.TaggedError<CheckPending>()("CheckPending", {
  optionId: Schema.String,
}) {}

/** The Conversation isn't waiting for this Check, or no longer. */
export class CheckNotAsked extends Schema.TaggedError<CheckNotAsked>()("CheckNotAsked", {
  checkId: Schema.String,
}) {}

/** The State Variable can't have this value, or is gone. */
export class ValueRefused extends Schema.TaggedError<ValueRefused>()("ValueRefused", {
  variableId: Schema.String,
  value: StateValueSchema,
}) {}

/**
 * Holds the playthrough of a playtest and applies the rules to it. The Conversation may change
 * while it's played, so each step takes it as it is now. Every step gives the new playthrough, and
 * one that fails changes nothing.
 */
export class Playtest extends Context.Service<Playtest, {
  choose(script: Script, optionId: string): Effect.Effect<Playthrough, OptionUnavailable | OptionAbsent | CheckPending>;
  /** Goes on from a Passage whose own Check succeeded. Changes nothing when there's nothing to go on from. */
  proceed(script: Script): Effect.Effect<Playthrough>;
  /** Decides how the Check went that the Conversation waits for. */
  answer(script: Script, checkId: string, succeeded: boolean): Effect.Effect<Playthrough, CheckNotAsked>;
  /** Undoes a choice or a result and all those after it. The last one, unless told which. */
  goBack(index?: number): Effect.Effect<Playthrough>;
  /** A new playthrough. */
  restart: Effect.Effect<Playthrough>;
  /** The Conversation again in the same playthrough. */
  startAgain(script: Script): Effect.Effect<Playthrough>;
  startAt(script: Script, passageId: string): Effect.Effect<Playthrough>;
  setValue(script: Script, variableId: string, value: StateValue): Effect.Effect<Playthrough, ValueRefused>;
  /** Gives a Check a Check Lock, or takes it away. */
  setLocked(script: Script, checkId: string, locked: boolean): Effect.Effect<Playthrough>;
  /** Forgets how Checks went, and unlocks them, too. */
  resetValues(script: Script): Effect.Effect<Playthrough>;
  clearSignals: Effect.Effect<Playthrough>;
  /** How a playthrough stands, given how the Conversation is now. */
  look(play: Playthrough, script: Script): Look;
}>()("discologue/playtest/Playtest") {
  static readonly layer = Layer.effect(
    Playtest,
    Effect.gen(function* () {
      const rules = createRules(yield* Module);
      const playthrough = yield* Ref.make(BEGINNING);
      const update = (step: (play: Playthrough) => Playthrough) => Ref.updateAndGet(playthrough, step);

      return Playtest.of({
        choose: Effect.fnUntraced(function* (script, optionId) {
          const now = yield* Clock.currentTimeMillis;
          const next = rules.choose(yield* Ref.get(playthrough), script, optionId, now);
          if (!("refused" in next)) return yield* update(() => next);
          if (next.refused === "unavailable") return yield* new OptionUnavailable({ optionId, reason: next.reason });
          if (next.refused === "waiting") return yield* new CheckPending({ optionId });
          return yield* new OptionAbsent({ optionId });
        }),
        proceed: Effect.fnUntraced(function* (script) {
          const now = yield* Clock.currentTimeMillis;
          const next = rules.proceed(yield* Ref.get(playthrough), script, now);
          if ("refused" in next) return yield* Ref.get(playthrough);
          return yield* update(() => next);
        }),
        answer: Effect.fnUntraced(function* (script, checkId, succeeded) {
          const now = yield* Clock.currentTimeMillis;
          const next = rules.answer(yield* Ref.get(playthrough), script, checkId, succeeded, now);
          return "refused" in next ? yield* new CheckNotAsked({ checkId }) : yield* update(() => next);
        }),
        goBack: (index) => update((play) => goBack(play, index)),
        restart: update(() => BEGINNING),
        startAgain: (script) => update((play) => rules.startAgain(play, script)),
        startAt: (script, passageId) => update((play) => rules.startAt(play, script, passageId)),
        setValue: Effect.fnUntraced(function* (script, variableId, value) {
          const next = rules.setValue(yield* Ref.get(playthrough), script, variableId, value);
          return next ? yield* update(() => next) : yield* new ValueRefused({ variableId, value });
        }),
        setLocked: (script, checkId, locked) => update((play) => rules.setLocked(play, script, checkId, locked)),
        resetValues: (script) => update((play) => rules.resetValues(play, script)),
        clearSignals: update(clearSignals),
        look: rules.look,
      });
    })
  );
}
