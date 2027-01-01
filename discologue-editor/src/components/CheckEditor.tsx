import { For, Match, Show, Switch } from "solid-js";
import { AlertTriangle, Check as CheckMark, Dices, Trash2, X } from "@lucide/solid";
import type { Place, Presence } from "~/backend/conversation";
import {
  type ConversationGraph, type Outcome, type PassageNode, type References, type ResponseOption, type Check, usable, voiceLabel, voiceOf,
} from "~/domain/schema";
import { MAX_CHECK_NAME_LENGTH, checkNames, freeName, nameInCode, newCheck } from "~/domain/checks";
import { isHalfwayNumber } from "~/domain/expressions";
import { ChoiceBar } from "./ChoiceBar";
import { MutationEditor } from "./MutationEditor";
import { PassageSelect } from "./PassageSelect";
import { PresenceField } from "./PresenceField";
import { SignalEditor } from "./SignalEditor";

interface CheckEditorProps {
  graph: ConversationGraph;
  passage: PassageNode;
  /** The one that it's on. Without one, it's the Passage's own. */
  option?: ResponseOption;
  known: References;
  onChange: (update: (check: Check | undefined) => Check | undefined) => void;
  /** For the rest of the Response Option. */
  onOptionChange?: (change: Partial<ResponseOption>) => void;
  onSelectNode: (nodeId: string) => void;
  /** Of a field of what it's on. */
  placeOf: (field: string) => Place | undefined;
  presence: ReadonlyArray<Presence>;
  onPlace: (place: Place | undefined) => void;
}

const INPUT = "w-full rounded-[2px] border border-bone-300/16 bg-ink-900 px-2 py-1 font-mono text-sm text-bone-100 outline-none focus:border-brass-400/70";
const LABEL = "block font-mono text-sm text-bone-400";

const KINDS = [
  { value: false, label: "Active", meaning: "Attempted by choosing the option." },
  { value: true, label: "Passive", meaning: "Attempted when players get to this Passage, by itself." },
];

/** The Check of a Response Option or a Passage, and what follows success and failure. */
export function CheckEditor(props: CheckEditorProps) {
  const check = () => (props.option ?? props.passage).check;
  const change = (update: Partial<Check> | ((check: Check) => Partial<Check>)) =>
    props.onChange((check) => check && { ...check, ...(typeof update === "function" ? update(check) : update) });

  /** Where success or failure leads, as far as that's for the Check to say. */
  const consequence = (failure: boolean, prefix: string) => {
    const link = (label: string, value: () => string | null | undefined, onChange: (targetId: string | null) => void, noneLabel?: () => string) => (
      <PassageSelect
        graph={props.graph}
        from={props.passage.id}
        label={label}
        value={value()}
        noneLabel={noneLabel?.()}
        onChange={onChange}
        onSelectNode={props.onSelectNode}
        place={props.placeOf(`${prefix}/link`)}
        presence={props.presence}
        onPlace={props.onPlace}
      />
    );
    return (
      <Switch>
        <Match when={failure && !(props.option && check()?.passive)}>
          {link("Passage that failure leads to", () => check()?.failureTargetId, (failureTargetId) => change({ failureTargetId }))}
        </Match>
        <Match when={failure}>
          <p class="text-sm text-bone-400">Players can’t choose the option, which is {props.option?.hideWhenUnmet ? "Hidden" : "Locked"}.</p>
        </Match>
        <Match when={!props.option}>
          {link(
            "Passage that success leads to",
            () => check()?.successTargetId ?? null,
            // None is missing, as it is for a Check that never had one.
            (successTargetId) => change({ successTargetId: successTargetId ?? undefined }),
            () => props.passage.options.length > 0 ? "— None (offer its Response Options) —" : "— None (go on as without a Check) —",
          )}
          <p class="text-sm text-bone-400">
            Shows this Passage{check()?.successTargetId ? ", then goes on to that one"
              : props.passage.options.length > 0 ? ", then offers its Response Options"
              : props.passage.targetId ? ", then goes on to the one that comes next"
              : ", and the Conversation ends there"}.
          </p>
        </Match>
        <Match when={check()?.passive}>
          <p class="text-sm text-bone-400">Players can choose the option.</p>
        </Match>
        <Match when={true}>
          {link("Passage that success leads to", () => props.option?.targetId, (targetId) => props.onOptionChange?.({ targetId }))}
        </Match>
      </Switch>
    );
  };

  const outcome = (which: "success" | "failure", prefix: string, value: () => Outcome) => {
    const changeOutcome = (update: (outcome: Outcome) => Partial<Outcome>) =>
      change((check) => ({ [which]: { ...check[which], ...update(check[which]) } }));
    const failure = which === "failure";
    return (
      <div role="group" aria-label={failure ? "Failure" : "Success"} class={`space-y-2 border-l-2 pl-2.5 ${failure ? "border-dotted border-vermilion-400/70" : "border-bone-200/50"}`}>
        <span class={`inline-flex items-center gap-1 font-mono text-sm font-semibold uppercase ${failure ? "text-vermilion-400" : "text-bone-100"}`}>
          <Show when={failure} fallback={<CheckMark class="h-3.5 w-3.5" />}><X class="h-3.5 w-3.5" /></Show>
          {failure ? "Failure" : "Success"}
        </span>
        {consequence(failure, prefix)}
        <PresenceField place={props.placeOf(`${prefix}/state`)} presence={props.presence} onPlace={props.onPlace}>
          <MutationEditor
            mutations={value().mutations}
            known={props.known}
            onChange={(update) => changeOutcome(({ mutations }) => ({ mutations: update(mutations) }))}
          />
        </PresenceField>
        <PresenceField place={props.placeOf(`${prefix}/signals`)} presence={props.presence} onPlace={props.onPlace}>
          <SignalEditor
            signals={value().signals}
            onChange={(update) => changeOutcome(({ signals }) => ({ signals: update(signals) }))}
          />
        </PresenceField>
      </div>
    );
  };

  return (
    <div class="space-y-2.5 border-t border-bone-300/10 pt-2">
      <div class="flex items-center justify-between">
        <span class="inline-flex items-center gap-1 font-mono text-sm text-bone-200 uppercase">
          <Dices class="h-3.5 w-3.5" />
          {props.option ? "" : "Passive "}Check
        </span>
        <Show
          when={check()}
          fallback={
            <button
              type="button"
              class="font-mono text-sm text-bone-200 hover:underline"
              onClick={() => props.onChange(() => newCheck(props.passage, props.option, checkNames(props.graph.nodes)))}
            >
              + check
            </button>
          }
        >
          <button
            type="button"
            class="rounded-[2px] p-1 text-bone-400 hover:bg-ink-800 hover:text-vermilion-400 pointer-coarse:p-2.5"
            title="Remove Check"
            aria-label="Remove Check"
            onClick={() => props.onChange(() => undefined)}
          >
            <Trash2 class="h-3 w-3" />
          </button>
        </Show>
      </div>

      <Show when={check()}>
        {(check) => {
          /** Set when it can't be chosen again. */
          const deletedVoice = () => {
            const voice = voiceOf(check(), props.graph.voices);
            return voice?.deleted ? voice : undefined;
          };
          return (
            <div class="space-y-2.5">
              <Show when={props.option}>
                <PresenceField place={props.placeOf("check/kind")} presence={props.presence} onPlace={props.onPlace}>
                  <div class="flex flex-wrap items-center gap-x-2 gap-y-1.5">
                    <ChoiceBar
                      label="Kind of Check"
                      choices={KINDS}
                      value={check().passive ?? false}
                      onChange={(passive) => change({ passive: passive || undefined })}
                    />
                  </div>
                </PresenceField>
              </Show>
              <p class="text-sm text-bone-400">
                {!props.option ? "Attempted on the way here, before players see any of this Passage."
                  : check().passive ? "The State Mutations and Signals above happen when players choose the option, and not because of the check."
                  : "The State Mutations and Signals above happen before the check, whatever its result."}
              </p>
              <div class="grid grid-cols-[minmax(0,1fr)_6rem] gap-2">
                <PresenceField place={props.placeOf("check/voice")} presence={props.presence} onPlace={props.onPlace}>
                  <label class={LABEL}>
                    Voice
                    <select
                      value={check().voiceId ?? ""}
                      onChange={(e) => change({ voiceId: e.currentTarget.value || null })}
                      class={`${INPUT} mt-1 ${deletedVoice() ? "border-vermilion-400/60" : ""}`}
                    >
                      <option value="" selected={!check().voiceId}>— None —</option>
                      <Show when={deletedVoice()}>
                        {(voice) => <option value={voice().id} selected>{voiceLabel(voice(), props.graph.voices)} (deleted)</option>}
                      </Show>
                      <For each={usable(props.graph.voices)} keyed={(voice) => voice.id}>
                        {(voice) => (
                          <option value={voice().id} selected={check().voiceId === voice().id}>
                            {voiceLabel(voice(), usable(props.graph.voices))}
                          </option>
                        )}
                      </For>
                    </select>
                  </label>
                </PresenceField>
                <PresenceField place={props.placeOf("check/diff")} presence={props.presence} onPlace={props.onPlace}>
                  <label class={LABEL}>
                    Difficulty
                    <input
                      type="number"
                      step="any"
                      value={String(check().difficulty)}
                      onInput={(e) => {
                        const { value } = e.currentTarget;
                        if (!isHalfwayNumber(value) && Number.isFinite(Number(value))) change({ difficulty: Number(value) });
                      }}
                      onBlur={(e) => { e.currentTarget.value = String((props.option ?? props.passage).check?.difficulty ?? ""); }}
                      class={`${INPUT} mt-1`}
                    />
                  </label>
                </PresenceField>
              </div>
              <PresenceField place={props.placeOf("check/name")} presence={props.presence} onPlace={props.onPlace}>
                <label class={LABEL} title="What game code calls it">
                  Name in code
                  <input
                    type="text"
                    maxlength={MAX_CHECK_NAME_LENGTH}
                    spellcheck={false}
                    autocapitalize="off"
                    value={check().name}
                    onChange={(e) => {
                      const typed = nameInCode(e.currentTarget.value);
                      const name = typed ? freeName(typed, checkNames(props.graph.nodes, check().id)) : check().name;
                      e.currentTarget.value = name;
                      change({ name });
                    }}
                    class={`${INPUT} mt-1`}
                  />
                </label>
              </PresenceField>
              <PresenceField place={props.placeOf("check/once")} presence={props.presence} onPlace={props.onPlace}>
                <label class="flex items-start gap-2 py-1 font-mono text-sm text-bone-200 pointer-coarse:min-h-10">
                  <input
                    type="checkbox"
                    class="mt-1"
                    checked={check().onceOnly ?? false}
                    onChange={(e) => change({ onceOnly: e.currentTarget.checked || undefined })}
                  />
                  <span>
                    Once Only
                    <span class="block font-sans text-bone-400">Players get one attempt, and unlocking it doesn’t give them another.</span>
                  </span>
                </label>
              </PresenceField>
              <Show when={check().onceOnly && check().passive}>
                <p class="flex items-start gap-1.5 text-sm text-brass-400">
                  <AlertTriangle class="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  {props.option
                    ? "This is Passive, so players may use up its only attempt without knowing. From the next visit on, they can’t choose the option, even if it succeeded."
                    : "This is Passive, so players may use up its only attempt without knowing. From then on, they go where failure leads and don’t see this Passage again, even if it succeeded."}
                </p>
              </Show>
              {outcome("success", "won", () => check().success)}
              {outcome("failure", "lost", () => check().failure)}
            </div>
          );
        }}
      </Show>
    </div>
  );
}
