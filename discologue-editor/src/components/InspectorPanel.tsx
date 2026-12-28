import { readableAccent } from "~/lib/theme";
import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import {
  ArrowDown,
  ArrowUp,
  Copy,
  Database,
  Flag,
  ImagePlus,
  Link2,
  Play,
  Plus,
  Radio,
  Trash2,
  UserPlus,
  X,
} from "@lucide/solid";
import {
  type ConversationGraph,
  type PassageNode,
  type ResponseOption,
  type SignalEmission,
  type Voice,
  type StateMutation,
  buildStateSchemaMap,
  coerceValueForDef,
  createId,
  getAllowedMutationOps,
} from "~/domain/schema";
import { GODOT_SIGNAL_PRESETS, PORTRAIT_PRESETS } from "~/domain/seed";
import { Portrait } from "./Portrait";
import { ConditionBuilder } from "./ConditionBuilder";
import { StateVariableSelect } from "./StateVariableSelect";
import { Textarea } from "~/components/ui/textarea";
import { PresenceAvatars } from "./PresenceAvatars";
import type { RemoteCursor } from "~/backend/conversation";

interface InspectorPanelProps {
  /** Whether the person has Write. Without it, everything can still be read and playtested. */
  canWrite: boolean;
  graph: ConversationGraph;
  node: PassageNode | undefined;
  selectedNodeCount: number;
  onUpdateNode: (nodeId: string, updater: (node: PassageNode) => PassageNode) => void;
  onSetStartNode: (nodeId: string) => void;
  onDuplicateNode: (nodeId: string) => void;
  onDeleteNode: (nodeId: string) => void;
  onAddVoice: (voice: Voice) => void;
  onUpdateVoice: (voice: Voice) => void;
  onSelectNode: (nodeId: string) => void;
  onPlayFromNode: (nodeId: string) => void;
  remoteCursors: RemoteCursor[];
  onPublishCursor: (passageId: string, anchor: number, head: number) => void;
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
  const [showVoiceEditor, setShowVoiceEditor] = createSignal(false);
  const [editingVoiceId, setEditingVoiceId] = createSignal<string | null>(null);
  const [spkName, setSpkName] = createSignal("");
  const [spkTitle, setSpkTitle] = createSignal("");
  const [spkAccent, setSpkAccent] = createSignal("#cfc5b0");
  const [spkPortrait, setSpkPortrait] = createSignal<string>(PORTRAIT_PRESETS[0].url);

  const schemaMap = createMemo(() => buildStateSchemaMap(props.graph.stateSchema));
  // Carets and selections are measured on the page, which gets new text only after memos have run.
  // So measure again once it's there.
  const [textShown, setTextShown] = createSignal(0);
  createEffect(() => props.node?.text, () => { setTextShown((count) => count + 1); });
  const proseDecorations = createMemo<ProseDecoration[]>(() => {
    textShown();
    const cursors = props.remoteCursors;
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

  const reportLocalCursor = (element: HTMLTextAreaElement) => {
    setLocalSelection({ start: element.selectionStart, end: element.selectionEnd });
    if (props.node) props.onPublishCursor(props.node.id, element.selectionStart, element.selectionEnd);
  };

  const voiceMap = createMemo(() => {
    const map = new Map<string, Voice>();
    for (const s of props.graph.voices) map.set(s.id, s);
    return map;
  });

  const currentVoice = createMemo(() =>
    props.node ? voiceMap().get(props.node.voiceId) : undefined
  );

  const openNewVoice = () => {
    setEditingVoiceId(null);
    setSpkName("");
    setSpkTitle("Character");
    setSpkAccent("#cfc5b0");
    setSpkPortrait(PORTRAIT_PRESETS[0].url);
    setShowVoiceEditor(true);
  };

  const openEditVoice = () => {
    const sp = currentVoice();
    if (!sp) return;
    setEditingVoiceId(sp.id);
    setSpkName(sp.name);
    setSpkTitle(sp.title);
    setSpkAccent(sp.accent);
    setSpkPortrait(sp.portraitUrl);
    setShowVoiceEditor(true);
  };

  const saveVoice = () => {
    const name = spkName().trim();
    if (!name) return;
    const category = editingVoiceId()
      ? props.graph.voices.find((voice) => voice.id === editingVoiceId())?.category ?? "neutral"
      : "neutral";
    const accent = spkAccent();
    const existingId = editingVoiceId();

    if (existingId) {
      props.onUpdateVoice({
        id: existingId,
        name,
        title: spkTitle().trim(),
        category,
        accent,
        portraitUrl: spkPortrait().trim(),
      });
    } else {
      const created: Voice = {
        id: createId("spk"),
        name,
        title: spkTitle().trim(),
        category,
        accent,
        portraitUrl: spkPortrait().trim(),
      };
      props.onAddVoice(created);
      if (props.node) {
        props.onUpdateNode(props.node.id, (n) => ({ ...n, voiceId: created.id }));
      }
    }
    setShowVoiceEditor(false);
  };

  const handlePortraitUpload = (e: Event) => {
    const input = e.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        setSpkPortrait(reader.result);
      }
    };
    reader.readAsDataURL(file);
  };

  const addOption = () => {
    const node = props.node;
    if (!node) return;
    const nextOption: ResponseOption = {
      id: createId("opt"),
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
    const firstDef = props.graph.stateSchema[0];
    const mutation: StateMutation = {
      id: createId("mut"),
      key: firstDef?.key ?? "",
      op: "set",
      value: firstDef ? firstDef.defaultValue : true,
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

  const addSignal = (optionId: string, preset?: { name: string; payload: string }) => {
    const sig: SignalEmission = {
      id: createId("sig"),
      name: preset?.name ?? "audio.play_sting",
      payload: preset?.payload ?? '{"cue": "ping"}',
    };
    updateOption(optionId, (o) => ({ ...o, signals: [...o.signals, sig] }));
  };

  const updateSignal = (
    optionId: string,
    signalId: string,
    patch: Partial<SignalEmission>
  ) => {
    updateOption(optionId, (o) => ({
      ...o,
      signals: o.signals.map((s) => (s.id === signalId ? { ...s, ...patch } : s)),
    }));
  };

  const removeSignal = (optionId: string, signalId: string) => {
    updateOption(optionId, (o) => ({
      ...o,
      signals: o.signals.filter((s) => s.id !== signalId),
    }));
  };

  return (
    <Show
      when={props.node}
      fallback={
        <div class="flex h-full flex-col items-center justify-center px-8 text-center">
          <p class="font-serif text-lg italic text-bone-300">
            {props.selectedNodeCount > 1 ? "Multiple passages selected" : "No passage selected"}
          </p>
          <p class="mt-2 max-w-[320px] text-sm leading-relaxed text-bone-400">
            Click any passage card on the graph to edit its voice, portrait, prose, Response Options, State Mutations, or Signal Hooks.
          </p>
          <p class="mt-4 font-mono text-sm tracking-wider text-bone-400 uppercase">
            Double-click canvas to add a passage
          </p>
        </div>
      }
    >
      {(nodeAccessor) => {
        const isStart = () => props.graph.startNodeId === nodeAccessor().id;
        const accent = () => currentVoice()?.accent ?? "#d4b054";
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
              <div class="flex items-center justify-between">
                <label for="inspector-passage-title" class="font-mono text-sm tracking-[0.1em] text-bone-300 uppercase">Passage Title</label>
                <span class="font-mono text-sm text-bone-400">{nodeAccessor().id}</span>
              </div>
              <input
                type="text"
                value={nodeAccessor().title}
                onInput={(e) => {
                  const value = e.currentTarget.value;
                  props.onUpdateNode(nodeAccessor().id, (n) => ({ ...n, title: value }));
                }}
                id="inspector-passage-title" placeholder="Untitled Passage"
                class="w-full rounded-[2px] border border-bone-300/18 bg-ink-950 px-2.5 py-1.5 text-[19px] font-medium text-bone-100 outline-none transition focus:border-brass-400/70"
              />
            </div>

            {/* Voice & Portrait */}
            <div class="mt-4 space-y-2 border-t border-bone-300/10 pt-3">
              <div class="flex items-center justify-between">
                <label class="font-mono text-sm tracking-[0.12em] text-bone-400 uppercase">
                  Voice & Portrait
                </label>
                <div class="flex items-center gap-1.5">
                  <Show when={currentVoice()}>
                    <button
                      type="button"
                      class="font-mono text-sm text-bone-300 underline-offset-2 hover:text-brass-400 hover:underline"
                      onClick={openEditVoice}
                    >
                      Edit
                    </button>
                  </Show>
                  <button
                    type="button"
                    class="inline-flex items-center gap-1 font-mono text-sm text-brass-400 hover:underline"
                    onClick={openNewVoice}
                  >
                    <UserPlus class="h-3 w-3" />
                    New
                  </button>
                </div>
              </div>

              <div class="flex items-center gap-3 rounded-[2px] border border-bone-300/14 bg-ink-950/75 p-2">
                <Portrait voice={currentVoice()} size="lg" />
                <div class="min-w-0 flex-1 space-y-1.5">
                  <select
                    value={nodeAccessor().voiceId}
                    onChange={(e) => {
                      const voiceId = e.currentTarget.value;
                      props.onUpdateNode(nodeAccessor().id, (n) => ({ ...n, voiceId }));
                    }}
                    class="w-full rounded-[2px] border border-bone-300/20 bg-ink-850 px-2 py-1 text-[19px] font-medium text-bone-100 outline-none focus:border-brass-400/70"
                  >
                    <For each={props.graph.voices} keyed={(voice) => voice.id}>
                      {(spk) => (
                        <option value={spk().id} selected={nodeAccessor().voiceId === spk().id}>
                          {spk().name}
                        </option>
                      )}
                    </For>
                  </select>
                  <div class="flex items-center gap-2 text-sm text-bone-400">
                    <span
                      class="inline-block h-2 w-2 rounded-full"
                      style={{ background: accent() }}
                    />
                    <span class="truncate">{currentVoice()?.title || "No role tag"}</span>
                  </div>
                </div>
              </div>

              {/* Inline Create / Edit Voice Form */}
              <Show when={showVoiceEditor()}>
                <div class="space-y-2.5 rounded-[2px] border border-brass-400/35 bg-ink-850 p-3">
                  <div class="flex items-center justify-between">
                    <span class="font-mono text-sm font-medium tracking-wider text-brass-400 uppercase">
                      {editingVoiceId() ? "Edit Voice" : "New Voice"}
                    </span>
                    <button
                      type="button"
                      class="text-bone-400 hover:text-bone-100"
                      aria-label="Close voice editor" onClick={() => setShowVoiceEditor(false)}
                    >
                      <X class="h-3.5 w-3.5" />
                    </button>
                  </div>

                  <div class="grid grid-cols-2 gap-2">
                    <input
                      type="text"
                      value={createMemo(() => spkName())()}
                      onInput={(e) => setSpkName(e.currentTarget.value)}
                      placeholder="Voice name"
                      class="rounded-[2px] border border-bone-300/20 bg-ink-950 px-2 py-1 text-sm text-bone-100 outline-none focus:border-brass-400/70"
                    />
                    <input
                      type="text"
                      value={createMemo(() => spkTitle())()}
                      onInput={(e) => setSpkTitle(e.currentTarget.value)}
                      placeholder="Role / skill tag"
                      class="rounded-[2px] border border-bone-300/20 bg-ink-950 px-2 py-1 text-sm text-bone-100 outline-none focus:border-brass-400/70"
                    />
                  </div>

                  <label class="flex items-center justify-between font-mono text-sm text-bone-400 uppercase">
                    Voice color
                    <input
                      aria-label="Voice color"
                      type="color"
                      value={spkAccent()}
                      onInput={(e) => setSpkAccent(e.currentTarget.value)}
                      class="h-7 w-10 cursor-pointer rounded-[2px] border border-bone-300/20 bg-ink-950 p-0.5"
                    />
                  </label>

                  {/* Portrait Presets + Upload + URL */}
                  <div class="space-y-1.5">
                    <div class="flex items-center justify-between">
                      <span class="font-mono text-sm text-bone-400 uppercase">Portrait</span>
                      <label class="inline-flex cursor-pointer items-center gap-1 font-mono text-sm text-brass-400 hover:underline">
                        <ImagePlus class="h-3 w-3" />
                        Upload image
                        <input
                          type="file"
                          accept="image/*"
                          class="hidden"
                          onChange={handlePortraitUpload}
                        />
                      </label>
                    </div>
                    <div class="flex items-center gap-1.5">
                      <For each={PORTRAIT_PRESETS}>
                        {(preset) => (
                          <button
                            type="button"
                            class={`h-9 w-9 overflow-hidden rounded-[2px] border transition ${
                              spkPortrait() === preset.url
                                ? "border-brass-400 ring-1 ring-brass-400/60"
                                : "border-bone-300/20 opacity-70 hover:opacity-100"
                            }`}
                            title={preset.label}
                            onClick={() => setSpkPortrait(preset.url)}
                          >
                            <img
                              src={preset.url}
                              alt={preset.label}
                              class="h-full w-full object-cover"
                            />
                          </button>
                        )}
                      </For>
                      <input
                        type="text"
                        value={spkPortrait()}
                        onInput={(e) => setSpkPortrait(e.currentTarget.value)}
                        placeholder="Image URL or leave empty"
                        class="min-w-0 flex-1 rounded-[2px] border border-bone-300/20 bg-ink-950 px-2 py-1 font-mono text-sm text-bone-200 outline-none focus:border-brass-400/70"
                      />
                    </div>
                  </div>

                  <div class="flex justify-end gap-2 pt-1">
                    <button
                      type="button"
                      class="rounded-[2px] px-2.5 py-1 font-mono text-sm text-bone-300 hover:text-bone-100"
                      aria-label="Close voice editor" onClick={() => setShowVoiceEditor(false)}
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      class="rounded-[2px] bg-brass-500/25 px-3 py-1 font-mono text-sm font-medium text-brass-400 hover:bg-brass-500/35"
                      onClick={saveVoice}
                    >
                      Save Voice
                    </button>
                  </div>
                </div>
              </Show>
            </div>

            </fieldset>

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
                <div aria-hidden="true" class="pointer-events-none absolute inset-0 z-0 overflow-hidden rounded-[2px]">
                  <div ref={proseTextLayer} class="absolute inset-[1px] overflow-hidden px-3 py-2 font-serif text-[19px] leading-[1.55] md:text-[19px] whitespace-pre-wrap break-words text-bone-100" style={{ transform: `translateY(-${textScrollTop()}px)` }}>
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
                  value={nodeAccessor().text}
                  onFocus={() => {
                    if (passageTextArea) reportLocalCursor(passageTextArea);
                    const publish = () => { if (passageTextArea) reportLocalCursor(passageTextArea); };
                    if (cursorHeartbeat !== undefined) window.clearInterval(cursorHeartbeat);
                    cursorHeartbeat = window.setInterval(publish, 2000);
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
                  class="relative z-10 w-full resize-y rounded-[2px] border border-bone-300/18 bg-transparent px-3 py-2 font-serif text-[19px] leading-[1.55] md:text-[19px] text-transparent caret-bone-100 selection:bg-transparent selection:text-transparent outline-none transition placeholder:text-bone-400 focus:border-brass-400/70"
                >
                </Textarea>
              </div>
              <div class="flex min-h-7 items-center">
                <PresenceAvatars cursors={props.remoteCursors} />
              </div>
              <input
                type="text"
                disabled={!props.canWrite}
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
                  <For each={nodeAccessor().options}>
                    {(option, index) => (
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
                            <input
                              type="text"
                              value={option.toneTag ?? ""}
                              onInput={(e) => {
                                const val = e.currentTarget.value;
                                updateOption(option.id, (o) => ({
                                  ...o,
                                  toneTag: val.trim() ? val : undefined,
                                }));
                              }}
                              placeholder="Tag"
                              class="mr-1 w-24 rounded-[2px] border border-bone-300/15 bg-ink-900 px-1.5 py-1 font-mono text-sm text-bone-200 uppercase outline-none focus:border-brass-400/60"
                              title="Optional skill/tone tag"
                            />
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
                              onClick={() => deleteOption(option.id)}
                              title="Remove option" aria-label="Remove option"
                            >
                              <Trash2 class="h-3 w-3" />
                            </button>
                          </div>
                        </div>

                        {/* Option label */}
                        <Textarea
                          rows={2}
                          value={option.text}
                          onInput={(e) => {
                            const text = e.currentTarget.value;
                            updateOption(option.id, (o) => ({ ...o, text }));
                          }}
                          placeholder="Player dialogue choice…"
                          class="w-full resize-none rounded-[2px] border border-bone-300/16 bg-ink-900 px-2 py-1.5 font-serif text-[19px] leading-[1.55] text-bone-100 outline-none focus:border-brass-400/70"
                        >
                        </Textarea>

                        {/* Link target dropdown */}
                        <div class="flex items-center gap-2">
                          <span class="inline-flex shrink-0 items-center gap-1 font-mono text-sm text-bone-400 uppercase">
                            <Link2 class="h-3 w-3" />
                            Link
                          </span>
                          <select
                            value={option.targetId ?? ""}
                            onChange={(e) => {
                              const targetId = e.currentTarget.value || null;
                              updateOption(option.id, (o) => ({ ...o, targetId }));
                            }}
                            class="min-w-0 flex-1 rounded-[2px] border border-bone-300/16 bg-ink-900 px-2 py-1 font-mono text-sm text-bone-200 outline-none focus:border-brass-400/70"
                          >
                            <option value="" selected={!option.targetId}>
                              — None (end conversation) —
                            </option>
                            <For each={props.graph.nodes.filter((n) => n.id !== nodeAccessor().id)} keyed={(target) => target.id}>
                              {(target) => (
                                <option
                                  value={target().id}
                                  selected={option.targetId === target().id}
                                >
                                  {target().title} ({target().id})
                                </option>
                              )}
                            </For>
                          </select>
                          <Show when={option.targetId}>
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
                        <ConditionBuilder
                          condition={option.condition}
                          stateSchema={props.graph.stateSchema}
                          voices={props.graph.voices}
                          onChange={(nextCondition) =>
                            updateOption(option.id, (o) => ({
                              ...o,
                              condition: nextCondition,
                            }))
                          }
                        />

                        {/* Typed KV State Mutations */}
                        <div class="space-y-1.5 border-t border-bone-300/10 pt-2">
                          <div class="flex items-center justify-between">
                            <span class="inline-flex items-center gap-1 font-mono text-sm text-intellect-400 uppercase">
                              <Database class="h-3 w-3" />
                              Set State (Typed)
                            </span>
                            <button
                              type="button"
                              class="font-mono text-sm text-intellect-400 hover:underline disabled:opacity-40"
                              disabled={props.graph.stateSchema.length === 0}
                              onClick={() => addMutation(option.id)}
                            >
                              + state
                            </button>
                          </div>

                          <For each={option.mutations}>
                            {(mut) => {
                              const def = () => schemaMap().get(mut.key);
                              const allowedOps = () =>
                                def()
                                  ? getAllowedMutationOps(def()!.type)
                                  : (["set", "increment", "toggle"] as const);

                              return (
                                <div class="flex items-center gap-1">
                                  <StateVariableSelect
                                    stateSchema={props.graph.stateSchema}
                                    voices={props.graph.voices}
                                    value={mut.key}
                                    onChange={(nextKey) => {
                                      const nextDef = schemaMap().get(nextKey);
                                      if (!nextDef) {
                                        updateMutation(option.id, mut.id, { key: nextKey });
                                        return;
                                      }
                                      const nextOps = getAllowedMutationOps(nextDef.type);
                                      const nextOp = nextOps.includes(mut.op) ? mut.op : nextOps[0];
                                      updateMutation(option.id, mut.id, {
                                        key: nextKey,
                                        op: nextOp,
                                        value:
                                          nextOp === "increment"
                                            ? 1
                                            : nextOp === "toggle"
                                              ? true
                                              : coerceValueForDef(mut.value, nextDef),
                                      });
                                    }}
                                    class="min-w-0 flex-1 rounded-[2px] border border-intellect-400/25 bg-ink-900 px-1.5 py-1 font-mono text-sm text-bone-100 outline-none focus:border-intellect-400"
                                  />

                                  <select
                                    value={mut.op}
                                    onChange={(e) => {
                                      const op = e.currentTarget.value as StateMutation["op"];
                                      const curDef = def();
                                      updateMutation(option.id, mut.id, {
                                        op,
                                        value:
                                          op === "increment"
                                            ? 1
                                            : op === "toggle"
                                              ? true
                                              : curDef
                                                ? curDef.defaultValue
                                                : mut.value,
                                      });
                                    }}
                                    class="rounded-[2px] border border-bone-300/15 bg-ink-900 px-1 py-1 font-mono text-sm text-bone-200 outline-none"
                                  >
                                    <For each={allowedOps()}>
                                      {(op) => (
                                        <option value={op} selected={mut.op === op}>
                                          {op === "set" ? "=" : op === "increment" ? "+=" : "!"}
                                        </option>
                                      )}
                                    </For>
                                  </select>

                                  <Show when={mut.op !== "toggle"}>
                                    <Show
                                      when={def()?.type === "boolean" && mut.op === "set"}
                                      fallback={
                                        <Show
                                          when={
                                            def()?.type === "enum" &&
                                            mut.op === "set" &&
                                            (def()?.enumValues?.length ?? 0) > 0
                                          }
                                          fallback={
                                            <input
                                              type={
                                                def()?.type === "number" || mut.op === "increment"
                                                  ? "number"
                                                  : "text"
                                              }
                                              value={String(mut.value)}
                                              onInput={(e) => {
                                                const raw = e.currentTarget.value;
                                                const val =
                                                  mut.op === "increment"
                                                    ? Number(raw) || 0
                                                    : def()
                                                      ? coerceValueForDef(raw, def()!)
                                                      : raw;
                                                updateMutation(option.id, mut.id, { value: val });
                                              }}
                                              class="w-24 rounded-[2px] border border-bone-300/15 bg-ink-900 px-1.5 py-1 font-mono text-sm text-bone-100 outline-none"
                                            />
                                          }
                                        >
                                          <select
                                            value={String(mut.value)}
                                            onChange={(e) =>
                                              updateMutation(option.id, mut.id, {
                                                value: e.currentTarget.value,
                                              })
                                            }
                                            class="max-w-[128px] rounded-[2px] border border-psyche-400/35 bg-ink-900 px-1 py-1 font-mono text-sm text-bone-100 outline-none"
                                          >
                                            <For each={def()?.enumValues ?? []}>
                                              {(val) => (
                                                <option
                                                  value={val}
                                                  selected={String(mut.value) === val}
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
                                        value={String(mut.value)}
                                        onChange={(e) =>
                                          updateMutation(option.id, mut.id, {
                                            value: e.currentTarget.value === "true",
                                          })
                                        }
                                        class="w-[78px] rounded-[2px] border border-intellect-400/35 bg-ink-900 px-1 py-1 font-mono text-sm text-bone-100 outline-none"
                                      >
                                        <option value="true" selected={mut.value === true}>
                                          true
                                        </option>
                                        <option value="false" selected={mut.value === false}>
                                          false
                                        </option>
                                      </select>
                                    </Show>
                                  </Show>

                                  <button
                                    type="button"
                                    class="shrink-0 p-0.5 text-bone-400 hover:text-vermilion-400"
                                    aria-label="Remove state mutation" onClick={() => removeMutation(option.id, mut.id)}
                                  >
                                    <X class="h-3 w-3" />
                                  </button>
                                </div>
                              );
                            }}
                          </For>
                        </div>

                        {/* Signal Hooks */}
                        <div class="space-y-1.5 border-t border-bone-300/10 pt-2">
                          <div class="flex flex-wrap items-center justify-between gap-2">
                            <span class="inline-flex items-center gap-1 font-mono text-sm text-brass-400 uppercase">
                              <Radio class="h-3 w-3" />
                              Signal Hooks
                            </span>
                            <div class="flex items-center gap-1.5">
                              <select
                                value=""
                                onChange={(e) => {
                                  const idx = Number(e.currentTarget.value);
                                  if (!Number.isNaN(idx) && GODOT_SIGNAL_PRESETS[idx]) {
                                    addSignal(option.id, GODOT_SIGNAL_PRESETS[idx]);
                                  }
                                  e.currentTarget.value = "";
                                }}
                                class="rounded-[2px] border border-brass-400/25 bg-ink-900 px-1 py-1 font-mono text-sm text-brass-400 outline-none"
                              >
                                <option value="">+ preset…</option>
                                <For each={GODOT_SIGNAL_PRESETS}>
                                  {(p, i) => <option value={i()}>{p.name}</option>}
                                </For>
                              </select>
                              <button
                                type="button"
                                class="font-mono text-sm text-brass-400 hover:underline"
                                onClick={() => addSignal(option.id)}
                              >
                                + signal
                              </button>
                            </div>
                          </div>

                          <For each={option.signals}>
                            {(sig) => (
                              <div class="space-y-1 rounded-[2px] border border-brass-400/18 bg-ink-900/90 p-1.5">
                                <div class="flex items-center gap-1">
                                  <input
                                    type="text"
                                    value={sig.name}
                                    onInput={(e) =>
                                      updateSignal(option.id, sig.id, {
                                        name: e.currentTarget.value,
                                      })
                                    }
                                    placeholder="signal.name"
                                    class="min-w-0 flex-1 rounded-[2px] border border-bone-300/15 bg-ink-950 px-1.5 py-1 font-mono text-sm text-brass-400 outline-none focus:border-brass-400"
                                  />
                                  <button
                                    type="button"
                                    class="p-0.5 text-bone-400 hover:text-vermilion-400"
                                    aria-label="Remove Signal Hook" onClick={() => removeSignal(option.id, sig.id)}
                                  >
                                    <X class="h-3 w-3" />
                                  </button>
                                </div>
                                <input
                                  type="text"
                                  value={sig.payload}
                                  onInput={(e) =>
                                    updateSignal(option.id, sig.id, {
                                      payload: e.currentTarget.value,
                                    })
                                  }
                                  placeholder='{"target": "lt_kim"}'
                                  class="w-full rounded-[2px] border border-bone-300/10 bg-ink-950 px-1.5 py-1 font-mono text-sm text-bone-300 outline-none focus:border-brass-400/60"
                                />
                              </div>
                            )}
                          </For>
                        </div>
                      </div>
                    )}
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
