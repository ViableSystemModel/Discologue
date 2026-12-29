import { readableAccent } from "~/lib/theme";
import { createMemo, createSignal, For, Show } from "solid-js";
import { Database, Eye, EyeOff, Filter, Lock, Radio, Repeat, RotateCcw } from "@lucide/solid";
import {
  type ConditionEvalResult,
  type ConversationGraph,
  type PassageNode,
  type ResponseOption,
  type StateValue,
  type Voice,
  buildVariableMap,
  evaluateCondition,
  formatCondition,
  formatMutationSummary,
} from "~/domain/schema";
import { Portrait } from "./Portrait";

export interface TranscriptEntry {
  nodeId: string;
  voiceName: string;
  voiceAccent: string;
  text: string;
  chosenText?: string;
}

interface PlaytestPanelProps {
  graph: ConversationGraph;
  kvState: Record<string, StateValue>;
  currentNodeId: string | null;
  transcript: ReadonlyArray<TranscriptEntry>;
  onChooseOption: (node: PassageNode, option: ResponseOption) => void;
  /** A new playthrough, with every State Variable back at its default. */
  onRestart: () => void;
  /** The Conversation again in the same playthrough, as when the player comes back to it. */
  onPlayAgain: () => void;
  onJumpToStart: (nodeId: string) => void;
}

export function PlaytestPanel(props: PlaytestPanelProps) {
  const [showLocked, setShowLocked] = createSignal(false);

  const voiceMap = createMemo(() => {
    const map = new Map<string, Voice>();
    for (const s of props.graph.voices) map.set(s.id, s);
    return map;
  });

  const variables = createMemo(() => buildVariableMap(props.graph));

  const currentNode = createMemo(() =>
    props.currentNodeId
      ? props.graph.nodes.find((n) => n.id === props.currentNodeId)
      : undefined
  );

  const currentVoice = createMemo(() =>
    currentNode() ? voiceMap().get(currentNode()!.voiceId ?? "") : undefined
  );

  const evaluatedOptions = createMemo(() => {
    const node = currentNode();
    if (!node) return [] as Array<{ option: ResponseOption; index: number; eval: ConditionEvalResult }>;
    return node.options.map((option, index) => ({
      option,
      index,
      eval: evaluateCondition(option.condition, props.kvState, variables()),
    }));
  });

  const lockedCount = createMemo(
    () => evaluatedOptions().filter((e) => !e.eval.passed).length
  );

  const displayedOptions = createMemo(() =>
    showLocked() ? evaluatedOptions() : evaluatedOptions().filter((e) => e.eval.passed)
  );

  return (
    <div class="flex h-full flex-col">
      {/* Header strip */}
      <div class="flex items-center justify-between gap-2 border-b border-bone-300/10 px-4 py-2.5">
        <div class="flex items-center gap-2">
          <span class="h-2 w-2 rounded-full bg-brass-400 shadow-[0_0_8px_rgba(223,189,107,0.8)]" />
          <span class="font-mono text-sm font-medium tracking-[0.1em] text-brass-400 uppercase">
            Live Dialogue Tape
          </span>
        </div>
        <div class="flex items-center gap-1.5">
          <Show when={lockedCount() > 0 || showLocked()}>
            <button
              type="button"
              aria-pressed={(showLocked()) ? "true" : "false"}
              class={`inline-flex items-center gap-1 rounded-[2px] border px-2 py-1 font-mono text-sm transition ${
                showLocked()
                  ? "border-psyche-400/50 bg-psyche-400/15 text-psyche-400"
                  : "border-bone-300/20 bg-ink-850 text-bone-300 hover:text-bone-100"
              }`}
              title="Toggle hidden options whose display condition is currently false"
              onClick={() => setShowLocked((v) => !v)}
            >
              <Show when={showLocked()} fallback={<Eye class="h-3 w-3" />}>
                <EyeOff class="h-3 w-3" />
              </Show>
              {lockedCount()} locked
            </button>
          </Show>
          <button
            type="button"
            class="inline-flex items-center gap-1 rounded-[2px] border border-bone-300/20 bg-ink-850 px-2.5 py-1 font-mono text-sm text-bone-200 transition hover:border-brass-400/50 hover:text-bone-100"
            title="Like the player coming back later: keeps every value, except those set to Auto-reset"
            onClick={() => props.onPlayAgain()}
          >
            <Repeat class="h-3.5 w-3.5" />
            Play again
          </button>
          <button
            type="button"
            class="inline-flex items-center gap-1 rounded-[2px] border border-bone-300/20 bg-ink-850 px-2.5 py-1 font-mono text-sm text-bone-200 transition hover:border-brass-400/50 hover:text-bone-100"
            title="A new playthrough: every value goes back to its default"
            onClick={() => props.onRestart()}
          >
            <RotateCcw class="h-3.5 w-3.5" />
            Restart
          </button>
        </div>
      </div>

      {/* Scrollable Disco Elysium-style dialogue column */}
      <div class="flex-1 overflow-y-auto px-5 py-4 space-y-5">
        {/* Prior transcript beats */}
        <Show when={props.transcript.length > 0}>
          <div class="space-y-3 border-b border-bone-300/12 pb-4 opacity-80">
            <For each={props.transcript}>
              {(entry) => (
                <div class="space-y-1">
                  <p class="font-serif text-[19px] leading-[1.55] text-bone-200">
                    <span
                      class="mr-1.5 font-sans text-sm font-semibold tracking-[0.08em] uppercase"
                      style={{ color: entry.voiceAccent }}
                    >
                      {entry.voiceName}
                    </span>
                    <span class="text-bone-400">—</span>{" "}
                    <span>{entry.text}</span>
                  </p>
                  <Show when={entry.chosenText}>
                    <p class="pl-3 font-sans text-[19px] text-vermilion-400 italic">
                      ▸ {entry.chosenText}
                    </p>
                  </Show>
                </div>
              )}
            </For>
          </div>
        </Show>

        {/* Current active passage */}
        <Show
          when={currentNode()}
          fallback={
            <div class="rounded-[2px] border border-dashed border-bone-300/20 bg-ink-950/60 p-5 text-center space-y-3">
              <Show
                when={props.currentNodeId === null}
                fallback={
                  <p class="font-serif text-xl italic text-vermilion-400">This leads to a deleted Passage</p>
                }
              >
                <p class="font-serif text-xl italic text-bone-200">End of conversation</p>
                <p class="text-sm leading-relaxed text-bone-300">
                  Inspect the State tab to verify scoped variables and emitted Signals, or
                  restart the scene.
                </p>
              </Show>
              <button
                type="button"
                class="inline-flex items-center gap-1.5 rounded-[2px] bg-brass-500/25 px-3 py-1.5 font-mono text-sm font-medium text-brass-400 hover:bg-brass-500/35"
                onClick={() => props.onPlayAgain()}
              >
                <Repeat class="h-3.5 w-3.5" />
                Play again
              </button>
            </div>
          }
        >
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
                    <Show when={node().skillCheck}>
                      <div
                        class="mt-1 inline-flex items-center gap-1.5 rounded-[2px] border border-bone-400/25 bg-ink-950 px-2 py-0.5 font-mono text-sm uppercase"
                        style={{ color: readableAccent(accent()) }}
                      >
                        <span
                          class="h-1.5 w-1.5 rounded-full"
                          style={{ background: accent() }}
                        />
                        {node().skillCheck}
                      </div>
                    </Show>
                  </div>
                </div>

                <p class="font-serif text-[19px] leading-[1.6] text-bone-100">
                  {node().text || "(Empty passage)"}
                </p>

                {/* Choices */}
                <div class="space-y-2.5 border-t border-bone-300/12 pt-3.5">
                  <Show
                    when={displayedOptions().length > 0}
                    fallback={
                      <div class="space-y-3 pt-1">
                        <div class="font-mono text-sm tracking-wider text-bone-300 uppercase">
                          {lockedCount() > 0
                            ? `— All ${lockedCount()} options are locked by state conditions —`
                            : "— Scene reached terminal passage (0 options) —"}
                        </div>
                        <button
                          type="button"
                          class="inline-flex items-center gap-1.5 rounded-[2px] bg-brass-500/25 px-3 py-1.5 font-mono text-sm font-medium text-brass-400 hover:bg-brass-500/35"
                          onClick={() => props.onRestart()}
                        >
                          <RotateCcw class="h-3.5 w-3.5" />
                          Restart Scene
                        </button>
                      </div>
                    }
                  >
                    <For each={displayedOptions()}>
                      {(item) => {
                        const opt = () => item.option;
                        const unlocked = () => item.eval.passed;
                        return (
                          <button
                            type="button"
                            disabled={!unlocked()}
                            class={`group w-full rounded-[2px] border px-3.5 py-3 text-left transition ${
                              unlocked()
                                ? "border-bone-300/18 bg-ink-950/65 hover:border-vermilion-400/60 hover:bg-vermilion-500/12"
                                : "cursor-not-allowed border-dashed border-psyche-400/35 bg-ink-950/40 opacity-80"
                            }`}
                            onClick={() => unlocked() && props.onChooseOption(node(), opt())}
                          >
                            <div class="flex items-start gap-2.5">
                              <span
                                class={`mt-0.5 font-mono text-sm font-semibold ${
                                  unlocked() ? "text-vermilion-400" : "text-psyche-400"
                                }`}
                              >
                                <Show when={unlocked()} fallback={<Lock class="h-3.5 w-3.5" />}>
                                  {item.index + 1}.
                                </Show>
                              </span>
                              <div class="min-w-0 flex-1 space-y-1.5">
                                <span
                                  class={`block text-base leading-[1.45] font-medium ${
                                    unlocked()
                                      ? "text-bone-100 group-hover:text-vermilion-400"
                                      : "text-bone-300 line-through decoration-bone-400/70"
                                  }`}
                                >
                                  {opt().text || "Continue…"}
                                </span>

                                <Show when={!unlocked()}>
                                  <p class="font-mono text-sm text-psyche-400">
                                    Locked: {item.eval.reason}
                                  </p>
                                </Show>

                                <Show
                                  when={
                                    opt().condition ||
                                    opt().mutations.length > 0 ||
                                    opt().signals.length > 0 ||
                                    !opt().targetId
                                  }
                                >
                                  <div class="flex flex-wrap gap-1.5">
                                    <Show when={opt().condition && unlocked()}>
                                      <span
                                        class="inline-flex items-center gap-1 rounded-[2px] border px-1.5 py-0.5 font-mono text-sm"
                                        style={{ color: "var(--condition-fg)", background: "var(--condition-bg)", "border-color": "var(--condition-border)" }}
                                        title={`Condition passed: ${formatCondition(opt().condition, variables())}`}
                                      >
                                        <Filter class="h-3 w-3" />
                                        {formatCondition(opt().condition, variables())}
                                      </span>
                                    </Show>
                                    <For each={opt().mutations}>
                                      {(m) => (
                                        <span class="inline-flex items-center gap-1 rounded-[2px] border border-intellect-400/35 bg-intellect-400/12 px-1.5 py-0.5 font-mono text-sm text-intellect-400">
                                          <Database class="h-3 w-3" />
                                          {formatMutationSummary(m, variables())}
                                        </span>
                                      )}
                                    </For>
                                    <For each={opt().signals}>
                                      {(s) => (
                                        <span class="inline-flex items-center gap-1 rounded-[2px] border border-brass-400/35 bg-brass-500/12 px-1.5 py-0.5 font-mono text-sm text-brass-400">
                                          <Radio class="h-3 w-3" />
                                          {s.name}
                                        </span>
                                      )}
                                    </For>
                                    <Show when={!opt().targetId}>
                                      <span class="rounded-[2px] border border-bone-400/25 bg-ink-850 px-1.5 py-0.5 font-mono text-sm text-bone-300 uppercase">
                                        [END]
                                      </span>
                                    </Show>
                                  </div>
                                </Show>
                              </div>
                            </div>
                          </button>
                        );
                      }}
                    </For>
                  </Show>
                </div>
              </div>
            );
          }}
        </Show>
      </div>

      {/* Quick jump footer */}
      <div class="border-t border-bone-300/10 bg-ink-950/70 px-4 py-2.5">
        <div class="flex items-center gap-2">
          <label for="playtest-jump" class="font-mono text-sm text-bone-300 uppercase">
            Jump
          </label>
          <select
            id="playtest-jump"
            value={props.currentNodeId ?? ""}
            onChange={(e) => {
              if (e.currentTarget.value) props.onJumpToStart(e.currentTarget.value);
            }}
            class="min-w-0 flex-1 rounded-[2px] border border-bone-300/20 bg-ink-900 px-2 py-1 font-mono text-sm text-bone-200 outline-none"
          >
            <For each={props.graph.nodes}>
              {(n) => <option value={n.id}>{n.title}</option>}
            </For>
          </select>
        </div>
      </div>
    </div>
  );
}
