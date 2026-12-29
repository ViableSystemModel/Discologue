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
import { Portrait } from "./Portrait";
import { Input } from "~/components/ui/input";
import { PresenceAvatars } from "./PresenceAvatars";
import type { Presence } from "~/backend/conversation";

export interface Viewport {
  x: number;
  y: number;
  zoom: number;
}

interface GraphCanvasProps {
  /** Whether the person has Write. Without it, they can still look around and select. */
  canWrite: boolean;
  graph: ConversationGraph;
  /** Others editing each Passage. */
  presence: Record<string, Presence[]>;
  selectedNodeId: string | null;
  selectedNodeIds: string[];
  playtestActive: boolean;
  playtestNodeId: string | null;
  lastTraversedEdge: { nodeId: string; optionId: string } | null;
  diagnosticNodeIds: Set<string>;
  viewport: Viewport;
  onViewportChange: (vp: Viewport) => void;
  onSelectNode: (nodeId: string | null) => void;
  onSelectNodes: (nodeIds: string[]) => void;
  onTapNode: (nodeId: string) => void;
  onMoveNodes: (positions: Map<string, Position>) => void;
  onConnect: (sourceNodeId: string, optionId: string, targetNodeId: string) => void;
  onDisconnect: (sourceNodeId: string, optionId: string) => void;
  onCreateNodeAt: (pos: Position) => void;
  onAutoLayout: () => void;
  onFitView: () => void;
  onAddNode: () => void;
}

interface LinkingState {
  sourceNodeId: string;
  optionId: string;
  startWorld: Position;
  currentWorld: Position;
  color: string;
  hoverTargetNodeId: string | null;
}

function buildCubicBezierPath(start: Position, end: Position): {
  path: string;
  mid: Position;
} {
  const dx = end.x - start.x;
  const dist = Math.hypot(dx, end.y - start.y);
  // Loopback curve when target sits behind or close to source
  const handleOffset =
    dx >= 40
      ? Math.max(76, Math.min(220, dx * 0.48))
      : Math.max(120, Math.min(260, dist * 0.55));
  const c1x = start.x + handleOffset;
  const c1y = start.y;
  const c2x = end.x - handleOffset;
  const c2y = end.y;
  const path = `M ${start.x} ${start.y} C ${c1x} ${c1y}, ${c2x} ${c2y}, ${end.x} ${end.y}`;
  // Cubic bezier midpoint at t = 0.5
  const midX = 0.125 * start.x + 0.375 * c1x + 0.375 * c2x + 0.125 * end.x;
  const midY = 0.125 * start.y + 0.375 * c1y + 0.375 * c2y + 0.125 * end.y;
  return { path, mid: { x: midX, y: midY } };
}

export function GraphCanvas(props: GraphCanvasProps) {
  let containerRef: HTMLDivElement | undefined;
  let worldRef: HTMLDivElement | undefined;

  const nodeRefs = new Map<string, HTMLDivElement>();
  const outPortRefs = new Map<string, HTMLButtonElement>();
  const inPortRefs = new Map<string, HTMLDivElement>();
  const edgePathRefs = new Map<string, SVGPathElement[]>();
  const edgeCircleRefs = new Map<string, SVGCircleElement>();
  const edgeButtonRefs = new Map<string, SVGGElement>();

  // Measured offsets relative to each node's top-left corner (unscaled world coordinates)
  const [portOffsets, setPortOffsets] = createSignal<{
    inY: Record<string, number>;
    outY: Record<string, number>;
    outX: Record<string, number>;
  }>({ inY: {}, outY: {}, outX: {} });

  const [hoveredEdgeKey, setHoveredEdgeKey] = createSignal<string | null>(null);
  const [linking, setLinking] = createSignal<LinkingState | null>(null);
  const [editingZoom, setEditingZoom] = createSignal(false);
  const [zoomInput, setZoomInput] = createSignal("");
  const [isPanning, setIsPanning] = createSignal(false);
  const [draggingNodeId, setDraggingNodeId] = createSignal<string | null>(null);
  const [isFocusingNode, setIsFocusingNode] = createSignal(false);
  let focusAnimationTimer: number | undefined;

  let panStart: {
    clientX: number;
    clientY: number;
    vpX: number;
    vpY: number;
    moved: boolean;
    deselectOnClick: boolean;
  } | null = null;
  let nodeDragStart: {
    nodeId: string;
    startClientX: number;
    startClientY: number;
    startPos: Position;
    startPositions: Map<string, Position>;
    moved: boolean;
  } | null = null;
  let selectionDrag: { x: number; y: number; currentX: number; currentY: number; base: Set<string> } | null = null;
  const [selectionBox, setSelectionBox] = createSignal<{ left: number; top: number; width: number; height: number } | null>(null);

  onCleanup(() => {
    if (focusAnimationTimer !== undefined) window.clearTimeout(focusAnimationTimer);
  });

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

  const measurePorts = () => {
    const zoom = props.viewport.zoom || 1;
    const inY: Record<string, number> = {};
    const outY: Record<string, number> = {};
    const outX: Record<string, number> = {};

    for (const node of props.graph.nodes) {
      const nodeEl = nodeRefs.get(node.id);
      if (!nodeEl) continue;
      const nodeRect = nodeEl.getBoundingClientRect();

      const inEl = inPortRefs.get(node.id);
      if (inEl) {
        const r = inEl.getBoundingClientRect();
        inY[node.id] = (r.top + r.height / 2 - nodeRect.top) / zoom;
      }

      for (const opt of node.options) {
        const outEl = outPortRefs.get(`${node.id}::${opt.id}`);
        if (outEl) {
          const r = outEl.getBoundingClientRect();
          outY[`${node.id}::${opt.id}`] = (r.top + r.height / 2 - nodeRect.top) / zoom;
          outX[`${node.id}::${opt.id}`] = (r.left + r.width / 2 - nodeRect.left) / zoom;
        }
      }
    }

    setPortOffsets({ inY, outY, outX });
  };

  createEffect(() => {
    // Re-measure whenever graph structure, option count, text, or zoom changes
    const _sig = props.graph.nodes.map(
      (n) => `${n.id}:${n.title}:${n.text.length}:${n.skillCheck ?? ""}:${n.options.map((o) => `${o.id}:${o.text.length}:${o.condition ? 1 : 0}:${o.mutations.length}:${o.signals.length}`).join(",")}`
    ).join("|");
    void _sig;
    void props.viewport.zoom;
    return () => requestAnimationFrame(measurePorts);
  }, () => undefined);

  onSettled(() => {
    const resizeObs = new ResizeObserver(() => measurePorts());
    if (containerRef) resizeObs.observe(containerRef);
    const timer = window.setTimeout(measurePorts, 120);
    return () => {
      resizeObs.disconnect();
      window.clearTimeout(timer);
    };
  });

  const clientToWorld = (clientX: number, clientY: number): Position => {
    const rect = containerRef?.getBoundingClientRect();
    if (!rect) return { x: 0, y: 0 };
    return {
      x: (clientX - rect.left - props.viewport.x) / props.viewport.zoom,
      y: (clientY - rect.top - props.viewport.y) / props.viewport.zoom,
    };
  };

  // Compute all active splines
  const edges = createMemo(() => {
    const offsets = portOffsets();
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
    const selectedId = props.selectedNodeId;
    const hovered = hoveredEdgeKey();
    const traversed = props.lastTraversedEdge;

    for (const node of props.graph.nodes) {
      const voice = voices.get(node.voiceId ?? "");
      const baseColor = voice?.color ?? "#cfc5b0";

      node.options.forEach((option, idx) => {
        if (!option.targetId) return;
        const target = nodes.get(option.targetId);
        if (!target) return;

        const portKey = `${node.id}::${option.id}`;
        const startX = node.position.x + (offsets.outX[portKey] ?? NODE_WIDTH);
        const startY =
          node.position.y + (offsets.outY[portKey] ?? 172 + idx * 42);
        const endX = target.position.x;
        const endY = target.position.y + (offsets.inY[target.id] ?? 42);

        const start = { x: startX, y: startY };
        const end = { x: endX, y: endY };
        const { path, mid } = buildCubicBezierPath(start, end);

        const isActiveTraversed =
          traversed?.nodeId === node.id && traversed?.optionId === option.id;
        const isSelected =
          selectedId === node.id || selectedId === target.id;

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
          isHovered: hovered === portKey,
          option,
        });
      });
    }

    return list;
  });

  const handleCanvasPointerDown = (e: PointerEvent) => {
    // Left-drag on empty canvas selects; right or middle drag pans.
    const target = e.target as HTMLElement;
    const isBackground =
      target === containerRef ||
      target === worldRef ||
      target.dataset.canvasBg === "true";

    if (e.button === 2 || e.button === 1) {
      e.preventDefault();
      setIsPanning(true);
      panStart = {
        clientX: e.clientX,
        clientY: e.clientY,
        vpX: props.viewport.x,
        vpY: props.viewport.y,
        moved: false,
        deselectOnClick: false,
      };
          try { containerRef?.setPointerCapture(e.pointerId); } catch {}
    }
    if (e.button === 0 && isBackground) {
      const world = clientToWorld(e.clientX, e.clientY);
      selectionDrag = { x: world.x, y: world.y, currentX: world.x, currentY: world.y, base: new Set() };
      setSelectionBox({ left: e.clientX, top: e.clientY, width: 0, height: 0 });
      try { containerRef?.setPointerCapture(e.pointerId); } catch {}
    }
  };

  const handleCanvasPointerMove = (e: PointerEvent) => {
    if (selectionDrag) {
      const world = clientToWorld(e.clientX, e.clientY);
      selectionDrag.currentX = world.x; selectionDrag.currentY = world.y;
      const x1 = Math.min(selectionDrag.x, world.x), x2 = Math.max(selectionDrag.x, world.x);
      const y1 = Math.min(selectionDrag.y, world.y), y2 = Math.max(selectionDrag.y, world.y);
      const ids = props.graph.nodes.filter(n => {
        const renderedHeight = (nodeRefs.get(n.id)?.getBoundingClientRect().height ?? 250 * props.viewport.zoom) / props.viewport.zoom;
        return n.position.x < x2 && n.position.x + NODE_WIDTH > x1 &&
          n.position.y < y2 && n.position.y + renderedHeight > y1;
      }).map(n => n.id);
      props.onSelectNodes([...new Set([...selectionDrag.base, ...ids])]);
      setSelectionBox({ left: Math.min(e.clientX, (containerRef?.getBoundingClientRect().left ?? 0) + props.viewport.x + selectionDrag.x * props.viewport.zoom), top: Math.min(e.clientY, (containerRef?.getBoundingClientRect().top ?? 0) + props.viewport.y + selectionDrag.y * props.viewport.zoom), width: Math.abs(world.x-selectionDrag.x)*props.viewport.zoom, height: Math.abs(world.y-selectionDrag.y)*props.viewport.zoom });
      return;
    }
    if (isPanning() && panStart) {
      if (Math.hypot(e.clientX - panStart.clientX, e.clientY - panStart.clientY) > 2) {
        panStart.moved = true;
      }
      props.onViewportChange({
        ...props.viewport,
        x: panStart.vpX + (e.clientX - panStart.clientX),
        y: panStart.vpY + (e.clientY - panStart.clientY),
      });
      return;
    }

    if (nodeDragStart) {
      const dx = (e.clientX - nodeDragStart.startClientX) / props.viewport.zoom;
      const dy = (e.clientY - nodeDragStart.startClientY) / props.viewport.zoom;
      if (!props.canWrite) return;
      if (Math.hypot(dx, dy) > 2) nodeDragStart.moved = true;
      for (const id of nodeDragStart.startPositions.keys()) {
        nodeRefs.get(id)?.style.setProperty("transform", `translate(${dx}px, ${dy}px)`);
      }
      for (const edge of edges()) {
        const sourceMoved = nodeDragStart.startPositions.has(edge.sourceNodeId);
        const targetMoved = nodeDragStart.startPositions.has(edge.targetNodeId);
        const sx = edge.start.x + (sourceMoved ? dx : 0), sy = edge.start.y + (sourceMoved ? dy : 0);
        const ex = edge.end.x + (targetMoved ? dx : 0), ey = edge.end.y + (targetMoved ? dy : 0);
        const curve = buildCubicBezierPath({ x: sx, y: sy }, { x: ex, y: ey });
        for (const path of edgePathRefs.get(edge.key) ?? []) path?.setAttribute("d", curve.path);
        const circle = edgeCircleRefs.get(edge.key);
        if (circle) { circle.setAttribute("cx", String(ex - 1)); circle.setAttribute("cy", String(ey)); }
        edgeButtonRefs.get(edge.key)?.setAttribute("transform", `translate(${curve.mid.x}, ${curve.mid.y})`);
      }
      return;
    }

    const activeLink = linking();
    if (activeLink) {
      const world = clientToWorld(e.clientX, e.clientY);
      // Detect hovered target node using DOM hit-testing
      const els = document.elementsFromPoint(e.clientX, e.clientY);
      let foundTarget: string | null = null;
      for (const el of els) {
        const nodeId = (el as HTMLElement).dataset?.nodeId;
        if (nodeId && nodeId !== activeLink.sourceNodeId) {
          foundTarget = nodeId;
          break;
        }
      }
      setLinking({
        ...activeLink,
        currentWorld: world,
        hoverTargetNodeId: foundTarget,
      });
    }
  };

  const handleCanvasPointerUp = (e: PointerEvent) => {
    if (selectionDrag) {
      if (Math.hypot(selectionDrag.currentX - selectionDrag.x, selectionDrag.currentY - selectionDrag.y) <= 2) {
        props.onSelectNodes([]);
      }
      selectionDrag = null;
      setSelectionBox(null);
      if (containerRef?.hasPointerCapture(e.pointerId)) containerRef.releasePointerCapture(e.pointerId);
      return;
    }
    if (isPanning()) {
      if (e.type === "pointerup" && panStart?.deselectOnClick && !panStart.moved) {
        props.onSelectNode(null);
      }
      setIsPanning(false);
      panStart = null;
      if (containerRef?.hasPointerCapture(e.pointerId)) {
        containerRef.releasePointerCapture(e.pointerId);
      }
    }

    if (nodeDragStart) {
      if (nodeDragStart.moved) {
        const dx = (e.clientX - nodeDragStart.startClientX) / props.viewport.zoom;
        const dy = (e.clientY - nodeDragStart.startClientY) / props.viewport.zoom;
        const positions = new Map<string, Position>();
        for (const [id, pos] of nodeDragStart.startPositions) positions.set(id, { x: Math.round(pos.x + dx), y: Math.round(pos.y + dy) });
        for (const id of nodeDragStart.startPositions.keys()) nodeRefs.get(id)?.style.removeProperty("transform");
        // Graph state now owns the new positions; let Solid restore canonical spline geometry.
        props.onMoveNodes(positions);
      } else {
        props.onTapNode(nodeDragStart.nodeId);
      }
      nodeDragStart = null;
      setDraggingNodeId(null);
    }

    const activeLink = linking();
    if (activeLink) {
      if (activeLink.hoverTargetNodeId) {
        props.onConnect(
          activeLink.sourceNodeId,
          activeLink.optionId,
          activeLink.hoverTargetNodeId
        );
      }
      setLinking(null);
      if (containerRef?.hasPointerCapture(e.pointerId)) {
        containerRef.releasePointerCapture(e.pointerId);
      }
    }
  };

  const handleWheel = (e: WheelEvent) => {
    e.preventDefault();
    if (e.shiftKey || e.ctrlKey) {
      props.onViewportChange({
        ...props.viewport,
        x: props.viewport.x - (e.shiftKey ? (e.deltaY || e.deltaX) : e.deltaX),
        y: props.viewport.y - (e.ctrlKey ? e.deltaY : 0),
      });
      return;
    }
    const rect = containerRef?.getBoundingClientRect();
    if (!rect) return;

    const factor = e.deltaY < 0 ? 1.09 : 0.92;
    const prevZoom = props.viewport.zoom;
    const nextZoom = Math.min(1.85, Math.max(0.26, prevZoom * factor));

    const pointerX = e.clientX - rect.left;
    const pointerY = e.clientY - rect.top;

    const worldX = (pointerX - props.viewport.x) / prevZoom;
    const worldY = (pointerY - props.viewport.y) / prevZoom;

    props.onViewportChange({
      zoom: nextZoom,
      x: pointerX - worldX * nextZoom,
      y: pointerY - worldY * nextZoom,
    });
  };

  const handleCanvasDoubleClick = (e: MouseEvent) => {
    const target = e.target as HTMLElement;
    // Solid delegates dblclick handlers at the document level. Check the actual
    // pointer location too, since delegated event targets can be retargeted.
    const hitNode = Array.from(containerRef?.querySelectorAll<HTMLDivElement>("[data-node-id]") ?? [])
      .find((nodeElement) => {
        const rect = nodeElement.getBoundingClientRect();
        return e.clientX >= rect.left && e.clientX <= rect.right &&
          e.clientY >= rect.top && e.clientY <= rect.bottom;
      });
    if (hitNode) {
      const node = props.graph.nodes.find((candidate) => candidate.id === hitNode.dataset.nodeId);
      if (node) focusNode(e, node, hitNode);
      return;
    }
    if (target.closest("[data-node-id]")) return;
    if (props.canWrite && (target === containerRef || target === worldRef || target.dataset.canvasBg === "true")) {
      const world = clientToWorld(e.clientX, e.clientY);
      props.onCreateNodeAt({
        x: Math.round(world.x - NODE_WIDTH / 2),
        y: Math.round(world.y - 60),
      });
    }
  };

  const focusNode = (e: MouseEvent, node: PassageNode, nodeElement: HTMLDivElement) => {
    e.stopPropagation();
    props.onSelectNode(node.id);
    if (!containerRef) return;
    const rect = containerRef.getBoundingClientRect();
    const renderedHeight = nodeElement.getBoundingClientRect().height;
    if (rect.width === 0 || rect.height === 0 || renderedHeight === 0) return;
    const zoom = Math.min(1.5, Math.max(0.26, (rect.height * 0.82) / renderedHeight));
    const worldHeight = renderedHeight / props.viewport.zoom;
    setIsFocusingNode(true);
    if (focusAnimationTimer !== undefined) window.clearTimeout(focusAnimationTimer);
    focusAnimationTimer = window.setTimeout(() => setIsFocusingNode(false), 550);
    props.onViewportChange({
      x: rect.width / 2 - (node.position.x + NODE_WIDTH / 2) * zoom,
      y: rect.height / 2 - (node.position.y + worldHeight / 2) * zoom,
      zoom,
    });
  };

  const beginNodeDrag = (e: PointerEvent, node: PassageNode) => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement;
    if (target.closest("[data-port]") || target.closest("button")) return;

    e.stopPropagation();
    if (e.ctrlKey || e.metaKey || e.altKey) {
      props.onSelectNodes(e.altKey ? props.selectedNodeIds.filter(id => id !== node.id) : [...new Set([...props.selectedNodeIds, node.id])]);
      return;
    }
    const dragIds = props.selectedNodeIds.includes(node.id) ? props.selectedNodeIds : [node.id];
    if (!props.selectedNodeIds.includes(node.id)) props.onSelectNodes([node.id]);
    setDraggingNodeId(node.id);
    nodeDragStart = {
      nodeId: node.id,
      startClientX: e.clientX,
      startClientY: e.clientY,
      startPos: { ...node.position },
      startPositions: new Map(dragIds.map(id => { const n = nodeMap().get(id); return [id, n ? { ...n.position } : node.position] as [string, Position]; })),
      moved: false,
    };
        try { containerRef?.setPointerCapture(e.pointerId); } catch {}
  };

  const beginLinkDrag = (
    e: PointerEvent,
    node: PassageNode,
    option: ResponseOption,
    color: string
  ) => {
    e.stopPropagation();
    e.preventDefault();
    if (!props.canWrite) return;
    const portKey = `${node.id}::${option.id}`;
    const offsets = portOffsets();
    const startWorld = {
      x: node.position.x + (offsets.outX[portKey] ?? NODE_WIDTH),
      y: node.position.y + (offsets.outY[portKey] ?? 180),
    };
    setLinking({
      sourceNodeId: node.id,
      optionId: option.id,
      startWorld,
      currentWorld: clientToWorld(e.clientX, e.clientY),
      color,
      hoverTargetNodeId: null,
    });
        try { containerRef?.setPointerCapture(e.pointerId); } catch {}
  };

  const zoomStep = (delta: number) => {
    const rect = containerRef?.getBoundingClientRect();
    const cx = rect ? rect.width / 2 : 400;
    const cy = rect ? rect.height / 2 : 300;
    const prevZoom = props.viewport.zoom;
    const nextZoom = Math.min(1.85, Math.max(0.26, prevZoom + delta));
    const wx = (cx - props.viewport.x) / prevZoom;
    const wy = (cy - props.viewport.y) / prevZoom;
    props.onViewportChange({
      zoom: nextZoom,
      x: cx - wx * nextZoom,
      y: cy - wy * nextZoom,
    });
  };

  const setZoomPercent = (value: string) => {
    const percent = Number(value.replace(/%/g, "").trim());
    if (!Number.isFinite(percent)) return;
    const rect = containerRef?.getBoundingClientRect();
    const cx = rect ? rect.width / 2 : 400;
    const cy = rect ? rect.height / 2 : 300;
    const prevZoom = props.viewport.zoom;
    const nextZoom = Math.min(1.85, Math.max(0.26, percent / 100));
    props.onViewportChange({
      zoom: nextZoom,
      x: cx - ((cx - props.viewport.x) / prevZoom) * nextZoom,
      y: cy - ((cy - props.viewport.y) / prevZoom) * nextZoom,
    });
  };

  const previewCurve = createMemo(() => {
    const l = linking();
    if (!l) return null;
    let end = l.currentWorld;
    if (l.hoverTargetNodeId) {
      const targetNode = nodeMap().get(l.hoverTargetNodeId);
      if (targetNode) {
        end = {
          x: targetNode.position.x,
          y: targetNode.position.y + (portOffsets().inY[targetNode.id] ?? 42),
        };
      }
    }
    return {
      ...buildCubicBezierPath(l.startWorld, end),
      color: l.color,
      snapped: Boolean(l.hoverTargetNodeId),
    };
  });

  return (
    <div
      ref={containerRef}
      class={`graph-canvas-bg relative h-full w-full flex-1 overflow-hidden select-none ${
        isPanning() ? "cursor-grabbing" : linking() ? "cursor-crosshair" : "cursor-grab"
      }`}
      style={{
        "background-position": `0 0, ${props.viewport.x % (28 * props.viewport.zoom)}px ${
          props.viewport.y % (28 * props.viewport.zoom)
        }px`,
        "background-size": `100% 100%, ${28 * props.viewport.zoom}px ${
          28 * props.viewport.zoom
        }px`,
      }}
      onPointerDown={handleCanvasPointerDown}
      onPointerMove={handleCanvasPointerMove}
      onPointerUp={handleCanvasPointerUp}
      onPointerCancel={handleCanvasPointerUp}
      onContextMenu={(e) => e.preventDefault()}
      onWheel={handleWheel}
      onDblClick={handleCanvasDoubleClick}
    >
      <Show when={selectionBox()}>{(box) => <div class="pointer-events-none absolute z-40 border border-brass-400 bg-brass-400/15" style={{ left: `${box().left - (containerRef?.getBoundingClientRect().left ?? 0)}px`, top: `${box().top - (containerRef?.getBoundingClientRect().top ?? 0)}px`, width: `${box().width}px`, height: `${box().height}px` }} />}</Show>
      {/* Transformed world layer */}
      <div
        ref={worldRef}
        data-canvas-bg="true"
        class={`absolute top-0 left-0 origin-top-left will-change-transform ${
          isFocusingNode() ? "motion-safe:transition-transform motion-safe:duration-500 motion-safe:ease-out" : ""
        }`}
        style={{
          "touch-action": "none",
          transform: `translate(${props.viewport.x}px, ${props.viewport.y}px) scale(${props.viewport.zoom})`,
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

          <For each={edges()}>
            {(edge) => {
              const strokeOpacity = () =>
                edge.isActiveTraversed || edge.isHovered
                  ? 1
                  : edge.isSelected
                    ? 0.9
                    : 0.48;
              const strokeWidth = () =>
                edge.isActiveTraversed ? 3.2 : edge.isHovered ? 3 : edge.isSelected ? 2.4 : 1.9;

              return (
                <g
                  onPointerEnter={() => setHoveredEdgeKey(edge.key)}
                  onPointerLeave={() =>
                    setHoveredEdgeKey((cur) => (cur === edge.key ? null : cur))
                  }
                >
                  {/* Soft ambient glow when highlighted */}
                  <Show when={edge.isActiveTraversed || edge.isHovered || edge.isSelected}>
                    <path
                      ref={(el) => { const paths = edgePathRefs.get(edge.key) ?? []; paths[0] = el; edgePathRefs.set(edge.key, paths); }}
                      d={edge.path}
                      fill="none"
                      stroke={edge.isActiveTraversed ? "#d6b25e" : edge.color}
                      stroke-width={strokeWidth() + 5}
                      stroke-opacity={edge.isActiveTraversed ? 0.25 : 0.14}
                      stroke-linecap="round"
                    />
                  </Show>

                  {/* Visible spline */}
                  <path
                    ref={(el) => { const paths = edgePathRefs.get(edge.key) ?? []; paths[1] = el; edgePathRefs.set(edge.key, paths); }}
                    d={edge.path}
                    fill="none"
                    stroke={edge.isActiveTraversed ? "#d6b25e" : edge.color}
                    stroke-width={strokeWidth()}
                    stroke-opacity={strokeOpacity()}
                    stroke-linecap="round"
                    class={edge.isActiveTraversed ? "spline-flow" : ""}
                    stroke-dasharray={edge.isActiveTraversed ? "9 7" : undefined}
                  />

                  {/* Small diamond/arrowhead anchor at target */}
                  <circle
                    ref={(el) => edgeCircleRefs.set(edge.key, el)}
                    cx={edge.end.x - 1}
                    cy={edge.end.y}
                    r={edge.isActiveTraversed || edge.isHovered ? 5 : 3.5}
                    fill={edge.isActiveTraversed ? "#d6b25e" : edge.color}
                    fill-opacity={strokeOpacity()}
                  />

                  {/* Wide invisible hit target for easy hover/detach */}
                  <path
                    ref={(el) => { const paths = edgePathRefs.get(edge.key) ?? []; paths[2] = el; edgePathRefs.set(edge.key, paths); }}
                    d={edge.path}
                    fill="none"
                    stroke="transparent"
                    stroke-width="18"
                    class="pointer-events-auto cursor-pointer"
                    onClick={(e) => {
                      e.stopPropagation();
                      props.onSelectNode(edge.sourceNodeId);
                    }}
                  />

                  {/* Hover detach button at spline midpoint */}
                  <Show when={props.canWrite && edge.isHovered}>
                    <g
                      ref={(el) => edgeButtonRefs.set(edge.key, el)}
                      class="pointer-events-auto cursor-pointer"
                      transform={`translate(${edge.mid.x}, ${edge.mid.y})`}
                      onClick={(e) => {
                        e.stopPropagation();
                        props.onDisconnect(edge.sourceNodeId, edge.optionId);
                        setHoveredEdgeKey(null);
                      }}
                    >
                      <circle
                        r="11"
                        fill="var(--node-remove-bg)"
                        stroke={edge.color}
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
                      cx={l().currentWorld.x}
                      cy={l().currentWorld.y}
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
            const isSelected = () => props.selectedNodeIds.includes(node().id);
            const isStart = () => props.graph.startNodeId === node().id;
            const isPlaytestHere = () =>
              props.playtestActive && props.playtestNodeId === node().id;
            const isLinkTargetHover = () =>
              linking()?.hoverTargetNodeId === node().id;
            const hasWarning = () => props.diagnosticNodeIds.has(node().id);
            const nodePresence = () => props.presence[node().id] ?? [];

            return (
              <div
                ref={(el) => nodeRefs.set(node().id, el)}
                data-node-id={node().id}
                onDblClick={(e) => focusNode(e, node(), e.currentTarget)}
                role="button"
                tabindex={0}
                aria-label={`${node().title || "Untitled passage"} by ${voiceName()}, ${node().options.length} response${node().options.length === 1 ? "" : "s"}`}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    props.onSelectNode(node().id);
                  }
                }}
                class={`paper-grain absolute rounded-sm transition-shadow duration-150 ${
                  draggingNodeId() === node().id ? "cursor-grabbing z-30" : "cursor-pointer"
                } ${isPlaytestHere() ? "node-playtest-active z-20" : isSelected() ? "z-20" : "z-10"}`}
                style={{
                  left: `${node().position.x}px`,
                  top: `${node().position.y}px`,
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
                onPointerDown={(e) => beginNodeDrag(e, node())}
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
                  ref={(el) => inPortRefs.set(node().id, el)}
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
                    {/** Recompute this list when the keyed node's reactive accessor updates. */}
                    <For each={createMemo(() => node().options)()}>
                      {(option, idx) => {
                        const hasLink = () => Boolean(option.targetId);
                        const targetTitle = () => titles().get(option.targetId ?? "") ?? "a missing Passage";
                        const targetIsGone = () => hasLink() && !nodeMap().has(option.targetId!);
                        const portKey = () => `${node().id}::${option.id}`;
                        const isTraversed = () =>
                          props.lastTraversedEdge?.nodeId === node().id &&
                          props.lastTraversedEdge?.optionId === option.id;

                        return (
                          <div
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
                                {option.text || "Untitled response…"}
                              </p>
                              {/* Compact effect chips: condition + State Mutations + Signal Hooks */}
                              <Show when={targetIsGone() || option.condition || option.mutations.length > 0 || option.signals.length > 0 || option.toneTag}>
                                <div class="mt-1.5 flex flex-wrap gap-1.5">
                                  <Show when={targetIsGone()}>
                                    <span class="inline-flex max-w-[320px] items-center gap-1 rounded-[2px] border border-vermilion-400/45 bg-vermilion-500/14 px-1.5 py-0.5 font-mono text-sm text-vermilion-400">
                                      <Unlink class="h-3 w-3 shrink-0" />
                                      <span class="truncate">leads to deleted “{targetTitle()}”</span>
                                    </span>
                                  </Show>
                                  <Show when={option.condition}>
                                    <span
                                      class="inline-flex max-w-[320px] items-center gap-1 truncate rounded-[2px] border border-psyche-400/40 bg-psyche-400/14 px-1.5 py-0.5 font-mono text-sm text-psyche-400"
                                      title={`IF ${formatCondition(option.condition, variables())}`}
                                    >
                                      <Filter class="h-3 w-3 shrink-0" />
                                      <span class="truncate">{formatCondition(option.condition, variables())}</span>
                                    </span>
                                  </Show>
                                  <Show when={option.toneTag}>
                                    <span class="rounded-[2px] border border-bone-400/25 bg-ink-850 px-1.5 py-0.5 font-mono text-sm tracking-wider text-bone-200 uppercase">
                                      {option.toneTag}
                                    </span>
                                  </Show>
                                  <For each={option.mutations.slice(0, 2)}>
                                    {(m) => (
                                      <span class="inline-flex max-w-[230px] items-center gap-1 truncate rounded-[2px] border border-intellect-400/35 bg-intellect-400/12 px-1.5 py-0.5 font-mono text-sm text-intellect-400">
                                        <Database class="h-3 w-3 shrink-0" />
                                        <span class="truncate">{formatMutationSummary(m, variables())}</span>
                                      </span>
                                    )}
                                  </For>
                                  <Show when={option.mutations.length > 2}>
                                    <span class="rounded-[2px] bg-intellect-400/14 px-1.5 py-0.5 font-mono text-sm text-intellect-400">
                                      +{option.mutations.length - 2}
                                    </span>
                                  </Show>
                                  <For each={option.signals.slice(0, 1)}>
                                    {(s) => (
                                      <span class="inline-flex max-w-[230px] items-center gap-1 truncate rounded-[2px] border border-brass-400/35 bg-brass-500/12 px-1.5 py-0.5 font-mono text-sm text-brass-400">
                                        <Radio class="h-3 w-3 shrink-0" />
                                        <span class="truncate">{s.name || "signal"}</span>
                                      </span>
                                    )}
                                  </For>
                                  <Show when={option.signals.length > 1}>
                                    <span class="rounded-[2px] bg-brass-500/14 px-1.5 py-0.5 font-mono text-sm text-brass-400">
                                      +{option.signals.length - 1}
                                    </span>
                                  </Show>
                                </div>
                              </Show>
                            </div>

                            {/* Outgoing spline drag handle */}
                            <button
                              ref={(el) => outPortRefs.set(portKey(), el)}
                              type="button"
                              data-port="out"
                              aria-label={
                                hasLink()
                                  ? `Option ${idx() + 1} link handle, connected to ${targetTitle()}`
                                  : `Option ${idx() + 1} link handle, unconnected`
                              }
                              class="absolute top-1/2 -right-[8px] flex h-4 w-4 -translate-y-1/2 cursor-crosshair items-center justify-center rounded-full border-2 transition-transform hover:scale-125"
                              style={{
                                background: hasLink() ? accent() : "var(--node-port-bg)",
                                "border-color": accent(),
                              }}
                              title={
                                hasLink()
                                  ? `Linked to ${targetTitle()} — drag to relink`
                                  : "Drag to another passage to link"
                              }
                              onPointerDown={(e) => beginLinkDrag(e, node(), option, accent())}
                            />

                            {/* Quick disconnect button if linked */}
                            <Show when={props.canWrite && hasLink()}>
                              <button
                                type="button"
                                aria-label={`Detach link from option ${idx() + 1}`}
                                class="absolute top-1.5 right-2.5 hidden rounded-sm bg-ink-850 p-1 text-bone-300 hover:text-vermilion-400 group-hover:flex"
                                title="Detach spline"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  props.onDisconnect(node().id, option.id);
                                }}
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
            <X class="h-3.5 w-3.5" /> release to cancel
          </span>
        </div>
      </Show>

      {/* Subtle onboarding watermark bottom-right above toolbar */}
      <div class="pointer-events-none absolute right-4 bottom-16 z-20 hidden items-center gap-2.5 font-mono text-sm tracking-wide text-bone-400 2xl:flex">
        <span>Drag background to pan</span>
        <span>·</span>
        <span>Scroll to zoom</span>
        <span>·</span>
        <Show when={props.canWrite} fallback={<span>Read only</span>}>
          <span>Drag option dots to link</span>
          <span>·</span>
          <span>Double-click to add passage</span>
        </Show>
      </div>

      {/* Bottom-right floating canvas controls (keeps bottom-left clear for SolidStart dev badge) */}
      <div
        role="toolbar"
        aria-label="Canvas controls"
        class="absolute right-4 bottom-4 z-20 flex items-center gap-1 rounded-sm border border-bone-300/20 bg-ink-900/92 p-1 shadow-2xl backdrop-blur"
      >
        <button
          type="button"
          class="flex h-8 w-8 items-center justify-center rounded-[2px] text-bone-200 transition hover:bg-ink-750 hover:text-bone-100"
          title="Zoom out"
          aria-label="Zoom out"
          onClick={() => zoomStep(-0.15)}
        >
          <Minus class="h-4 w-4" />
        </button>
        <Show when={editingZoom()} fallback={<span class="min-w-[58px] cursor-text text-center font-mono text-sm text-bone-100" onDblClick={(e) => {
          e.stopPropagation();
          setZoomInput(String(Math.round(props.viewport.zoom * 100)));
          setEditingZoom(true);
          requestAnimationFrame(() => document.querySelector<HTMLInputElement>("[data-zoom-input]")?.select());
        }} title="Double-click to edit zoom percentage">{Math.round(props.viewport.zoom * 100)}%</span>}>
          <Input data-zoom-input type="text" inputmode="numeric" aria-label="Zoom percentage" class="h-8 w-[58px] rounded-[2px] border-brass-400 bg-ink-800 px-1 text-center font-mono text-sm text-bone-100 outline-none" value={zoomInput()} onValueChange={(value) => setZoomInput(value)} onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Enter") { setZoomPercent(zoomInput()); setEditingZoom(false); }
            if (e.key === "Escape") setEditingZoom(false);
          }} onBlur={() => { setZoomPercent(zoomInput()); setEditingZoom(false); }} />
        </Show>
        <button
          type="button"
          class="flex h-8 w-8 items-center justify-center rounded-[2px] text-bone-200 transition hover:bg-ink-750 hover:text-bone-100"
          title="Zoom in"
          aria-label="Zoom in"
          onClick={() => zoomStep(0.15)}
        >
          <Plus class="h-4 w-4" />
        </button>
        <div class="mx-1 h-4 w-px bg-bone-300/20" />
        <button
          type="button"
          class="flex h-8 items-center gap-1.5 rounded-[2px] px-2.5 font-mono text-sm text-bone-200 transition hover:bg-ink-750 hover:text-bone-100"
          title="Fit graph to view (F)"
          onClick={() => props.onFitView()}
        >
          <Maximize2 class="h-3.5 w-3.5" />
          Fit
        </button>
        <Show when={props.canWrite}>
        <button
          type="button"
          class="flex h-8 items-center gap-1.5 rounded-[2px] px-2.5 font-mono text-sm text-bone-200 transition hover:bg-ink-750 hover:text-bone-100"
          title="Auto-arrange passages left to right"
          onClick={() => props.onAutoLayout()}
        >
          <LayoutGrid class="h-3.5 w-3.5" />
          Layout
        </button>
        <div class="mx-1 h-4 w-px bg-bone-300/20" />
        <button
          type="button"
          class="flex h-8 items-center gap-1.5 rounded-[2px] bg-brass-500/22 px-3 font-mono text-sm font-medium text-brass-400 transition hover:bg-brass-500/32"
          title="Add a new passage node"
          onClick={() => props.onAddNode()}
        >
          <Plus class="h-3.5 w-3.5" />
          Passage
        </button>
        </Show>
      </div>
    </div>
  );
}
