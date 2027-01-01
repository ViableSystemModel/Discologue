import { For, Match, Show, Switch, createEffect, createMemo } from "solid-js";
import { ArrowRight, Check as CheckMark, Dices, EyeOff, Lock, Radio, RotateCcw, Undo2, X } from "@lucide/solid";
import { Portrait } from "~/components/Portrait";
import { readableAccent } from "~/lib/theme";
import type { Flow } from "./model";
import type { Entry, Look, Playthrough } from "./play";

interface FlowPlaytestProps {
  flow: Flow;
  play: Playthrough;
  now: Look;
  onChoose: (optionId: string) => void;
  onProceed: () => void;
  onAnswer: (succeeded: boolean) => void;
  onUndo: () => void;
  /** Starts the Conversation again. What happened before still counts, unless it's a new playthrough. */
  onAgain: (isNew: boolean) => void;
  onSelect: (nodeId: string) => void;
}

const BUTTON = "inline-flex items-center gap-1.5 rounded-[2px] border border-bone-300/20 bg-ink-850 px-2.5 py-1 font-mono text-sm text-bone-200 transition hover:border-brass-400/50 hover:text-bone-100 disabled:opacity-35 max-[720px]:min-h-11";

export function FlowPlaytest(props: FlowPlaytestProps) {
  let end: HTMLDivElement | undefined;
  createEffect(() => props.play, () => { end?.scrollIntoView({ block: "end" }); });
  const entry = <Is extends Entry["is"]>(each: () => Entry, is: Is) => () => { const one = each(); return one.is === is ? (one as Extract<Entry, { is: Is }>) : undefined; };
  const visible = createMemo(() => props.now.choices);

  return (
    <div class="flex h-full flex-col">
      <div class="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-bone-300/14 px-4 py-2.5 max-[720px]:pr-14">
        <button type="button" class={BUTTON} disabled={!props.play.previous} onClick={() => props.onUndo()}><Undo2 class="h-3.5 w-3.5" /> Back</button>
        <button type="button" class={BUTTON} title="As when the player comes back to it: State, Checks and Sequences stay as they are" onClick={() => props.onAgain(false)}><ArrowRight class="h-3.5 w-3.5" /> Play again</button>
        <button type="button" class={BUTTON} title="Forgets everything" onClick={() => props.onAgain(true)}><RotateCcw class="h-3.5 w-3.5" /> New</button>
      </div>
      <div class="min-h-0 flex-1 overflow-y-auto px-4 py-4" aria-live="polite">
        <div class="space-y-2.5">
          <For each={props.play.log} keyed={false}>
            {(each) => (
              <Switch>
                <Match when={entry(each, "line")()}>
                  {(line) => {
                    const voice = () => { const { nodeId } = line(); const node = props.flow.nodes.find(({ id }) => id === nodeId); return node?.kind === "passage" ? props.flow.voices.find(({ id }) => id === node.voiceId) : undefined; };
                    return (
                      <button type="button" class="flex w-full items-start gap-3 rounded-[2px] py-1 text-left hover:bg-bone-100/[0.04]" onClick={() => props.onSelect(line().nodeId)}>
                        <Portrait voice={voice()} size="sm" />
                        <span class="min-w-0">
                          <span class="block text-sm font-semibold tracking-[0.1em] uppercase" style={{ color: readableAccent(line().voiceColor ?? "#cfc5b0") }}>{line().voiceName ?? "No Voice"}</span>
                          <span class="block font-serif text-[18px] leading-[1.45] text-bone-100">{line().text || "…"}</span>
                        </span>
                      </button>
                    );
                  }}
                </Match>
                <Match when={entry(each, "chosen")()}>{(chosen) => <p class="border-l-2 border-brass-400/60 pl-3 text-brass-400">{chosen().text || "…"}</p>}</Match>
                <Match when={entry(each, "checked")()}>
                  {(checked) => (
                    <p class={`flex items-center gap-1.5 font-mono text-sm ${checked().succeeded ? "text-bone-200" : "text-vermilion-400"}`}>
                      <Dices class="h-3.5 w-3.5" /> {checked().name}: {checked().succeeded ? "success" : "failure"}
                    </p>
                  )}
                </Match>
                <Match when={entry(each, "note")()}>
                  {(note) => <button type="button" class="block max-w-full truncate font-mono text-sm text-bone-500 hover:text-bone-200" onClick={() => props.onSelect(note().nodeId)}>· {note().text}</button>}
                </Match>
                <Match when={entry(each, "signal")()}>{(signal) => <p class="flex items-center gap-1.5 font-mono text-sm text-brass-400"><Radio class="h-3.5 w-3.5" /> {signal().name}</p>}</Match>
              </Switch>
            )}
          </For>
        </div>

        <div class="mt-4 space-y-1.5 border-t border-bone-300/14 pt-3">
          <Show when={props.now.standing === "continue"}>
            <button type="button" class="w-full rounded-[2px] border border-brass-400/50 bg-brass-500/18 px-3 py-2.5 text-left font-mono text-sm text-brass-400 hover:bg-brass-500/28" onClick={() => props.onProceed()}>Continue</button>
          </Show>
          <Show when={props.now.check}>
            {(check) => (
              <div class="space-y-2">
                <p class="flex items-center gap-2 font-mono text-sm text-bone-200"><Dices class="h-4 w-4" /> {check().code} · {check().difficulty}</p>
                <p class="text-sm text-bone-400">The game decides this. Here, you do.</p>
                <div class="grid grid-cols-2 gap-2">
                  <button type="button" class={`${BUTTON} justify-center py-2.5`} onClick={() => props.onAnswer(true)}><CheckMark class="h-4 w-4" style={{ color: "var(--valid-fg)" }} /> Success</button>
                  <button type="button" class={`${BUTTON} justify-center py-2.5`} onClick={() => props.onAnswer(false)}><X class="h-4 w-4 text-vermilion-400" /> Failure</button>
                </div>
              </div>
            )}
          </Show>
          <For each={visible()} keyed={(choice) => choice.option.id}>
            {(choice, index) => (
              <button
                type="button" disabled={!choice().isAvailable} onClick={() => props.onChoose(choice().option.id)}
                class={`flex w-full items-start gap-2.5 rounded-[2px] border px-3 py-2 text-left transition ${
                  choice().isAvailable ? "border-bone-300/20 bg-ink-950/60 text-bone-100 hover:border-brass-400/60 hover:bg-brass-500/12" : "border-dashed border-bone-300/16 text-bone-500"
                }`}
              >
                <span class="pt-0.5 font-mono text-sm text-brass-400">{index() + 1}.</span>
                <span class="min-w-0 flex-1">
                  <span class="block text-[17px] leading-snug">{choice().option.text || "…"}</span>
                  <Show when={choice().check}>{(check) => <span class="mt-0.5 flex items-center gap-1 font-mono text-sm text-bone-400"><Dices class="h-3 w-3" /> {check().code} · {check().difficulty}</span>}</Show>
                  <Show when={choice().reason}>
                    <span class="mt-0.5 flex items-center gap-1 font-mono text-sm">
                      <Show when={choice().isHidden} fallback={<Lock class="h-3 w-3 shrink-0" />}><EyeOff class="h-3 w-3 shrink-0" /></Show>
                      {choice().isHidden ? "Players don’t see this: " : ""}{choice().reason}
                    </span>
                  </Show>
                </span>
              </button>
            )}
          </For>
          <Show when={props.now.standing === "stuck"}><p class="text-sm text-vermilion-400">Nothing can be chosen, so players are stuck here until the game changes something.</p></Show>
          <Show when={props.now.standing === "ended"}>
            <p class="font-serif text-bone-300 italic">{props.play.wentRound ? "It went round without reaching anything to read or choose, which ends the Conversation." : "The Conversation ends."}</p>
          </Show>
          <div ref={end} />
        </div>
      </div>
    </div>
  );
}
