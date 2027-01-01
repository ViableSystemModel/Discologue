import { readableAccent } from "~/lib/theme";
import { createEffect, createMemo, createSignal, For, Show } from "solid-js";
import { ArrowRight, Check as CheckMark, Database, Dices, Eye, EyeOff, Filter, Lock, LockOpen, Radio, Repeat, RotateCcw, Undo2, X } from "@lucide/solid";
import { type ConversationGraph, buildReferences, checksOf, formatCondition, formatMutationSummary, checkHeading } from "~/domain/schema";
import type { Action } from "~/input/actions";
import { type Bindings, isMac, titled } from "~/input/bindings";
import type { Beat, Look } from "~/playtest/rules";
import { CheckList } from "./CheckList";
import { Portrait } from "./Portrait";

interface PlaytestPanelProps {
  graph: ConversationGraph;
  /** What was said and chosen so far. */
  path: ReadonlyArray<Beat>;
  now: Look;
  onChoose: (optionId: string) => void;
  /** Decides how the Check went that the Conversation waits for. */
  onAnswer: (checkId: string, succeeded: boolean) => void;
  /** Gives a Check a Check Lock, or takes it away. */
  onSetLocked: (checkId: string, locked: boolean) => void;
  /** Takes back the choice or result at this place in the path, and those after it. */
  onGoBackTo: (index: number) => void;
  onJump: (passageId: string) => void;
  onAction: (action: Action) => void;
  bindings: Bindings;
}

const SMALL_BUTTON = "inline-flex max-[720px]:min-h-10 items-center gap-1 rounded-[2px] border border-bone-300/20 bg-ink-850 px-2.5 py-1 font-mono text-sm text-bone-200 transition hover:border-brass-400/50 hover:text-bone-100";

const asChoice = (beat: Beat) => (beat.kind === "choice" ? beat : undefined);
const asProceed = (beat: Beat) => (beat.kind === "proceed" ? beat : undefined);
const asCheck = (beat: Beat) => (beat.kind === "check" ? beat : undefined);

/** What a Response Option without text looks like. */
const NO_TEXT = "Continue…";

const nameColor = (voiceColor: string | undefined) => (voiceColor ? readableAccent(voiceColor) : "var(--color-bone-200)");

export function PlaytestPanel(props: PlaytestPanelProps) {
  const [showHidden, setShowHidden] = createSignal(false);
  const [showChecks, setShowChecks] = createSignal(false);
  let scroller!: HTMLDivElement;
  let current!: HTMLDivElement;

  const known = createMemo(() => buildReferences(props.graph));
  const checks = createMemo(() => checksOf(props.graph.nodes));
  const lockedCount = createMemo(() => checks().filter(({ id }) => props.now.locked.includes(id)).length);
  const currentNode = createMemo(() => props.now.passage);

  const currentVoice = createMemo(() => {
    const voiceId = currentNode()?.voiceId;
    return props.graph.voices.find((voice) => voice.id === voiceId);
  });

  const numbered = createMemo(() => props.now.choices.map((choice, index) => ({ ...choice, number: index + 1 })));
  const hiddenCount = createMemo(() => numbered().filter(({ hidden }) => hidden).length);
  // When none can be chosen, someone wants to know why.
  const displayedOptions = createMemo(() =>
    showHidden() || props.now.standing === "stuck" ? numbered() : numbered().filter(({ hidden }) => !hidden)
  );

  const missingTitle = () =>
    props.graph.deletedPassages.find((passage) => passage.id === props.now.passageId)?.title;

  // Follows the conversation, so that what was just said is always in view.
  let opened = false;
  createEffect(
    () => `${props.path.length} ${props.now.passageId} ${props.now.standing === "waiting"}`,
    () => {
      const still = !opened || window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      const top = scroller.scrollTop + current.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 16;
      scroller.scrollTo({ top, behavior: still ? "instant" : "smooth" });
      // The button that was pressed is gone, and with it the keyboard's place on the page.
      if (opened && document.activeElement === document.body) current.focus({ preventScroll: true });
      opened = true;
    },
  );

  const withHint = (label: string, action: Action) => titled(props.bindings, label, action, isMac());

  const backButton = () => (
    <Show when={props.path.length > 0}>
      <button type="button" class={SMALL_BUTTON} title={withHint("Take back the last choice or Check result, with everything it changed", "undoChoice")} onClick={() => props.onAction("undoChoice")}>
        <Undo2 class="h-3.5 w-3.5" />
        Back
      </button>
    </Show>
  );

  /** What to say when there's nothing to choose. */
  const outcome = () => {
    switch (props.now.standing) {
      case "open": case "continue": case "waiting": return undefined;
      case "ended": return {
        title: "End of conversation",
        text: props.now.wentRound
          ? "The way of failure led round to a Passage that was already passed over, which ends it."
          : "The State tab shows what it changed and which Signals it emitted.",
      };
      case "stuck": return {
        title: "The player can’t go on from here",
        text: "Every answer is locked or hidden. The Conversation stays paused, and what happens next is up to the game.",
      };
      case "missing": {
        const title = missingTitle();
        return { title: title ? `“${title}” was deleted` : "This Passage doesn’t exist", text: "The Conversation can’t go on until this is fixed." };
      }
    }
  };

  /** What happened without anyone being asked. */
  const skipped = createMemo(() => [...new Set(props.now.skipped)]);

  const notice = () => (
    <Show when={outcome()}>
      {(shown) => (
        <div class="space-y-3 rounded-[2px] border border-dashed border-bone-300/20 bg-ink-950/60 p-5 text-center">
          <p class={`font-serif text-xl italic ${props.now.standing === "ended" ? "text-bone-200" : "text-vermilion-400"}`}>
            {shown().title}
          </p>
          <p class="text-sm leading-relaxed text-bone-300">{shown().text}</p>
          <div class="flex flex-wrap justify-center gap-1.5">
            {backButton()}
            <button type="button" class={SMALL_BUTTON} onClick={() => props.onAction("playAgain")}>
              <Repeat class="h-3.5 w-3.5" />
              Play again
            </button>
          </div>
        </div>
      )}
    </Show>
  );

  return (
    <div class="flex h-full flex-col">
      {/* Header strip */}
      <div class="flex flex-wrap items-center justify-between gap-2 border-b border-bone-300/10 px-4 py-2.5">
        <div class="flex items-center gap-2">
          <span class="h-2 w-2 rounded-full bg-brass-400 shadow-[0_0_8px_rgba(223,189,107,0.8)]" />
          <span class="font-mono text-sm font-medium tracking-[0.1em] text-brass-400 uppercase">
            Live Dialogue Tape
          </span>
        </div>
        <div class="flex flex-wrap items-center gap-1.5">
          <Show when={props.now.standing !== "stuck" && (hiddenCount() > 0 || showHidden())}>
            <button
              type="button"
              aria-pressed={showHidden() ? "true" : "false"}
              class={`inline-flex max-[720px]:min-h-10 items-center gap-1 rounded-[2px] border px-2 py-1 font-mono text-sm transition ${
                showHidden()
                  ? "border-violet-400/50 bg-violet-400/15 text-violet-400"
                  : "border-bone-300/20 bg-ink-850 text-bone-300 hover:text-bone-100"
              }`}
              title="Show the answers that players don’t see"
              onClick={() => setShowHidden((v) => !v)}
            >
              <Show when={showHidden()} fallback={<Eye class="h-3 w-3" />}>
                <EyeOff class="h-3 w-3" />
              </Show>
              {hiddenCount()} hidden
            </button>
          </Show>
          <Show when={checks().length > 0}>
            <button
              type="button"
              aria-expanded={showChecks() ? "true" : "false"}
              class={`inline-flex max-[720px]:min-h-10 items-center gap-1 rounded-[2px] border px-2 py-1 font-mono text-sm transition ${
                showChecks()
                  ? "border-violet-400/50 bg-violet-400/15 text-violet-400"
                  : "border-bone-300/20 bg-ink-850 text-bone-300 hover:text-bone-100"
              }`}
              title="Show the Checks, and lock or unlock them"
              onClick={() => setShowChecks((shown) => !shown)}
            >
              <Lock class="h-3 w-3" />
              {lockedCount()} locked
            </button>
          </Show>
          {backButton()}
          <button
            type="button"
            class={SMALL_BUTTON}
            title={withHint("Like the player coming back later: keeps every value, except those set to Auto-reset", "playAgain")}
            onClick={() => props.onAction("playAgain")}
          >
            <Repeat class="h-3.5 w-3.5" />
            Play again
          </button>
          <button
            type="button"
            class={SMALL_BUTTON}
            title={withHint("A new playthrough: every value goes back to its default", "restartPlaytest")}
            onClick={() => props.onAction("restartPlaytest")}
          >
            <RotateCcw class="h-3.5 w-3.5" />
            Restart
          </button>
        </div>
      </div>

      <Show when={showChecks() && checks().length > 0}>
        <section aria-label="Checks" class="max-h-[45%] shrink-0 overflow-y-auto border-b border-bone-300/14 bg-ink-950/60">
          <CheckList graph={props.graph} state={props.now} onSetLocked={props.onSetLocked} />
        </section>
      </Show>

      {/* Scrollable dialogue column */}
      <div ref={scroller} class="relative min-h-0 flex-1 overflow-y-auto px-5 py-4 space-y-5">
        {/* Prior transcript beats */}
        <Show when={props.path.length > 0}>
          <div class="space-y-1 border-b border-bone-300/12 pb-4 opacity-80">
            <For each={props.path} keyed={false}>
              {(beat, index) => (
                <button
                  type="button"
                  class="-mx-2 block w-[calc(100%+1rem)] space-y-1 rounded-[2px] px-2 py-1 text-left transition hover:bg-bone-100/[0.05]"
                  title="Go back to this point"
                  onClick={() => props.onGoBackTo(index)}
                >
                  <Show when={asChoice(beat()) ?? asProceed(beat())} fallback={
                    <Show when={asCheck(beat())}>
                      {(check) => (
                        <span class="flex flex-wrap items-center gap-x-1.5 pl-3 font-mono text-sm text-bone-200">
                          <Show when={check().succeeded} fallback={<X class="h-3.5 w-3.5" />}><CheckMark class="h-3.5 w-3.5" /></Show>
                          <span class="font-semibold wrap-anywhere uppercase" style={{ color: nameColor(check().voiceColor) }}>{check().voiceName ?? check().name}</span>
                          <span>{check().difficulty}: {check().succeeded ? "Success" : "Failure"}</span>
                          <Show when={check().passive}>
                            <span class="min-w-0 truncate text-bone-400">{check().optionId === undefined ? "before" : "for"} “{check().from || NO_TEXT}”</span>
                          </Show>
                        </span>
                      )}
                    </Show>
                  }>
                    {(said) => (
                      <>
                        <span class="block font-serif text-[19px] leading-[1.55] wrap-anywhere text-bone-200">
                          <span
                            class="mr-1.5 font-sans text-sm font-semibold tracking-[0.08em] uppercase"
                            style={{ color: readableAccent(said().voiceColor ?? "#d4b054") }}
                          >
                            {said().voiceName ?? "No Voice"}
                          </span>
                          <span class="text-bone-400">—</span>{" "}
                          <span class="whitespace-pre-wrap">{said().text}</span>
                        </span>
                        {/* Nobody chose anything to go on */}
                        <Show when={asChoice(beat())}>
                          {(choice) => (
                            <span class="block pl-3 font-sans text-[19px] wrap-anywhere text-vermilion-400 italic">
                              ▸ {choice().chosenText || NO_TEXT}
                            </span>
                          )}
                        </Show>
                      </>
                    )}
                  </Show>
                </button>
              )}
            </For>
          </div>
        </Show>

        {/* Where the conversation is now */}
        <div ref={current} tabindex={-1} class="space-y-4 outline-none" data-testid="playtest-now">
          <Show when={skipped().length > 0}>
            <p class="flex items-start gap-1.5 text-sm text-violet-400">
              <Lock class="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>Went where failure leads without asking, as {skipped().length === 1 ? "this Check" : "these Checks"} can’t be attempted: {skipped().join(", ")}</span>
            </p>
          </Show>
          {/* What was said before it is in the transcript already */}
          <Show when={props.now.asked}>
            {(asked) => (
              <div class="space-y-4 rounded-[2px] border border-bone-300/25 bg-ink-950/65 p-4" role="group" aria-label="Check">
                <div class="flex items-start gap-3.5">
                  <Show when={asked().voice}>{(voice) => <Portrait voice={voice()} size="xl" />}</Show>
                  <div class="min-w-0 flex-1 space-y-1">
                    <div class="inline-flex items-center gap-1.5 font-mono text-sm text-bone-300 uppercase">
                      <Dices class="h-3.5 w-3.5" />
                      {asked().check.passive ? "Passive " : ""}Check
                    </div>
                    <div class="font-sans text-lg font-semibold wrap-anywhere" style={{ color: nameColor(asked().voice?.color) }}>
                      {asked().voice?.name ?? asked().check.name} · {asked().check.difficulty}
                    </div>
                    <Show when={asked().voice}>
                      <div class="truncate font-mono text-sm text-bone-400" title="What game code calls it">{asked().check.name}</div>
                    </Show>
                  </div>
                </div>
                <Show when={asked().check.passive}>
                  <p class="text-sm leading-relaxed wrap-anywhere text-bone-100">
                    <Show when={asked().option} fallback={<>Decides whether “{asked().passage.title || "Untitled Passage"}” is shown.</>}>
                      {(option) => <>Decides whether “{option().text || NO_TEXT}” can be chosen{props.now.passage === asked().passage ? "" : ` in “${asked().passage.title || "Untitled Passage"}”`}.</>}
                    </Show>
                  </p>
                </Show>
                <p class="text-sm leading-relaxed text-bone-300">In the game, this is up to the game’s own rules. Here, you decide.</p>
                <div class="grid grid-cols-2 gap-2">
                  <For each={[true, false]}>
                    {(succeeded) => (
                      <button
                        type="button"
                        class="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-[2px] border border-bone-300/25 bg-ink-850 px-3 font-medium text-bone-100 transition hover:border-vermilion-400/60 hover:bg-vermilion-500/12"
                        onClick={() => props.onAnswer(asked().check.id, succeeded)}
                      >
                        {succeeded ? <CheckMark class="h-4 w-4" /> : <X class="h-4 w-4" />}
                        {succeeded ? "Success" : "Failure"}
                      </button>
                    )}
                  </For>
                </div>
              </div>
            )}
          </Show>
          <Show when={props.now.asked ? undefined : currentNode()}>
            {(node) => {
              const accent = () => currentVoice()?.color ?? "#dfbd6b";
              return (
                <div class="space-y-4">
                  <div class="flex items-start gap-3.5">
                    <Portrait voice={currentVoice()} size="xl" />
                    <div class="min-w-0 flex-1 space-y-1">
                      <div
                        class="font-sans text-sm font-semibold tracking-[0.12em] uppercase"
                        style={{ color: readableAccent(accent()) }}
                      >
                        {currentVoice()?.name ?? "No Voice"}
                      </div>
                      <div class="font-mono text-sm text-bone-300">
                        {[currentVoice()?.title, node().title].filter(Boolean).join(" · ")}
                      </div>
                    </div>
                  </div>

                  <div class="space-y-1.5">
                    <Show when={props.now.alternate}>
                      {(alternate) => (
                        <p class="font-mono text-sm text-violet-400" title={alternate().condition && `IF ${formatCondition(alternate().condition, known())}`}>
                          Alternate {(node().alternates ?? []).findIndex(({ id }) => id === alternate().id) + 1}
                        </p>
                      )}
                    </Show>
                    <p class="font-serif text-[19px] leading-[1.6] whitespace-pre-wrap wrap-anywhere text-bone-100">
                      {props.now.text || "(Empty passage)"}
                    </p>
                  </div>

                  {/* Above what can't be chosen, which may be long */}
                  <Show when={props.now.standing === "stuck"}>{notice()}</Show>

                  {/* The way on without a choice */}
                  <Show when={props.now.standing === "continue"}>
                    <div class="border-t border-bone-300/12 pt-3.5">
                      <button
                        type="button"
                        class="group flex w-full items-center gap-2.5 rounded-[2px] border border-bone-300/18 bg-ink-950/65 px-3.5 py-3 text-left text-base font-medium text-bone-100 transition hover:border-vermilion-400/60 hover:bg-vermilion-500/12 hover:text-vermilion-400"
                        title={withHint("Go on to the next Passage", "continueConversation")}
                        onClick={() => props.onAction("continueConversation")}
                      >
                        <ArrowRight class="h-4 w-4 shrink-0 text-vermilion-400" />
                        Continue
                      </button>
                    </div>
                  </Show>

                  {/* Choices */}
                  <Show when={displayedOptions().length > 0}>
                    <div class="space-y-2.5 border-t border-bone-300/12 pt-3.5">
                      <For each={displayedOptions()} keyed={(choice) => choice.option.id}>
                        {(item) => {
                          const opt = () => item().option;
                          const unlocked = () => item().availability.passed;
                          return (
                            <div class="space-y-1.5">
                              <button
                                type="button"
                                disabled={!unlocked()}
                                class={`group w-full rounded-[2px] border px-3.5 py-3 text-left transition ${
                                  unlocked()
                                    ? "border-bone-300/18 bg-ink-950/65 hover:border-vermilion-400/60 hover:bg-vermilion-500/12"
                                    : "cursor-not-allowed border-dashed border-violet-400/35 bg-ink-950/40 opacity-80"
                                }`}
                                onClick={() => props.onChoose(opt().id)}
                              >
                                <div class="flex items-start gap-2.5">
                                  <span
                                    class={`mt-0.5 font-mono text-sm font-semibold ${
                                      unlocked() ? "text-vermilion-400" : "text-violet-400"
                                    }`}
                                  >
                                    <Show when={unlocked()} fallback={
                                      <Show when={item().hidden} fallback={<Lock class="h-3.5 w-3.5" />}>
                                        <EyeOff class="h-3.5 w-3.5" />
                                      </Show>
                                    }>
                                      {item().number}.
                                    </Show>
                                  </span>
                                  <div class="min-w-0 flex-1 space-y-1.5">
                                    <span
                                      class={`block text-base leading-[1.45] font-medium wrap-anywhere ${
                                        unlocked()
                                          ? "text-bone-100 group-hover:text-vermilion-400"
                                          : "text-bone-300 line-through decoration-bone-400/70"
                                      }`}
                                    >
                                      {opt().text || NO_TEXT}
                                    </span>

                                    <Show when={!unlocked()}>
                                      <p class="font-mono text-sm text-violet-400">
                                        {item().hidden ? "Hidden" : "Locked"}: {item().availability.reason}
                                      </p>
                                    </Show>

                                    <Show
                                      when={
                                        opt().condition ||
                                        opt().mutations.length > 0 ||
                                        opt().signals.length > 0 ||
                                        opt().check ||
                                        !opt().targetId
                                      }
                                    >
                                      <div class="flex flex-wrap gap-1.5 wrap-anywhere">
                                        <Show when={opt().condition && unlocked()}>
                                          <span
                                            class="inline-flex items-center gap-1 rounded-[2px] border px-1.5 py-0.5 font-mono text-sm"
                                            style={{ color: "var(--condition-fg)", background: "var(--condition-bg)", "border-color": "var(--condition-border)" }}
                                            title={`Condition passed: ${formatCondition(opt().condition, known())}`}
                                          >
                                            <Filter class="h-3 w-3" />
                                            {formatCondition(opt().condition, known())}
                                          </span>
                                        </Show>
                                        <For each={opt().mutations} keyed={(mutation) => mutation.id}>
                                          {(mutation) => (
                                            <span class="inline-flex items-center gap-1 rounded-[2px] border border-blue-400/35 bg-blue-400/12 px-1.5 py-0.5 font-mono text-sm text-blue-400">
                                              <Database class="h-3 w-3" />
                                              {formatMutationSummary(mutation(), known())}
                                            </span>
                                          )}
                                        </For>
                                        <For each={opt().signals} keyed={(signal) => signal.id}>
                                          {(signal) => (
                                            <span class="inline-flex items-center gap-1 rounded-[2px] border border-brass-400/35 bg-brass-500/12 px-1.5 py-0.5 font-mono text-sm text-brass-400">
                                              <Radio class="h-3 w-3" />
                                              {signal().name}
                                            </span>
                                          )}
                                        </For>
                                        <Show when={opt().check}>
                                          {(check) => (
                                            <span class="inline-flex items-center gap-1 rounded-[2px] border border-bone-200/45 bg-bone-100/[0.07] px-1.5 py-0.5 font-mono text-sm text-bone-100" title={`Check: ${check().name}`}>
                                              <Dices class="h-3.5 w-3.5 shrink-0" />
                                              <span>{checkHeading(check(), props.graph.voices)} · {check().difficulty}{check().onceOnly ? " · Once Only" : ""}{check().passive ? " · Passive" : ""}</span>
                                            </span>
                                          )}
                                        </Show>
                                        <Show when={!opt().targetId && (!opt().check || opt().check!.passive)}>
                                          <span class="rounded-[2px] border border-bone-400/25 bg-ink-850 px-1.5 py-0.5 font-mono text-sm text-bone-300 uppercase">
                                            [END]
                                          </span>
                                        </Show>
                                      </div>
                                    </Show>
                                  </div>
                                </div>
                              </button>
                              <Show when={item().lockedCheck}>
                                {(check) => (
                                  <button
                                    type="button"
                                    class={SMALL_BUTTON}
                                    aria-label={`Unlock the Check ${check().name}`}
                                    onClick={() => props.onSetLocked(check().id, false)}
                                  >
                                    <LockOpen class="h-3.5 w-3.5" />
                                    Unlock
                                  </button>
                                )}
                              </Show>
                            </div>
                          );
                        }}
                      </For>
                    </div>
                  </Show>
                </div>
              );
            }}
          </Show>

          <Show when={props.now.standing !== "stuck"}>{notice()}</Show>
        </div>
      </div>

      {/* Quick jump footer */}
      <div class="border-t border-bone-300/10 bg-ink-950/70 px-4 py-2.5">
        <div class="flex items-center gap-2">
          <label for="playtest-jump" class="font-mono text-sm text-bone-300 uppercase">
            Jump
          </label>
          <select
            id="playtest-jump"
            onChange={(e) => {
              if (e.currentTarget.value) props.onJump(e.currentTarget.value);
            }}
            class="min-w-0 flex-1 rounded-[2px] border border-bone-300/20 bg-ink-900 px-2 py-1 max-[720px]:min-h-10 font-mono text-sm text-bone-200 outline-none"
          >
            <option value="" selected={!currentNode()} hidden>{props.now.asked ? "Not there yet" : ""}</option>
            <For each={props.graph.nodes} keyed={(node) => node.id}>
              {(node) => <option value={node().id} selected={node().id === currentNode()?.id}>{node().title}</option>}
            </For>
          </select>
        </div>
      </div>
    </div>
  );
}
