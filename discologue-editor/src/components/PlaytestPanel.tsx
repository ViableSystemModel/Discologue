import { For, Match, Show, Switch, createEffect, createMemo, createSignal } from "solid-js";
import type { JSX } from "@solidjs/web";
import { ArrowRight, Check as CheckMark, Dices, Eye, EyeOff, Lock, LockOpen, Radio, Repeat, RotateCcw, Undo2, X } from "@lucide/solid";
import { KINDS, KIND_ORDER, titleOf } from "~/domain/nodes";
import { type ConversationGraph, checkHeading, checksOf } from "~/domain/schema";
import type { Action } from "~/input/actions";
import { type Bindings, isMac, titled } from "~/input/bindings";
import { readableAccent } from "~/lib/theme";
import type { Entry, Look } from "~/playtest/rules";
import { CheckList } from "./CheckList";
import { Portrait } from "./Portrait";

interface PlaytestPanelProps {
  graph: ConversationGraph;
  now: Look;
  /** Whether there's a step to take back. */
  canGoBack: boolean;
  onChoose: (optionId: string) => void;
  /** Decides how the Check went that the Conversation waits for. */
  onAnswer: (checkId: string, succeeded: boolean) => void;
  /** Gives a Check a Check Lock, or takes it away. */
  onSetLocked: (checkId: string, locked: boolean) => void;
  /** Takes back this step, and those after it. */
  onGoBackTo: (step: number) => void;
  onPlayFrom: (nodeId: string) => void;
  /** Shows a Node, or the Stack that it's in, on the canvas. */
  onSelect: (nodeId: string) => void;
  onAction: (action: Action) => void;
  bindings: Bindings;
}

const SMALL_BUTTON = "inline-flex max-[720px]:min-h-10 items-center gap-1 rounded-[2px] border border-bone-300/20 bg-ink-850 px-2.5 py-1 font-mono text-sm text-bone-200 transition hover:border-brass-400/50 hover:text-bone-100";
const toggleClass = (isOn: boolean) => `inline-flex max-[720px]:min-h-10 items-center gap-1 rounded-[2px] border px-2 py-1 font-mono text-sm transition ${
  isOn ? "border-violet-400/50 bg-violet-400/15 text-violet-400" : "border-bone-300/20 bg-ink-850 text-bone-300 hover:text-bone-100"
}`;

/** What a Response Option without text looks like. */
const NO_TEXT = "Continue…";
const nameColor = (voiceColor: string | undefined) => (voiceColor ? readableAccent(voiceColor) : "var(--color-bone-200)");

const entryOf = <Is extends Entry["is"]>(entry: Entry, is: Is) => (entry.is === is ? (entry as Extract<Entry, { is: Is }>) : undefined);

export function PlaytestPanel(props: PlaytestPanelProps) {
  const [showHidden, setShowHidden] = createSignal(false);
  const [showChecks, setShowChecks] = createSignal(false);
  let scroller!: HTMLDivElement;
  let current!: HTMLDivElement;

  const checks = createMemo(() => checksOf(props.graph.nodes));
  const lockedCount = createMemo(() => checks().filter(({ id }) => props.now.locked.includes(id)).length);
  const numbered = createMemo(() => props.now.choices.map((choice, index) => ({ ...choice, number: index + 1 })));
  const hiddenCount = createMemo(() => numbered().filter(({ isHidden }) => isHidden).length);
  // When none can be chosen, someone wants to know why.
  const displayed = createMemo(() => (showHidden() || props.now.standing === "stuck" ? numbered() : numbered().filter(({ isHidden }) => !isHidden)));
  /** The one that the player still sees. */
  const lastLineAt = createMemo(() => (props.now.line ? props.now.log.findLastIndex((entry) => entry.is === "line" && entry.nodeId === props.now.line!.id) : -1));
  const voiceIn = (nodeId: string) => {
    for (const node of props.graph.nodes) {
      const found = node.id === nodeId ? node : node.kind === "stack" ? node.items.find(({ id }) => id === nodeId) : undefined;
      if (found) return found.kind === "passage" ? props.graph.voices.find(({ id }) => id === found.voiceId) : undefined;
    }
    return undefined;
  };

  // Follows the Conversation, with what was said last at the top when what comes after it is long.
  let opened = false;
  createEffect(
    () => `${props.now.log.length} ${props.now.nodeId} ${props.now.standing}`,
    () => {
      const isStill = !opened || window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      const from = (element: HTMLElement) => scroller.scrollTop + element.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 16;
      const top = Math.min(scroller.scrollHeight - scroller.clientHeight, from(scroller.querySelector<HTMLElement>("[data-last-line]") ?? current));
      scroller.scrollTo({ top, behavior: isStill ? "instant" : "smooth" });
      // The button that was pressed is gone, and with it the keyboard's place on the page.
      if (opened && document.activeElement === document.body) current.focus({ preventScroll: true });
      opened = true;
    },
  );

  const withHint = (label: string, action: Action) => titled(props.bindings, label, action, isMac());
  const backButton = () => (
    <Show when={props.canGoBack}>
      <button type="button" class={SMALL_BUTTON} title={withHint("Take back the last step, with everything it changed", "undoChoice")} onClick={() => props.onAction("undoChoice")}>
        <Undo2 class="h-3.5 w-3.5" /> Back
      </button>
    </Show>
  );
  const againButton = () => (
    <button type="button" class={SMALL_BUTTON} title={withHint("Like the player coming back later: keeps everything, except values set to Auto-reset", "playAgain")} onClick={() => props.onAction("playAgain")}>
      <Repeat class="h-3.5 w-3.5" /> Play again
    </button>
  );

  /** What to say when there's nothing to choose. */
  const outcome = () => {
    switch (props.now.standing) {
      case "open": case "continue": case "waiting": return undefined;
      case "ended": return {
        title: "End of conversation",
        text: props.now.wentRound ? "It went round without reaching anything to read or choose, which ends it." : "The State tab shows what it changed and which Signals it emitted.",
      };
      case "stuck": return {
        title: "The player can’t go on from here",
        text: "Every answer is locked or hidden. The Conversation stays paused, and what happens next is up to the game.",
      };
      case "missing": {
        const gone = props.graph.deletedNodes.find(({ node }) => node.id === props.now.nodeId);
        return { title: gone ? `“${titleOf(gone.node, props.graph)}” was deleted` : "This isn’t there anymore", text: "The Conversation can’t go on until this is fixed." };
      }
    }
  };
  const notice = () => (
    <Show when={outcome()}>
      {(shown) => (
        <div class="space-y-3 rounded-[2px] border border-dashed border-bone-300/20 bg-ink-950/60 p-5 text-center">
          <p class={`font-serif text-xl italic ${props.now.standing === "ended" ? "text-bone-200" : "text-vermilion-400"}`}>{shown().title}</p>
          <p class="text-sm leading-relaxed text-bone-300">{shown().text}</p>
          <div class="flex flex-wrap justify-center gap-1.5">{backButton()}{againButton()}</div>
        </div>
      )}
    </Show>
  );

  /** Something the person did, and can take back from here. */
  const step = (at: () => number, content: JSX.Element) => (
    <button type="button" class="group/step -mx-2 flex w-[calc(100%+1rem)] items-center gap-2 rounded-[2px] px-2 py-1 text-left hover:bg-bone-100/[0.05] pointer-coarse:min-h-11" title="Go back to before this" onClick={() => props.onGoBackTo(at())}>
      <span class="min-w-0 flex-1">{content}</span>
      <Undo2 class="h-3.5 w-3.5 shrink-0 text-bone-500 opacity-0 group-hover/step:opacity-100 pointer-coarse:opacity-100" />
    </button>
  );

  return (
    <div class="flex h-full flex-col">
      <div class="flex flex-wrap items-center justify-between gap-2 border-b border-bone-300/10 px-4 py-2.5 max-[720px]:pr-14">
        <div class="flex flex-wrap items-center gap-1.5">
          {backButton()}
          {againButton()}
          <button type="button" class={SMALL_BUTTON} title={withHint("A new playthrough: every value goes back to its default", "restartPlaytest")} onClick={() => props.onAction("restartPlaytest")}>
            <RotateCcw class="h-3.5 w-3.5" /> Restart
          </button>
        </div>
        <div class="flex flex-wrap items-center gap-1.5">
          <Show when={props.now.standing !== "stuck" && (hiddenCount() > 0 || showHidden())}>
            <button type="button" aria-pressed={showHidden() ? "true" : "false"} class={toggleClass(showHidden())} title="Show the answers that players don’t see" onClick={() => setShowHidden((shown) => !shown)}>
              <Show when={showHidden()} fallback={<Eye class="h-3 w-3" />}><EyeOff class="h-3 w-3" /></Show>
              {hiddenCount()} hidden
            </button>
          </Show>
          <Show when={checks().length > 0}>
            <button type="button" aria-expanded={showChecks() ? "true" : "false"} class={toggleClass(showChecks())} title="Show the Checks, and lock or unlock them" onClick={() => setShowChecks((shown) => !shown)}>
              <Lock class="h-3 w-3" /> {lockedCount()} locked
            </button>
          </Show>
        </div>
      </div>

      <Show when={showChecks() && checks().length > 0}>
        <section aria-label="Checks" class="max-h-[45%] shrink-0 overflow-y-auto border-b border-bone-300/14 bg-ink-950/60">
          <CheckList graph={props.graph} state={props.now} onSetLocked={props.onSetLocked} />
        </section>
      </Show>

      <div ref={scroller} class="relative min-h-0 flex-1 overflow-y-auto px-5 py-4">
        <div class="space-y-2.5" data-testid="playtest-tape" aria-live="polite">
          <For each={props.now.log} keyed={false}>
            {(entry, index) => (
              <Switch>
                <Match when={entryOf(entry(), "line")}>
                  {(line) => {
                    const isLast = () => index === lastLineAt();
                    return (
                      <button
                        type="button" data-last-line={isLast() ? "" : undefined} title="Show it on the canvas" onClick={() => props.onSelect(line().nodeId)}
                        class={`-mx-2 flex w-[calc(100%+1rem)] items-start gap-3 rounded-[2px] px-2 py-1 text-left hover:bg-bone-100/[0.04] ${isLast() ? "" : "opacity-75"}`}
                      >
                        <Portrait voice={voiceIn(line().nodeId)} size={isLast() ? "lg" : "sm"} />
                        <span class="min-w-0 flex-1">
                          <span class="block text-sm font-semibold tracking-[0.1em] uppercase" style={{ color: nameColor(line().voiceColor) }}>{line().voiceName ?? "No Voice"}</span>
                          {/* What players still see follows what's changed */}
                          <span class="block font-serif text-[19px] leading-[1.55] wrap-anywhere whitespace-pre-wrap text-bone-100">{(isLast() ? props.now.line!.text : line().text) || "(Empty Passage)"}</span>
                        </span>
                      </button>
                    );
                  }}
                </Match>
                <Match when={entryOf(entry(), "chosen")}>
                  {(chosen) => step(() => chosen().step, <span class="block border-l-2 border-brass-400/60 pl-3 text-[17px] wrap-anywhere text-brass-400">{chosen().text || NO_TEXT}</span>)}
                </Match>
                <Match when={entryOf(entry(), "checked")}>
                  {(check) => step(() => check().step, (
                    <span class={`flex flex-wrap items-center gap-x-1.5 font-mono text-sm text-bone-200 ${check().isUnnoticed ? "opacity-60" : ""}`}>
                      <Show when={check().succeeded} fallback={<X class="h-3.5 w-3.5 text-vermilion-400" />}><CheckMark class="h-3.5 w-3.5" style={{ color: "var(--valid-fg)" }} /></Show>
                      <span class="font-semibold wrap-anywhere uppercase" style={{ color: nameColor(check().voiceColor) }}>{check().voiceName ?? check().code}</span>
                      <span>{check().difficulty}: {check().succeeded ? "Success" : "Failure"}</span>
                      <Show when={check().isUnnoticed}><span class="inline-flex items-center gap-1 text-bone-400"><EyeOff class="h-3 w-3 shrink-0" /> Players don’t notice</span></Show>
                    </span>
                  ))}
                </Match>
                <Match when={entryOf(entry(), "note")}>
                  {(note) => <button type="button" title={note().text} class="block max-w-full truncate font-mono text-sm text-bone-500 hover:text-bone-200" onClick={() => props.onSelect(note().nodeId)}>· {note().text}</button>}
                </Match>
                <Match when={entryOf(entry(), "signal")}>
                  {(signal) => <p class="flex items-center gap-1.5 font-mono text-sm text-brass-400"><Radio class="h-3.5 w-3.5 shrink-0" /> {signal().name}</p>}
                </Match>
              </Switch>
            )}
          </For>
        </div>

        <div ref={current} tabindex={-1} class="mt-4 space-y-2.5 border-t border-bone-300/12 pt-3.5 outline-none" data-testid="playtest-now">
          <Show when={props.now.asked}>
            {(asked) => (
              <div class="space-y-4 rounded-[2px] border border-bone-300/25 bg-ink-950/65 p-4" role="group" aria-label="Check">
                <div class="flex items-start gap-3.5">
                  <Show when={asked().voice}>{(voice) => <Portrait voice={voice()} size="xl" />}</Show>
                  <div class="min-w-0 flex-1 space-y-1">
                    <div class="inline-flex items-center gap-1.5 font-mono text-sm text-bone-300 uppercase"><Dices class="h-3.5 w-3.5" /> {asked().check.secret ? "Secret Check" : "Check"}</div>
                    <div class="font-sans text-lg font-semibold wrap-anywhere" style={{ color: nameColor(asked().voice?.color) }}>{asked().voice?.name ?? asked().check.code} · {asked().check.difficulty}</div>
                    <Show when={asked().voice}><div class="truncate font-mono text-sm text-bone-400" title="What game code calls it">{asked().check.code}</div></Show>
                  </div>
                </div>
                <p class="text-sm leading-relaxed text-bone-300">In the game, this is up to the game’s own rules. Here, you decide.</p>
                <div class="grid grid-cols-2 gap-2">
                  <For each={[true, false]}>
                    {(succeeded) => (
                      <button
                        type="button" onClick={() => props.onAnswer(asked().check.id, succeeded)}
                        class="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-[2px] border border-bone-300/25 bg-ink-850 px-3 font-medium text-bone-100 transition hover:border-brass-400/60 hover:bg-brass-500/12"
                      >
                        {succeeded ? <CheckMark class="h-4 w-4" style={{ color: "var(--valid-fg)" }} /> : <X class="h-4 w-4 text-vermilion-400" />}
                        {succeeded ? "Success" : "Failure"}
                      </button>
                    )}
                  </For>
                </div>
              </div>
            )}
          </Show>

          {/* Above what can't be chosen, which may be long */}
          <Show when={props.now.standing === "stuck"}>{notice()}</Show>

          <Show when={props.now.standing === "continue"}>
            <button
              type="button" title={withHint("Go on to what comes next", "continueConversation")} onClick={() => props.onAction("continueConversation")}
              class="flex w-full items-center gap-2.5 rounded-[2px] border border-brass-400/50 bg-brass-500/18 px-3.5 py-3 text-left text-base font-medium text-brass-400 transition hover:bg-brass-500/28"
            >
              <ArrowRight class="h-4 w-4 shrink-0" /> Continue
            </button>
          </Show>

          <For each={displayed()} keyed={(choice) => choice.option.id}>
            {(choice) => (
              <div class="space-y-1.5">
                <button
                  type="button" disabled={!choice().isAvailable} onClick={() => props.onChoose(choice().option.id)}
                  class={`flex w-full items-start gap-2.5 rounded-[2px] border px-3.5 py-2.5 text-left transition ${
                    choice().isAvailable ? "border-bone-300/20 bg-ink-950/60 text-bone-100 hover:border-brass-400/60 hover:bg-brass-500/12" : "cursor-not-allowed border-dashed border-violet-400/35 text-bone-400"
                  }`}
                >
                  <span class={`pt-0.5 font-mono text-sm font-semibold ${choice().isAvailable ? "text-brass-400" : "text-violet-400"}`}>{choice().number}.</span>
                  <span class="min-w-0 flex-1 space-y-1">
                    <span class="block text-[17px] leading-snug wrap-anywhere">{choice().option.text || NO_TEXT}</span>
                    <Show when={choice().check}>
                      {(check) => (
                        <span class="flex items-center gap-1 font-mono text-sm text-bone-400" title={`Check: ${check().code}`}>
                          <Dices class="h-3 w-3 shrink-0" /> {checkHeading(check(), props.graph.voices)} · {check().difficulty}{check().onceOnly ? " · Once Only" : ""}
                        </span>
                      )}
                    </Show>
                    <Show when={choice().reason}>
                      <span class="flex items-start gap-1 font-mono text-sm wrap-anywhere text-violet-400">
                        <Show when={choice().isHidden} fallback={<Lock class="mt-1 h-3 w-3 shrink-0" />}><EyeOff class="mt-1 h-3 w-3 shrink-0" /></Show>
                        {choice().isHidden ? "Hidden" : "Locked"}: {choice().reason}
                      </span>
                    </Show>
                  </span>
                </button>
                <Show when={choice().isLockedOnly ? choice().check : undefined}>
                  {(check) => (
                    <button type="button" class={SMALL_BUTTON} aria-label={`Unlock the Check ${check().code}`} onClick={() => props.onSetLocked(check().id, false)}><LockOpen class="h-3.5 w-3.5" /> Unlock</button>
                  )}
                </Show>
              </div>
            )}
          </For>

          <Show when={props.now.standing !== "stuck"}>{notice()}</Show>
        </div>
      </div>

      <div class="flex items-center gap-2 border-t border-bone-300/10 bg-ink-950/70 px-4 py-2.5">
        <label for="playtest-from" class="font-mono text-sm whitespace-nowrap text-bone-300 uppercase">Play from</label>
        <select
          id="playtest-from" class="min-w-0 flex-1 rounded-[2px] border border-bone-300/20 bg-ink-900 px-2 py-1 font-mono text-sm text-bone-200 outline-none max-[720px]:min-h-10"
          onChange={(e) => {
            const { value } = e.currentTarget;
            e.currentTarget.value = "";
            if (value) props.onPlayFrom(value);
          }}
        >
          <option value="" selected>Anywhere else…</option>
          <For each={KIND_ORDER.filter((kind) => kind !== "portal")}>
            {(kind) => (
              <Show when={props.graph.nodes.some((node) => node.kind === kind)}>
                <optgroup label={KINDS[kind].label}>
                  <For each={props.graph.nodes.filter((node) => node.kind === kind)} keyed={(node) => node.id}>
                    {(node) => <option value={node().id}>{titleOf(node(), props.graph)}</option>}
                  </For>
                </optgroup>
              </Show>
            )}
          </For>
        </select>
      </div>
    </div>
  );
}
