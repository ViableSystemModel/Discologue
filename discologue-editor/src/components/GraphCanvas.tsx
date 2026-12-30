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
  Database,
  EyeOff,
  Filter,
  Flag,
  LayoutGrid,
  Maximize2,
  Minus,
  Plus,
  Radio,
  Unlink,
  X,
} from "@lucide/solid";
import {
  type ConversationGraph,
  type PassageNode,
  type Position,
  type ResponseOption,
  type Voice,
  buildVariableMap,
  formatCondition,
  formatMutationSummary,
} from "~/domain/schema";
import { NODE_WIDTH } from "~/domain/layout";
import type { Canvas, CanvasState } from "~/canvas/canvas";
import { linkCurve } from "~/canvas/view";
import { guard } from "~/errors/errors";
import type { Action } from "~/input/actions";
import { type Bindings, describeInput } from "~/input/bindings";
import type { EditorInput, Held, Point, Target } from "~/input/input";
import { Portrait } from "./Portrait";
import { Input } from "~/components/ui/input";
import { PresenceAvatars } from "./PresenceAvatars";
import type { Presence } from "~/backend/conversation";

interface GraphCanvasProps {
  /** Whether the person has Write. Without it, they can still look around and select. */
  canWrite: boolean;
  graph: ConversationGraph;
  /** Others editing each Passage. */
  presence: Record<string, Presence[]>;
  playtestActive: boolean;
  playtestNodeId: string | null;
  /** The last one in the playtest. */
  lastChoice?: { passageId: string; optionId: string };
  diagnosticNodeIds: Set<string>;
  /** Told what's drawn and how large it is. */
  canvas: Canvas;
  state: CanvasState;
  /** Told what people do with pointers. Keys come from the whole page. */
  input: EditorInput;
  bindings: Bindings;
  /** For the buttons. */
  onAction: (action: Action) => void;
  onDisconnect: (sourceNodeId: string, optionId: string) => void;
}

/** Where things are on a drawn Passage, from its top-left corner. */
interface Drawn {
  height: number;
  /** The dot that links arrive at. */
  inY: number;
  /** The dots of its Response Options, by their ids. */
  outY: Record<string, number>;
}

/** What a pointer or the keyboard's focus is on. Nothing when it's a control of its own. */
export function targetOf(element: EventTarget | null): Target | undefined {
  if (!(element instanceof Element)) return undefined;
  const { nodeId: cardId } = element.closest<HTMLElement>("[data-node-id]")?.dataset ?? {};
  const dot = element.closest<HTMLElement>("[data-dot]");
  if (dot) return { on: "dot", cardId, optionId: dot.dataset.dot };
  if (element.closest("button, a, input, [data-control]")) return undefined;
  if (cardId !== undefined) return { on: "card", cardId };
  const line = element.closest<SVGElement>("[data-line]")?.dataset;
  if (line) return { on: "line", cardId: line.line, optionId: line.option };
  return { on: "background" };
}

export const heldKeys = (e: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean }): Held =>
  ({ mod: e.ctrlKey || e.metaKey, shift: e.shiftKey, alt: e.altKey });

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

  const voiceMap = createMemo(() => {
    const map = new Map<string, Voice>();
    for (const s of props.graph.voices) map.set(s.id, s);
    return map;
  });

  const variables = createMemo(() => buildVariableMap(props.graph));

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
    for (const node of props.graph.nodes) {
      const element = nodeRefs.get(node.id);
      if (!element?.isConnected) continue;
      const arriving = element.querySelector<HTMLElement>("[data-port=in]");
      const outY: Record<string, number> = {};
      for (const row of element.querySelectorAll<HTMLElement>("[data-option]")) {
        outY[row.dataset.option!] = row.offsetTop + row.offsetHeight / 2;
      }
      next.set(node.id, {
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
  createEffect(() => props.graph.nodes, measureSoon);
  createEffect(() => [props.graph.nodes, drawn()] as const, ([nodes, sizes]) => {
    props.canvas.show(nodes.map(({ id, position }) => ({ id, position, height: sizes.get(id)?.height })));
  });

  const pointIn = (e: { clientX: number; clientY: number }): Point => {
    const { left, top } = containerRef!.getBoundingClientRect();
    return { x: e.clientX - left, y: e.clientY - top };
  };

  onSettled(() => {
    const container = containerRef!;
    const sizeUp = () => props.canvas.resize({ width: container.clientWidth, height: container.clientHeight });
    const observer = new ResizeObserver(guard(sizeUp));
    observer.observe(container);
    sizeUp();
    const onWheel = guard((e: WheelEvent) => {
      e.preventDefault();
      // Some browsers count in lines, of which a notch of the wheel is three.
      const unit = e.deltaMode === WheelEvent.DOM_DELTA_PIXEL ? 1 : 33;
      props.input.scroll(pointIn(e), { x: e.deltaX * unit, y: e.deltaY * unit }, heldKeys(e));
    });
    container.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      observer.disconnect();
      container.removeEventListener("wheel", onWheel);
    };
  });

  const handlePointerDown = (e: PointerEvent) => {
    const on = targetOf(e.target);
    if (!on) return;
    // Follows it from here on, also outside the canvas or when what it's on goes away.
    try { containerRef?.setPointerCapture(e.pointerId); } catch { /* It's gone already. */ }
    props.input.down({ id: e.pointerId, touch: e.pointerType === "touch", button: e.button, at: pointIn(e), held: heldKeys(e) }, on);
  };

  // Compute all active splines
  const edges = createMemo(() => {
    const sizes = drawn();
    const list: Array<{
      key: string;
      sourceNodeId: string;
      optionId: string;
      targetNodeId: string;
      start: Position;
      end: Position;
      path: string;
      mid: Position;
      color: string;
      isSelected: boolean;
      isActiveTraversed: boolean;
      isHovered: boolean;
      option: ResponseOption;
    }> = [];

    const nodes = nodeMap();
    const voices = voiceMap();
    const picked = selected();
    const single = picked.size === 1 ? selection()[0] : undefined;
    const line = selectedLine();
    const hovered = hoveredEdgeKey();
    const traversed = props.lastChoice;

    for (const node of props.graph.nodes) {
      const voice = voices.get(node.voiceId ?? "");
      const baseColor = voice?.color ?? "#cfc5b0";

      node.options.forEach((option, idx) => {
        if (!option.targetId) return;
        const target = nodes.get(option.targetId);
        if (!target) return;

        const portKey = `${node.id}::${option.id}`;
        const [from, to] = [positionOf(node), positionOf(target)];
        const start = { x: from.x + NODE_WIDTH, y: from.y + (sizes.get(node.id)?.outY[option.id] ?? 172 + idx * 42) };
        const end = { x: to.x, y: to.y + (sizes.get(target.id)?.inY ?? 42) };
        const { path, mid } = linkCurve(start, end);

        const isActiveTraversed =
          traversed?.passageId === node.id && traversed?.optionId === option.id;
        const isSelected =
          single === node.id || single === target.id;

        list.push({
          key: portKey,
          sourceNodeId: node.id,
          optionId: option.id,
          targetNodeId: target.id,
          start,
          end,
          path,
          mid,
          color: baseColor,
          isSelected,
          isActiveTraversed,
          isHovered: hovered === portKey || (line?.cardId === node.id && line.optionId === option.id),
          option,
        });
      });
    }

    return list;
  });

  /** The line of a link that's being drawn. */
  const previewCurve = createMemo(() => {
    const link = linking();
    const node = link && nodeMap().get(link.cardId);
    if (!link || !node) return null;
    const start = { x: node.position.x + NODE_WIDTH, y: node.position.y + (drawn().get(node.id)?.outY[link.optionId] ?? 180) };
    const target = link.target === undefined ? undefined : nodeMap().get(link.target);
    const end = target ? { x: target.position.x, y: target.position.y + (drawn().get(target.id)?.inY ?? 42) } : link.to;
    return { ...linkCurve(start, end), color: voiceMap().get(node.voiceId ?? "")?.color ?? "#cfc5b0", snapped: Boolean(target) };
  });

  const mac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
  /** How to do something, for people with a mouse or keyboard. */
  const waysTo = (action: Action) =>
    props.bindings[action].filter((input) => !/Tap|Touch|Long|Pinch|Middle/.test(input)).map((input) => describeInput(input, mac)).join(" or ");
  const applyZoom = () => {
    const percent = Number(zoomInput().replace(/%/g, "").trim());
    if (percent) props.canvas.zoomTo(percent / 100);
  };
  const titled = (label: string, action: Action) => (waysTo(action) ? `${label} (${waysTo(action)})` : label);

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
      onPointerDown={handlePointerDown}
      onPointerMove={(e) => props.input.move(e.pointerId, pointIn(e))}
      onPointerUp={(e) => props.input.up(e.pointerId, pointIn(e))}
      onPointerCancel={(e) => props.input.lost(e.pointerId)}
      // Or else the browser starts scrolling by itself.
      onMouseDown={(e) => { if (e.button === 1) e.preventDefault(); }}
      onContextMenu={(e) => e.preventDefault()}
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
                    stroke-dasharray={edge().isActiveTraversed ? "9 7" : undefined}
                  />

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
                    data-line={edge().sourceNodeId}
                    data-option={edge().optionId}
                  />

                  {/* Hover detach button at spline midpoint */}
                  <Show when={props.canWrite && edge().isHovered}>
                    <g
                      data-control
                      class="pointer-events-auto cursor-pointer"
                      transform={`translate(${edge().mid.x}, ${edge().mid.y})`}
                      onClick={() => {
                        props.onDisconnect(edge().sourceNodeId, edge().optionId);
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

        {/* Passage Nodes Layer */}
        <For each={props.graph.nodes} keyed={(node) => node.id}>
          {(node) => {
            const voice = () => voiceMap().get(node().voiceId ?? "");
            const voiceName = () => `${voice()?.name ?? "No Voice"}${voice()?.deleted ? " (deleted)" : ""}`;
            const accent = () => voice()?.color ?? "#cfc5b0";
            const isSelected = () => selected().has(node().id);
            const isStart = () => props.graph.startNodeId === node().id;
            const isPlaytestHere = () =>
              props.playtestActive && props.playtestNodeId === node().id;
            const isLinkTargetHover = () =>
              linking()?.target === node().id;
            const hasWarning = () => props.diagnosticNodeIds.has(node().id);
            const nodePresence = () => props.presence[node().id] ?? [];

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
                        <Show when={isStart()}>
                          <span class="inline-flex items-center gap-1 rounded-[2px] border border-brass-400/55 bg-brass-500/18 px-1.5 py-0.5 font-mono text-sm font-medium tracking-wider text-brass-400 uppercase">
                            <Flag class="h-3 w-3" />
                            Start
                          </span>
                        </Show>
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

                {/* Optional Skill Check Strip */}
                <Show when={node().skillCheck}>
                  <div class="mx-4 mb-2.5 flex items-center gap-1.5 rounded-[2px] border border-bone-400/20 bg-ink-950/75 px-2.5 py-1 font-mono text-sm tracking-wider uppercase"
                    style={{ color: readableAccent(accent()) }}
                  >
                    <span class="h-1.5 w-1.5 rounded-full" style={{ background: accent() }} />
                    <span class="truncate">{node().skillCheck}</span>
                  </div>
                </Show>

                {/* Passage Body Preview */}
                <div class="border-t border-bone-300/12 px-4 py-3">
                  <p class="line-clamp-3 font-serif text-base leading-[1.48] text-bone-200">
                    {node().text || "Empty passage…"}
                  </p>
                </div>

                {/* Response Options (0 or more) */}
                <div class="border-t border-bone-300/12 bg-ink-950/45 py-1.5">
                  <Show
                    when={node().options.length > 0}
                    fallback={
                      <div class="flex items-center justify-between px-4 py-2.5 font-mono text-sm tracking-wider text-bone-400 uppercase">
                        <span>0 responses · terminal</span>
                        <span class="h-2 w-2 rounded-full bg-bone-500/70" />
                      </div>
                    }
                  >
                    <For each={node().options} keyed={(option) => option.id}>
                      {(option, idx) => {
                        const hasLink = () => Boolean(option().targetId);
                        const targetTitle = () => titles().get(option().targetId ?? "") ?? "a missing Passage";
                        const targetIsGone = () => hasLink() && !nodeMap().has(option().targetId!);
                                                const isTraversed = () =>
                          props.lastChoice?.passageId === node().id &&
                          props.lastChoice?.optionId === option().id;

                        return (
                          <div
                            data-option={option().id}
                            class={`group relative flex items-start gap-2 px-4 py-2 transition-colors ${
                              isTraversed() ? "bg-brass-500/14" : "hover:bg-bone-100/[0.04]"
                            }`}
                          >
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
                              <Show when={targetIsGone() || option().condition || option().mutations.length > 0 || option().signals.length > 0 || option().toneTag}>
                                <div class="mt-1.5 flex flex-wrap gap-1.5">
                                  <Show when={targetIsGone()}>
                                    <span class="inline-flex max-w-[320px] items-center gap-1 rounded-[2px] border border-vermilion-400/45 bg-vermilion-500/14 px-1.5 py-0.5 font-mono text-sm text-vermilion-400">
                                      <Unlink class="h-3 w-3 shrink-0" />
                                      <span class="truncate">leads to deleted “{targetTitle()}”</span>
                                    </span>
                                  </Show>
                                  <Show when={option().condition}>
                                    <span
                                      class="inline-flex max-w-[320px] items-center gap-1 truncate rounded-[2px] border border-psyche-400/40 bg-psyche-400/14 px-1.5 py-0.5 font-mono text-sm text-psyche-400"
                                      title={`IF ${formatCondition(option().condition, variables())}, otherwise ${option().hideWhenUnmet ? "hidden" : "locked"}`}
                                    >
                                      <Show when={option().hideWhenUnmet} fallback={<Filter class="h-3 w-3 shrink-0" />}>
                                        <EyeOff class="h-3 w-3 shrink-0" />
                                      </Show>
                                      <span class="truncate">{formatCondition(option().condition, variables())}</span>
                                    </span>
                                  </Show>
                                  <Show when={option().toneTag}>
                                    <span class="rounded-[2px] border border-bone-400/25 bg-ink-850 px-1.5 py-0.5 font-mono text-sm tracking-wider text-bone-200 uppercase">
                                      {option().toneTag}
                                    </span>
                                  </Show>
                                  <For each={option().mutations.slice(0, 2)} keyed={(m) => m.id}>
                                    {(m) => (
                                      <span class="inline-flex max-w-[230px] items-center gap-1 truncate rounded-[2px] border border-intellect-400/35 bg-intellect-400/12 px-1.5 py-0.5 font-mono text-sm text-intellect-400">
                                        <Database class="h-3 w-3 shrink-0" />
                                        <span class="truncate">{formatMutationSummary(m(), variables())}</span>
                                      </span>
                                    )}
                                  </For>
                                  <Show when={option().mutations.length > 2}>
                                    <span class="rounded-[2px] bg-intellect-400/14 px-1.5 py-0.5 font-mono text-sm text-intellect-400">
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
                                </div>
                              </Show>
                            </div>

                            {/* Outgoing spline drag handle */}
                            <button
                              type="button"
                              data-port="out"
                              data-dot={option().id}
                              aria-label={
                                hasLink()
                                  ? `Option ${idx() + 1} link handle, connected to ${targetTitle()}`
                                  : `Option ${idx() + 1} link handle, unconnected`
                              }
                              class="absolute top-1/2 -right-[8px] flex h-4 w-4 -translate-y-1/2 cursor-crosshair pointer-coarse:before:absolute pointer-coarse:before:-inset-3 pointer-coarse:before:content-[''] items-center justify-center rounded-full border-2 transition-transform hover:scale-125"
                              style={{
                                background: hasLink() ? accent() : "var(--node-port-bg)",
                                "border-color": accent(),
                              }}
                              title={
                                hasLink()
                                  ? `Linked to ${targetTitle()} — drag to relink`
                                  : "Drag to another passage to link"
                              }
                            />

                            {/* Quick disconnect button if linked */}
                            <Show when={props.canWrite && hasLink()}>
                              <button
                                type="button"
                                aria-label={`Detach link from option ${idx() + 1}`}
                                class={`absolute top-1.5 right-2.5 hidden rounded-sm bg-ink-850 p-1 text-bone-300 hover:text-vermilion-400 group-hover:flex ${
                                  isSelected() ? "pointer-coarse:top-0.5 pointer-coarse:right-5 pointer-coarse:flex pointer-coarse:p-2.5" : ""
                                }`}
                                title="Detach spline"
                                onClick={() => props.onDisconnect(node().id, option().id)}
                              >
                                <Unlink class="h-3 w-3" />
                              </button>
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
          class="pointer-events-none absolute top-4 left-1/2 z-30 flex -translate-x-1/2 items-center gap-2 rounded-sm border border-brass-400/55 bg-ink-900/95 px-3.5 py-2 font-mono text-sm text-brass-400 shadow-xl backdrop-blur"
        >
          <span>Drop onto any passage node to connect spline</span>
          <span class="text-bone-500">·</span>
          <span class="inline-flex items-center gap-1 text-bone-200">
            <X class="h-3.5 w-3.5" /> release over nothing to cancel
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
              title={titled("Delete the selected Passages", "deleteSelected")}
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
        <span>Move the view: {waysTo("moveView")}</span>
        <span>·</span>
        <span>Zoom: {waysTo("scrollZoom")}</span>
        <span>·</span>
        <Show when={props.canWrite} fallback={<span>Read only</span>}>
          <span>Drag option dots to link</span>
          <span>·</span>
          <span>Add a Passage: {waysTo("createHere")}</span>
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
          title="Zoom out"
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
          title="Zoom in"
          aria-label="Zoom in"
          onClick={() => props.onAction("zoomIn")}
        >
          <Plus class="h-4 w-4" />
        </button>
        <div class="mx-1 h-4 w-px bg-bone-300/20" />
        <button
          type="button"
          class="flex h-8 items-center gap-1.5 rounded-[2px] px-2.5 font-mono text-sm text-bone-200 transition hover:bg-ink-750 hover:text-bone-100"
          title={titled("Fit everything in view", "fitView")}
          onClick={() => props.onAction("fitView")}
        >
          <Maximize2 class="h-3.5 w-3.5" />
          Fit
        </button>
        <Show when={props.canWrite}>
        <button
          type="button"
          class="flex h-8 items-center gap-1.5 rounded-[2px] px-2.5 font-mono text-sm text-bone-200 transition hover:bg-ink-750 hover:text-bone-100"
          title="Auto-arrange passages left to right"
          onClick={() => props.onAction("autoLayout")}
        >
          <LayoutGrid class="h-3.5 w-3.5" />
          Layout
        </button>
        <div class="mx-1 h-4 w-px bg-bone-300/20" />
        <button
          type="button"
          class="flex h-8 items-center gap-1.5 rounded-[2px] bg-brass-500/22 px-3 font-mono text-sm font-medium text-brass-400 transition hover:bg-brass-500/32"
          title="Add a new passage node"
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
