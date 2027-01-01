import { readableAccent } from "~/lib/theme";
import {
  createEffect,
  createMemo,
  createSignal,
  For,
  onCleanup,
  onSettled,
  Show,
} from "solid-js";
import {
  ArrowRight,
  Check as CheckMark,
  ClipboardPaste,
  Copy,
  Database,
  Dices,
  EyeOff,
  Filter,
  GitFork,
  LayoutGrid,
  Lock,
  Maximize2,
  Minus,
  Plus,
  Radio,
  Scissors,
  Unlink,
  X,
} from "@lucide/solid";
import {
  type ConversationGraph,
  type Outcome,
  type PassageNode,
  type Position,
  type ResponseOption,
  type Check,
  type Voice,
  NEXT,
  OTHERWISE,
  START_ID,
  buildReferences,
  goesOn,
  formatCondition,
  formatMutationSummary,
  checkHeading,
  voiceOf,
} from "~/domain/schema";
import { NODE_WIDTH, START_WIDTH, startPositionOf } from "~/domain/layout";
import type { Canvas, CanvasState, LinkEnd } from "~/canvas/canvas";
import { linkCurve, linkLoop } from "~/canvas/view";
import { guard } from "~/errors/errors";
import type { Action } from "~/input/actions";
import { type Bindings, isMac, titled, waysTo } from "~/input/bindings";
import { followPointers } from "~/input/dom";
import type { EditorInput } from "~/input/input";
import { LinkControls } from "./LinkControls";
import { Portrait } from "./Portrait";
import { StartCard } from "./StartCard";
import { Input } from "~/components/ui/input";
import { PresenceAvatars } from "./PresenceAvatars";
import type { Presence } from "~/backend/conversation";

interface GraphCanvasProps {
  /** Whether the person has Write. Without it, they can still look around and select. */
  canWrite: boolean;
  graph: ConversationGraph;
  /** Others editing each Passage, or the start. */
  presence: Record<string, Presence[]>;
  playtestActive: boolean;
  playtestNodeId: string | null;
  /** The last choice in the playtest, or how a Check went. Without a Response Option, that's the Passage's own. */
  lastStep?: { passageId: string; optionId?: string; succeeded?: boolean };
  diagnosticNodeIds: Set<string>;
  /** Told what's drawn and how large it is. */
  canvas: Canvas;
  state: CanvasState;
  /** Told what people do with pointers. Keys come from the whole page. */
  input: EditorInput;
  bindings: Bindings;
  /** For the buttons. */
  onAction: (action: Action) => void;
  onDisconnect: (end: LinkEnd) => void;
}

/** Where things are on a drawn Passage, from its top-left corner. */
interface Drawn {
  height: number;
  /** The dot that links arrive at. */
  inY: number;
  /** The dots that links leave from, by `dotKey`. */
  outY: Record<string, number>;
}

/** For what has no Voice to take one from. */
const NO_COLOR = "#cfc5b0";

const dotKey = (optionId = "", failure: boolean) => (failure ? `${optionId}/failure` : optionId);

export function GraphCanvas(props: GraphCanvasProps) {
  let containerRef: HTMLDivElement | undefined;
  const nodeRefs = new Map<string, HTMLDivElement>();
  const [drawn, setDrawn] = createSignal<ReadonlyMap<string, Drawn>>(new Map());
  const [hoveredEdgeKey, setHoveredEdgeKey] = createSignal<string | null>(null);
  const [editingZoom, setEditingZoom] = createSignal(false);
  const [zoomInput, setZoomInput] = createSignal("");

  const view = createMemo(() => props.state.view);
  const drag = createMemo(() => props.state.drag);
  const dragKind = createMemo(() => drag()?.kind);
  const selection = createMemo(() => props.state.selection);
  const selectedLine = createMemo(() => props.state.line);
  const selected = createMemo(() => new Set(selection()));
  /** Where dragged Passages are for now. */
  const dragged = createMemo(() => { const current = drag(); return current?.kind === "cards" ? current.positions : undefined; });
  const linking = createMemo(() => { const current = drag(); return current?.kind === "link" ? current : undefined; });
  const selectionBox = createMemo(() => {
    const current = drag();
    if (current?.kind !== "box") return undefined;
    const { x, y, zoom } = view();
    const { box } = current;
    return { left: x + box.x * zoom, top: y + box.y * zoom, width: box.width * zoom, height: box.height * zoom };
  });
  const positionOf = (node: PassageNode) => dragged()?.get(node.id) ?? node.position;
  const startAt = createMemo(() => startPositionOf(props.graph));
  const startPosition = () => dragged()?.get(START_ID) ?? startAt();

  const voiceMap = createMemo(() => {
    const map = new Map<string, Voice>();
    for (const s of props.graph.voices) map.set(s.id, s);
    return map;
  });

  const known = createMemo(() => buildReferences(props.graph));

  const nodeMap = createMemo(() => {
    const map = new Map<string, PassageNode>();
    for (const n of props.graph.nodes) map.set(n.id, n);
    return map;
  });

  const titles = createMemo(() => new Map(
    [...props.graph.nodes, ...props.graph.deletedPassages].map((passage) => [passage.id, passage.title || "Untitled Passage"]),
  ));

  // Offsets don't depend on the zoom, nor on where a card is being dragged to.
  const measure = () => {
    const next = new Map<string, Drawn>();
    for (const id of [START_ID, ...props.graph.nodes.map((node) => node.id)]) {
      const element = nodeRefs.get(id);
      if (!element?.isConnected) continue;
      const arriving = element.querySelector<HTMLElement>("[data-port=in]");
      const outY: Record<string, number> = {};
      for (const row of element.querySelectorAll<HTMLElement>("[data-option]")) {
        const outcomes = [...row.querySelectorAll<HTMLElement>("[data-outcome]")];
        for (const part of outcomes) {
          outY[dotKey(row.dataset.option!, part.dataset.outcome === "failure")] = row.offsetTop + part.offsetTop + part.offsetHeight / 2;
        }
        if (outcomes.length === 0) outY[row.dataset.option!] = row.offsetTop + row.offsetHeight / 2;
      }
      next.set(id, {
        height: element.offsetHeight, inY: arriving ? arriving.offsetTop + arriving.offsetHeight / 2 : 42, outY,
      });
    }
    if (JSON.stringify([...next]) !== JSON.stringify([...drawn()])) setDrawn(next);
  };
  let measuring: number | undefined;
  const measureSoon = () => {
    if (measuring !== undefined) return;
    measuring = requestAnimationFrame(guard(() => {
      measuring = undefined;
      measure();
    }));
  };
  const resized = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(measureSoon);
  onCleanup(() => {
    resized?.disconnect();
    if (measuring !== undefined) cancelAnimationFrame(measuring);
  });
  const keepNode = (id: string, element: HTMLDivElement) => {
    nodeRefs.set(id, element);
    resized?.observe(element);
  };
  // A change can move the dots without changing the size of the card, such as another order.
  createEffect(() => [props.graph.nodes, props.graph.openings], measureSoon);
  createEffect(() => [props.graph.nodes, startAt(), drawn()] as const, ([nodes, start, sizes]) => {
    props.canvas.show([
      { id: START_ID, position: start, height: sizes.get(START_ID)?.height, width: START_WIDTH, takesNoLinks: true },
      ...nodes.map(({ id, position }) => ({ id, position, height: sizes.get(id)?.height })),
    ]);
  });

  onSettled(() => {
    const container = containerRef!;
    const sizeUp = () => props.canvas.resize({ width: container.clientWidth, height: container.clientHeight });
    const observer = new ResizeObserver(guard(sizeUp));
    observer.observe(container);
    sizeUp();
    const unfollow = followPointers(container, props.input);
    return () => {
      observer.disconnect();
      unfollow();
    };
  });

  // Compute all active splines
  const edges = createMemo(() => {
    const sizes = drawn();
    const list: Array<{
      key: string;
      from: LinkEnd;
      /** Only when a Check decides whether it's followed. */
      outcome?: "success" | "failure";
      start: Position;
      end: Position;
      path: string;
      mid: Position;
      color: string;
      isSelected: boolean;
      isActiveTraversed: boolean;
      isHovered: boolean;
    }> = [];

    const nodes = nodeMap();
    const voices = voiceMap();
    const picked = selected();
    const single = picked.size === 1 ? selection()[0] : undefined;
    const line = selectedLine();
    const hovered = hoveredEdgeKey();
    const traversed = props.lastStep;

    const isLine = (cardId: string, optionId: string | undefined, failure: boolean) =>
      line?.cardId === cardId && line.optionId === optionId && line.failure === failure;

    const beginnings = [...props.graph.openings ?? [], { id: OTHERWISE, targetId: props.graph.startNodeId }];
    beginnings.forEach(({ id, targetId }, idx) => {
      const target = targetId === null ? undefined : nodes.get(targetId);
      if (!target) return;
      const key = `${START_ID}::${id}`;
      const [from, to] = [startPosition(), positionOf(target)];
      const start = { x: from.x + START_WIDTH, y: from.y + (sizes.get(START_ID)?.outY[id] ?? 72 + idx * 60) };
      const end = { x: to.x, y: to.y + (sizes.get(target.id)?.inY ?? 42) };
      list.push({
        key,
        from: { cardId: START_ID, optionId: id, failure: false },
        start,
        end,
        ...linkCurve(start, end),
        color: NO_COLOR,
        isSelected: single === START_ID || single === target.id,
        isActiveTraversed: false,
        isHovered: hovered === key || isLine(START_ID, id, false),
      });
    });

    for (const node of props.graph.nodes) {
      const voice = voices.get(node.voiceId ?? "");
      const baseColor = voice?.color ?? NO_COLOR;
      let loops = 0;

      const addEdge = (optionId: string | undefined, idx: number, targetId: string | null, outcome?: "success" | "failure") => {
        const target = targetId === null ? undefined : nodes.get(targetId);
        if (!target) return;

        const failure = outcome === "failure";
        const key = `${node.id}::${dotKey(optionId, failure)}`;
        const [from, to] = [positionOf(node), positionOf(target)];
        const start = { x: from.x + NODE_WIDTH, y: from.y + (sizes.get(node.id)?.outY[dotKey(optionId, failure)] ?? 172 + idx * 42) };
        const end = { x: to.x, y: to.y + (sizes.get(target.id)?.inY ?? 42) };

        list.push({
          key,
          from: { cardId: node.id, optionId, failure },
          outcome,
          start,
          end,
          ...(target === node ? linkLoop(start, end, to.y, loops++) : linkCurve(start, end)),
          color: baseColor,
          isSelected: single === node.id || single === target.id,
          // While its Check has no result, neither has been followed.
          isActiveTraversed: traversed?.passageId === node.id && traversed.optionId === optionId &&
            (outcome === undefined || traversed.succeeded === !failure),
          isHovered: hovered === key || isLine(node.id, optionId, failure),
        });
      };

      if (node.check) {
        addEdge(undefined, -1, node.check.successTargetId ?? null, "success");
        addEdge(undefined, -1, node.check.failureTargetId ?? null, "failure");
      }
      if (goesOn(node)) addEdge(NEXT, 0, node.targetId ?? null);
      node.options.forEach(({ id, targetId, check }, idx) => {
        if (!check || check.passive) return addEdge(id, idx, targetId);
        addEdge(id, idx, targetId, "success");
        addEdge(id, idx, check.failureTargetId ?? null, "failure");
      });
    }

    return list;
  });

  /** The line of a link that's being drawn. */
  const previewCurve = createMemo(() => {
    const link = linking();
    if (!link) return null;
    const isStart = link.end.cardId === START_ID;
    const node = nodeMap().get(link.end.cardId);
    const from = isStart ? startAt() : node?.position;
    if (!from) return null;
    const start = { x: from.x + (isStart ? START_WIDTH : NODE_WIDTH), y: from.y + (drawn().get(link.end.cardId)?.outY[dotKey(link.end.optionId, link.end.failure)] ?? 180) };
    const target = link.target === undefined ? undefined : nodeMap().get(link.target);
    const end = target ? { x: target.position.x, y: target.position.y + (drawn().get(target.id)?.inY ?? 42) } : link.to;
    const line = target && target === node ? linkLoop(start, end, from.y, 0) : linkCurve(start, end);
    return { ...line, color: voiceMap().get(node?.voiceId ?? "")?.color ?? NO_COLOR, snapped: Boolean(target) };
  });

  /** So that people notice when they got hold of the other dot. */
  const outcomeLinking = () => {
    const end = linking()?.end;
    if (end?.failure) return "Failure: ";
    // Without a Response Option, that's the Passage's own Check, which succeeds.
    if (end && end.optionId === undefined) return "Success: ";
    const check = end && nodeMap().get(end.cardId)?.options.find((each) => each.id === end.optionId)?.check;
    return check && !check.passive ? "Success: " : "";
  };

  const mac = isMac();
  const hint = (action: Action) => waysTo(props.bindings, action, mac);
  const withHint = (label: string, action: Action) => titled(props.bindings, label, action, mac);
  const applyZoom = () => {
    const percent = Number(zoomInput().replace(/%/g, "").trim());
    if (percent) props.canvas.zoomTo(percent / 100);
  };

  return (
    <div
      ref={containerRef}
      class={`graph-canvas-bg relative h-full w-full flex-1 touch-none overflow-hidden select-none ${
        dragKind() === "view" ? "cursor-grabbing" : dragKind() === "link" ? "cursor-crosshair" : "cursor-default"
      }`}
      style={{
        "background-position": `0 0, ${view().x % (28 * view().zoom)}px ${view().y % (28 * view().zoom)}px`,
        "background-size": `100% 100%, ${28 * view().zoom}px ${28 * view().zoom}px`,
      }}
    >
      <Show when={selectionBox()}>
        {(box) => (
          <div
            class="pointer-events-none absolute z-40 border border-brass-400 bg-brass-400/15"
            style={{ left: `${box().left}px`, top: `${box().top}px`, width: `${box().width}px`, height: `${box().height}px` }}
          />
        )}
      </Show>
      {/* Transformed world layer */}
      <div
        data-canvas-world
        class={`absolute top-0 left-0 origin-top-left will-change-transform ${
          props.state.smooth ? "motion-safe:transition-transform motion-safe:duration-500 motion-safe:ease-out" : ""
        }`}
        style={{
          transform: `translate(${view().x}px, ${view().y}px) scale(${view().zoom})`,
          width: "1px",
          height: "1px",
        }}
      >
        {/* SVG Splines Layer */}
        <svg
          class="pointer-events-none absolute top-0 left-0 overflow-visible"
          style={{ width: "1px", height: "1px", "z-index": 2 }}
        >
          <defs>
            <filter id="spline-glow" x="-30%" y="-30%" width="160%" height="160%">
              <feGaussianBlur stdDeviation="3.5" result="blur" />
              <feMerge>
                <feMergeNode in="blur" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
          </defs>

          <For each={edges()} keyed={(edge) => edge.key}>
            {(edge) => {
              const strokeOpacity = () =>
                edge().isActiveTraversed || edge().isHovered
                  ? 1
                  : edge().isSelected
                    ? 0.9
                    : 0.48;
              const strokeWidth = () =>
                edge().isActiveTraversed ? 3.2 : edge().isHovered ? 3 : edge().isSelected ? 2.4 : 1.9;

              return (
                <g
                  onPointerEnter={() => setHoveredEdgeKey(edge().key)}
                  onPointerLeave={() =>
                    setHoveredEdgeKey((cur) => (cur === edge().key ? null : cur))
                  }
                >
                  {/* Soft ambient glow when highlighted */}
                  <Show when={edge().isActiveTraversed || edge().isHovered || edge().isSelected}>
                    <path
                      d={edge().path}
                      fill="none"
                      stroke={edge().isActiveTraversed ? "#d6b25e" : edge().color}
                      stroke-width={strokeWidth() + 5}
                      stroke-opacity={edge().isActiveTraversed ? 0.25 : 0.14}
                      stroke-linecap="round"
                    />
                  </Show>

                  {/* Visible spline */}
                  <path
                    d={edge().path}
                    fill="none"
                    stroke={edge().isActiveTraversed ? "#d6b25e" : edge().color}
                    stroke-width={strokeWidth()}
                    stroke-opacity={strokeOpacity()}
                    stroke-linecap="round"
                    class={edge().isActiveTraversed ? "spline-flow" : ""}
                    stroke-dasharray={edge().isActiveTraversed ? "9 7" : edge().outcome === "failure" ? "1 8" : undefined}
                  />

                  {/* Which outcome it's for, close to where it starts */}
                  <Show when={edge().outcome}>
                    {(outcome) => (
                      <g transform={`translate(${edge().start.x + 24}, ${edge().start.y})`} data-testid={`${outcome()}-badge`}>
                        <circle r="8" fill="var(--node-port-bg)" stroke={edge().isActiveTraversed ? "#d6b25e" : edge().color} stroke-width="1.5" />
                        <path
                          d={outcome() === "success" ? "M -3.5 0.5 L -1 3 L 3.5 -2.5" : "M -3 -3 L 3 3 M 3 -3 L -3 3"}
                          fill="none" stroke="var(--node-port-fg)" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"
                        />
                      </g>
                    )}
                  </Show>

                  {/* Small diamond/arrowhead anchor at target */}
                  <circle
                    cx={edge().end.x - 1}
                    cy={edge().end.y}
                    r={edge().isActiveTraversed || edge().isHovered ? 5 : 3.5}
                    fill={edge().isActiveTraversed ? "#d6b25e" : edge().color}
                    fill-opacity={strokeOpacity()}
                  />

                  {/* Wide invisible hit target for easy hover/detach */}
                  <path
                    d={edge().path}
                    fill="none"
                    stroke="transparent"
                    stroke-width="18"
                    class="pointer-events-auto cursor-pointer"
                    data-line={edge().from.cardId}
                    data-option={edge().from.optionId}
                    data-failure={edge().from.failure ? "" : undefined}
                  />

                  {/* Hover detach button at spline midpoint */}
                  <Show when={props.canWrite && edge().isHovered && edge().from.optionId !== OTHERWISE}>
                    <g
                      data-control
                      class="pointer-events-auto cursor-pointer"
                      transform={`translate(${edge().mid.x}, ${edge().mid.y})`}
                      onClick={() => {
                        props.onDisconnect(edge().from);
                        setHoveredEdgeKey(null);
                      }}
                    >
                      <circle
                        r="11"
                        fill="var(--node-remove-bg)"
                        stroke={edge().color}
                        stroke-width="1.5"
                      />
                      <line x1="-3.5" y1="-3.5" x2="3.5" y2="3.5" stroke="var(--node-port-fg)" stroke-width="1.6" stroke-linecap="round" />
                      <line x1="3.5" y1="-3.5" x2="-3.5" y2="3.5" stroke="var(--node-port-fg)" stroke-width="1.6" stroke-linecap="round" />
                    </g>
                  </Show>
                </g>
              );
            }}
          </For>

          {/* Active drag-to-connect spline preview */}
          <Show when={previewCurve()}>
            {(curve) => (
              <g>
                <path
                  d={curve().path}
                  fill="none"
                  stroke={curve().color}
                  stroke-width={curve().snapped ? 3 : 2.2}
                  stroke-dasharray={curve().snapped ? undefined : "7 6"}
                  stroke-opacity={0.95}
                  stroke-linecap="round"
                  filter="url(#spline-glow)"
                />
                <Show when={linking()}>
                  {(l) => (
                    <circle
                      cx={l().to.x}
                      cy={l().to.y}
                      r={curve().snapped ? 6 : 4}
                      fill={curve().color}
                    />
                  )}
                </Show>
              </g>
            )}
          </Show>
        </svg>

        <StartCard
          ref={(element) => keepNode(START_ID, element)}
          graph={props.graph}
          known={known()}
          position={startPosition()}
          isSelected={selected().has(START_ID)}
          isDragged={dragged()?.has(START_ID) ?? false}
          hasWarning={props.diagnosticNodeIds.has(START_ID)}
          canWrite={props.canWrite}
          presence={props.presence[START_ID] ?? []}
          titles={titles()}
          color={NO_COLOR}
          linkHint={hint("drawLink")}
          onDisconnect={props.onDisconnect}
        />

        {/* Passage Nodes Layer */}
        <For each={props.graph.nodes} keyed={(node) => node.id}>
          {(node) => {
            const voice = () => voiceMap().get(node().voiceId ?? "");
            const voiceName = () => `${voice()?.name ?? "No Voice"}${voice()?.deleted ? " (deleted)" : ""}`;
            const accent = () => voice()?.color ?? NO_COLOR;
            const isSelected = () => selected().has(node().id);
            const isPlaytestHere = () =>
              props.playtestActive && props.playtestNodeId === node().id;
            const isLinkTargetHover = () =>
              linking()?.target === node().id;
            const hasWarning = () => props.diagnosticNodeIds.has(node().id);
            const nodePresence = () => props.presence[node().id] ?? [];
            const titleOf = (targetId: string) => titles().get(targetId) ?? "a missing Passage";
            const isGone = (targetId: string | null | undefined) => typeof targetId === "string" && !nodeMap().has(targetId);

            /** The dot to link from, and the button that takes the link away. For the Passage itself, the Response Option is `NEXT`. Without one, it's for the Passage's own Check. */
            const linkControls = (optionId: string | undefined, name: () => string, failure: boolean, targetId: () => string | null | undefined) => (
              <LinkControls
                end={{ cardId: node().id, optionId, failure }}
                name={name()}
                targetTitle={targetId() ? titleOf(targetId()!) : undefined}
                color={accent()}
                hint={hint("drawLink")}
                isSelected={isSelected()}
                canDetach={props.canWrite}
                onDisconnect={props.onDisconnect}
              />
            );

            const effectCounts = (effects: () => ReadonlyArray<Outcome>) => {
              const count = (which: keyof Outcome) => effects().reduce((sum, outcome) => sum + outcome[which].length, 0);
              return (
                <>
                  <Show when={count("mutations")}>
                    {(total) => (
                      <span class="inline-flex shrink-0 items-center gap-0.5 text-blue-400" title="State Mutations">
                        <Database class="h-3 w-3" />{total()}
                      </span>
                    )}
                  </Show>
                  <Show when={count("signals")}>
                    {(total) => (
                      <span class="inline-flex shrink-0 items-center gap-0.5 text-brass-400" title="Signals">
                        <Radio class="h-3 w-3" />{total()}
                      </span>
                    )}
                  </Show>
                </>
              );
            };

            /** `idle` is what it says when nothing is linked, for an outcome that's fine without a link. */
            const outcomeRow = (
              optionId: string | undefined,
              owner: () => string,
              check: () => Check | undefined,
              failure: boolean,
              targetId: () => string | null | undefined,
              idle?: () => string,
            ) => {
              const effects = () => (failure ? check()?.failure : check()?.success);
              const isIdle = () => idle !== undefined && !targetId();
              return (
                <div data-outcome={failure ? "failure" : "success"} class="relative flex min-h-10 items-center gap-1.5 pr-14 pl-10 font-mono text-sm">
                  <Show when={failure} fallback={<CheckMark class="h-3.5 w-3.5 shrink-0 text-bone-100" />}>
                    <X class="h-3.5 w-3.5 shrink-0 text-bone-100" />
                  </Show>
                  <span class="shrink-0 text-bone-200">{failure ? "Failure" : "Success"}</span>
                  <span class={`min-w-0 truncate ${!isIdle() && (isGone(targetId()) || targetId() === undefined) ? "text-vermilion-400" : "text-bone-400"}`}>
                    {isGone(targetId())
                      ? `→ deleted “${titleOf(targetId()!)}”`
                      : targetId() ? `→ ${titleOf(targetId()!)}`
                      : isIdle() ? idle!()
                      : targetId() === undefined ? "→ choose a Passage" : "ends it here"}
                  </span>
                  {effectCounts(() => [effects()].flatMap((each) => each ?? []))}
                  {linkControls(optionId, () => `${owner()} ${failure ? "failure" : "success"}`, failure, targetId)}
                </div>
              );
            };

            /** What it takes, and what becomes of an option that fails it. */
            const checkChip = (check: () => Check, option?: () => ResponseOption) => {
              const isVoiceDeleted = () => voiceOf(check(), props.graph.voices)?.deleted;
              const hides = () => option?.().hideWhenUnmet;
              const passive = () => (option && check().passive ? `, otherwise ${hides() ? "hidden" : "locked"}` : "");
              return (
                <span
                  data-testid="check-chip"
                  class={`inline-flex max-w-[320px] items-center gap-1 rounded-[2px] border px-1.5 py-0.5 font-mono text-sm ${
                    isVoiceDeleted() ? "border-vermilion-400/45 bg-vermilion-500/14 text-vermilion-400" : "border-bone-200/45 bg-bone-100/[0.07] text-bone-100"
                  }`}
                  title={`${check().passive ? "Passive " : ""}Check: ${check().name}${check().onceOnly ? ", Once Only" : ""}${passive()}`}
                >
                  <Dices class="h-3.5 w-3.5 shrink-0" />
                  <span class="truncate">{checkHeading(check(), props.graph.voices)}{isVoiceDeleted() ? " (deleted)" : ""}</span>
                  <span class="shrink-0">· {check().difficulty}</span>
                  <Show when={check().onceOnly}><span class="shrink-0">· Once</span></Show>
                  <Show when={check().passive}>
                    <span class="shrink-0">· Passive</span>
                    <Show when={option}>
                      <Show when={hides()} fallback={<Lock class="h-3 w-3 shrink-0" />}><EyeOff class="h-3 w-3 shrink-0" /></Show>
                      {effectCounts(() => [check().success, check().failure])}
                    </Show>
                  </Show>
                </span>
              );
            };

            return (
              <div
                ref={(el) => keepNode(node().id, el)}
                data-node-id={node().id}
                role="button"
                tabindex={0}
                aria-label={`${node().title || "Untitled passage"} by ${voiceName()}, ${node().options.length} response${node().options.length === 1 ? "" : "s"}`}
                class={`paper-grain absolute rounded-sm transition-shadow duration-150 ${
                  dragged()?.has(node().id) ? "cursor-grabbing z-30" : "cursor-pointer"
                } ${isPlaytestHere() ? "node-playtest-active z-20" : isSelected() ? "z-20" : "z-10"}`}
                style={{
                  left: `${positionOf(node()).x}px`,
                  top: `${positionOf(node()).y}px`,
                  width: `${NODE_WIDTH}px`,
                  background: isSelected()
                    ? "linear-gradient(180deg, var(--node-selected-top) 0%, var(--node-selected-bottom) 100%)"
                    : "linear-gradient(180deg, var(--node-top) 0%, var(--node-bottom) 100%)",
                  border: isLinkTargetHover()
                    ? `1.5px solid #d6b25e`
                    : isSelected()
                      ? `1.5px solid ${accent()}`
                      : "1px solid var(--border)",
                  "box-shadow": isLinkTargetHover()
                    ? `0 0 0 4px color-mix(in srgb, var(--ring) 25%, transparent), 0 22px 44px -12px var(--node-shadow)`
                    : isSelected()
                      ? `0 0 0 1px ${accent()}55, 0 20px 44px -14px var(--node-shadow)`
                      : "0 14px 32px -12px var(--node-shadow)",
                }}
              >
                <div class="pointer-events-none absolute -right-3 -top-4 z-30">
                  <PresenceAvatars people={nodePresence()} size="md" />
                </div>
                {/* Accent spine strip on left */}
                <div
                  class="pointer-events-none absolute top-0 bottom-0 left-0 w-[3px] rounded-l-sm"
                  style={{ background: accent() }}
                />

                {/* Incoming spline input port */}
                <div
                  data-port="in"
                  class="absolute -left-[8px] top-[34px] h-4 w-4 rounded-full border-2 transition-transform"
                  style={{
                    background: isLinkTargetHover() ? "var(--ring)" : "var(--node-port-bg)",
                    "border-color": isLinkTargetHover() ? "var(--node-port-fg)" : `${accent()}cc`,
                    transform: isLinkTargetHover() ? "scale(1.35)" : "scale(1)",
                  }}
                  title="Drop a response spline here to link"
                />

                {/* Header: Portrait + Voice + Passage Title */}
                <div class="flex items-start gap-3 px-4 pt-3.5 pb-2.5">
                  <Portrait voice={voice()} size="md" />
                  <div class="min-w-0 flex-1">
                    <div class="flex items-center justify-between gap-1.5">
                      <span
                        class="truncate text-sm font-semibold tracking-[0.1em] uppercase"
                        style={{ color: readableAccent(accent()) }}
                      >
                        {voiceName()}
                      </span>
                      <div class="flex shrink-0 items-center gap-1">
                        <Show when={hasWarning()}>
                          <span
                            class="h-2.5 w-2.5 rounded-full bg-vermilion-400"
                            title="Graph validation diagnostic on this passage"
                          />
                        </Show>
                      </div>
                    </div>
                    <h3 class="mt-0.5 truncate font-sans text-[19px] font-semibold text-bone-100">
                      {node().title || "Untitled Passage"}
                    </h3>
                    <Show when={voice()?.title}>
                      <p class="mt-0.5 truncate font-mono text-sm text-bone-400">{voice()?.title}</p>
                    </Show>
                  </div>
                </div>

                {/* Its own Check, which comes before anyone sees the text */}
                <Show when={node().check}>
                  {(check) => (
                    <div
                      class={`border-t border-bone-300/12 ${
                        props.lastStep?.passageId === node().id && props.lastStep.optionId === undefined ? "bg-brass-500/14" : "bg-ink-950/45"
                      }`}
                    >
                      <div data-option="" class="group relative pt-2">
                        <div class="flex px-4">{checkChip(check)}</div>
                        {outcomeRow(undefined, () => "Check", () => node().check, false, () => check().successTargetId,
                          () => (node().options.length > 0 ? "→ then its Response Options" : "→ shows this Passage"))}
                        {outcomeRow(undefined, () => "Check", () => node().check, true, () => check().failureTargetId)}
                      </div>
                    </div>
                  )}
                </Show>

                {/* Passage Body Preview */}
                <div class="border-t border-bone-300/12 px-4 py-3">
                  <p class="line-clamp-3 font-serif text-base leading-[1.48] text-bone-200">
                    {node().text || "Empty passage…"}
                  </p>
                  <Show when={node().alternates?.length}>
                    {(count) => (
                      <p class="mt-1.5 inline-flex items-center gap-1 font-mono text-sm text-violet-400" title="Other versions of this text, for when their Condition is met">
                        <GitFork class="h-3 w-3 shrink-0" />
                        {count()} Alternate{count() === 1 ? "" : "s"}
                      </p>
                    )}
                  </Show>
                </div>

                {/* Response Options (0 or more) */}
                <div class="border-t border-bone-300/12 bg-ink-950/45 py-1.5">
                  {/* Where it goes without a choice */}
                  <Show when={goesOn(node())}>
                    <div
                      data-option={NEXT}
                      class={`group relative flex min-h-10 items-center gap-1.5 pr-14 pl-4 font-mono text-sm ${
                        props.lastStep?.passageId === node().id && props.lastStep.optionId === NEXT ? "bg-brass-500/14" : ""
                      }`}
                    >
                      <ArrowRight class="h-3.5 w-3.5 shrink-0 text-bone-100" />
                      <span class="shrink-0 text-bone-200">{node().targetId ? "Continues" : "No responses"}</span>
                      <span class={`min-w-0 truncate ${isGone(node().targetId) ? "text-vermilion-400" : "text-bone-400"}`}>
                        {isGone(node().targetId) ? `→ deleted “${titleOf(node().targetId!)}”`
                          : node().targetId ? `→ ${titleOf(node().targetId!)}`
                          : "ends it here"}
                      </span>
                      {linkControls(NEXT, () => "Next Passage", false, () => node().targetId)}
                    </div>
                  </Show>
                  <Show when={node().options.length > 0}>
                    <For each={node().options} keyed={(option) => option.id}>
                      {(option, idx) => {
                        const isTraversed = () =>
                          props.lastStep?.passageId === node().id &&
                          props.lastStep?.optionId === option().id;
                        const optionName = () => `Option ${idx() + 1}`;
                        /** The Check that decides where it leads. */
                        const active = () => (option().check?.passive ? undefined : option().check);

                        return (
                          <div
                            data-option={option().id}
                            class={`group relative transition-colors ${
                              isTraversed() ? "bg-brass-500/14" : "hover:bg-bone-100/[0.04]"
                            }`}
                          >
                            <div class="flex items-start gap-2 px-4 py-2">
                            <span
                              class="mt-0.5 shrink-0 font-mono text-sm font-medium"
                              style={{ color: readableAccent(accent()) }}
                            >
                              {idx() + 1}.
                            </span>
                            <div class="min-w-0 flex-1 pr-2">
                              <p class="line-clamp-2 text-[19px] leading-[1.38] text-bone-100">
                                {option().text || "Untitled response…"}
                              </p>
                              {/* Compact effect chips: condition + State Mutations + Signal Hooks */}
                              <Show when={isGone(option().targetId) || option().condition || option().mutations.length > 0 || option().signals.length > 0 || option().toneTag || option().check}>
                                <div class="mt-1.5 flex flex-wrap gap-1.5">
                                  <Show when={isGone(option().targetId) && !active()}>
                                    <span class="inline-flex max-w-[320px] items-center gap-1 rounded-[2px] border border-vermilion-400/45 bg-vermilion-500/14 px-1.5 py-0.5 font-mono text-sm text-vermilion-400">
                                      <Unlink class="h-3 w-3 shrink-0" />
                                      <span class="truncate">leads to deleted “{titleOf(option().targetId!)}”</span>
                                    </span>
                                  </Show>
                                  <Show when={option().condition}>
                                    <span
                                      class="inline-flex max-w-[320px] items-center gap-1 truncate rounded-[2px] border border-violet-400/40 bg-violet-400/14 px-1.5 py-0.5 font-mono text-sm text-violet-400"
                                      title={`IF ${formatCondition(option().condition, known())}, otherwise ${option().hideWhenUnmet ? "hidden" : "locked"}`}
                                    >
                                      <Show when={option().hideWhenUnmet} fallback={<Filter class="h-3 w-3 shrink-0" />}>
                                        <EyeOff class="h-3 w-3 shrink-0" />
                                      </Show>
                                      <span class="truncate">{formatCondition(option().condition, known())}</span>
                                    </span>
                                  </Show>
                                  <Show when={option().toneTag}>
                                    <span class="rounded-[2px] border border-bone-400/25 bg-ink-850 px-1.5 py-0.5 font-mono text-sm tracking-wider text-bone-200 uppercase">
                                      {option().toneTag}
                                    </span>
                                  </Show>
                                  <For each={option().mutations.slice(0, 2)} keyed={(m) => m.id}>
                                    {(m) => (
                                      <span class="inline-flex max-w-[230px] items-center gap-1 truncate rounded-[2px] border border-blue-400/35 bg-blue-400/12 px-1.5 py-0.5 font-mono text-sm text-blue-400">
                                        <Database class="h-3 w-3 shrink-0" />
                                        <span class="truncate">{formatMutationSummary(m(), known())}</span>
                                      </span>
                                    )}
                                  </For>
                                  <Show when={option().mutations.length > 2}>
                                    <span class="rounded-[2px] bg-blue-400/14 px-1.5 py-0.5 font-mono text-sm text-blue-400">
                                      +{option().mutations.length - 2}
                                    </span>
                                  </Show>
                                  <For each={option().signals.slice(0, 1)} keyed={(s) => s.id}>
                                    {(s) => (
                                      <span class="inline-flex max-w-[230px] items-center gap-1 truncate rounded-[2px] border border-brass-400/35 bg-brass-500/12 px-1.5 py-0.5 font-mono text-sm text-brass-400">
                                        <Radio class="h-3 w-3 shrink-0" />
                                        <span class="truncate">{s().name || "signal"}</span>
                                      </span>
                                    )}
                                  </For>
                                  <Show when={option().signals.length > 1}>
                                    <span class="rounded-[2px] bg-brass-500/14 px-1.5 py-0.5 font-mono text-sm text-brass-400">
                                      +{option().signals.length - 1}
                                    </span>
                                  </Show>
                                  <Show when={option().check}>{(check) => checkChip(check, option)}</Show>
                                </div>
                              </Show>
                            </div>

                            </div>

                            <Show when={active()} fallback={linkControls(option().id, optionName, false, () => option().targetId)}>
                              <div class="pb-1">
                                {outcomeRow(option().id, optionName, active, false, () => option().targetId)}
                                {outcomeRow(option().id, optionName, active, true, () => active()?.failureTargetId ?? null)}
                              </div>
                            </Show>
                          </div>
                        );
                      }}
                    </For>
                  </Show>
                </div>
              </div>
            );
          }}
        </For>
      </div>

      {/* Subtle hint pill when linking */}
      <Show when={linking()}>
        <div
          role="status"
          aria-live="polite"
          class="pointer-events-none absolute top-4 left-1/2 z-30 flex w-max max-w-[calc(100%-1.5rem)] -translate-x-1/2 items-center gap-2 rounded-sm border border-brass-400/55 bg-ink-900/95 px-3.5 py-2 font-mono text-sm text-brass-400 shadow-xl backdrop-blur"
        >
          <span>
            {outcomeLinking()}Drop onto any passage node to connect spline
          </span>
          <span class="text-bone-500">·</span>
          <span class="inline-flex items-center gap-1 text-bone-200">
            <X class="h-3.5 w-3.5 shrink-0" /> release over nothing to cancel
          </span>
        </div>
      </Show>

      {/* A way to do things with several Passages without a keyboard. */}
      <Show when={selected().size > 1 || props.state.picking}>
        <div
          role="toolbar"
          aria-label="Selection"
          data-control
          class="absolute top-4 left-1/2 z-30 flex -translate-x-1/2 items-center gap-1 rounded-sm border border-brass-400/55 bg-ink-900/95 p-1 pl-3 font-mono text-sm whitespace-nowrap text-bone-100 shadow-xl backdrop-blur"
        >
          <span role="status" class="pr-1">
            {selected().size} selected<Show when={props.state.picking}><span class="text-bone-400"> · tap to add</span></Show>
          </span>
          <Show when={props.canWrite}>
            <button
              type="button"
              class="flex h-8 items-center rounded-[2px] px-2.5 text-vermilion-400 transition hover:bg-ink-750 pointer-coarse:h-11"
              title={withHint("Delete the selected Passages", "deleteSelected")}
              onClick={() => props.onAction("deleteSelected")}
            >
              Delete
            </button>
          </Show>
          <button
            type="button"
            class="flex h-8 items-center rounded-[2px] px-2.5 text-bone-200 transition hover:bg-ink-750 hover:text-bone-100 pointer-coarse:h-11"
            onClick={() => props.onAction("clearSelection")}
          >
            Done
          </button>
        </div>
      </Show>

      {/* Subtle onboarding watermark bottom-right above toolbar */}
      <div class="pointer-events-none absolute right-4 bottom-16 z-20 hidden items-center gap-2.5 font-mono text-sm tracking-wide text-bone-400 2xl:flex">
        <span>Move the view: {hint("moveView")}</span>
        <span>·</span>
        <span>Zoom: {hint("scrollZoom")}</span>
        <span>·</span>
        <Show when={props.canWrite} fallback={<span>Read only</span>}>
          <span>Link option dots: {hint("drawLink")}</span>
          <span>·</span>
          <span>Add a Passage: {hint("createHere")}</span>
        </Show>
      </div>

      {/* Bottom-right floating canvas controls (keeps bottom-left clear for SolidStart dev badge) */}
      <div
        role="toolbar"
        aria-label="Canvas controls"
        data-control
        class="canvas-controls absolute right-4 bottom-4 z-20 flex items-center gap-1 rounded-sm border border-bone-300/20 bg-ink-900/92 p-1 shadow-2xl backdrop-blur"
      >
        <button
          type="button"
          class="flex h-8 w-8 items-center justify-center rounded-[2px] text-bone-200 transition hover:bg-ink-750 hover:text-bone-100"
          title={withHint("Zoom out", "zoomOut")}
          aria-label="Zoom out"
          onClick={() => props.onAction("zoomOut")}
        >
          <Minus class="h-4 w-4" />
        </button>
        <Show when={editingZoom()} fallback={<span class="min-w-[58px] cursor-text max-[720px]:hidden text-center font-mono text-sm text-bone-100" onDblClick={() => {
          setZoomInput(String(Math.round(view().zoom * 100)));
          setEditingZoom(true);
          requestAnimationFrame(guard(() => document.querySelector<HTMLInputElement>("[data-zoom-input]")?.select()));
        }} title="Double-click to edit zoom percentage">{Math.round(view().zoom * 100)}%</span>}>
          <Input data-zoom-input type="text" inputmode="numeric" aria-label="Zoom percentage" class="h-8 w-[58px] rounded-[2px] border-brass-400 bg-ink-800 px-1 text-center font-mono text-sm text-bone-100 outline-none" value={zoomInput()} onValueChange={(value) => setZoomInput(value)} onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Enter") { applyZoom(); setEditingZoom(false); }
            if (e.key === "Escape") setEditingZoom(false);
          }} onBlur={() => { applyZoom(); setEditingZoom(false); }} />
        </Show>
        <button
          type="button"
          class="flex h-8 w-8 items-center justify-center rounded-[2px] text-bone-200 transition hover:bg-ink-750 hover:text-bone-100"
          title={withHint("Zoom in", "zoomIn")}
          aria-label="Zoom in"
          onClick={() => props.onAction("zoomIn")}
        >
          <Plus class="h-4 w-4" />
        </button>
        <div class="mx-1 h-4 w-px bg-bone-300/20" />
        <button
          type="button"
          class="flex h-8 items-center gap-1.5 rounded-[2px] px-2.5 font-mono text-sm text-bone-200 transition hover:bg-ink-750 hover:text-bone-100"
          title={withHint("Fit everything in view", "fitView")}
          onClick={() => props.onAction("fitView")}
        >
          <Maximize2 class="h-3.5 w-3.5" />
          Fit
        </button>
        <Show when={props.canWrite}>
        <button
          type="button"
          class="flex h-8 items-center gap-1.5 rounded-[2px] px-2.5 font-mono text-sm text-bone-200 transition hover:bg-ink-750 hover:text-bone-100"
          title={withHint("Auto-arrange passages left to right", "autoLayout")}
          onClick={() => props.onAction("autoLayout")}
        >
          <LayoutGrid class="h-3.5 w-3.5" />
          Layout
        </button>
        <button
          type="button"
          disabled={selected().size === 0}
          class="flex h-8 w-8 items-center justify-center rounded-[2px] text-bone-200 transition hover:bg-ink-750 hover:text-bone-100 disabled:opacity-35"
          title={withHint("Copy the selected Passages", "copyPassages")}
          aria-label="Copy the selected Passages"
          onClick={() => props.onAction("copyPassages")}
        >
          <Copy class="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          disabled={selected().size === 0}
          class="flex h-8 w-8 items-center justify-center rounded-[2px] text-bone-200 transition hover:bg-ink-750 hover:text-bone-100 disabled:opacity-35"
          title={withHint("Cut the selected Passages", "cutPassages")}
          aria-label="Cut the selected Passages"
          onClick={() => props.onAction("cutPassages")}
        >
          <Scissors class="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          class="flex h-8 w-8 items-center justify-center rounded-[2px] text-bone-200 transition hover:bg-ink-750 hover:text-bone-100"
          title={withHint("Paste the copied Passages", "pastePassages")}
          aria-label="Paste the copied Passages"
          onClick={() => props.onAction("pastePassages")}
        >
          <ClipboardPaste class="h-3.5 w-3.5" />
        </button>
        <div class="mx-1 h-4 w-px bg-bone-300/20" />
        <button
          type="button"
          class="flex h-8 items-center gap-1.5 rounded-[2px] bg-brass-500/22 px-3 font-mono text-sm font-medium text-brass-400 transition hover:bg-brass-500/32"
          title={withHint("Add a new passage node", "addPassage")}
          onClick={() => props.onAction("addPassage")}
        >
          <Plus class="h-3.5 w-3.5" />
          Passage
        </button>
        </Show>
      </div>
    </div>
  );
}
