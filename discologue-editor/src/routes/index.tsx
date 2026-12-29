import {
  createEffect,
  createMemo,
  createSignal,
  onCleanup,
  onSettled,
  Show,
} from "solid-js";
import { useLocation, useNavigate } from "@solidjs/router";
import {
  AlertTriangle,
  Database,
  Download,
  FolderPlus,
  GitBranch,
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
  type GodotSignalEvent,
  type PassageNode,
  type Position,
  type ResponseOption,
  type Scene,
  type StateValue,
  MAX_LABEL_LENGTH,
  newStoredId,
  usable,
} from "~/domain/schema";
import { EMPTY_GRAPH } from "~/domain/seed";
import { computeAutoLayout, estimateNodeHeight, NODE_WIDTH } from "~/domain/layout";
import { createDialogueRuntime } from "~/domain/runtime";
import { GraphCanvas, type Viewport } from "~/components/GraphCanvas";
import { InspectorPanel } from "~/components/InspectorPanel";
import { PlaytestPanel, type TranscriptEntry } from "~/components/PlaytestPanel";
import { StateAndSignalsPanel } from "~/components/StateAndSignalsPanel";
import { ExportModal } from "~/components/ExportModal";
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
import { loginUrl, useAccount } from "~/lib/account";
import { recordRecentConversation } from "~/lib/recents";

type SidebarTab = "inspector" | "playtest" | "state";
type ThemePreference = "system" | "light" | "dark";

export default function Home() {
  const { account, profile, freshToken } = useAccount();
  const location = useLocation();
  const navigate = useNavigate();
  const runtime = createDialogueRuntime([]);

  const [conversation, setConversation] = createSignal<ConversationState>({ phase: "loading" });
  const opened = createMemo(() => {
    const current = conversation();
    return current.phase === "open" ? current : undefined;
  });
  const graph = createMemo(() => opened()?.graph ?? EMPTY_GRAPH);
  const canEdit = createMemo(() => opened()?.canEdit ?? false);
  const canWriteGame = createMemo(() => opened()?.info.gameAccess.tag === "Write");

  const [selectedNodeId, setSelectedNodeId] = createSignal<string | null>(null);
  const [selectedNodeIds, setSelectedNodeIds] = createSignal<string[]>([]);
  const [activeTab, setActiveTab] = createSignal<SidebarTab>("inspector");
  const [mobileInspectorOpen, setMobileInspectorOpen] = createSignal(false);
  const [viewport, setViewport] = createSignal<Viewport>({ x: 56, y: 120, zoom: 0.56 });

  // Playtest & Effect runtime state
  const [kvState, setKvState] = createSignal<Record<string, StateValue>>({});
  const [signalLog, setSignalLog] = createSignal<ReadonlyArray<GodotSignalEvent>>([]);
  const [playtestNodeId, setPlaytestNodeId] = createSignal<string | null>(null);
  const [transcript, setTranscript] = createSignal<ReadonlyArray<TranscriptEntry>>([]);
  const [lastTraversedEdge, setLastTraversedEdge] = createSignal<{
    nodeId: string;
    optionId: string;
  } | null>(null);
  const [toastSignal, setToastSignal] = createSignal<GodotSignalEvent | null>(null);

  // Export modal state
  const [exportOpen, setExportOpen] = createSignal(false);
  const [exportJson, setExportJson] = createSignal("");
  const [themePreference, setThemePreference] = createSignal<ThemePreference>("system");
  /** What's wrong with the connection. */
  const [problem, setProblem] = createSignal("");
  const [note, setNote] = createSignal("");
  const [presence, setPresence] = createSignal<ReadonlyArray<Presence>>([]);
  const presenceByPassage = createMemo(() => {
    const byPassage: Record<string, Presence[]> = {};
    for (const each of presence()) if (each.subject === "passage") (byPassage[each.id] ??= []).push(each);
    return byPassage;
  });

  let canvasFrameRef: HTMLDivElement | undefined;
  let toastTimer: number | undefined;
  let noteTimer: number | undefined;

  onCleanup(() => {
    session?.close();
    void runtime.dispose();
    // Also runs on the server, where there's no window.
    clearTimeout(toastTimer);
    clearTimeout(noteTimer);
  });

  const showNote = (message: string) => {
    setNote(message);
    window.clearTimeout(noteTimer);
    noteTimer = window.setTimeout(() => setNote(""), 7000);
  };

  const select = (id: string | null) => {
    setSelectedNodeId(id);
    setSelectedNodeIds(id ? [id] : []);
  };

  const conversationParam = createMemo(() => {
    const raw = new URLSearchParams(location.search).get("conversationId") ?? "";
    return /^\d+$/.test(raw) ? raw : "";
  });
  let session: ConversationSession | undefined;
  let latestProfile: Profile = {};

  // Before connecting, so that the connection starts with it.
  createEffect(profile, (current) => {
    latestProfile = current;
    session?.setProfile(current);
  });

  const showNothing = () => {
    select(null);
    setPlaytestNodeId(null);
    setTranscript([]);
    setPresence([]);
    setExportOpen(false);
  };

  createEffect(
    () => [account(), conversationParam()] as const,
    ([current, conversationId]) => {
      session?.close();
      session = undefined;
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
        setProblem("Could not confirm your sign-in. Reload the page to try again.");
        return;
      }
      let last: ConversationState = { phase: "loading" };
      session = openConversation(
        {
          ...server,
          token: current.token,
          freshToken,
          conversationId: BigInt(conversationId),
          profile: latestProfile,
        },
        {
          changed: (next) => {
            setConversation(next);
            if (next.phase !== "open") {
              showNothing();
            } else {
              if (last.phase !== "open") {
                select(next.graph.startNodeId);
                setPlaytestNodeId(next.graph.startNodeId);
                requestAnimationFrame(() => fitView(next.graph));
              }
              if (last.phase !== "open" || last.info !== next.info) remember(next.info);
            }
            last = next;
          },
          presence: setPresence,
          note: showNote,
          error: setProblem,
        },
      );
    },
  );

  // State Variables may change at any time, also by others.
  createEffect(
    () => graph().stateVariables,
    (variables) => { void runtime.syncVariables(variables).then(setKvState); },
  );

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

  const fitView = (targetGraph?: ConversationGraph) => {
    const g = targetGraph ?? graph();
    if (g.nodes.length === 0 || !canvasFrameRef) return;

    const rect = canvasFrameRef.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;

    for (const n of g.nodes) {
      minX = Math.min(minX, n.position.x);
      minY = Math.min(minY, n.position.y);
      maxX = Math.max(maxX, n.position.x + NODE_WIDTH);
      maxY = Math.max(maxY, n.position.y + estimateNodeHeight(n));
    }

    const pad = 56;
    const contentW = Math.max(100, maxX - minX);
    const contentH = Math.max(100, maxY - minY);
    const zoom = Math.min(
      1.05,
      Math.max(0.26, Math.min((rect.width - pad * 2) / contentW, (rect.height - pad * 2) / contentH))
    );
    const x = (rect.width - contentW * zoom) / 2 - minX * zoom;
    const y = (rect.height - contentH * zoom) / 2 - minY * zoom - 10;
    setViewport({ x, y, zoom });
  };

  onSettled(() => {
    const savedTheme = localStorage.getItem("discologue-theme");
    if (savedTheme === "light" || savedTheme === "dark") setThemePreference(savedTheme);
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const syncSystemTheme = () => {
      if (themePreference() === "system") {
        document.documentElement.classList.toggle("dark", media.matches);
      }
    };
    media.addEventListener("change", syncSystemTheme);
    requestAnimationFrame(() => requestAnimationFrame(() => fitView()));
    const fitTimer = window.setTimeout(() => fitView(), 220);

    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target instanceof HTMLElement ? e.target : null;
      const isEditing =
        target?.tagName === "INPUT" ||
        target?.tagName === "TEXTAREA" ||
        target?.tagName === "SELECT" ||
        target?.isContentEditable;

      if (e.key === "Escape") {
        setExportOpen(false);
        return;
      }

      const key = e.key.toLowerCase();
      if ((e.metaKey || e.ctrlKey) && (key === "z" || (key === "y" && e.ctrlKey))) {
        // Forms that are only saved when the person says so leave it to the browser until then.
        if (isEditing && target?.closest("[data-own-undo]")) return;
        e.preventDefault();
        if (e.shiftKey || key === "y") session?.redo();
        else session?.undo();
        return;
      }

      if (isEditing) return;

      if (e.key.toLowerCase() === "f") {
        fitView();
      } else if (e.key === "Delete" || e.key === "Backspace") {
        const id = selectedNodeId();
        if (id) handleDeleteNode(id);
      }
    };

    // The browser then asks whether to leave anyway.
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (!opened() || opened()!.saving === "saved") return;
      session?.flush();
      e.preventDefault();
    };
    const onHidden = () => { if (document.hidden) session?.flush(); };

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("beforeunload", onBeforeUnload);
    document.addEventListener("visibilitychange", onHidden);
    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload);
      document.removeEventListener("visibilitychange", onHidden);
      window.clearTimeout(fitTimer);
      window.removeEventListener("keydown", onKeyDown);
      media.removeEventListener("change", syncSystemTheme);
    };
  });

  const cycleTheme = () => {
    const next: ThemePreference = themePreference() === "system"
      ? "light"
      : themePreference() === "light" ? "dark" : "system";
    setThemePreference(next);
    if (next === "system") {
      localStorage.removeItem("discologue-theme");
      document.documentElement.classList.toggle("dark", window.matchMedia("(prefers-color-scheme: dark)").matches);
    } else {
      localStorage.setItem("discologue-theme", next);
      document.documentElement.classList.toggle("dark", next === "dark");
    }
  };

  // Node & spline mutations
  const changeNodes = (update: (nodes: Scene["nodes"]) => Scene["nodes"]) =>
    session?.change((scene) => ({ ...scene, nodes: update(scene.nodes) }));

  const handleUpdateNode = (nodeId: string, updater: (node: PassageNode) => PassageNode) =>
    changeNodes((nodes) => nodes.map((node) => (node.id === nodeId ? updater(node) : node)));

  const handleMoveNodes = (positions: Map<string, Position>) =>
    changeNodes((nodes) => nodes.map((node) => {
      const position = positions.get(node.id);
      return position ? { ...node, position } : node;
    }));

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

  const handleAddNode = () => {
    const rect = canvasFrameRef?.getBoundingClientRect();
    const vp = viewport();
    const centerWorld = rect
      ? {
          x: (rect.width / 2 - vp.x) / vp.zoom - NODE_WIDTH / 2 + (Math.random() - 0.5) * 80,
          y: (rect.height / 2 - vp.y) / vp.zoom - 90 + (Math.random() - 0.5) * 80,
        }
      : { x: 240, y: 240 };
    handleCreateNodeAt({
      x: Math.round(centerWorld.x),
      y: Math.round(centerWorld.y),
    });
  };

  const handleDuplicateNode = (nodeId: string) => {
    const original = graph().nodes.find((n) => n.id === nodeId);
    if (!original || !canEdit()) return;
    const copy: PassageNode = {
      ...structuredClone(original),
      id: newStoredId(),
      title: `${original.title} (copy)`,
      position: { x: original.position.x + 48, y: original.position.y + 48 },
      options: original.options.map((o) => ({
        ...structuredClone(o),
        id: newStoredId(),
      })),
    };
    changeNodes((nodes) => [...nodes, copy]);
    select(copy.id);
  };

  const handleDeleteNode = (nodeId: string) => {
    if (!canEdit()) return;
    const { startNodeId } = graph();
    if (nodeId === startNodeId) {
      showNote("This Passage is the Entry Point. Set another one as the Entry Point before deleting it.");
      return;
    }
    changeNodes((nodes) => nodes.filter((node) => node.id !== nodeId));
    if (selectedNodeId() === nodeId) select(startNodeId);
    if (playtestNodeId() === nodeId) setPlaytestNodeId(startNodeId);
  };

  const handleLink = (sourceNodeId: string, optionId: string, targetId: string | null) =>
    handleUpdateNode(sourceNodeId, (node) => ({
      ...node,
      options: node.options.map((option) => (option.id === optionId ? { ...option, targetId } : option)),
    }));

  const handleConnect = (sourceNodeId: string, optionId: string, targetNodeId: string) => {
    if (sourceNodeId !== targetNodeId) handleLink(sourceNodeId, optionId, targetNodeId);
  };

  const handleSetStartNode = (nodeId: string) => session?.change((scene) => ({ ...scene, startNodeId: nodeId }));

  const handleAutoLayout = () => {
    session?.change((scene) => computeAutoLayout(scene));
    requestAnimationFrame(() => fitView());
  };

  // Playtest actions backed by Effect ManagedRuntime
  const startPlaytestFrom = async (nodeId: string) => {
    const reset = await runtime.resetSession(graph().stateVariables);
    setKvState(reset.state);
    setSignalLog(reset.log);
    setTranscript([]);
    setLastTraversedEdge(null);
    setPlaytestNodeId(nodeId);
    select(nodeId);
    setActiveTab("playtest");
  };

  const handleRestartPlaytest = () => {
    void startPlaytestFrom(graph().startNodeId);
  };

  const handlePlayAgain = async () => {
    setKvState(await runtime.revisit());
    setTranscript([]);
    setLastTraversedEdge(null);
    setPlaytestNodeId(graph().startNodeId);
    select(graph().startNodeId);
  };

  const handleChooseOption = async (node: PassageNode, option: ResponseOption) => {
    const voice = graph().voices.find((s) => s.id === node.voiceId);
    const result = await runtime.executeOption(node.id, option);

    setKvState(result.nextState);
    setSignalLog(result.nextLog);
    setLastTraversedEdge({ nodeId: node.id, optionId: option.id });
    setTranscript((prev) => [
      ...prev,
      {
        nodeId: node.id,
        voiceName: voice?.name ?? "No Voice",
        voiceAccent: voice?.color ?? "#d4b054",
        text: node.text,
        chosenText: option.text,
      },
    ]);
    setPlaytestNodeId(result.nextNodeId);
    if (result.nextNodeId) select(result.nextNodeId);

    if (result.emittedSignals.length > 0) {
      setToastSignal(result.emittedSignals[result.emittedSignals.length - 1]);
      if (toastTimer) window.clearTimeout(toastTimer);
      toastTimer = window.setTimeout(() => setToastSignal(null), 3200);
    }
  };

  const handleSetValue = async (variableId: string, value: StateValue) => {
    setKvState(await runtime.setValue(variableId, value));
  };

  /** For what's saved straight away. The forms show the message when it fails. */
  const defining = () => {
    if (!session) throw new Error("The Conversation isn't open.");
    return session;
  };

  const handleClearSignals = async () => {
    await runtime.clearSignals();
    setSignalLog([]);
  };

  const handleExport = async () => {
    const encoded = await runtime.encodeGraphJson(graph());
    setExportJson(encoded);
    setExportOpen(true);
  };

  return (
    <div class="flex h-screen w-screen flex-col overflow-hidden bg-ink-950 text-bone-100">
      {/* Top Archival Toolbar */}
      <header class="z-30 flex h-14 shrink-0 items-center justify-between gap-4 border-b border-bone-300/14 bg-ink-900/95 px-4 backdrop-blur">
        <div class="flex min-w-0 items-center gap-3">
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
            class="min-w-[140px] max-w-[280px] rounded-[2px] border border-transparent bg-transparent px-1.5 py-0.5 font-serif text-[19px] font-medium text-bone-100 outline-none transition hover:border-bone-300/20 focus:border-brass-400/60 focus:bg-ink-950"
            aria-label="Conversation name"
            title="Renames the Conversation everywhere"
          />

          {/* Subtle future version control badge */}
          <span
            class="hidden shrink-0 items-center gap-1 rounded-[2px] border border-bone-300/18 bg-ink-950/75 px-2 py-0.5 font-mono text-sm text-bone-300 lg:inline-flex"
            title="Mock branch badge — version control planned for a future milestone"
          >
            <GitBranch class="h-3 w-3 text-brass-400" />
            main · draft · r12
          </span>

          <Show when={opened()?.info.access.tag === "Read"}>
            <span
              class="shrink-0 rounded-[2px] border border-intellect-400/45 bg-intellect-400/15 px-2 py-0.5 font-mono text-sm text-intellect-400"
              title="You can look around, playtest and export, but not change anything"
            >
              Read only
            </span>
          </Show>
          <SaveStatus conversation={opened()} />
        </div>

        {/* Right Toolbar Controls */}
        <div class="flex shrink-0 items-center gap-1.5">
          <Button variant="ghost" size="icon-sm" class="text-bone-200 hover:bg-ink-750 hover:text-bone-100" onClick={cycleTheme} aria-label={`Theme: ${themePreference()}. Activate to switch theme.`} title={`Theme: ${themePreference()}`}>
            {themePreference() === "system" ? <Monitor class="h-3.5 w-3.5" /> : themePreference() === "dark" ? <Moon class="h-3.5 w-3.5" /> : <Sun class="h-3.5 w-3.5" />}
          </Button>
          <div class="flex items-center rounded-[2px] border border-bone-300/18 bg-ink-950/70">
            <button
              type="button"
              disabled={!opened()?.canUndo}
              onClick={() => session?.undo()}
              class="flex h-8 w-8 items-center justify-center text-bone-200 transition hover:text-bone-100 disabled:opacity-35"
              title="Undo (Ctrl/Cmd+Z)"
              aria-label="Undo"
            >
              <Undo2 class="h-3.5 w-3.5" />
            </button>
            <span class="h-4 w-px bg-bone-300/15" />
            <button
              type="button"
              disabled={!opened()?.canRedo}
              onClick={() => session?.redo()}
              class="flex h-8 w-8 items-center justify-center text-bone-200 transition hover:text-bone-100 disabled:opacity-35"
              title="Redo (Ctrl/Cmd+Shift+Z)"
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
            onClick={handleExport}
            class="inline-flex h-8 items-center gap-1.5 rounded-[2px] border border-bone-300/20 bg-ink-850 px-3 font-mono text-sm text-bone-100 transition hover:border-brass-400/60"
          >
            <Download class="h-3.5 w-3.5" />
            <span class="hidden sm:inline">Export</span>
          </button>

          <button
            type="button"
            onClick={() => {
              if (activeTab() === "playtest") {
                setActiveTab("inspector");
              } else {
                void startPlaytestFrom(playtestNodeId() ?? graph().startNodeId);
              }
            }}
            class={`inline-flex h-8 items-center gap-1.5 rounded-[2px] border px-3 font-mono text-sm font-medium transition ${
              activeTab() === "playtest"
                ? "border-brass-400/75 bg-brass-500/28 text-brass-400"
                : "border-vermilion-400/55 bg-vermilion-500/22 text-bone-100 hover:bg-vermilion-500/32"
            }`}
          >
            <Play class="h-3.5 w-3.5" />
            {activeTab() === "playtest" ? "Playing" : "Playtest"}
          </button>

          <span class="h-4 w-px bg-bone-300/20" />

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
        <div ref={canvasFrameRef} class="relative flex min-w-0 flex-1 overflow-hidden">
          <GraphCanvas
            canWrite={canEdit()}
            graph={graph()}
            presence={presenceByPassage()}
            selectedNodeId={selectedNodeId()}
            selectedNodeIds={selectedNodeIds()}
            playtestActive={activeTab() === "playtest"}
            playtestNodeId={playtestNodeId()}
            lastTraversedEdge={lastTraversedEdge()}
            diagnosticNodeIds={diagnosticNodeIds()}
            viewport={viewport()}
            onViewportChange={setViewport}
            onSelectNode={(id) => {
              select(id);
              if (id && activeTab() !== "playtest") {
                setActiveTab("inspector");
              }
            }}
            onSelectNodes={(ids) => { setSelectedNodeIds(ids); setSelectedNodeId(ids.length === 1 ? ids[0] : null); }}
            onTapNode={(id) => {
              select(id);
              if (activeTab() !== "playtest") {
                setActiveTab("inspector");
                setMobileInspectorOpen(true);
              }
            }}
            onMoveNodes={handleMoveNodes}
            onConnect={handleConnect}
            onDisconnect={(nodeId, optionId) => handleLink(nodeId, optionId, null)}
            onCreateNodeAt={handleCreateNodeAt}
            onAutoLayout={handleAutoLayout}
            onFitView={() => fitView()}
            onAddNode={handleAddNode}
          />

          <Show when={note()}>
            {(message) => (
              <div
                role="status"
                aria-live="polite"
                class="absolute bottom-4 left-4 z-30 flex max-w-[420px] items-start gap-2 rounded-[2px] border border-intellect-400/50 bg-ink-900/95 px-3.5 py-2 text-sm text-bone-100 shadow-2xl backdrop-blur"
              >
                <span>{message()}</span>
                <button type="button" class="text-bone-400 hover:text-bone-100" aria-label="Dismiss" onClick={() => setNote("")}>
                  <X class="h-4 w-4" />
                </button>
              </div>
            )}
          </Show>

          {/* Live Godot Signal Toast */}
          <Show when={toastSignal()}>
            {(sig) => (
              <div
                role="status"
                aria-live="polite"
                class="pointer-events-none absolute top-4 right-4 z-30 flex items-center gap-2 rounded-[2px] border border-brass-400/55 bg-ink-900/95 px-3.5 py-2 shadow-2xl backdrop-blur"
              >
                <Radio class="h-4 w-4 text-brass-400" />
                <div class="font-mono text-sm">
                  <span class="text-bone-300">godot signal · </span>
                  <span class="font-medium text-brass-400">{sig().signalName}</span>
                </div>
              </div>
            )}
          </Show>
        </div>

        {/* Right Docked Sidebar */}
        <Show when={!mobileInspectorOpen()}>
          <button
            type="button"
            onClick={() => setMobileInspectorOpen(true)}
            class="mobile-inspector-toggle"
          >
            <SlidersHorizontal class="h-4 w-4" /> Passage inspector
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
              Passage
            </TabsTrigger>
            <TabsTrigger value="playtest" class="h-full rounded-none border-b-2 py-0 font-mono text-sm tracking-[0.06em] text-bone-400 uppercase hover:text-bone-100 data-[selected]:border-vermilion-400 data-[selected]:bg-ink-900 data-[selected]:text-vermilion-400">
              <Play class="h-3.5 w-3.5" />
              Playtest
            </TabsTrigger>
            <TabsTrigger value="state" class="h-full rounded-none border-b-2 py-0 font-mono text-sm tracking-[0.06em] text-bone-400 uppercase hover:text-bone-100 data-[selected]:border-intellect-400 data-[selected]:bg-ink-900 data-[selected]:text-intellect-400">
              <Database class="h-3.5 w-3.5" />
              State
              <Show when={signalLog().length > 0}>
                <span class="rounded-full bg-brass-500/25 px-1.5 font-mono text-sm text-brass-400">
                  {signalLog().length}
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
                graph={graph()}
                selectedNodeCount={selectedNodeIds().length}
                node={selectedNodeIds().length === 1 ? selectedNode() : undefined}
                onUpdateNode={handleUpdateNode}
                onSetStartNode={handleSetStartNode}
                onDuplicateNode={handleDuplicateNode}
                onDeleteNode={handleDeleteNode}
                canWriteGame={canWriteGame()}
                onCreateVoice={async (voice) => defining().createVoice(voice)}
                onUpdateVoice={async (id, change) => defining().updateVoice(id, change)}
                onDeleteVoice={async (id) => defining().deleteVoice(id)}
                onRestoreVoice={async (id) => defining().restoreVoice(id)}
                selectedNodeId={selectedNodeIds().length === 1 ? selectedNodeId() : null}
                onRestoreNode={(id) => {
                  session?.restorePassage(id);
                  select(id);
                }}
                onSelectNode={select}
                onPlayFromNode={(id) => void startPlaytestFrom(id)}
                presence={presence()}
                onPlace={(place) => session?.setPlace(place)}
              />
            </Show>

            <Show when={activeTab() === "playtest"}>
              <PlaytestPanel
                graph={graph()}
                kvState={kvState()}
                currentNodeId={playtestNodeId()}
                transcript={transcript()}
                onChooseOption={(node, opt) => void handleChooseOption(node, opt)}
                onRestart={handleRestartPlaytest}
                onPlayAgain={() => void handlePlayAgain()}
                onJumpToStart={(id) => void startPlaytestFrom(id)}
              />
            </Show>

            <Show when={activeTab() === "state"}>
              <StateAndSignalsPanel
                canWrite={canEdit()}
                canWriteGame={canWriteGame()}
                stateVariables={graph().stateVariables}
                voices={graph().voices}
                kvState={kvState()}
                signalLog={signalLog()}
                diagnostics={diagnostics()}
                presence={presence()}
                onPlace={(place) => session?.setPlace(place)}
                onCreateVariable={async (variable) => defining().createStateVariable(variable)}
                onUpdateVariable={async (id, change) => defining().updateStateVariable(id, change)}
                onDeleteVariable={async (id) => defining().deleteStateVariable(id)}
                onRestoreVariable={async (id) => defining().restoreStateVariable(id)}
                onSetValue={(id, value) => void handleSetValue(id, value)}
                onResetSession={() => void startPlaytestFrom(graph().startNodeId)}
                onClearSignals={() => void handleClearSignals()}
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
            <span>Solid 2 · Effect 4</span>
          </div>
        </aside>
      </main>
      </Show>

      <ExportModal
        open={exportOpen()}
        title={graph().title}
        json={exportJson()}
        onClose={() => setExportOpen(false)}
      />
    </div>
  );
}
