import {
  createEffect,
  createMemo,
  createSignal,
  onCleanup,
  onSettled,
  Show,
  untrack,
} from "solid-js";
import { useBeforeLeave, useLocation, useNavigate } from "@solidjs/router";
import { type Effect, Result } from "effect";
import {
  AlertTriangle,
  Database,
  Download,
  FolderPlus,
  Keyboard,
  MessageSquarePlus,
  Play,
  Radio,
  Redo2,
  SlidersHorizontal,
  Sun,
  Moon,
  Monitor,
  Undo2,
  Users,
  X,
} from "@lucide/solid";
import {
  type ConversationGraph,
  type Opening,
  type PassageNode,
  type Position,
  type Scene,
  MAX_LABEL_LENGTH,
  OTHERWISE,
  START_ID,
  newStoredId,
  usable,
} from "~/domain/schema";
import { EMPTY_GRAPH } from "~/domain/seed";
import { computeAutoLayout, withStartInPlace } from "~/domain/layout";
import { type OpenPlaytest, createEditorRuntime } from "~/domain/runtime";
import { ExpectedError, guard, report } from "~/errors/errors";
import type { Playtest } from "~/playtest/playtest";
import { type EmittedSignal, type Look, type Playthrough, BEGINNING } from "~/playtest/rules";
import { checkNames, copyContents, copyPassagesContents, relink } from "~/domain/checks";
import { GraphCanvas } from "~/components/GraphCanvas";
import { type CanvasState, type LinkEnd, createCanvas } from "~/canvas/canvas";
import type { Action } from "~/input/actions";
import { DEFAULT_BINDINGS, isMac, titled } from "~/input/bindings";
import { type Choices, STORAGE_KEY, combine, keepChoices, readChoices } from "~/input/choices";
import { heldKeys, keyName, targetOf } from "~/input/dom";
import { createInput, type Performed } from "~/input/input";
import { InspectorPanel } from "~/components/InspectorPanel";
import { StartPanel } from "~/components/StartPanel";
import { PlaytestPanel } from "~/components/PlaytestPanel";
import { StateAndSignalsPanel } from "~/components/StateAndSignalsPanel";
import { ExportModal } from "~/components/ExportModal";
import { InputSettings } from "~/components/InputSettings";
import { ErrorNote } from "~/components/StatusNote";
import { SaveStatus } from "~/components/SaveStatus";
import { AuthControls } from "~/components/AuthControls";
import { Tabs, TabsList, TabsTrigger } from "~/components/ui/tabs";
import { Button } from "~/components/ui/button";
import {
  openConversation,
  type ConversationInfo,
  type ConversationSession,
  type ConversationState,
  type Presence,
} from "~/backend/conversation";
import type { Profile } from "~/backend/profile";
import { server } from "~/backend/server";
import { NOT_CONFIRMED, loginUrl, useAccount } from "~/lib/account";
import { recordRecentConversation } from "~/lib/recents";
import { keepStored, readStored } from "~/lib/storage";

type SidebarTab = "inspector" | "playtest" | "state";
/** On the button that opens the panels on a phone. */
const PANEL_NAMES: Record<SidebarTab, string> = { inspector: "Passage inspector", playtest: "Playtest", state: "State" };
type ThemePreference = "system" | "light" | "dark";
/** Document.tsx reads it too, before anything is drawn. */
const THEME_KEY = "discologue-theme";

/**
 * The Passages last copied, and the Conversation they came from. Kept for as long as the page is open, and only
 * pasted back into that Conversation, as what they lead to and what leads to them lives there.
 */
let copiedPassages: { conversationId: bigint; passages: ReadonlyArray<PassageNode> } | undefined;

export default function Home() {
  const { account, profile, freshToken } = useAccount();
  const location = useLocation();
  const navigate = useNavigate();
  const runtime = createEditorRuntime();

  const [conversation, setConversation] = createSignal<ConversationState>({ phase: "loading" });
  const opened = createMemo(() => {
    const current = conversation();
    return current.phase === "open" ? current : undefined;
  });
  const graph = createMemo(() => opened()?.graph ?? EMPTY_GRAPH);
  const canEdit = createMemo(() => opened()?.canEdit ?? false);
  const canWriteGame = createMemo(() => opened()?.info.gameAccess.tag === "Write");

  const canvas = createCanvas({
    changed: (state) => setCanvasState(state),
    opened: (id) => {
      if (activeTab() === "playtest" || (id !== START_ID && !graph().nodes.some((node) => node.id === id))) return;
      setActiveTab("inspector");
      setMobileInspectorOpen(true);
    },
    moved: (positions) => handleMoveNodes(positions),
    linked: (end, targetId) => handleLink(end, targetId),
    wanted: (position) => handleCreateNodeAt(position),
  });
  const [canvasState, setCanvasState] = createSignal<CanvasState>(canvas.state());
  const selection = createMemo(() => canvasState().selection);
  /** What's open in the inspector: the selected Passage or the start, unless several are selected. */
  const selectedNodeId = createMemo(() => (selection().length === 1 ? selection()[0] : null));
  const [activeTab, setActiveTab] = createSignal<SidebarTab>("inspector");
  const [mobileInspectorOpen, setMobileInspectorOpen] = createSignal(false);

  /** Undefined until someone uses it, as its rules are only loaded then. */
  const [playtest, setPlaytest] = createSignal<OpenPlaytest>();
  const [playtestProblem, setPlaytestProblem] = createSignal("");
  const [playthrough, setPlaythrough] = createSignal<Playthrough>(BEGINNING);
  /** Follows changes to the Conversation, also by others. The rest of the editor works on if it fails. */
  const looked = createMemo((): { now?: Look; failed?: boolean } => {
    const [opened, play, script] = [playtest(), playthrough(), graph()];
    try {
      return { now: opened?.look(play, script) };
    } catch (error) {
      report(error);
      return { failed: true };
    }
  });
  const playing = () => looked().now;
  /** The last that led somewhere. */
  const lastStep = createMemo(() => playthrough().path.findLast((beat) =>
    beat.kind === "choice" || beat.kind === "proceed" || !beat.passive || (beat.optionId === undefined && !beat.succeeded)));
  /** The one that the playtest is at, or that a Check comes before. */
  const playedPassage = () => playing()?.asked?.passage ?? playing()?.passage;
  /** The ones to show for a moment. */
  const [emitted, setEmitted] = createSignal<ReadonlyArray<EmittedSignal>>([]);

  // Export modal state
  const [exportOpen, setExportOpen] = createSignal(false);
  const [exportJson, setExportJson] = createSignal("");
  const [themePreference, setThemePreference] = createSignal<ThemePreference>("system");
  const [inputsOpen, setInputsOpen] = createSignal(false);
  const [choices, setChoices] = createSignal<Choices>({});
  const bindings = createMemo(() => combine(choices()));
  const withHint = (label: string, action: Action) => titled(bindings(), label, action, isMac());
  /** What's wrong with the connection. */
  const [problem, setProblem] = createSignal("");
  const [note, setNote] = createSignal("");
  const [presence, setPresence] = createSignal<ReadonlyArray<Presence>>([]);
  const presenceByPassage = createMemo(() => {
    const byPassage: Record<string, Presence[]> = {};
    for (const each of presence()) {
      const id = each.subject === "passage" ? each.id : each.subject === "conversation" ? START_ID : undefined;
      if (id !== undefined) (byPassage[id] ??= []).push(each);
    }
    return byPassage;
  });

  let toastTimer: number | undefined;
  let noteTimer: number | undefined;

  onCleanup(() => {
    disconnect();
    void runtime.dispose();
    // Also runs on the server, where there's no window.
    clearTimeout(toastTimer);
    clearTimeout(noteTimer);
  });

  const showNote = (message: string) => {
    setNote(message);
    window.clearTimeout(noteTimer);
    noteTimer = window.setTimeout(guard(() => setNote("")), 7000);
  };

  const select = canvas.select;
  createEffect(canEdit, (may) => { canvas.setMayEdit(may); });

  const conversationParam = createMemo(() => {
    const raw = new URLSearchParams(location.search).get("conversationId") ?? "";
    return /^\d+$/.test(raw) ? raw : "";
  });
  let session: ConversationSession | undefined;
  let openings = 0;
  const disconnect = () => {
    openings++;
    session?.close();
    session = undefined;
  };

  let leavings = 0;
  useBeforeLeave((leave) => {
    const turn = ++leavings;
    if (!session || !opened()?.unsaved) return;
    leave.preventDefault();
    // The browser has gone back or forward already. The router returns from there, which takes a moment.
    const returned = typeof leave.to === "number" &&
      new Promise((resolve) => window.addEventListener("popstate", resolve, { once: true }));
    guard(async (session: ConversationSession) => {
      const outcome = await session.settle();
      await returned;
      // They're on their way somewhere else by now.
      if (turn !== leavings) return;
      // The note says what was refused, and is only here.
      if (outcome === "refused") return;
      // There's nothing to ask about either when they have just lost Access.
      if (outcome === "saved" || !opened()?.unsaved || window.confirm("Your last changes aren’t saved yet. If you leave now, you’ll lose them.")) leave.retry(true);
    })(session);
  });
  let latestProfile: Profile = {};

  // Before connecting, so that the connection starts with it.
  createEffect(profile, (current) => {
    latestProfile = current;
    session?.setProfile(current);
  });

  const showNothing = () => {
    canvas.reset();
    untrack(playtest)?.play((playtest) => playtest.restart);
    setPlaythrough(BEGINNING);
    setEmitted([]);
    setPresence([]);
    setExportOpen(false);
  };

  createEffect(
    () => [account(), conversationParam()] as const,
    ([current, conversationId]) => {
      disconnect();
      showNothing();
      setConversation({ phase: "loading" });
      setProblem("");
      if (current.status === "loading") return;
      if (current.status === "signed-out") {
        navigate(loginUrl(conversationId ? `/editor?conversationId=${conversationId}` : "/"), { replace: true });
        return;
      }
      if (!conversationId) {
        navigate("/", { replace: true });
        return;
      }
      if (current.status === "failed") {
        setProblem(NOT_CONFIRMED);
        return;
      }
      void open(BigInt(conversationId), openings);
    },
  );

  const open = async (conversationId: bigint, turn: number) => {
    const token = await freshToken().catch(report);
    // The page was left, or shows another Conversation by now.
    if (turn !== openings) return;
    if (!token) return setProblem(NOT_CONFIRMED);
    let last: ConversationState = { phase: "loading" };
    session = openConversation(
      {
        ...server,
        token,
        freshToken,
        conversationId,
        profile: latestProfile,
      },
      {
        changed: (next) => {
          setConversation(next);
          if (next.phase !== "open") {
            showNothing();
          } else {
            if (last.phase !== "open") select(next.graph.startNodeId);
            if (last.phase !== "open" || last.info !== next.info) remember(next.info);
          }
          last = next;
        },
        presence: setPresence,
        note: showNote,
        error: setProblem,
      },
    );
  };

  const remember = (info: ConversationInfo) =>
    recordRecentConversation({
      conversationId: String(info.conversationId),
      gameId: String(info.gameId),
      teamId: String(info.teamId),
      name: info.name,
    });

  // Live Effect GraphValidator diagnostics
  const diagnostics = createMemo(() => runtime.validateGraph(graph()));
  const diagnosticNodeIds = createMemo(() => {
    const ids = new Set<string>();
    for (const d of diagnostics()) {
      if (d.nodeId && (d.severity === "error" || d.severity === "warning")) {
        ids.add(d.nodeId);
      }
    }
    return ids;
  });

  const errorCount = createMemo(
    () => diagnostics().filter((d) => d.severity === "error" || d.severity === "warning").length
  );

  const selectedNode = createMemo(() =>
    selectedNodeId()
      ? graph().nodes.find((n) => n.id === selectedNodeId())
      : undefined
  );

  onSettled(() => {
    const savedTheme = readStored(THEME_KEY);
    if (savedTheme === "light" || savedTheme === "dark") setThemePreference(savedTheme);
    setChoices(readChoices());
    // Another tab changed them.
    const onStorage = guard((e: StorageEvent) => {
      if (e.key === STORAGE_KEY || e.key === null) setChoices(readChoices());
    });
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const syncSystemTheme = guard(() => {
      if (themePreference() === "system") {
        document.documentElement.classList.toggle("dark", media.matches);
      }
    });
    media.addEventListener("change", syncSystemTheme);
    const onKeyDown = guard((e: KeyboardEvent) => {
      const target = e.target instanceof HTMLElement ? e.target : undefined;
      // Dialogs have their own keys.
      if (target?.closest("[role=dialog]")) return;
      // The arrows go from one tab to the next.
      if (e.key.startsWith("Arrow") && target?.closest("[role=tablist]")) return;
      const held = heldKeys(e);
      // Copying, cutting and pasting in a text field are about the text, and so is copying or cutting text that's selected elsewhere.
      const copyingText = /^[cx]$/i.test(e.key) && window.getSelection()?.toString();
      if (held.mod && /^[cvx]$/i.test(e.key) && (target?.closest("input, textarea, select, [contenteditable]") || copyingText)) return;
      if (target?.closest("input, textarea, select, [contenteditable]")) {
        // Everything else is typing. Forms that are only saved when the person says so also undo by
        // themselves until then.
        if (e.key !== "Escape" && (!held.mod || target.closest("[data-own-undo]"))) return;
      }
      const on = targetOf(e.target);
      // Space and Enter press the button that has the focus.
      if (!on && (e.key === " " || e.key === "Enter")) return;
      if (input.keyDown(keyName(e), held, on, e.repeat)) e.preventDefault();
    });
    const onKeyUp = guard((e: KeyboardEvent) => input.keyUp(keyName(e), heldKeys(e)));

    // The browser then asks whether to leave anyway.
    const onBeforeUnload = guard((e: BeforeUnloadEvent) => {
      if (!opened()?.unsaved) return;
      session?.flush();
      e.preventDefault();
    });
    const onHidden = guard(() => { if (document.hidden) session?.flush(); });
    const onBlur = guard(input.reset);

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    window.addEventListener("storage", onStorage);
    window.addEventListener("beforeunload", onBeforeUnload);
    document.addEventListener("visibilitychange", onHidden);
    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload);
      document.removeEventListener("visibilitychange", onHidden);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("storage", onStorage);
      media.removeEventListener("change", syncSystemTheme);
    };
  });

  const cycleTheme = () => {
    const next: ThemePreference = themePreference() === "system"
      ? "light"
      : themePreference() === "light" ? "dark" : "system";
    setThemePreference(next);
    keepStored(THEME_KEY, next === "system" ? null : next);
    if (next === "system") {
      document.documentElement.classList.toggle("dark", window.matchMedia("(prefers-color-scheme: dark)").matches);
    } else {
      document.documentElement.classList.toggle("dark", next === "dark");
    }
  };

  // Node & spline mutations
  const changeNodes = (update: (nodes: Scene["nodes"]) => Scene["nodes"]) =>
    session?.change((scene) => ({ ...scene, nodes: update(scene.nodes) }));

  const handleUpdateNode = (nodeId: string, updater: (node: PassageNode) => PassageNode) =>
    changeNodes((nodes) => nodes.map((node) => (node.id === nodeId ? updater(node) : node)));

  const handleMoveNodes = (positions: ReadonlyMap<string, Position>) =>
    session?.change((scene) => {
      const { startPosition, ...rest } = positions.has(scene.startNodeId) || positions.has(START_ID) ? withStartInPlace(scene) : scene;
      return {
        ...rest,
        startPosition: positions.get(START_ID) ?? startPosition,
        nodes: scene.nodes.map((node) => {
          const position = positions.get(node.id);
          return position ? { ...node, position } : node;
        }),
      };
    });

  const handleCreateNodeAt = (pos: Position) => {
    if (!canEdit()) return;
    const g = graph();
    const newNode: PassageNode = {
      id: newStoredId(),
      title: `Passage ${g.nodes.length + 1}`,
      voiceId: usable(g.voices)[0]?.id ?? null,
      text: "",
      position: pos,
      options: [],
    };
    changeNodes((nodes) => [...nodes, newNode]);
    select(newNode.id);
    setActiveTab("inspector");
  };

  const COPY = " (copy)";
  const copyTitle = (title: string) => `${[...title].slice(0, MAX_LABEL_LENGTH - COPY.length).join("")}${COPY}`;
  const handleDuplicateNode = (nodeId: string) => {
    const original = graph().nodes.find((n) => n.id === nodeId);
    if (!original || !canEdit()) return;
    const id = newStoredId();
    const copy: PassageNode = {
      ...structuredClone(original),
      id,
      title: copyTitle(original.title),
      position: { x: original.position.x + 48, y: original.position.y + 48 },
      ...copyContents(original, id, checkNames(graph().nodes)),
    };
    changeNodes((nodes) => [...nodes, copy]);
    select(copy.id);
  };

  const handleCopyNodes = (nodeIds: ReadonlyArray<string>, said = "Copied") => {
    const ids = new Set(nodeIds);
    const passages = graph().nodes.filter((node) => ids.has(node.id));
    const conversationId = opened()?.info.conversationId;
    if (passages.length === 0 || conversationId === undefined) return;
    copiedPassages = { conversationId, passages: structuredClone(passages) };
    showNote(passages.length === 1 ? `${said} a Passage.` : `${said} ${passages.length} Passages.`);
  };

  /** Copies, then deletes, which keeps the Entry Point and the start as deleting does. */
  const handleCutNodes = (nodeIds: ReadonlyArray<string>) => {
    if (!canEdit()) return;
    handleCopyNodes(nodeIds, "Cut");
    handleDeleteNodes(nodeIds);
  };

  /** Copies go where the group's top left lands in free room, and keep their arrangement. */
  const handlePasteNodes = () => {
    const copied = copiedPassages;
    const conversationId = opened()?.info.conversationId;
    if (!canEdit() || !copied || conversationId === undefined) return;
    if (copied.conversationId !== conversationId) {
      showNote("Passages copied from another Conversation can’t be pasted here.");
      return;
    }
    const { passages } = copied;
    const copyIds = new Map(passages.map((node) => [node.id, newStoredId()]));
    const contents = copyPassagesContents(passages, copyIds, checkNames(graph().nodes));
    const [left, top] = [Math.min(...passages.map((node) => node.position.x)), Math.min(...passages.map((node) => node.position.y))];
    const room = canvas.makeRoom();
    const pasted: PassageNode[] = passages.map((original, i) => ({
      ...structuredClone(original),
      id: copyIds.get(original.id)!,
      title: copyTitle(original.title),
      position: { x: room.x + original.position.x - left, y: room.y + original.position.y - top },
      ...contents[i],
    }));
    changeNodes((nodes) => [...nodes, ...pasted]);
    canvas.selectAll(pasted.map((node) => node.id));
  };

  const handleDeleteNodes = (nodeIds: ReadonlyArray<string>) => {
    if (!canEdit()) return;
    const { startNodeId, nodes } = graph();
    const doomed = new Set(nodeIds.filter((id) => id !== startNodeId && nodes.some((node) => node.id === id)));
    if (nodeIds.includes(startNodeId)) {
      showNote(doomed.size > 0
        ? "The Entry Point stays. Set another Passage as the Entry Point before deleting it."
        : "This Passage is the Entry Point. Set another one as the Entry Point before deleting it.");
    }
    else if (nodeIds.includes(START_ID)) showNote("The start of a Conversation can’t be deleted.");
    if (doomed.size === 0) return;
    changeNodes((all) => all.filter((node) => !doomed.has(node.id)));
    if (selection().some((id) => doomed.has(id))) select(startNodeId);
  };

  const handleSetStartNode = (nodeId: string) =>
    session?.change((scene) => ({ ...withStartInPlace(scene), startNodeId: nodeId }));

  const handleChangeOpenings = (change: (openings: ReadonlyArray<Opening>) => ReadonlyArray<Opening>) =>
    session?.change((scene) => {
      const openings = change(scene.openings ?? []);
      return { ...scene, openings: openings.length > 0 ? openings : undefined };
    });

  const handleLink = (end: LinkEnd, targetId: string | null) => {
    if (end.cardId !== START_ID) return handleUpdateNode(end.cardId, (node) => relink(node, end, targetId));
    if (end.optionId !== OTHERWISE) {
      return handleChangeOpenings((openings) => openings.map((opening) => (opening.id === end.optionId ? { ...opening, targetId } : opening)));
    }
    if (targetId !== null) handleSetStartNode(targetId);
  };

  const handleAutoLayout = () => {
    session?.change((scene) => computeAutoLayout(scene, canvas.heightOf));
    // Once the Passages are where they should be.
    requestAnimationFrame(guard(() => perform("fitView")));
  };

  const actions: Record<Action, (moment: Performed) => void> = {
    ...canvas.actions,
    undo: () => session?.undo(),
    redo: () => session?.redo(),
    cancel: () => { if (!input.cancel()) setExportOpen(false); },
    addPassage: () => { if (canEdit()) handleCreateNodeAt(canvas.makeRoom()); },
    copyPassages: () => handleCopyNodes(selection()),
    cutPassages: () => handleCutNodes(selection()),
    pastePassages: () => handlePasteNodes(),
    stackSelected: () => {},
    portalSelected: () => {},
    deleteSelected: () => handleDeleteNodes(selection()),
    autoLayout: () => { if (canEdit()) handleAutoLayout(); },
    togglePlaytest: () => {
      // On a phone, the panels may be closed.
      const visible = mobileInspectorOpen() || !window.matchMedia("(max-width: 720px)").matches;
      if (activeTab() === "playtest" && visible) setActiveTab("inspector");
      else openPlaytest();
    },
    undoChoice: () => go((playtest) => playtest.goBack()),
    continueConversation: () => go((playtest) => playtest.proceed(graph())),
    playAgain: () => go((playtest) => playtest.startAgain(graph())),
    restartPlaytest: () => go((playtest) => playtest.restart),
  };
  const input = createInput(DEFAULT_BINDINGS, guard((action, moment) => actions[action](moment)));
  createEffect(bindings, input.rebind);
  /** For buttons, which aren't anywhere on the canvas. */
  const perform = (action: Action) => {
    const nowhere = { x: 0, y: 0 };
    actions[action]({ phase: "once", at: nowhere, from: nowhere, by: nowhere, scale: 1, on: { on: "background" } });
  };

  // ---- Playtest ----

  let opening: Promise<OpenPlaytest | undefined> | undefined;
  /** Undefined when it can't be loaded, after saying so. */
  const loadPlaytest = async () => {
    const problem = "The playtest couldn’t be loaded. Check your connection, or reload the page.";
    setPlaytestProblem("");
    try {
      const opened = await runtime.openPlaytest();
      setPlaytest(() => opened);
      // It could still cover the panel on a phone.
      if (untrack(note) === problem) setNote("");
      return opened;
    } catch {
      setPlaytestProblem(problem);
      showNote(problem);
    } finally {
      opening = undefined;
    }
  };
  /** Does something with the playtest, once it's there. */
  const withPlaytest = async (work: (playtest: OpenPlaytest) => void) => {
    const asked = openings;
    const ready = untrack(playtest) ?? await (opening ??= loadPlaytest());
    // Someone may have gone to another Conversation meanwhile.
    if (ready && openings === asked) work(ready);
  };
  createEffect(activeTab, (tab) => { if (tab === "playtest") void withPlaytest(() => {}); });

  /** Shows the Passage that a step in the playtest led to, or that a Check comes before. */
  const arriveAt = (next: Playthrough, { look }: OpenPlaytest) => {
    setPlaythrough(next);
    const { asked, passage: current } = look(next, graph());
    const passage = asked?.passage ?? current;
    if (!passage) return;
    select(passage.id);
    canvas.reveal(passage.id);
  };

  const go = (step: (playtest: Playtest["Service"]) => Effect.Effect<Playthrough>) =>
    withPlaytest((playtest) => arriveAt(playtest.play(step), playtest));

  const openPlaytest = () => {
    setActiveTab("playtest");
    setMobileInspectorOpen(true);
  };

  const handleTestFrom = (passageId: string) => {
    void go((playtest) => playtest.startAt(graph(), passageId));
    openPlaytest();
  };

  let decidedAt = -Infinity;
  /** The second click of a double-click would otherwise decide something at the next Passage too. */
  const isDoubleClick = () => performance.now() - decidedAt < 300;
  const decide = (next: Playthrough, playtest: OpenPlaytest) => {
    decidedAt = performance.now();
    arriveAt(next, playtest);

    const signals = next.path.at(-1)!.emitted;
    if (signals.length > 0) {
      setEmitted(signals);
      window.clearTimeout(toastTimer);
      toastTimer = window.setTimeout(guard(() => setEmitted([])), 3200);
    }
  };

  const handleChoose = (optionId: string) => withPlaytest((playtest) => {
    if (isDoubleClick()) return;
    const result = playtest.tryPlay((playtest) => playtest.choose(graph(), optionId));
    if (Result.isSuccess(result)) return decide(result.success, playtest);
    showNote(result.failure._tag === "OptionUnavailable"
      ? `This answer isn't available: ${result.failure.reason}`
      : "This answer isn't there anymore.");
  });

  const handleAnswer = (checkId: string, succeeded: boolean) => withPlaytest((playtest) => {
    if (isDoubleClick()) return;
    const result = playtest.tryPlay((playtest) => playtest.answer(graph(), checkId, succeeded));
    if (Result.isSuccess(result)) decide(result.success, playtest);
    else showNote("This Check isn't there anymore.");
  });

  const setLocked = (checkId: string, locked: boolean) =>
    withPlaytest(({ play }) => setPlaythrough(play((playtest) => playtest.setLocked(graph(), checkId, locked))));

  /** For what's saved straight away. The forms show the message when it fails. */
  const defining = () => {
    if (!session) throw new ExpectedError("The Conversation isn't open.");
    return session;
  };

  const handleExport = async () => {
    const encoded = await runtime.encodeGraphJson(graph());
    setExportJson(encoded);
    setExportOpen(true);
  };

  const inputsButton = (shown: string) => (
    <Button variant="ghost" size="icon-sm" class={`text-bone-200 hover:bg-ink-750 hover:text-bone-100 ${shown}`} onClick={() => setInputsOpen(true)} aria-label="Keys, clicks and gestures" title="Keys, clicks and gestures">
      <Keyboard class="h-3.5 w-3.5" />
    </Button>
  );

  return (
    <div class="flex h-dvh w-screen flex-col overflow-hidden bg-ink-950 text-bone-100">
      {/* Top Archival Toolbar */}
      <header class="z-30 flex h-14 shrink-0 items-center justify-between gap-4 border-b border-bone-300/14 bg-ink-900/95 px-4 backdrop-blur max-[720px]:h-auto max-[720px]:flex-wrap max-[720px]:gap-2 max-[720px]:px-2 max-[720px]:py-2">
        <div class="flex min-w-0 items-center gap-3 max-[720px]:w-full max-[720px]:gap-2">
          {/* Wordmark */}
          <a href="/" class="flex shrink-0 items-center gap-2 transition hover:opacity-85" title="Recent conversations">
            <span class="flex h-6 w-6 items-center justify-center rounded-[2px] border border-brass-400/50 bg-brass-500/15 font-serif text-sm font-semibold text-brass-400">
              D
            </span>
            <span class="hidden font-mono text-sm font-semibold tracking-[0.18em] text-bone-200 uppercase sm:inline">
              Discologue
            </span>
          </a>

          <span class="h-4 w-px bg-bone-300/20" />

          {/* Editable scene title */}
          <input
            type="text"
            value={graph().title}
            readonly={!canEdit()}
            maxlength={MAX_LABEL_LENGTH}
            onInput={(e) => {
              // Empty is only on the way to another name.
              const title = e.currentTarget.value;
              if (title.trim()) session?.change((scene) => ({ ...scene, title }));
            }}
            onBlur={(e) => {
              const title = graph().title.trim();
              e.currentTarget.value = title;
              session?.change((scene) => ({ ...scene, title }));
            }}
            class="min-w-[140px] max-w-[280px] rounded-[2px] max-[720px]:min-w-0 max-[720px]:flex-1 border border-transparent bg-transparent px-1.5 py-0.5 font-serif text-[19px] font-medium text-bone-100 outline-none transition hover:border-bone-300/20 focus:border-brass-400/60 focus:bg-ink-950"
            aria-label="Conversation name"
            title="Renames the Conversation everywhere"
          />

          <Show when={opened()?.info.access.tag === "Read"}>
            <span
              class="shrink-0 rounded-[2px] border border-blue-400/45 bg-blue-400/15 px-2 py-0.5 font-mono text-sm text-blue-400"
              title="You can look around, playtest and export, but not change anything"
            >
              Read only
            </span>
          </Show>
          <SaveStatus conversation={opened()} />
          {/* On a phone, there's no room for it below. */}
          {inputsButton("min-[721px]:hidden max-[720px]:ml-auto max-[720px]:size-11")}
        </div>

        {/* Right Toolbar Controls */}
        <div class="flex shrink-0 items-center gap-1.5 max-[720px]:w-full max-[720px]:justify-between max-[720px]:gap-1">
          <Button variant="ghost" size="icon-sm" class="text-bone-200 hover:bg-ink-750 hover:text-bone-100" onClick={cycleTheme} aria-label={`Theme: ${themePreference()}. Activate to switch theme.`} title={`Theme: ${themePreference()}`}>
            {themePreference() === "system" ? <Monitor class="h-3.5 w-3.5" /> : themePreference() === "dark" ? <Moon class="h-3.5 w-3.5" /> : <Sun class="h-3.5 w-3.5" />}
          </Button>
          {inputsButton("max-[720px]:hidden")}
          <div class="flex items-center rounded-[2px] border border-bone-300/18 bg-ink-950/70">
            <button
              type="button"
              disabled={!opened()?.canUndo}
              onClick={() => perform("undo")}
              class="flex h-8 w-8 items-center justify-center text-bone-200 transition hover:text-bone-100 disabled:opacity-35"
              title={withHint("Undo", "undo")}
              aria-label="Undo"
            >
              <Undo2 class="h-3.5 w-3.5" />
            </button>
            <span class="h-4 w-px bg-bone-300/15" />
            <button
              type="button"
              disabled={!opened()?.canRedo}
              onClick={() => perform("redo")}
              class="flex h-8 w-8 items-center justify-center text-bone-200 transition hover:text-bone-100 disabled:opacity-35"
              title={withHint("Redo", "redo")}
              aria-label="Redo"
            >
              <Redo2 class="h-3.5 w-3.5" />
            </button>
          </div>

          <Show when={errorCount() > 0}>
            <button
              type="button"
              onClick={() => setActiveTab("state")}
              class="inline-flex h-8 items-center gap-1 rounded-[2px] border border-vermilion-400/45 bg-vermilion-500/15 px-2.5 font-mono text-sm text-vermilion-400 transition hover:bg-vermilion-500/25"
              title="Inspect graph validation diagnostics"
              aria-label={`${errorCount()} validation diagnostics`}
            >
              <AlertTriangle class="h-3.5 w-3.5" />
              {errorCount()}
            </button>
          </Show>

          <button
            type="button"
            onClick={guard(handleExport)}
            aria-label="Export"
            class="inline-flex h-8 items-center gap-1.5 rounded-[2px] border border-bone-300/20 bg-ink-850 px-3 max-[720px]:px-2 font-mono text-sm text-bone-100 transition hover:border-brass-400/60"
          >
            <Download class="h-3.5 w-3.5" />
            <span class="hidden min-[900px]:inline">Export</span>
          </button>

          <button
            type="button"
            onClick={() => perform("togglePlaytest")}
            title={withHint("Open or close the playtest", "togglePlaytest")}
            class={`inline-flex h-8 items-center gap-1.5 rounded-[2px] border px-3 max-[720px]:px-2 font-mono text-sm font-medium transition ${
              activeTab() === "playtest"
                ? "border-brass-400/75 bg-brass-500/28 text-brass-400"
                : "border-vermilion-400/55 bg-vermilion-500/22 text-bone-100 hover:bg-vermilion-500/32"
            }`}
          >
            <Play class="h-3.5 w-3.5" />
            {activeTab() === "playtest" ? "Playing" : "Playtest"}
          </button>

          <span class="h-4 w-px bg-bone-300/20 max-[720px]:hidden" />

          <div class="hidden items-center gap-1 md:flex">
            <a
              href="/games/new"
              class="inline-flex h-8 items-center gap-1 rounded-[2px] border border-bone-300/18 bg-ink-950/70 px-2 font-mono text-xs text-bone-200 transition hover:border-brass-400/60 hover:text-bone-100"
              title="Create game"
              aria-label="Create game"
            >
              <FolderPlus class="h-3.5 w-3.5" />
            </a>
            <a
              href="/teams/new"
              class="inline-flex h-8 items-center gap-1 rounded-[2px] border border-bone-300/18 bg-ink-950/70 px-2 font-mono text-xs text-bone-200 transition hover:border-brass-400/60 hover:text-bone-100"
              title="Create team"
              aria-label="Create team"
            >
              <Users class="h-3.5 w-3.5" />
            </a>
            <a
              href="/conversations/new"
              class="inline-flex h-8 items-center gap-1 rounded-[2px] border border-bone-300/18 bg-ink-950/70 px-2 font-mono text-xs text-bone-200 transition hover:border-brass-400/60 hover:text-bone-100"
              title="Create conversation"
              aria-label="Create conversation"
            >
              <MessageSquarePlus class="h-3.5 w-3.5" />
            </a>
          </div>

          <AuthControls />
        </div>
      </header>
      <Show when={problem() || (conversation().phase === "loading" ? "Connecting to SpacetimeDB…" : "")}>
        {(message) => (
        <div class="shrink-0 border-b border-brass-400/30 bg-brass-500/10 px-4 py-2 font-mono text-xs text-brass-300" role="status">
          {message()}
        </div>
        )}
      </Show>

      {/* Main Split Workspace */}
      <Show
        when={conversation().phase !== "shut"}
        fallback={
          <main class="graph-canvas-bg flex min-h-0 flex-1 flex-col items-center justify-center gap-4 px-6 text-center">
            <p class="font-serif text-xl text-bone-100" role="alert">
              This Conversation doesn’t exist or you don’t have access to it.
            </p>
            <a
              href="/"
              class="inline-flex h-9 items-center rounded-[2px] border border-bone-300/20 bg-ink-850 px-4 font-mono text-xs text-bone-100 transition hover:border-brass-400/60"
            >
              Go to your conversations
            </a>
          </main>
        }
      >
      <main class="relative flex min-h-0 flex-1 overflow-hidden">
        {/* Graph Canvas */}
        <div class="relative flex min-w-0 flex-1 overflow-hidden">
          <GraphCanvas
            canWrite={canEdit()}
            graph={graph()}
            presence={presenceByPassage()}
            playtestActive={activeTab() === "playtest"}
            playtestNodeId={playedPassage()?.id ?? null}
            lastStep={lastStep()}
            diagnosticNodeIds={diagnosticNodeIds()}
            canvas={canvas}
            state={canvasState()}
            input={input}
            bindings={bindings()}
            onAction={perform}
            onDisconnect={(end) => handleLink(end, null)}
          />

          <Show when={note()}>
            {(message) => (
              <div
                role="status"
                aria-live="polite"
                class="absolute bottom-4 left-4 z-30 flex max-w-[420px] max-[720px]:right-4 max-[720px]:bottom-32 items-start gap-2 rounded-[2px] border border-blue-400/50 bg-ink-900/95 px-3.5 py-2 text-sm text-bone-100 shadow-2xl backdrop-blur"
              >
                <span>{message()}</span>
                <button type="button" class="text-bone-400 hover:text-bone-100" aria-label="Dismiss" onClick={() => setNote("")}>
                  <X class="h-4 w-4" />
                </button>
              </div>
            )}
          </Show>

          {/* Live Godot Signal Toast */}
          <Show when={emitted().length > 0}>
            <div
              role="status"
              aria-live="polite"
              class="pointer-events-none absolute top-4 right-4 z-30 flex items-center gap-2 rounded-[2px] border border-brass-400/55 bg-ink-900/95 px-3.5 py-2 shadow-2xl backdrop-blur"
            >
              <Radio class="h-4 w-4 text-brass-400" />
              <div class="font-mono text-sm">
                <span class="text-bone-300">godot signal · </span>
                <span class="font-medium text-brass-400">{emitted().map((signal) => signal.name).join(", ")}</span>
              </div>
            </div>
          </Show>
        </div>

        {/* Right Docked Sidebar */}
        <Show when={!mobileInspectorOpen()}>
          <button
            type="button"
            onClick={() => setMobileInspectorOpen(true)}
            class="mobile-inspector-toggle"
          >
            <SlidersHorizontal class="h-4 w-4" /> {activeTab() === "inspector" && selectedNodeId() === START_ID ? "Start" : PANEL_NAMES[activeTab()]}
          </button>
        </Show>
        <Show when={mobileInspectorOpen()}>
          <button
            type="button"
            aria-label="Close inspector"
            onClick={() => setMobileInspectorOpen(false)}
            class="mobile-inspector-backdrop"
          />
        </Show>
        <aside class={`workspace-sidebar z-20 flex h-full w-[510px] shrink-0 flex-col border-l border-bone-300/18 bg-ink-900 ${mobileInspectorOpen() ? "mobile-inspector-open" : ""}`}>
          {/* Tab Bar */}
          <Tabs value={activeTab()} onValueChange={(value) => setActiveTab(value as SidebarTab)}>
          <TabsList aria-label="Editor panels" variant="line" class="h-12 min-h-12 w-full shrink-0 grid grid-cols-3 rounded-none border-b border-bone-300/16 bg-ink-950 p-0">
            <TabsTrigger value="inspector" class="h-full rounded-none border-b-2 py-0 font-mono text-sm tracking-[0.06em] text-bone-400 uppercase hover:text-bone-100 data-[selected]:border-brass-400 data-[selected]:bg-ink-900 data-[selected]:text-brass-400">
              <SlidersHorizontal class="h-3.5 w-3.5" />
              {selectedNodeId() === START_ID ? "Start" : "Passage"}
            </TabsTrigger>
            <TabsTrigger value="playtest" class="h-full rounded-none border-b-2 py-0 font-mono text-sm tracking-[0.06em] text-bone-400 uppercase hover:text-bone-100 data-[selected]:border-vermilion-400 data-[selected]:bg-ink-900 data-[selected]:text-vermilion-400">
              <Play class="h-3.5 w-3.5" />
              Playtest
            </TabsTrigger>
            <TabsTrigger value="state" class="h-full rounded-none border-b-2 py-0 font-mono text-sm tracking-[0.06em] text-bone-400 uppercase hover:text-bone-100 data-[selected]:border-blue-400 data-[selected]:bg-ink-900 data-[selected]:text-blue-400">
              <Database class="h-3.5 w-3.5" />
              State
              <Show when={playthrough().signals.length > 0}>
                <span class="rounded-full bg-brass-500/25 px-1.5 font-mono text-sm text-brass-400">
                  {playthrough().signals.length}
                </span>
              </Show>
            </TabsTrigger>
          </TabsList>
          </Tabs>

          {/* Active Sidebar View */}
          <div role="tabpanel" class="min-h-0 flex-1 overflow-hidden">
            <button
              type="button"
              aria-label="Collapse inspector"
              onClick={() => setMobileInspectorOpen(false)}
              class="mobile-inspector-close"
            ><X class="h-4 w-4" aria-hidden="true" /></button>
            <Show when={activeTab() === "inspector" && selectedNodeId() === START_ID}>
              <StartPanel
                canWrite={canEdit()}
                graph={graph()}
                onChangeOpenings={handleChangeOpenings}
                onSetStartNode={handleSetStartNode}
                onSelectNode={select}
                presence={presence()}
                onPlace={(place) => session?.setPlace(place)}
              />
            </Show>
            <Show when={activeTab() === "inspector" && selectedNodeId() !== START_ID}>
              <InspectorPanel
                canWrite={canEdit()}
                graph={graph()}
                bindings={bindings()}
                selectedNodeCount={selection().length}
                node={selectedNode()}
                onUpdateNode={handleUpdateNode}
                onSetStartNode={handleSetStartNode}
                onDuplicateNode={handleDuplicateNode}
                onDeleteNode={(id) => handleDeleteNodes([id])}
                canWriteGame={canWriteGame()}
                onCreateVoice={async (voice) => defining().createVoice(voice)}
                onUpdateVoice={async (id, change) => defining().updateVoice(id, change)}
                onDeleteVoice={async (id) => defining().deleteVoice(id)}
                onRestoreVoice={async (id) => defining().restoreVoice(id)}
                selectedNodeId={selectedNodeId()}
                onRestoreNode={(id) => {
                  session?.restorePassage(id);
                  select(id);
                }}
                onSelectNode={select}
                onPlayFromNode={handleTestFrom}
                presence={presence()}
                onPlace={(place) => session?.setPlace(place)}
              />
            </Show>

            <Show when={activeTab() === "playtest"}>
              <Show when={playing()} fallback={
                <div class="space-y-3 p-5 text-sm">
                  <Show when={looked().failed}>
                    <ErrorNote message="This Conversation can’t be played as it is now. The rest of the editor still works." />
                  </Show>
                  <Show when={playtestProblem()} fallback={<Show when={!looked().failed}><p role="status" class="text-bone-300">Loading the playtest…</p></Show>}>
                    {(problem) => <>
                      <ErrorNote message={problem()} />
                      <Button variant="outline" onClick={() => withPlaytest(() => {})}>Try again</Button>
                    </>}
                  </Show>
                </div>
              }>
              {(now) => <PlaytestPanel
                graph={graph()}
                path={playthrough().path}
                now={now()}
                onChoose={handleChoose}
                onAnswer={handleAnswer}
                onSetLocked={setLocked}
                onGoBackTo={(index) => go((playtest) => playtest.goBack(index))}
                onJump={handleTestFrom}
                onAction={perform}
                bindings={bindings()}
              />}
              </Show>
            </Show>

            <Show when={activeTab() === "state"}>
              <StateAndSignalsPanel
                canWrite={canEdit()}
                canWriteGame={canWriteGame()}
                identifier={graph().identifier}
                onSetIdentifier={async (identifier) => defining().setIdentifier(identifier)}
                graph={graph()}
                state={playing() ?? playthrough()}
                signals={playthrough().signals}
                diagnostics={diagnostics()}
                presence={presence()}
                onPlace={(place) => session?.setPlace(place)}
                onCreateVariable={async (variable) => defining().createStateVariable(variable)}
                onUpdateVariable={async (id, change) => defining().updateStateVariable(id, change)}
                onDeleteVariable={async (id) => defining().deleteStateVariable(id)}
                onRestoreVariable={async (id) => defining().restoreStateVariable(id)}
                onSetValue={(id, value) => withPlaytest(({ tryPlay }) => {
                  // The field then still shows what someone typed, until they type something that fits.
                  const result = tryPlay((playtest) => playtest.setValue(graph(), id, value));
                  if (Result.isSuccess(result)) setPlaythrough(result.success);
                })}
                onSetLocked={setLocked}
                onResetValues={() => withPlaytest(({ play }) => setPlaythrough(play((playtest) => playtest.resetValues(graph()))))}
                onClearSignals={() => withPlaytest(({ play }) => setPlaythrough(play((playtest) => playtest.clearSignals)))}
                onSelectNode={(id) => {
                  select(id);
                  setActiveTab("inspector");
                }}
              />
            </Show>
          </div>

          {/* Compact footer telemetry */}
          <div class="flex shrink-0 items-center justify-between border-t border-bone-300/14 bg-ink-950/80 px-4 py-2 font-mono text-sm text-bone-400">
            <span>
              {graph().nodes.length} passages · {usable(graph().voices).length} voices
            </span>
          </div>
        </aside>
      </main>
      </Show>

      <ExportModal
        open={exportOpen()}
        identifier={graph().identifier}
        json={exportJson()}
        onClose={() => setExportOpen(false)}
      />
      <InputSettings
        open={inputsOpen()}
        choices={choices()}
        onChange={(next) => {
          setChoices(next);
          return keepChoices(next);
        }}
        onClose={() => setInputsOpen(false)}
      />
    </div>
  );
}
