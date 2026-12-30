import { readableAccent } from "~/lib/theme";
import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import {
  ArrowDown,
  ArrowUp,
  Copy,
  Database,
  Flag,
  Link2,
  Play,
  Plus,
  Trash2,
  UserPlus,
  X,
} from "@lucide/solid";
import {
  type ConversationGraph,
  type PassageNode,
  type ResponseOption,
  type Voice,
  type StateMutation,
  buildVariableMap,
  coerceValue,
  MAX_LABEL_LENGTH,
  MAX_TEXT_LENGTH,
  createId,
  getAllowedMutationOps,
  newStoredId,
  usable,
  voiceLabel,
} from "~/domain/schema";
import { type Bindings, isMac, waysTo } from "~/input/bindings";
import { Portrait } from "./Portrait";
import { ConditionBuilder } from "./ConditionBuilder";
import { StateVariableSelect } from "./StateVariableSelect";
import { Textarea } from "~/components/ui/textarea";
import { PresenceAvatars } from "./PresenceAvatars";
import type { NewVoice, Place, Presence, VoiceChange } from "~/backend/conversation";
import { guard } from "~/errors/errors";
import { followText } from "~/lib/follow-text";
import { DeletedList } from "./DeletedList";
import { PresenceField } from "./PresenceField";
import { SignalEditor } from "./SignalEditor";
import { VoiceForm } from "./VoiceForm";

interface InspectorPanelProps {
  /** Whether the person has Write. Without it, everything can still be read and playtested. */
  canWrite: boolean;
  /** Whether they have Write on one of the Game's Teams, which lets them change its Voices. */
  canWriteGame: boolean;
  graph: ConversationGraph;
  bindings: Bindings;
  node: PassageNode | undefined;
  selectedNodeCount: number;
  /** Set even when that Passage was deleted. */
  selectedNodeId: string | null;
  onUpdateNode: (nodeId: string, updater: (node: PassageNode) => PassageNode) => void;
  onSetStartNode: (nodeId: string) => void;
  onDuplicateNode: (nodeId: string) => void;
  onDeleteNode: (nodeId: string) => void;
  /** Gives the new Voice's id. */
  onCreateVoice: (voice: NewVoice) => Promise<string | undefined>;
  onUpdateVoice: (voiceId: string, change: VoiceChange) => Promise<void>;
  onDeleteVoice: (voiceId: string) => Promise<void>;
  onRestoreVoice: (voiceId: string) => Promise<void>;
  onRestoreNode: (nodeId: string) => void;
  onSelectNode: (nodeId: string) => void;
  onPlayFromNode: (nodeId: string) => void;
  /** Where everyone else is. */
  presence: ReadonlyArray<Presence>;
  onPlace: (place: Place | undefined) => void;
}

type ProseDecoration =
  | { key: string; kind: "selection"; left: number; top: number; width: number; height: number; color: string }
  | { key: string; kind: "cursor"; left: number; top: number; height: number; label: string; color: string };

export function InspectorPanel(props: InspectorPanelProps) {
  let passageTextArea: HTMLTextAreaElement | undefined;
  let proseTextLayer: HTMLDivElement | undefined;
  let cursorHeartbeat: number | undefined;
  onCleanup(() => clearInterval(cursorHeartbeat));
  const [localSelection, setLocalSelection] = createSignal({ start: 0, end: 0 });
  const [textScrollTop, setTextScrollTop] = createSignal(0);
  /** A Voice's id, or "new". */
  const [voiceInForm, setVoiceInForm] = createSignal<string>();

  const variables = createMemo(() => buildVariableMap(props.graph));
  const firstVariable = createMemo(() => usable(props.graph.stateVariables)[0]);
  const passagePresence = createMemo(() =>
    props.presence.filter((each) => each.subject === "passage" && each.id === props.node?.id));
  // Carets and selections are measured on the page, which gets new text only after memos have run.
  // So measure again once it's there.
  const [textShown, setTextShown] = createSignal(0);
  createEffect(() => props.node?.text, () => { setTextShown((count) => count + 1); });
  const proseDecorations = createMemo<ProseDecoration[]>(() => {
    textShown();
    const cursors = passagePresence().filter((each) => each.field === "text");
    const local = localSelection();
    textScrollTop();
    const layer = proseTextLayer;
    const textNode = layer?.querySelector("[data-prose-text]")?.firstChild;
    if (!layer || !textNode || textNode.nodeType !== Node.TEXT_NODE) {
      return [];
    }

    const length = (textNode as Text).length;
    const bounds = layer.getBoundingClientRect();
    const decorations: ProseDecoration[] = [];
    const addRange = (key: string, start: number, end: number, color: string) => {
      const from = Math.max(0, Math.min(length, Math.min(start, end)));
      const to = Math.max(0, Math.min(length, Math.max(start, end)));
      if (from === to) return;
      const range = document.createRange();
      range.setStart(textNode, from);
      range.setEnd(textNode, to);
      for (const [index, rect] of [...range.getClientRects()].entries()) {
        decorations.push({
          key: `${key}-${index}`,
          kind: "selection",
          left: rect.left - bounds.left,
          top: rect.top - bounds.top,
          width: rect.width,
          height: rect.height,
          color,
        });
      }
    };
    addRange("local-selection", local.start, local.end, "rgba(230, 187, 98, 0.34)");

    for (const cursor of cursors) {
      const head = Math.max(0, Math.min(length, cursor.head));
      addRange(`remote-selection-${cursor.sessionId}`, cursor.anchor, cursor.head, `color-mix(in srgb, ${cursor.color} 35%, transparent)`);
      const range = document.createRange();
      range.setStart(textNode, head);
      range.collapse(true);
      let caretRect = range.getBoundingClientRect();
      if (!caretRect.height && head > 0) {
        range.setStart(textNode, head - 1);
        range.setEnd(textNode, head);
        caretRect = range.getBoundingClientRect();
        caretRect = new DOMRect(caretRect.right, caretRect.top, 0, caretRect.height);
      } else if (!caretRect.height && head < length) {
        range.setStart(textNode, head);
        range.setEnd(textNode, head + 1);
        caretRect = range.getBoundingClientRect();
      }
      decorations.push({
        key: `remote-caret-${cursor.sessionId}`,
        kind: "cursor",
        left: caretRect.left - bounds.left,
        top: caretRect.top - bounds.top,
        height: caretRect.height || 22,
        label: cursor.label,
        color: cursor.color,
      });
    }
    return decorations;
  });

  followText(() => passageTextArea, () => props.node?.text ?? "");

  /** A field of the open Passage, or of one of its Response Options. */
  const place = (field: string, optionId?: string): Place | undefined =>
    props.node && { subject: "passage", id: props.node.id, field: optionId ? `option/${optionId}/${field}` : field };

  /** The open Passage, when someone else has just deleted it. */
  const deletedByOther = createMemo(() =>
    props.graph.deletedPassages.find((passage) => passage.id === props.selectedNodeId && passage.deletedBy));

  const reportLocalCursor = (element: HTMLTextAreaElement) => {
    setLocalSelection({ start: element.selectionStart, end: element.selectionEnd });
    if (!props.node) return;
    props.onPlace({
      subject: "passage", id: props.node.id, field: "text", anchor: element.selectionStart, head: element.selectionEnd,
    });
  };

  const voiceMap = createMemo(() => {
    const map = new Map<string, Voice>();
    for (const s of props.graph.voices) map.set(s.id, s);
    return map;
  });

  const currentVoice = createMemo(() =>
    props.node ? voiceMap().get(props.node.voiceId ?? "") : undefined
  );

  const createVoice = async (voice: NewVoice) => {
    const nodeId = props.node?.id;
    const voiceId = await props.onCreateVoice(voice);
    if (nodeId && voiceId) props.onUpdateNode(nodeId, (n) => ({ ...n, voiceId }));
  };

  const addOption = () => {
    const node = props.node;
    if (!node) return;
    const nextOption: ResponseOption = {
      id: newStoredId(),
      text: "",
      targetId: null,
      mutations: [],
      signals: [],
    };
    props.onUpdateNode(node.id, (n) => ({ ...n, options: [...n.options, nextOption] }));
  };

  const updateOption = (
    optionId: string,
    updater: (opt: ResponseOption) => ResponseOption
  ) => {
    const node = props.node;
    if (!node) return;
    props.onUpdateNode(node.id, (n) => ({
      ...n,
      options: n.options.map((o) => (o.id === optionId ? updater(o) : o)),
    }));
  };

  const deleteOption = (optionId: string) => {
    const node = props.node;
    if (!node) return;
    props.onUpdateNode(node.id, (n) => ({
      ...n,
      options: n.options.filter((o) => o.id !== optionId),
    }));
  };

  const moveOption = (index: number, delta: -1 | 1) => {
    const node = props.node;
    if (!node) return;
    const nextIndex = index + delta;
    if (nextIndex < 0 || nextIndex >= node.options.length) return;
    props.onUpdateNode(node.id, (n) => {
      const next = [...n.options];
      const [item] = next.splice(index, 1);
      next.splice(nextIndex, 0, item);
      return { ...n, options: next };
    });
  };

  const addMutation = (optionId: string) => {
    const variable = firstVariable();
    if (!variable) return;
    const mutation: StateMutation = {
      id: createId("mut"),
      variableId: variable.id,
      op: "set",
      value: variable.defaultValue,
    };
    updateOption(optionId, (o) => ({ ...o, mutations: [...o.mutations, mutation] }));
  };

  const updateMutation = (
    optionId: string,
    mutationId: string,
    patch: Partial<StateMutation>
  ) => {
    updateOption(optionId, (o) => ({
      ...o,
      mutations: o.mutations.map((m) => (m.id === mutationId ? { ...m, ...patch } : m)),
    }));
  };

  const removeMutation = (optionId: string, mutationId: string) => {
    updateOption(optionId, (o) => ({
      ...o,
      mutations: o.mutations.filter((m) => m.id !== mutationId),
    }));
  };

  return (
    <Show
      when={props.node}
      fallback={
        <div class="flex h-full flex-col items-center justify-center px-8 text-center">
          <Show when={deletedByOther()}>
            {(passage) => (
              <div class="mb-6 space-y-3 rounded-[2px] border border-vermilion-400/40 bg-vermilion-500/10 px-5 py-4" role="status">
                <p class="text-bone-100">{passage().deletedBy} deleted “{passage().title || "Untitled Passage"}”.</p>
                <Show when={props.canWrite}>
                  <button
                    type="button"
                    class="rounded-[2px] border border-brass-400/50 bg-brass-500/20 px-3 py-1 font-mono text-sm text-brass-400 hover:bg-brass-500/30"
                    onClick={() => props.onRestoreNode(passage().id)}
                  >
                    Restore it
                  </button>
                </Show>
              </div>
            )}
          </Show>
          <p class="font-serif text-lg italic text-bone-300">
            {props.selectedNodeCount > 1 ? "Multiple passages selected" : "No passage selected"}
          </p>
          <p class="mt-2 max-w-[320px] text-sm leading-relaxed text-bone-400">
            Click any passage card on the graph to edit its voice, portrait, prose, Response Options, State Mutations, or Signal Hooks.
          </p>
          <p class="mt-4 font-mono text-sm tracking-wider text-bone-400 uppercase">
            Add a passage on the canvas: {waysTo(props.bindings, "createHere", isMac())}
          </p>
          <Show when={props.canWrite}>
            <div class="mt-6 w-full max-w-[360px] text-left">
              <DeletedList
                items={props.graph.deletedPassages.map(({ id, title }) => ({ id, name: title || "Untitled Passage" }))}
                onRestore={async (id) => props.onRestoreNode(id)}
              />
            </div>
          </Show>
        </div>
      }
    >
      {(nodeAccessor) => {
        const isStart = () => props.graph.startNodeId === nodeAccessor().id;
        const accent = () => currentVoice()?.color ?? "#d4b054";
        const trackedProseDecorations = createMemo(() => proseDecorations());

        return (
          <div class="flex h-full flex-col overflow-y-auto px-4 pt-3.5 pb-10">
            {/* Passage Header Actions */}
            <div class="flex items-center justify-between gap-2 pb-3">
              <div class="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={!props.canWrite}
                  class={`inline-flex items-center gap-1 rounded-xs border px-2 py-1 font-mono text-sm tracking-wider uppercase transition ${
                    isStart()
                      ? "border-brass-400/60 bg-brass-500/20 text-brass-400"
                      : "border-bone-400/20 bg-ink-850 text-bone-300 hover:border-brass-400/40 hover:text-brass-400"
                  }`}
                  onClick={() => props.onSetStartNode(nodeAccessor().id)}
                >
                  <Flag class="h-3 w-3" />
                  {isStart() ? "Entry Point" : "Set Entry Point"}
                </button>
                <button
                  type="button"
                  class="inline-flex items-center gap-1 rounded-xs border border-bone-400/20 bg-ink-850 px-2 py-1 font-mono text-sm tracking-wider text-bone-300 uppercase transition hover:border-brass-400/40 hover:text-bone-100"
                  title="Playtest starting from this passage"
                  onClick={() => props.onPlayFromNode(nodeAccessor().id)}
                >
                  <Play class="h-3 w-3" />
                  Test
                </button>
              </div>
              <Show when={props.canWrite}><div class="flex items-center gap-1">
                <button
                  type="button"
                  class="flex h-7 w-7 items-center justify-center rounded-[2px] border border-bone-400/15 bg-ink-850 text-bone-300 transition hover:text-bone-100"
                  title="Duplicate passage" aria-label="Duplicate passage"
                  onClick={() => props.onDuplicateNode(nodeAccessor().id)}
                >
                  <Copy class="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  class="flex h-7 w-7 items-center justify-center rounded-[2px] border border-bone-400/15 bg-ink-850 text-bone-300 transition hover:border-vermilion-400/50 hover:text-vermilion-400"
                  title="Delete passage (Delete key)" aria-label="Delete passage"
                  onClick={() => props.onDeleteNode(nodeAccessor().id)}
                >
                  <Trash2 class="h-3.5 w-3.5" />
                </button>
              </div></Show>
            </div>

            {/* A disabled fieldset turns off every control inside it. */}
            <fieldset disabled={!props.canWrite} class="contents [&_button:disabled]:pointer-events-none [&_button:disabled]:opacity-45">
            {/* Title & ID */}
            <div class="space-y-2 border-t border-bone-300/10 pt-3">
              <label for="inspector-passage-title" class="block font-mono text-sm tracking-[0.1em] text-bone-300 uppercase">Passage Title</label>
              <PresenceField place={place("title")} presence={props.presence} onPlace={props.onPlace}>
              <input
                type="text"
                maxlength={MAX_LABEL_LENGTH}
                value={nodeAccessor().title}
                onInput={(e) => {
                  const value = e.currentTarget.value;
                  props.onUpdateNode(nodeAccessor().id, (n) => ({ ...n, title: value }));
                }}
                id="inspector-passage-title" placeholder="Untitled Passage"
                class="w-full rounded-[2px] border border-bone-300/18 bg-ink-950 px-2.5 py-1.5 text-[19px] font-medium text-bone-100 outline-none transition focus:border-brass-400/70"
              />
              </PresenceField>
            </div>

            </fieldset>

            {/* Voice & Portrait. The Voices are the Game's, so changing them doesn't take Write here. */}
            <div class="mt-4 space-y-2 border-t border-bone-300/10 pt-3">
              <div class="flex items-center justify-between">
                <label for="inspector-passage-voice" class="font-mono text-sm tracking-[0.12em] text-bone-400 uppercase">
                  Voice & Portrait
                </label>
                <Show when={props.canWriteGame}>
                  <div class="flex items-center gap-1.5">
                    <Show when={currentVoice() && !currentVoice()!.deleted}>
                      <PresenceAvatars
                        people={props.presence.filter((each) => each.subject === "voice" && each.id === currentVoice()?.id)}
                      />
                      <button
                        type="button"
                        class="font-mono text-sm text-bone-300 underline-offset-2 hover:text-brass-400 hover:underline"
                        aria-label="Edit Voice"
                        onClick={() => setVoiceInForm(currentVoice()?.id)}
                      >
                        Edit
                      </button>
                    </Show>
                    <button
                      type="button"
                      class="inline-flex items-center gap-1 font-mono text-sm text-brass-400 hover:underline"
                      aria-label="New Voice"
                      onClick={() => setVoiceInForm("new")}
                    >
                      <UserPlus class="h-3 w-3" />
                      New
                    </button>
                  </div>
                </Show>
              </div>

              <div class="flex items-center gap-3 rounded-[2px] border border-bone-300/14 bg-ink-950/75 p-2">
                <Portrait voice={currentVoice()} size="lg" />
                <div class="min-w-0 flex-1 space-y-1.5">
                  <PresenceField place={place("voice")} presence={props.presence} onPlace={props.onPlace}>
                  <select
                    id="inspector-passage-voice"
                    disabled={!props.canWrite}
                    value={nodeAccessor().voiceId ?? ""}
                    onChange={(e) => {
                      const voiceId = e.currentTarget.value || null;
                      props.onUpdateNode(nodeAccessor().id, (n) => ({ ...n, voiceId }));
                    }}
                    class="w-full rounded-[2px] border border-bone-300/20 bg-ink-850 px-2 py-1 text-[19px] font-medium text-bone-100 outline-none focus:border-brass-400/70"
                  >
                    <option value="" selected={!nodeAccessor().voiceId}>— No Voice —</option>
                    <Show when={currentVoice()?.deleted ? currentVoice() : undefined}>
                      {(voice) => <option value={voice().id} selected>{voiceLabel(voice(), props.graph.voices)} (deleted)</option>}
                    </Show>
                    <For each={usable(props.graph.voices)} keyed={(voice) => voice.id}>
                      {(voice) => (
                        <option value={voice().id} selected={nodeAccessor().voiceId === voice().id}>
                          {voiceLabel(voice(), usable(props.graph.voices))}
                        </option>
                      )}
                    </For>
                  </select>
                  </PresenceField>
                  <div class="flex items-center gap-2 text-sm text-bone-400">
                    <span
                      class="inline-block h-2 w-2 rounded-full"
                      style={{ background: accent() }}
                    />
                    <span class="truncate">{currentVoice()?.title || "No role tag"}</span>
                  </div>
                </div>
              </div>

              <Show when={props.canWriteGame ? voiceInForm() : undefined} keyed>
                {(voiceId) => (
                  <VoiceForm
                    voice={voiceMap().get(voiceId)}
                    presence={props.presence}
                    onPlace={props.onPlace}
                    onCreate={createVoice}
                    onUpdate={props.onUpdateVoice}
                    onDelete={props.onDeleteVoice}
                    onClose={() => setVoiceInForm(undefined)}
                  />
                )}
              </Show>
              <Show when={props.canWriteGame}>
                <DeletedList
                  items={props.graph.voices.filter((voice) => voice.deleted)
                    .map((voice) => ({ id: voice.id, name: voiceLabel(voice, props.graph.voices) }))}
                  onRestore={props.onRestoreVoice}
                />
              </Show>
            </div>

            {/* Editorial Prose Editor. Read-only rather than disabled, so it can be scrolled and copied. */}
            <div class="mt-4 space-y-2 border-t border-bone-300/10 pt-3">
              <div class="flex items-center justify-between">
                <label for="inspector-passage-text" class="font-mono text-sm tracking-[0.1em] text-bone-300 uppercase">Passage Text</label>
                <span
                  class="rounded-[2px] border border-bone-400/15 bg-ink-950 px-1.5 py-1 font-mono text-sm text-bone-400"
                  title="Placeholder hint for future collaborative Google Docs-like editing"
                >
                  collab-ready
                </span>
              </div>
              <div class="relative">
                <div aria-hidden="true" class="pointer-events-none absolute inset-0 z-0 overflow-hidden rounded-[2px] [scrollbar-gutter:stable]">
                  <div ref={proseTextLayer} class="absolute inset-[1px] px-3 py-2 font-serif text-[19px] leading-[1.55] md:text-[19px] whitespace-pre-wrap break-words text-bone-100" style={{ transform: `translateY(-${textScrollTop()}px)` }}>
                    <span class="relative z-10" data-prose-text>{nodeAccessor().text}</span>
                    <For each={createMemo(() => trackedProseDecorations())()} keyed={(decoration) => decoration.key}>
                      {(decoration) => {
                        const item = createMemo(() => decoration());
                        return <Show when={item().kind === "selection" ? item() : undefined} fallback={
                          <Show when={item().kind === "cursor" ? item() : undefined}>{(cursor) =>
                            <span class="absolute z-20" style={{ left: `${cursor().left}px`, top: `${cursor().top}px`, height: `${cursor().height}px`, "border-left": `2px solid ${cursor().color}` }}>
                            <span class="absolute -top-5 left-0 whitespace-nowrap rounded-sm px-1 py-0.5 font-sans text-[11px] leading-tight text-white shadow" style={{ background: cursor().color }}>{(cursor() as Extract<ProseDecoration, { kind: "cursor" }>).label}</span>
                            </span>
                          }</Show>
                        }>{(selection) =>
                          <span class="absolute z-0 rounded-[1px]" style={{ left: `${selection().left}px`, top: `${selection().top}px`, width: `${(selection() as Extract<ProseDecoration, { kind: "selection" }>).width}px`, height: `${selection().height}px`, background: selection().color }} />
                        }</Show>;
                      }}
                    </For>
                  </div>
                </div>
                <Textarea
                  ref={passageTextArea}
                  rows={4}
                  readonly={!props.canWrite}
                  maxlength={MAX_TEXT_LENGTH}
                  onFocus={() => {
                    if (passageTextArea) reportLocalCursor(passageTextArea);
                    // Once someone is in another field, that's where they are.
                    const publish = () => {
                      if (passageTextArea && document.activeElement === passageTextArea) reportLocalCursor(passageTextArea);
                    };
                    if (cursorHeartbeat !== undefined) window.clearInterval(cursorHeartbeat);
                    cursorHeartbeat = window.setInterval(guard(publish), 2000);
                  }}
                  onInput={(e) => {
                    const text = e.currentTarget.value;
                    props.onUpdateNode(nodeAccessor().id, (n) => ({ ...n, text }));
                    reportLocalCursor(e.currentTarget);
                  }}
                  onKeyUp={(e) => reportLocalCursor(e.currentTarget)}
                  onClick={(e) => reportLocalCursor(e.currentTarget)}
                  onSelect={(e) => reportLocalCursor(e.currentTarget)}
                  onScroll={(e) => setTextScrollTop(e.currentTarget.scrollTop)}
                  onBlur={() => {
                    // Keep the last remote caret and presence alive while this window is unfocused.
                    // The heartbeat continues until the editor unmounts or another passage takes over.
                  }}
                  id="inspector-passage-text" placeholder="Write the voice's line or internal monologue…"
                  class="relative z-10 w-full resize-y overflow-y-auto [scrollbar-gutter:stable] rounded-[2px] border border-bone-300/18 bg-transparent px-3 py-2 font-serif text-[19px] leading-[1.55] md:text-[19px] text-transparent caret-bone-100 selection:bg-transparent selection:text-transparent outline-none transition placeholder:text-bone-400 focus:border-brass-400/70"
                >
                </Textarea>
              </div>
              <div class="flex min-h-7 items-center">
                <PresenceAvatars people={passagePresence()} />
              </div>
              <PresenceField place={place("skillCheck")} presence={props.presence} onPlace={props.onPlace}>
              <input
                type="text"
                disabled={!props.canWrite}
                maxlength={MAX_LABEL_LENGTH}
                value={nodeAccessor().skillCheck ?? ""}
                onInput={(e) => {
                  const raw = e.currentTarget.value;
                  props.onUpdateNode(nodeAccessor().id, (n) => ({
                    ...n,
                    skillCheck: raw.trim() ? raw : undefined,
                  }));
                }}
                placeholder="Optional skill check tag (e.g. EMPATHY [Medium · Success])"
                class="w-full rounded-[2px] border border-bone-300/14 bg-ink-950/70 px-2.5 py-1 font-mono text-sm text-bone-200 outline-none transition focus:border-brass-400/60"
              />
              </PresenceField>
            </div>

            <fieldset disabled={!props.canWrite} class="contents [&_button:disabled]:pointer-events-none [&_button:disabled]:opacity-45">
            {/* Response Options (0 or more) */}
            <div class="mt-5 space-y-2.5 border-t border-bone-300/10 pt-3.5">
              <div class="flex items-center justify-between">
                <div class="flex items-center gap-2">
                  <label class="font-mono text-sm tracking-[0.12em] text-bone-400 uppercase">
                    Player Responses
                  </label>
                  <span class="rounded-[2px] bg-ink-800 px-1.5 py-1 font-mono text-sm text-bone-300">
                    {nodeAccessor().options.length}
                  </span>
                </div>
                <Show when={props.canWrite}>
                  <button
                    type="button"
                    class="inline-flex items-center gap-1 rounded-[2px] border border-brass-400/40 bg-brass-500/15 px-2 py-1 font-mono text-sm font-medium text-brass-400 transition hover:bg-brass-500/25"
                    onClick={addOption}
                  >
                    <Plus class="h-3 w-3" />
                    Add Option
                  </button>
                </Show>
              </div>

              <Show
                when={nodeAccessor().options.length > 0}
                fallback={
                  <div class="rounded-[2px] border border-dashed border-bone-400/20 bg-ink-950/45 px-3 py-4 text-center">
                    <p class="font-mono text-sm text-bone-400">
                      Terminal passage (0 Response Options)
                    </p>
                    <p class="mt-1 text-sm text-bone-400">
                      The conversation ends here unless you add a response option above.
                    </p>
                  </div>
                }
              >
                <div class="space-y-2.5">
                  <For each={nodeAccessor().options} keyed={(option) => option.id}>
                    {(option, index) => {
                      let textArea: HTMLTextAreaElement | undefined;
                      followText(() => textArea, () => option().text);
                      return (
                      <div class="rounded-[2px] border border-bone-300/16 bg-ink-950/80 p-2.5 space-y-2">
                        {/* Option header & reorder */}
                        <div class="flex items-center justify-between gap-2">
                          <span
                            class="font-mono text-sm font-semibold tracking-wider uppercase"
                            style={{ color: readableAccent(accent()) }}
                          >
                            Option {index() + 1}
                          </span>
                          <div class="flex items-center gap-0.5">
                            <PresenceField place={place("tag", option().id)} presence={props.presence} onPlace={props.onPlace} class="mr-1">
                            <input
                              type="text"
                              maxlength={MAX_LABEL_LENGTH}
                              value={option().toneTag ?? ""}
                              onInput={(e) => {
                                const val = e.currentTarget.value;
                                updateOption(option().id, (o) => ({
                                  ...o,
                                  toneTag: val.trim() ? val : undefined,
                                }));
                              }}
                              placeholder="Tag"
                              class="w-24 rounded-[2px] border border-bone-300/15 bg-ink-900 px-1.5 py-1 font-mono text-sm text-bone-200 uppercase outline-none focus:border-brass-400/60"
                              title="Optional skill/tone tag"
                            />
                            </PresenceField>
                            <button
                              type="button"
                              class="rounded-[2px] p-1 text-bone-400 hover:bg-ink-800 hover:text-bone-100 disabled:opacity-30"
                              disabled={index() === 0}
                              onClick={() => moveOption(index(), -1)}
                              title="Move up" aria-label="Move option up"
                            >
                              <ArrowUp class="h-3 w-3" />
                            </button>
                            <button
                              type="button"
                              class="rounded-[2px] p-1 text-bone-400 hover:bg-ink-800 hover:text-bone-100 disabled:opacity-30"
                              disabled={index() === nodeAccessor().options.length - 1}
                              onClick={() => moveOption(index(), 1)}
                              title="Move down" aria-label="Move option down"
                            >
                              <ArrowDown class="h-3 w-3" />
                            </button>
                            <button
                              type="button"
                              class="rounded-[2px] p-1 text-bone-400 hover:bg-ink-800 hover:text-vermilion-400"
                              onClick={() => deleteOption(option().id)}
                              title="Remove option" aria-label="Remove option"
                            >
                              <Trash2 class="h-3 w-3" />
                            </button>
                          </div>
                        </div>

                        {/* Option label */}
                        <PresenceField place={place("text", option().id)} presence={props.presence} onPlace={props.onPlace}>
                        <Textarea
                          ref={textArea}
                          rows={2}
                          maxlength={MAX_TEXT_LENGTH}
                          onInput={(e) => {
                            const text = e.currentTarget.value;
                            updateOption(option().id, (o) => ({ ...o, text }));
                          }}
                          placeholder="Player dialogue choice…"
                          class="w-full resize-none rounded-[2px] border border-bone-300/16 bg-ink-900 px-2 py-1.5 font-serif text-[19px] leading-[1.55] text-bone-100 outline-none focus:border-brass-400/70"
                        >
                        </Textarea>
                        </PresenceField>

                        {/* Link target dropdown */}
                        <div class="flex items-center gap-2">
                          <span class="inline-flex shrink-0 items-center gap-1 font-mono text-sm text-bone-400 uppercase">
                            <Link2 class="h-3 w-3" />
                            Link
                          </span>
                          <PresenceField place={place("link", option().id)} presence={props.presence} onPlace={props.onPlace} class="min-w-0 flex-1">
                          <select
                            aria-label="Passage it leads to"
                            value={option().targetId ?? ""}
                            onChange={(e) => {
                              const targetId = e.currentTarget.value || null;
                              updateOption(option().id, (o) => ({ ...o, targetId }));
                            }}
                            class="w-full rounded-[2px] border border-bone-300/16 bg-ink-900 px-2 py-1 font-mono text-sm text-bone-200 outline-none focus:border-brass-400/70"
                          >
                            <option value="" selected={!option().targetId}>
                              — None (end conversation) —
                            </option>
                            <Show when={props.graph.deletedPassages.find((passage) => passage.id === option().targetId)}>
                              {(target) => (
                                <option value={target().id} selected>
                                  {target().title || "Untitled Passage"} (deleted)
                                </option>
                              )}
                            </Show>
                            <For each={props.graph.nodes.filter((n) => n.id !== nodeAccessor().id)} keyed={(target) => target.id}>
                              {(target) => (
                                <option
                                  value={target().id}
                                  selected={option().targetId === target().id}
                                >
                                  {target().title || "Untitled Passage"}
                                </option>
                              )}
                            </For>
                          </select>
                          </PresenceField>
                          <Show when={props.graph.nodes.some((node) => node.id === option().targetId) && option().targetId}>
                            {(tid) => (
                              <button
                                type="button"
                                class="shrink-0 rounded-[2px] border border-bone-300/15 px-1.5 py-1 font-mono text-sm text-bone-300 hover:border-brass-400/50 hover:text-brass-400"
                                title="Jump to linked passage"
                                onClick={() => props.onSelectNode(tid())}
                              >
                                Go
                              </button>
                            )}
                          </Show>
                        </div>

                        {/* Conditional Display Expression Builder */}
                        <PresenceField place={place("condition", option().id)} presence={props.presence} onPlace={props.onPlace}>
                        <ConditionBuilder
                          condition={option().condition}
                          variables={variables()}
                          onChange={(nextCondition) =>
                            updateOption(option().id, (o) => ({
                              ...o,
                              condition: nextCondition,
                              // So that a later Condition doesn't start out hiding it.
                              hideWhenUnmet: nextCondition && o.hideWhenUnmet,
                            }))
                          }
                          hides={option().hideWhenUnmet ?? false}
                          onHidesChange={(hides) =>
                            updateOption(option().id, (o) => ({ ...o, hideWhenUnmet: hides || undefined }))
                          }
                        />
                        </PresenceField>

                        {/* Typed KV State Mutations */}
                        <PresenceField place={place("mutations", option().id)} presence={props.presence} onPlace={props.onPlace} class="space-y-1.5 border-t border-bone-300/10 pt-2">
                          <div class="flex items-center justify-between">
                            <span class="inline-flex items-center gap-1 font-mono text-sm text-intellect-400 uppercase">
                              <Database class="h-3 w-3" />
                              Set State (Typed)
                            </span>
                            <button
                              type="button"
                              class="font-mono text-sm text-intellect-400 hover:underline disabled:opacity-40"
                              disabled={!firstVariable()}
                              onClick={() => addMutation(option().id)}
                            >
                              + state
                            </button>
                          </div>

                          <For each={option().mutations} keyed={(mutation) => mutation.id}>
                            {(mut) => {
                              const def = () => variables().get(mut().variableId ?? "");
                              const allowedOps = () =>
                                def()
                                  ? getAllowedMutationOps(def()!.type)
                                  : (["set", "increment", "toggle"] as const);

                              return (
                                <div class="flex items-center gap-1">
                                  <StateVariableSelect
                                    variables={variables()}
                                    value={mut().variableId}
                                    onChange={(next) => {
                                      const nextOps = getAllowedMutationOps(next.type);
                                      const nextOp = nextOps.includes(mut().op) ? mut().op : nextOps[0];
                                      updateMutation(option().id, mut().id, {
                                        variableId: next.id,
                                        op: nextOp,
                                        value:
                                          nextOp === "increment"
                                            ? 1
                                            : nextOp === "toggle"
                                              ? true
                                              : coerceValue(mut().value, next),
                                      });
                                    }}
                                    class="min-w-0 flex-1 rounded-[2px] border border-intellect-400/25 bg-ink-900 px-1.5 py-1 font-mono text-sm text-bone-100 outline-none focus:border-intellect-400"
                                  />

                                  <select
                                    value={mut().op}
                                    onChange={(e) => {
                                      const op = e.currentTarget.value as StateMutation["op"];
                                      const curDef = def();
                                      updateMutation(option().id, mut().id, {
                                        op,
                                        value:
                                          op === "increment"
                                            ? 1
                                            : op === "toggle"
                                              ? true
                                              : curDef
                                                ? curDef.defaultValue
                                                : mut().value,
                                      });
                                    }}
                                    class="rounded-[2px] border border-bone-300/15 bg-ink-900 px-1 py-1 font-mono text-sm text-bone-200 outline-none"
                                  >
                                    <For each={allowedOps()}>
                                      {(op) => (
                                        <option value={op} selected={mut().op === op}>
                                          {op === "set" ? "=" : op === "increment" ? "+=" : "!"}
                                        </option>
                                      )}
                                    </For>
                                  </select>

                                  <Show when={mut().op !== "toggle"}>
                                    <Show
                                      when={def()?.type === "boolean" && mut().op === "set"}
                                      fallback={
                                        <Show
                                          when={
                                            def()?.type === "enum" &&
                                            mut().op === "set" &&
                                            (def()?.enumValues?.length ?? 0) > 0
                                          }
                                          fallback={
                                            <input
                                              type={
                                                def()?.type === "number" || mut().op === "increment"
                                                  ? "number"
                                                  : "text"
                                              }
                                              value={String(mut().value)}
                                              onInput={(e) => {
                                                const raw = e.currentTarget.value;
                                                const val =
                                                  mut().op === "increment"
                                                    ? Number(raw) || 0
                                                    : def()
                                                      ? coerceValue(raw, def()!)
                                                      : raw;
                                                updateMutation(option().id, mut().id, { value: val });
                                              }}
                                              class="w-24 rounded-[2px] border border-bone-300/15 bg-ink-900 px-1.5 py-1 font-mono text-sm text-bone-100 outline-none"
                                            />
                                          }
                                        >
                                          <select
                                            value={String(mut().value)}
                                            onChange={(e) =>
                                              updateMutation(option().id, mut().id, {
                                                value: e.currentTarget.value,
                                              })
                                            }
                                            class="max-w-[128px] rounded-[2px] border border-psyche-400/35 bg-ink-900 px-1 py-1 font-mono text-sm text-bone-100 outline-none"
                                          >
                                            <Show when={!def()?.enumValues?.includes(String(mut().value))}>
                                              <option value={String(mut().value)} selected>{String(mut().value)} (removed)</option>
                                            </Show>
                                            <For each={def()?.enumValues ?? []}>
                                              {(val) => (
                                                <option
                                                  value={val}
                                                  selected={String(mut().value) === val}
                                                >
                                                  {val}
                                                </option>
                                              )}
                                            </For>
                                          </select>
                                        </Show>
                                      }
                                    >
                                      <select
                                        value={String(mut().value)}
                                        onChange={(e) =>
                                          updateMutation(option().id, mut().id, {
                                            value: e.currentTarget.value === "true",
                                          })
                                        }
                                        class="w-[78px] rounded-[2px] border border-intellect-400/35 bg-ink-900 px-1 py-1 font-mono text-sm text-bone-100 outline-none"
                                      >
                                        <option value="true" selected={mut().value === true}>
                                          true
                                        </option>
                                        <option value="false" selected={mut().value === false}>
                                          false
                                        </option>
                                      </select>
                                    </Show>
                                  </Show>

                                  <button
                                    type="button"
                                    class="shrink-0 p-0.5 text-bone-400 hover:text-vermilion-400"
                                    aria-label="Remove state mutation" onClick={() => removeMutation(option().id, mut().id)}
                                  >
                                    <X class="h-3 w-3" />
                                  </button>
                                </div>
                              );
                            }}
                          </For>
                        </PresenceField>

                        <PresenceField place={place("signals", option().id)} presence={props.presence} onPlace={props.onPlace}>
                        <SignalEditor
                          signals={option().signals}
                          onChange={(change) =>
                            updateOption(option().id, (o) => ({ ...o, signals: change(o.signals) }))
                          }
                        />
                        </PresenceField>
                      </div>
                      );
                    }}
                  </For>
                </div>
              </Show>
            </div>
            </fieldset>
          </div>
        );
      }}
    </Show>
  );
}
