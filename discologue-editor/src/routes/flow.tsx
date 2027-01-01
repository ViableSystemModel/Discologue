import { For, Show, createEffect, createMemo, createSignal, onCleanup, onSettled } from "solid-js";
import { AlertTriangle, Database, Download, FilePlus, FlaskConical, Keyboard, Monitor, Moon, Play, Redo2, SlidersHorizontal, Sun, Undo2, Upload, X } from "@lucide/solid";
import type { NewStateVariable, NewVoice, StateVariableChange, VoiceChange } from "~/backend/conversation";
import { type CanvasState, createCanvas } from "~/canvas/canvas";
import { InputSettings } from "~/components/InputSettings";
import { StateAndSignalsPanel } from "~/components/StateAndSignalsPanel";
import { Button } from "~/components/ui/button";
import { Tabs, TabsList, TabsTrigger } from "~/components/ui/tabs";
import { freeName, nameInCode } from "~/domain/checks";
import { MAX_LABEL_LENGTH, START_ID, type StateValue, type StateVariable, type Voice, newStoredId } from "~/domain/schema";
import { guard } from "~/errors/errors";
import { type Adding, FlowCanvas, itemsAbove, sourceOf } from "~/flow/FlowCanvas";
import { FlowInspector } from "~/flow/FlowInspector";
import { FlowPlaytest } from "~/flow/FlowPlaytest";
import { arrange, usualHeight } from "~/flow/layout";
import { type Addable, type Flow, type FlowNode, type Source, type StackItem, type Target, KINDS, NEXT, addNode, asGraph, copyNodes, link, nodeIn, outletsOf, removeNodes, unfolded, withPartners } from "~/flow/model";
import { addPortal, alongPortals, closePortals, linkToPortal } from "~/flow/portal";
import { type Playthrough, type State, FRESH, answer, begin, choose, forAnotherTime, look, proceed, setLocked, setValue } from "~/flow/play";
import { findProblems } from "~/flow/problems";
import { EMPTY, SAMPLE } from "~/flow/sample";
import { cut, isStackable, runAround, stackMore, stackOnto, stackRuns, takeApart } from "~/flow/stack";
import { createSketch, readFlow } from "~/flow/sketch";
import type { Action } from "~/input/actions";
import { DEFAULT_BINDINGS, isMac, titled } from "~/input/bindings";
import { type Choices, STORAGE_KEY, combine, keepChoices, readChoices } from "~/input/choices";
import { heldKeys, keyName, targetOf } from "~/input/dom";
import { type Performed, createInput } from "~/input/input";
import { keepStored, readStored } from "~/lib/storage";

type SidebarTab = "inspector" | "playtest" | "state";
type ThemePreference = "system" | "light" | "dark";
const THEME_KEY = "discologue-theme";
const FLOW_KEY = "discologue-flow";

const TOOL = "inline-flex h-8 items-center gap-1.5 rounded-[2px] border border-bone-300/20 bg-ink-850 px-2.5 font-mono text-sm text-bone-100 transition hover:border-brass-400/60 max-[720px]:size-11 max-[720px]:justify-center max-[720px]:px-0";
const TAB = "h-full rounded-none border-b-2 py-0 font-mono text-sm tracking-[0.06em] text-bone-400 uppercase hover:text-bone-100 data-[selected]:border-brass-400 data-[selected]:bg-ink-900 data-[selected]:text-brass-400";

/** The nodes last copied, for as long as the page is open. */
let copied: ReadonlyArray<FlowNode> = [];

/** An experiment: Conversations as a flow of small nodes. Lives in this browser only. See docs/visual-dsl.md. */
export default function FlowPage() {
  const [flow, setFlow] = createSignal<Flow>(EMPTY);
  const changed = (next: Flow) => {
    setFlow(next);
    if (!keepStored(FLOW_KEY, JSON.stringify(next))) showNote("This browser couldn’t keep your last change. Export it to be safe.");
  };
  let sketch = createSketch(EMPTY, changed);
  const canUndo = createMemo(() => { flow(); return sketch.canUndo(); });
  const canRedo = createMemo(() => { flow(); return sketch.canRedo(); });

  const [adding, setAdding] = createSignal<Adding>();
  const canvas = createCanvas({
    changed: (state) => setCanvasState(state),
    opened: () => {
      if (activeTab() === "playtest") return;
      setActiveTab("inspector");
      setPanelsOpen(true);
    },
    moved: (positions) => sketch.change((flow) => ({
      ...flow,
      startPosition: positions.get(START_ID) ?? flow.startPosition,
      nodes: flow.nodes.map((node) => { const position = positions.get(node.id); return position ? { ...node, position } : node; }),
    })),
    fits: (id, ontoId) => isStackable(nodeIn(flow(), id)) && isStackable(nodeIn(flow(), ontoId)),
    putInto: (id, onto) => {
      const index = itemsAbove(onto.cardId, onto.y);
      changeAndSelect((flow) => { const { flow: next, id: stackId } = stackOnto(flow, id, onto.cardId, index); return { flow: next, ids: [stackId] }; });
    },
    linked: (end, targetId) => handleLink(sourceOf(end), targetId),
    droppedLink: (end, position) => setAdding({ from: sourceOf(end), position: { x: Math.round(position.x), y: Math.round(position.y - 20) } }),
    wanted: (position) => setAdding({ position }),
  });
  canvas.setMayEdit(true);
  const [canvasState, setCanvasState] = createSignal<CanvasState>(canvas.state());
  const selection = createMemo(() => canvasState().selection);
  const selectedId = createMemo(() => (selection().length === 1 ? selection()[0] : null));
  const selectedNode = createMemo(() => nodeIn(flow(), selectedId()));
  const [activeTab, setActiveTab] = createSignal<SidebarTab>("inspector");
  /** On a phone. */
  const [panelsOpen, setPanelsOpen] = createSignal(false);

  const problems = createMemo(() => findProblems(flow()));
  const serious = createMemo(() => problems().filter(({ severity }) => severity !== "info"));
  const problemIds = createMemo(() => new Set(serious().flatMap(({ nodeId }) => nodeId ?? [])));

  // ---- Playtest ----

  /** What it begins with. Until the first step it follows what's changed in the Conversation. */
  const [origin, setOrigin] = createSignal<{ state: State; from?: string }>({ state: FRESH });
  const [stepped, setStepped] = createSignal<Playthrough>();
  /** What's played, and where each of it is on the canvas. */
  const plain = createMemo(() => unfolded(flow()));
  const play = createMemo(() => stepped() ?? begin(flow(), origin().state, nodeIn(flow(), origin().from)?.id));
  const now = createMemo(() => look(flow(), play()));
  const trail = createMemo(() => play().trail.flatMap((source): Source[] => {
    const home = source.nodeId && plain().home(source.nodeId);
    if (!home || home === source.nodeId) return alongPortals(flow(), source);
    // Within a Stack there are no links to follow.
    const stack = nodeIn(flow(), home);
    return stack?.kind === "stack" && stack.items.at(-1)?.id === source.nodeId ? alongPortals(flow(), { nodeId: home, key: NEXT }) : [];
  }));
  const signals = createMemo(() => play().log.flatMap((entry, id) =>
    entry.is === "signal" ? [{ id, name: entry.name, payload: entry.payload, time: entry.time, from: nodeIn(plain().flow, entry.nodeId)?.name ?? "Effect" }] : []));

  const go = (next: Playthrough) => {
    setStepped(next);
    const { nodeId } = look(flow(), next);
    if (nodeId) show(nodeId);
  };
  /** Also something in a Stack. */
  const show = (id: string) => {
    const home = plain().home(id);
    canvas.select(home);
    canvas.reveal(home);
  };
  const startAgain = (state: State, from?: string) => {
    setOrigin({ state, from });
    setStepped(undefined);
    const { nodeId } = look(flow(), begin(flow(), state, from));
    if (nodeId) canvas.reveal(plain().home(nodeId));
  };
  const openPlaytest = () => {
    setActiveTab("playtest");
    setPanelsOpen(true);
  };
  const playFrom = (nodeId: string) => {
    startAgain(stepped()?.state ?? origin().state, nodeId);
    openPlaytest();
  };
  const changeState = (update: (state: State) => State) => {
    const current = stepped();
    if (current) setStepped({ ...current, state: update(current.state) });
    else setOrigin({ ...origin(), state: update(origin().state) });
  };

  // ---- Changes ----

  const handleLink = (source: Source, target: Target) => sketch.change((flow) => link(flow, source, target));
  const changeAndSelect = (update: (flow: Flow) => { flow: Flow; ids: string[] }) => {
    let ids: string[] = [];
    sketch.change((flow) => {
      const next = update(flow);
      ids = next.ids;
      return next.flow;
    });
    canvas.selectAll(ids);
  };
  const handleCut = (id: string, before?: number) => changeAndSelect((flow) => (before === undefined ? takeApart(flow, id) : cut(flow, id, [before])));
  const handleStack = () => {
    const nodes = selectedNodes();
    if (nodes.length === 1 && nodes[0].kind === "stack") return handleCut(nodes[0].id);
    const ids = nodes.length === 1 ? runAround(flow(), nodes[0].id) : new Set(nodes.map(({ id }) => id));
    const { flow: stacked, made } = stackRuns(flow(), ids);
    if (made.length === 0) return showNote("Only Passages and Effects that lead straight to each other can be stacked.");
    changeAndSelect(() => ({ flow: stacked, ids: made }));
  };
  const handleStackMore = (id: string, item: StackItem) => {
    changeAndSelect((flow) => { const { flow: next, id: stackId } = stackMore(flow, id, item); return { flow: next, ids: [stackId] }; });
    if (item.kind === "passage") writeIn("last");
  };
  /** So that someone can go on typing. On a phone, the panels would cover what they're building. */
  const writeIn = (which: "first" | "last") => requestAnimationFrame(guard(() => {
    if (window.matchMedia("(max-width: 720px)").matches && !panelsOpen()) return;
    const fields = [...document.querySelectorAll<HTMLElement>("[role=tabpanel] textarea")];
    fields.at(which === "first" ? 0 : -1)?.focus();
  }));
  /** Portals are always as high, and new ones haven’t been drawn yet. */
  const heightOf = (node: FlowNode) => (node.kind === "portal" || node.kind === "exit" ? usualHeight(node) : canvas.heightOf(node.id));
  /** Selected nodes with a single way out have that go through a portal. */
  const handlePortal = () => {
    const { line } = canvasState();
    const nodes = selectedNodes();
    const closing = nodes.filter(({ kind }) => kind === "portal" || kind === "exit");
    if (!line && closing.length > 0) return sketch.change((flow) => closePortals(flow, new Set(closing.map(({ id }) => id))));
    const sources = line ? [sourceOf(line)]
      : selection().includes(START_ID) && nodes.length === 0 ? [{ nodeId: null, key: NEXT }]
      : nodes.flatMap((node) => { const outlets = outletsOf(node); return outlets.length === 1 ? [{ nodeId: node.id, key: outlets[0].key }] : []; });
    throughPortals(sources);
  };
  const throughPortals = (sources: ReadonlyArray<Source>) => {
    const ids: string[] = [];
    const next = sources.reduce((flow, source) => {
      const made = linkToPortal(flow, source, heightOf);
      if (made) ids.push(made.id);
      return made?.flow ?? flow;
    }, flow());
    if (ids.length === 0) return showNote("Select a link, or nodes with a single link out of them, to have those go through portals.");
    changeAndSelect(() => ({ flow: next, ids }));
  };
  const handleAdd = (kind: Addable) => {
    const place = adding();
    if (!place) return;
    setAdding(undefined);
    let id = "";
    sketch.change((flow) => {
      const added = kind === "portal" ? addPortal(flow, place.position, place.from, heightOf) : addNode(flow, kind, place.position, place.from);
      id = added.id;
      // The first one is where it starts.
      return flow.nodes.length === 0 && kind !== "portal" ? { ...added.flow, start: id } : added.flow;
    });
    canvas.select(id);
    setActiveTab("inspector");
    writeIn("first");
  };
  const handleDelete = () => {
    const { line } = canvasState();
    if (line) return handleLink(sourceOf(line), null);
    const ids = new Set(selection().filter((id) => id !== START_ID));
    if (ids.size === 0) return;
    sketch.change((flow) => removeNodes(flow, ids));
    canvas.select(null);
  };
  const insertCopies = (nodes: ReadonlyArray<FlowNode>, by: { x: number; y: number }) => {
    if (nodes.length === 0) return;
    const copies = copyNodes(nodes, flow(), by);
    if (copies.length === 0) return;
    sketch.change((flow) => ({ ...flow, nodes: [...flow.nodes, ...copies] }));
    canvas.selectAll(copies.map(({ id }) => id));
  };
  const selectedNodes = () => { const ids = new Set(selection()); return flow().nodes.filter(({ id }) => ids.has(id)); };
  const handleCopy = (said = "Copied") => {
    const chosen = new Set(selection());
    // Cutting the last portal takes its exit with it, which pasting then needs.
    const ids = said === "Cut" ? withPartners(flow(), chosen) : chosen;
    const nodes = flow().nodes.filter(({ id }) => ids.has(id));
    if (nodes.length === 0) return;
    copied = nodes;
    showNote(nodes.length === 1 ? `${said} a node.` : `${said} ${nodes.length} nodes.`);
  };
  const handlePaste = () => {
    if (copied.length === 0) return;
    const room = canvas.makeRoom();
    insertCopies(copied, {
      x: room.x - Math.min(...copied.map(({ position }) => position.x)),
      y: room.y - Math.min(...copied.map(({ position }) => position.y)),
    });
  };
  /** A whole other Conversation. Undo brings the last one back. */
  const replaceWith = (next: Flow) => {
    canvas.reset();
    setAdding(undefined);
    setOrigin({ state: FRESH });
    setStepped(undefined);
    sketch.change(() => next);
    canvas.select(START_ID);
  };
  const handleExport = () => {
    const url = URL.createObjectURL(new Blob([JSON.stringify(flow(), null, 2)], { type: "application/json" }));
    const anchor = Object.assign(document.createElement("a"), { href: url, download: `${flow().identifier || nameInCode(flow().title) || "conversation"}.flow.json` });
    anchor.click();
    URL.revokeObjectURL(url);
  };
  const handleImport = async (file: File | undefined) => {
    if (!file) return;
    const read = readFlow(await file.text());
    if (read) replaceWith(read);
    else showNote("That file isn’t a Conversation exported from here.");
  };

  // ---- Voices and State Variables ----

  const pictureOf = (bytes: Uint8Array): Promise<string> => new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: "image/jpeg" }));
  });
  const voiceCode = (wanted: string, exceptId?: string) =>
    freeName(nameInCode(wanted.toLowerCase()) || "voice", flow().voices.filter(({ id }) => id !== exceptId).map(({ identifier }) => identifier));
  const createVoice = async ({ name, identifier, title, color, portrait }: NewVoice): Promise<string> => {
    const voice: Voice = {
      id: newStoredId(), name: name.trim(), identifier: voiceCode(identifier || name), title: title || undefined, color,
      portraitUrl: portrait && await pictureOf(portrait),
    };
    sketch.change((flow) => ({ ...flow, voices: [...flow.voices, voice] }));
    return voice.id;
  };
  const updateVoice = async (id: string, { portrait, identifier, ...change }: VoiceChange) => {
    const portraitUrl = portrait && await pictureOf(portrait);
    const given = Object.fromEntries(Object.entries(change).filter(([, value]) => value !== undefined));
    sketch.change((flow) => ({
      ...flow,
      voices: flow.voices.map((voice) => (voice.id !== id ? voice : {
        ...voice, ...given,
        ...(identifier !== undefined && { identifier: voiceCode(identifier || voice.name, id) }),
        ...(portrait !== undefined && { portraitUrl: portraitUrl ?? undefined }),
      })),
    }));
  };
  /** Its State Variables go with it. */
  const deleteVoice = async (id: string) => sketch.change((flow) => ({
    ...flow,
    voices: flow.voices.map((voice) => (voice.id === id ? { ...voice, deleted: true } : voice)),
    stateVariables: flow.stateVariables.map((variable) => (variable.voiceId === id && !variable.deleted ? { ...variable, deleted: "voice" as const } : variable)),
  }));
  const changeVariable = (id: string, change: Partial<StateVariable>) => sketch.change((flow) => ({
    ...flow, stateVariables: flow.stateVariables.map((variable) => (variable.id === id ? { ...variable, ...change } : variable)),
  }));
  const createVariable = async (variable: NewStateVariable) =>
    sketch.change((flow) => ({ ...flow, stateVariables: [...flow.stateVariables, { ...variable, id: newStoredId() }] }));
  const updateVariable = async (id: string, change: StateVariableChange) =>
    changeVariable(id, Object.fromEntries(Object.entries(change).filter(([, value]) => value !== undefined)));

  // ---- Input ----

  const [choices, setChoices] = createSignal<Choices>({});
  const [inputsOpen, setInputsOpen] = createSignal(false);
  const bindings = createMemo(() => combine(choices()));
  const withHint = (label: string, action: Action) => titled(bindings(), label, action, isMac());
  const actions: Record<Action, (moment: Performed) => void> = {
    ...canvas.actions,
    undo: () => sketch.undo(),
    redo: () => sketch.redo(),
    cancel: () => { if (adding()) setAdding(undefined); else input.cancel(); },
    addPassage: () => setAdding({ position: canvas.makeRoom() }),
    copyPassages: () => handleCopy(),
    cutPassages: () => { handleCopy("Cut"); handleDelete(); },
    pastePassages: () => handlePaste(),
    stackSelected: () => handleStack(),
    portalSelected: () => handlePortal(),
    deleteSelected: () => handleDelete(),
    autoLayout: () => sketch.change((flow) => arrange(flow, heightOf)),
    togglePlaytest: () => {
      const visible = panelsOpen() || !window.matchMedia("(max-width: 720px)").matches;
      if (activeTab() === "playtest" && visible) setActiveTab("inspector");
      else openPlaytest();
    },
    undoChoice: () => { const { previous } = play(); if (previous) go(previous); },
    continueConversation: () => go(proceed(flow(), play())),
    playAgain: () => startAgain(forAnotherTime(flow(), play().state)),
    restartPlaytest: () => startAgain(FRESH),
  };
  const input = createInput(DEFAULT_BINDINGS, guard((action, moment) => actions[action](moment)));
  createEffect(bindings, input.rebind);
  const perform = (action: Action) => {
    const nowhere = { x: 0, y: 0 };
    actions[action]({ phase: "once", at: nowhere, from: nowhere, by: nowhere, scale: 1, on: { on: "background" } });
  };

  // ---- Page ----

  const [note, setNote] = createSignal("");
  let noteTimer: number | undefined;
  onCleanup(() => clearTimeout(noteTimer));
  const showNote = (message: string) => {
    setNote(message);
    window.clearTimeout(noteTimer);
    noteTimer = window.setTimeout(guard(() => setNote("")), 5000);
  };
  const [theme, setTheme] = createSignal<ThemePreference>("system");
  const applyTheme = (preference: ThemePreference) => document.documentElement.classList.toggle(
    "dark", preference === "dark" || (preference === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches),
  );
  const cycleTheme = () => {
    const next = theme() === "system" ? "light" : theme() === "light" ? "dark" : "system";
    setTheme(next);
    keepStored(THEME_KEY, next === "system" ? null : next);
    applyTheme(next);
  };

  onSettled(() => {
    const savedTheme = readStored(THEME_KEY);
    if (savedTheme === "light" || savedTheme === "dark") setTheme(savedTheme);
    setChoices(readChoices());
    const kept = readFlow(readStored(FLOW_KEY) ?? "") ?? SAMPLE;
    sketch = createSketch(kept, changed);
    setFlow(kept);
    canvas.select(START_ID);

    const onStorage = guard((e: StorageEvent) => { if (e.key === STORAGE_KEY || e.key === null) setChoices(readChoices()); });
    const onKeyDown = guard((e: KeyboardEvent) => {
      const target = e.target instanceof HTMLElement ? e.target : undefined;
      // Dialogs and menus have their own keys.
      if (e.defaultPrevented || target?.closest("[role=dialog], [role=menu]")) return;
      if (e.key.startsWith("Arrow") && target?.closest("[role=tablist]")) return;
      const held = heldKeys(e);
      const inField = target?.closest("input, textarea, select, [contenteditable]");
      const copyingText = /^[cx]$/i.test(e.key) && window.getSelection()?.toString();
      if (held.mod && /^[cvx]$/i.test(e.key) && (inField || copyingText)) return;
      if (inField && e.key !== "Escape" && (!held.mod || inField.closest("[data-own-undo]"))) return;
      const on = targetOf(e.target);
      if (!on && (e.key === " " || e.key === "Enter")) return;
      if (input.keyDown(keyName(e), held, on, e.repeat)) e.preventDefault();
    });
    const onKeyUp = guard((e: KeyboardEvent) => input.keyUp(keyName(e), heldKeys(e)));
    const onBlur = guard(input.reset);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("storage", onStorage);
    };
  });

  const editLabel = () => (selectedId() === START_ID ? "Start" : selectedNode() ? KINDS[selectedNode()!.kind].label : "Edit");
  let picker: HTMLInputElement | undefined;

  return (
    <div class="flex h-dvh w-screen flex-col overflow-hidden bg-ink-950 text-bone-100">
      <header class="z-30 flex h-14 shrink-0 items-center justify-between gap-4 border-b border-bone-300/14 bg-ink-900/95 px-4 max-[720px]:h-auto max-[720px]:flex-wrap max-[720px]:gap-2 max-[720px]:px-2 max-[720px]:py-2">
        <div class="flex min-w-0 items-center gap-3 max-[720px]:w-full">
          <a href="/" class="flex h-6 w-6 shrink-0 items-center justify-center rounded-[2px] border border-brass-400/50 bg-brass-500/15 font-serif text-sm font-semibold text-brass-400" title="Recent conversations">D</a>
          <input
            type="text" aria-label="Conversation name" value={flow().title} maxlength={MAX_LABEL_LENGTH}
            onInput={(e) => { const title = e.currentTarget.value; sketch.change((flow) => ({ ...flow, title }), "title"); }}
            class="min-w-[140px] max-w-[300px] rounded-[2px] border border-transparent bg-transparent px-1.5 py-0.5 font-serif text-[19px] font-medium text-bone-100 outline-none hover:border-bone-300/20 focus:border-brass-400/60 focus:bg-ink-950 max-[720px]:min-w-0 max-[720px]:flex-1"
          />
          <span class="inline-flex shrink-0 items-center gap-1 rounded-[2px] border border-violet-400/45 bg-violet-400/14 px-2 py-0.5 font-mono text-sm text-violet-400" title="Kept in this browser only">
            <FlaskConical class="h-3.5 w-3.5" /> Experiment
          </span>
        </div>
        <div class="flex shrink-0 items-center gap-1.5 max-[720px]:w-full max-[720px]:flex-wrap">
          <Button variant="ghost" size="icon-sm" class="text-bone-200 hover:bg-ink-750 hover:text-bone-100" onClick={cycleTheme} aria-label={`Theme: ${theme()}. Activate to switch theme.`} title={`Theme: ${theme()}`}>
            {theme() === "system" ? <Monitor class="h-3.5 w-3.5" /> : theme() === "dark" ? <Moon class="h-3.5 w-3.5" /> : <Sun class="h-3.5 w-3.5" />}
          </Button>
          <Button variant="ghost" size="icon-sm" class="text-bone-200 hover:bg-ink-750 hover:text-bone-100" onClick={() => setInputsOpen(true)} aria-label="Keys, clicks and gestures" title="Keys, clicks and gestures">
            <Keyboard class="h-3.5 w-3.5" />
          </Button>
          <button type="button" class={`${TOOL} disabled:opacity-35`} disabled={!canUndo()} onClick={() => perform("undo")} title={withHint("Undo", "undo")} aria-label="Undo"><Undo2 class="h-3.5 w-3.5" /></button>
          <button type="button" class={`${TOOL} disabled:opacity-35`} disabled={!canRedo()} onClick={() => perform("redo")} title={withHint("Redo", "redo")} aria-label="Redo"><Redo2 class="h-3.5 w-3.5" /></button>
          <button type="button" class={TOOL} onClick={() => replaceWith({ ...EMPTY, voices: flow().voices })} title="Start from nothing. Undo brings this back" aria-label="New"><FilePlus class="h-3.5 w-3.5" /></button>
          <button type="button" class={TOOL} onClick={() => replaceWith(SAMPLE)} title="Show the sample. Undo brings this back" aria-label="Sample"><FlaskConical class="h-3.5 w-3.5" /></button>
          <button type="button" class={TOOL} onClick={() => picker?.click()} title="Import from a file" aria-label="Import"><Upload class="h-3.5 w-3.5" /></button>
          <button type="button" class={TOOL} onClick={guard(handleExport)} title="Export to a file" aria-label="Export"><Download class="h-3.5 w-3.5" /></button>
          <input
            ref={picker} type="file" accept=".json,application/json" class="hidden" aria-hidden="true" tabindex={-1}
            onChange={guard(async (e: Event & { currentTarget: HTMLInputElement }) => { const field = e.currentTarget; await handleImport(field.files?.[0]); field.value = ""; })}
          />
          <Show when={serious().length > 0}>
            <button
              type="button" onClick={() => { setActiveTab("state"); setPanelsOpen(true); }} aria-label={`${serious().length} problems`} title="What’s wrong"
              class="inline-flex h-8 items-center gap-1 rounded-[2px] border border-vermilion-400/45 bg-vermilion-500/15 px-2.5 font-mono text-sm text-vermilion-400 hover:bg-vermilion-500/25 max-[720px]:h-11"
            ><AlertTriangle class="h-3.5 w-3.5" />{serious().length}</button>
          </Show>
        </div>
      </header>

      <main class="relative flex min-h-0 flex-1 overflow-hidden">
        <div class="relative flex min-w-0 flex-1 overflow-hidden">
          <FlowCanvas
            flow={flow()} canvas={canvas} state={canvasState()} input={input} bindings={bindings()} problemIds={problemIds()}
            playedId={activeTab() === "playtest" && now().nodeId ? plain().home(now().nodeId!) : null}
            playedItemId={activeTab() === "playtest" ? play().lineId : null} trail={activeTab() === "playtest" ? trail() : []}
            adding={adding()} onAdd={handleAdd} onCancelAdd={() => setAdding(undefined)} onAction={perform} onDisconnect={(source) => handleLink(source, null)}
            onPortal={(source) => throughPortals([source])}
          />
          <Show when={note()}>
            {(message) => (
              <div role="status" aria-live="polite" class="absolute bottom-4 left-4 z-30 flex max-w-[420px] items-start gap-2 rounded-[2px] border border-blue-400/50 bg-ink-900/95 px-3.5 py-2 text-sm text-bone-100 shadow-2xl max-[720px]:right-4 max-[720px]:bottom-32">
                <span>{message()}</span>
                <button type="button" class="text-bone-400 hover:text-bone-100" aria-label="Dismiss" onClick={() => setNote("")}><X class="h-4 w-4" /></button>
              </div>
            )}
          </Show>
        </div>

        <Show when={!panelsOpen()}>
          <button type="button" onClick={() => setPanelsOpen(true)} class="mobile-inspector-toggle">
            <SlidersHorizontal class="h-4 w-4" /> {activeTab() === "inspector" ? editLabel() : activeTab() === "playtest" ? "Playtest" : "State"}
          </button>
        </Show>
        <Show when={panelsOpen()}><button type="button" aria-label="Close panels" onClick={() => setPanelsOpen(false)} class="mobile-inspector-backdrop" /></Show>
        <aside class={`workspace-sidebar z-20 flex h-full w-[440px] shrink-0 flex-col border-l border-bone-300/18 bg-ink-900 ${panelsOpen() ? "mobile-inspector-open" : ""}`}>
          <Tabs value={activeTab()} onValueChange={(value) => setActiveTab(value as SidebarTab)}>
            <TabsList aria-label="Editor panels" variant="line" class="grid h-12 min-h-12 w-full shrink-0 grid-cols-3 rounded-none border-b border-bone-300/16 bg-ink-950 p-0">
              <For each={TABS}>
                {({ value, icon: Icon, label }) => <TabsTrigger value={value} class={TAB}><Icon class="h-3.5 w-3.5" /> {label ?? editLabel()}</TabsTrigger>}
              </For>
            </TabsList>
          </Tabs>
          <div role="tabpanel" class="min-h-0 flex-1 overflow-hidden">
            <button type="button" aria-label="Collapse panels" onClick={() => setPanelsOpen(false)} class="mobile-inspector-close"><X class="h-4 w-4" aria-hidden="true" /></button>
            <Show when={activeTab() === "inspector"}>
              <FlowInspector
                flow={flow()} node={selectedNode()} isStart={selectedId() === START_ID} selectedCount={selection().length}
                onChange={(id, change, field) => sketch.change((flow) => ({ ...flow, nodes: flow.nodes.map((node) => (node.id === id ? change(node) : node)) }), field)}
                onLink={handleLink} onPlayFrom={playFrom} onDelete={handleDelete}
                onSelect={show} onStackMore={handleStackMore} onCut={handleCut}
                onClosePortal={(id) => { sketch.change((flow) => closePortals(flow, new Set([id]))); canvas.select(null); }}
                onDuplicate={() => insertCopies(selectedNodes(), { x: 40, y: 40 })}
                onCreateVoice={createVoice} onUpdateVoice={updateVoice} onDeleteVoice={deleteVoice}
              />
            </Show>
            <Show when={activeTab() === "playtest"}>
              <FlowPlaytest
                flow={plain().flow} play={play()} now={now()}
                onChoose={(id) => go(choose(flow(), play(), id))} onProceed={() => perform("continueConversation")}
                onAnswer={(succeeded) => go(answer(flow(), play(), succeeded))} onUndo={() => perform("undoChoice")}
                onAgain={(isNew) => perform(isNew ? "restartPlaytest" : "playAgain")}
                onSelect={show}
              />
            </Show>
            <Show when={activeTab() === "state"}>
              <StateAndSignalsPanel
                canWrite canWriteGame presence={[]} onPlace={() => {}}
                identifier={flow().identifier ?? ""}
                onSetIdentifier={async (identifier) => sketch.change((flow) => ({ ...flow, identifier: nameInCode(identifier) }))}
                graph={asGraph(flow())} state={play().state} signals={signals()} diagnostics={problems()}
                onCreateVariable={createVariable} onUpdateVariable={updateVariable}
                onDeleteVariable={async (id) => changeVariable(id, { deleted: "itself" })}
                onRestoreVariable={async (id) => changeVariable(id, { deleted: undefined })}
                onSetValue={(id: string, value: StateValue) => changeState((state) => setValue(state, id, value))}
                onSetLocked={(id, locked) => changeState((state) => setLocked(state, id, locked))}
                onResetValues={() => changeState((state) => ({ ...state, values: {} }))}
                onClearSignals={() => setStepped({ ...play(), log: play().log.filter(({ is }) => is !== "signal") })}
                onSelectNode={(id) => { show(id); setActiveTab("inspector"); }}
              />
            </Show>
          </div>
        </aside>
      </main>
      <InputSettings open={inputsOpen()} choices={choices()} onChange={(next) => { setChoices(next); return keepChoices(next); }} onClose={() => setInputsOpen(false)} />
    </div>
  );
}

const TABS = [
  { value: "inspector", icon: SlidersHorizontal, label: undefined },
  { value: "playtest", icon: Play, label: "Playtest" },
  { value: "state", icon: Database, label: "State" },
] as const;
