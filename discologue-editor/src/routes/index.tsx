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
import { type GraphNode, type Position, type Scene, type StackItem, type Target, MAX_LABEL_LENGTH, START_ID, usable } from "~/domain/schema";
import { EMPTY_GRAPH } from "~/domain/seed";
import { arrange, usualHeight } from "~/domain/layout";
import { type Addable, type Source, KINDS, NEXT, addNode, copyNodes, link, nodeIn, outletsOf, removeNodes, unfolded, withPartners } from "~/domain/nodes";
import { addPortal, alongPortals, closePortals, linkToPortal } from "~/domain/portals";
import { cut, isStackable, runAround, stackMore, stackOnto, stackRuns, takeApart } from "~/domain/stacks";
import { type OpenPlaytest, createEditorRuntime } from "~/domain/runtime";
import { ExpectedError, guard, report } from "~/errors/errors";
import type { Playtest } from "~/playtest/playtest";
import { type EmittedSignal, type Look, type Playthrough, beginning } from "~/playtest/rules";
import { type Adding, GraphCanvas, itemsAbove, sourceOf } from "~/components/GraphCanvas";
import { type CanvasState, createCanvas } from "~/canvas/canvas";
import type { Action } from "~/input/actions";
import { DEFAULT_BINDINGS, isMac, titled } from "~/input/bindings";
import { type Choices, STORAGE_KEY, combine, keepChoices, readChoices } from "~/input/choices";
import { heldKeys, keyName, targetOf } from "~/input/dom";
import { createInput, type Performed } from "~/input/input";
import { InspectorPanel } from "~/components/InspectorPanel";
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
type ThemePreference = "system" | "light" | "dark";
/** Document.tsx reads it too, before anything is drawn. */
const THEME_KEY = "discologue-theme";

/**
 * What was last copied, and the Conversation it came from. Kept for as long as the page is open, and only pasted
 * back into that Conversation, as what it leads to lives there.
 */
let copied: { conversationId: bigint; nodes: ReadonlyArray<GraphNode> } | undefined;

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
    moved: (positions) => handleMove(positions),
    fits: (id, ontoId) => isStackable(nodeIn(graph(), id)) && isStackable(nodeIn(graph(), ontoId)),
    putInto: (id, onto) => {
      const index = itemsAbove(onto.cardId, onto.y);
      changeAndSelect((scene) => { const { graph, id: stackId } = stackOnto(scene, id, onto.cardId, index); return { graph, ids: [stackId] }; });
    },
    linked: (end, targetId) => handleLink(sourceOf(end), targetId),
    droppedLink: (end, position) => startAdding({ from: sourceOf(end), position: { x: Math.round(position.x), y: Math.round(position.y - 20) } }),
    wanted: (position) => startAdding({ position }),
  });
  const [canvasState, setCanvasState] = createSignal<CanvasState>(canvas.state());
  const selection = createMemo(() => canvasState().selection);
  /** What's open in the inspector: the selected Node or the start, unless several are selected. */
  const selectedNodeId = createMemo(() => (selection().length === 1 ? selection()[0] : null));
  /** Where someone is choosing what to add. */
  const [adding, setAdding] = createSignal<Adding>();
  const startAdding = (at: Adding) => { if (canEdit()) setAdding(at); };
  /** What's played, and where each of it is on the canvas. */
  const plain = createMemo(() => unfolded(graph()));
  const [activeTab, setActiveTab] = createSignal<SidebarTab>("inspector");
  const [mobileInspectorOpen, setMobileInspectorOpen] = createSignal(false);

  /** Undefined until someone uses it, as its rules are only loaded then. */
  const [playtest, setPlaytest] = createSignal<OpenPlaytest>();
  const [playtestProblem, setPlaytestProblem] = createSignal("");
  const [playthrough, setPlaythrough] = createSignal<Playthrough>(beginning(Date.now()));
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
  const trail = createMemo(() => (playing()?.trail ?? []).flatMap((source): Source[] => {
    const home = source.nodeId && plain().home(source.nodeId);
    if (!home || home === source.nodeId) return alongPortals(graph(), source);
    // Within a Stack there are no links to follow.
    const stack = nodeIn(graph(), home);
    return stack?.kind === "stack" && stack.items.at(-1)?.id === source.nodeId ? alongPortals(graph(), { nodeId: home, key: NEXT }) : [];
  }));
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
  const presenceByNode = createMemo(() => {
    const byNode: Record<string, Presence[]> = {};
    for (const each of presence()) {
      const id = each.subject === "node" ? plain().home(each.id) : each.subject === "conversation" ? START_ID : undefined;
      if (id !== undefined) (byNode[id] ??= []).push(each);
    }
    return byNode;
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
    setAdding(undefined);
    setPlaythrough(untrack(playtest)?.play((playtest) => playtest.restart) ?? beginning(Date.now()));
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
            if (last.phase !== "open") select(START_ID);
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
      // Dialogs and menus have their own keys.
      if (e.defaultPrevented || target?.closest("[role=dialog], [role=menu]")) return;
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

  // ---- Changes ----

  const change = (update: (scene: Scene) => Scene) => { if (canEdit()) session?.change(update); };
  /** Changes Nodes, and selects what came of it. */
  const changeAndSelect = (update: (scene: Scene) => { graph: Scene; ids: ReadonlyArray<string> }) => {
    let ids: ReadonlyArray<string> | undefined;
    change((scene) => {
      const next = update(scene);
      ids = next.ids;
      return next.graph;
    });
    if (ids) canvas.selectAll(ids);
  };

  const handleMove = (positions: ReadonlyMap<string, Position>) => change((scene) => ({
    ...scene,
    startPosition: positions.get(START_ID) ?? scene.startPosition,
    nodes: scene.nodes.map((node) => { const position = positions.get(node.id); return position ? { ...node, position } : node; }),
  }));
  const handleLink = (source: Source, target: Target) => change((scene) => link(scene, source, target));

  /** So that someone can go on typing. On a phone, the panels would cover what they're building. */
  const writeIn = (which: "first" | "last") => requestAnimationFrame(guard(() => {
    if (window.matchMedia("(max-width: 720px)").matches && !mobileInspectorOpen()) return;
    const fields = [...document.querySelectorAll<HTMLElement>("[role=tabpanel] textarea")];
    fields.at(which === "first" ? 0 : -1)?.focus();
  }));
  /** Portals are always as high, and new ones haven't been drawn yet. */
  const heightOf = (node: GraphNode) => (node.kind === "portal" || node.kind === "exit" ? usualHeight(node) : canvas.heightOf(node.id));

  const handleAdd = (kind: Addable) => {
    const place = adding();
    if (!place) return;
    setAdding(undefined);
    changeAndSelect((scene) => {
      const { graph: added, id } = kind === "portal"
        ? addPortal(scene, place.position, place.from, heightOf)
        : addNode(scene, kind, place.position, place.from, usable(graph().voices)[0]?.id ?? null);
      // The first one is where it starts.
      return { graph: scene.nodes.length === 0 && kind !== "portal" ? { ...added, start: id } : added, ids: [id] };
    });
    setActiveTab("inspector");
    writeIn("first");
  };
  const selectedNodes = () => { const ids = new Set(selection()); return graph().nodes.filter(({ id }) => ids.has(id)); };
  const handleDelete = () => {
    if (!canEdit()) return;
    const { line } = canvasState();
    if (line) return handleLink(sourceOf(line), null);
    const ids = new Set(selection().filter((id) => id !== START_ID));
    if (ids.size === 0) return selection().length > 0 ? showNote("The start of a Conversation can’t be deleted.") : undefined;
    change((scene) => removeNodes(scene, ids));
    select(null);
  };

  const handleTakeApart = (id: string, before?: number) =>
    changeAndSelect((scene) => (before === undefined ? takeApart(scene, id) : cut(scene, id, [before])));
  const handleStack = () => {
    if (!canEdit()) return;
    const nodes = selectedNodes();
    if (nodes.length === 1 && nodes[0].kind === "stack") return handleTakeApart(nodes[0].id);
    const ids = nodes.length === 1 ? runAround(graph(), nodes[0].id) : new Set(nodes.map(({ id }) => id));
    if (stackRuns(graph(), ids).made.length === 0) return showNote("Only Passages and Effects that lead straight to each other can be stacked.");
    changeAndSelect((scene) => { const { graph, made } = stackRuns(scene, ids); return { graph, ids: made }; });
  };
  const handleStackMore = (id: string, item: StackItem) => {
    changeAndSelect((scene) => { const { graph, id: stackId } = stackMore(scene, id, item); return { graph, ids: [stackId] }; });
    if (item.kind === "passage") writeIn("last");
  };

  /** Selected Nodes with a single way out have that go through a portal. */
  const handlePortal = () => {
    if (!canEdit()) return;
    const { line } = canvasState();
    const nodes = selectedNodes();
    const closing = new Set(nodes.filter(({ kind }) => kind === "portal" || kind === "exit").map(({ id }) => id));
    if (!line && closing.size > 0) return change((scene) => closePortals(scene, closing));
    throughPortals(line ? [sourceOf(line)]
      : selection().includes(START_ID) && nodes.length === 0 ? [{ nodeId: null, key: NEXT }]
      : nodes.flatMap((node) => { const outlets = outletsOf(node); return outlets.length === 1 ? [{ nodeId: node.id, key: outlets[0].key }] : []; }));
  };
  const throughPortals = (sources: ReadonlyArray<Source>) => {
    const through = (scene: Scene) => {
      const ids: string[] = [];
      const graph = sources.reduce((scene, source) => {
        const made = linkToPortal(scene, source, heightOf);
        if (made) ids.push(made.id);
        return made?.graph ?? scene;
      }, scene);
      return { graph, ids };
    };
    if (through(graph()).ids.length === 0) return showNote("Select a link, or nodes with a single link out of them, to have those go through portals.");
    changeAndSelect(through);
  };

  const insertCopies = (nodes: ReadonlyArray<GraphNode>, by: Position) => changeAndSelect((scene) => {
    const copies = copyNodes(nodes, scene, by);
    return { graph: { ...scene, nodes: [...scene.nodes, ...copies] }, ids: copies.map(({ id }) => id) };
  });
  const handleCopy = (said = "Copied") => {
    const conversationId = opened()?.info.conversationId;
    const chosen = new Set(selection());
    // Cutting the last portal takes its exit with it, which pasting then needs.
    const ids = said === "Cut" ? withPartners(graph(), chosen) : chosen;
    const nodes = graph().nodes.filter(({ id }) => ids.has(id));
    if (nodes.length === 0 || conversationId === undefined) return;
    copied = { conversationId, nodes };
    showNote(nodes.length === 1 ? `${said} a node.` : `${said} ${nodes.length} nodes.`);
  };
  const handleCut = () => {
    if (!canEdit() || selectedNodes().length === 0) return;
    handleCopy("Cut");
    handleDelete();
  };
  /** Copies go where the group's top left lands in free room, and keep their arrangement. */
  const handlePaste = () => {
    const conversationId = opened()?.info.conversationId;
    if (!canEdit() || !copied || conversationId === undefined) return;
    if (copied.conversationId !== conversationId) return showNote("Nodes copied from another Conversation can’t be pasted here.");
    const { nodes } = copied;
    const room = canvas.makeRoom();
    insertCopies(nodes, { x: room.x - Math.min(...nodes.map(({ position }) => position.x)), y: room.y - Math.min(...nodes.map(({ position }) => position.y)) });
  };

  const handleArrange = () => {
    change((scene) => arrange(scene, heightOf));
    // Once the Nodes are where they should be.
    requestAnimationFrame(guard(() => perform("fitView")));
  };

  const actions: Record<Action, (moment: Performed) => void> = {
    ...canvas.actions,
    undo: () => session?.undo(),
    redo: () => session?.redo(),
    cancel: () => {
      if (adding()) setAdding(undefined);
      else if (!input.cancel()) setExportOpen(false);
    },
    addNode: () => { if (canEdit()) startAdding({ position: canvas.makeRoom() }); },
    copySelected: () => handleCopy(),
    cutSelected: () => handleCut(),
    pasteCopied: () => handlePaste(),
    stackSelected: () => handleStack(),
    portalSelected: () => handlePortal(),
    deleteSelected: () => handleDelete(),
    autoLayout: () => { if (canEdit()) handleArrange(); },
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

  /** Shows a Node on the canvas, or the Stack that it's in. */
  const show = (id: string) => {
    const home = plain().home(id);
    select(home);
    canvas.reveal(home);
  };
  /** Shows where a step in the playtest led. */
  const arriveAt = (next: Playthrough, { look }: OpenPlaytest) => {
    setPlaythrough(next);
    const { nodeId } = look(next, graph());
    if (nodeId) show(nodeId);
  };

  const go = (step: (playtest: Playtest["Service"]) => Effect.Effect<Playthrough>) =>
    withPlaytest((playtest) => arriveAt(playtest.play(step), playtest));

  const openPlaytest = () => {
    setActiveTab("playtest");
    setMobileInspectorOpen(true);
  };

  const handleTestFrom = (nodeId: string) => {
    void go((playtest) => playtest.startAt(graph(), nodeId));
    openPlaytest();
  };

  let decidedAt = -Infinity;
  /** The second click of a double-click would otherwise decide something at the next one too. */
  const isDoubleClick = () => performance.now() - decidedAt < 300;
  const decide = (next: Playthrough, playtest: OpenPlaytest) => {
    decidedAt = performance.now();
    const last = playing()?.signals[0]?.id ?? 0;
    arriveAt(next, playtest);

    const signals = playtest.look(next, graph()).signals.filter(({ id }) => id > last).toReversed();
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

  const editLabel = () => (selectedNodeId() === START_ID ? "Start" : selectedNode() ? KINDS[selectedNode()!.kind].label : "Edit");
  const panelName = () => (activeTab() === "inspector" ? editLabel() : activeTab() === "playtest" ? "Playtest" : "State");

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
            presence={presenceByNode()}
            problemIds={diagnosticNodeIds()}
            playedId={activeTab() === "playtest" ? playing()?.nodeId ?? null : null}
            playedItemId={activeTab() === "playtest" ? playing()?.line?.id ?? null : null}
            trail={activeTab() === "playtest" ? trail() : []}
            adding={adding()}
            onAdd={handleAdd}
            onCancelAdd={() => setAdding(undefined)}
            canvas={canvas}
            state={canvasState()}
            input={input}
            bindings={bindings()}
            onAction={perform}
            onDisconnect={(source) => handleLink(source, null)}
            onPortal={(source) => throughPortals([source])}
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
            <SlidersHorizontal class="h-4 w-4" /> {panelName()}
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
              {editLabel()}
            </TabsTrigger>
            <TabsTrigger value="playtest" class="h-full rounded-none border-b-2 py-0 font-mono text-sm tracking-[0.06em] text-bone-400 uppercase hover:text-bone-100 data-[selected]:border-vermilion-400 data-[selected]:bg-ink-900 data-[selected]:text-vermilion-400">
              <Play class="h-3.5 w-3.5" />
              Playtest
            </TabsTrigger>
            <TabsTrigger value="state" class="h-full rounded-none border-b-2 py-0 font-mono text-sm tracking-[0.06em] text-bone-400 uppercase hover:text-bone-100 data-[selected]:border-blue-400 data-[selected]:bg-ink-900 data-[selected]:text-blue-400">
              <Database class="h-3.5 w-3.5" />
              State
              <Show when={(playing()?.signals.length ?? 0) > 0}>
                <span class="rounded-full bg-brass-500/25 px-1.5 font-mono text-sm text-brass-400">
                  {playing()?.signals.length}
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
            <Show when={activeTab() === "inspector"}>
              <InspectorPanel
                canWrite={canEdit()}
                canWriteGame={canWriteGame()}
                graph={graph()}
                bindings={bindings()}
                node={selectedNode()}
                isStart={selectedNodeId() === START_ID}
                selectedId={selectedNodeId()}
                selectedCount={selection().length}
                onChange={(id, update) => change((scene) => ({ ...scene, nodes: scene.nodes.map((node) => (node.id === id ? update(node) : node)) }))}
                onLink={handleLink}
                onSelect={show}
                onPlayFrom={handleTestFrom}
                onDuplicate={() => insertCopies(selectedNodes(), { x: 40, y: 40 })}
                onDelete={handleDelete}
                onRestore={(id) => {
                  session?.restoreNode(id);
                  select(id);
                }}
                onStackMore={handleStackMore}
                onCut={handleTakeApart}
                onClosePortal={(id) => { change((scene) => closePortals(scene, new Set([id]))); select(null); }}
                onCreateVoice={async (voice) => defining().createVoice(voice)}
                onUpdateVoice={async (id, change) => defining().updateVoice(id, change)}
                onDeleteVoice={async (id) => defining().deleteVoice(id)}
                onRestoreVoice={async (id) => defining().restoreVoice(id)}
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
                now={now()}
                canGoBack={playthrough().path.length > 0}
                onChoose={handleChoose}
                onAnswer={handleAnswer}
                onSetLocked={setLocked}
                onGoBackTo={(index) => go((playtest) => playtest.goBack(index))}
                onPlayFrom={handleTestFrom}
                onSelect={show}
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
                signals={playing()?.signals ?? []}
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
                onClearSignals={() => withPlaytest(({ play }) => setPlaythrough(play((playtest) => playtest.clearSignals(graph()))))}
                onSelectNode={(id) => {
                  show(id);
                  setActiveTab("inspector");
                }}
              />
            </Show>
          </div>

          {/* Compact footer telemetry */}
          <div class="flex shrink-0 items-center justify-between border-t border-bone-300/14 bg-ink-950/80 px-4 py-2 font-mono text-sm text-bone-400">
            <span>
              {graph().nodes.length} nodes · {usable(graph().voices).length} voices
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
