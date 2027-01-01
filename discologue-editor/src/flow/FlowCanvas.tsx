import { type Component, For, Show, createEffect, createMemo, createSignal, onCleanup, onSettled } from "solid-js";
import type { JSX } from "@solidjs/web";
import {
  ArrowRightFromLine, ArrowRightToLine, Check as CheckMark, ClipboardPaste, Copy, CornerDownRight, Database, Dices, EyeOff, Flag, Layers, LayoutGrid, ListOrdered, Lock, Maximize2,
  MessageSquare, Minus, Plus, Radio, Repeat, Scissors, Split, X, Zap,
} from "@lucide/solid";
import type { Canvas, CanvasState, LinkEnd } from "~/canvas/canvas";
import { linkCurve, linkLoop } from "~/canvas/view";
import { LinkControls } from "~/components/LinkControls";
import { Portrait } from "~/components/Portrait";
import { type Position, type Voice, START_ID, formatCondition, formatMutationSummary } from "~/domain/schema";
import { guard } from "~/errors/errors";
import type { Action } from "~/input/actions";
import { type Bindings, isMac, titled, waysTo } from "~/input/bindings";
import { followPointers } from "~/input/dom";
import type { EditorInput } from "~/input/input";
import { readableAccent } from "~/lib/theme";
import { START_WIDTH } from "./layout";
import { portalColor } from "./portal";
import { placeIn } from "./stack";
import {
  type Addable, type CheckNode, type Flow, type FlowNode, type Kind, type NodeOf, type Source, type StackItem, type Target, KINDS, KIND_ORDER, NEXT, OTHERWISE, checkBehind, nodeIn,
  labelOf, ordinal, outletsOf, referencesOf, titleOf,
} from "./model";

export const KIND_ICONS: Record<Kind, Component<{ class?: string }>> = {
  passage: MessageSquare, options: ListOrdered, check: Dices, branch: Split, sequence: Repeat, effect: Zap, stack: Layers, portal: ArrowRightToLine, exit: ArrowRightFromLine,
};

/** Where someone wants a new node, and the outlet it's drawn out of, if any. */
export type Adding = { position: Position; from?: Source };

interface FlowCanvasProps {
  flow: Flow;
  canvas: Canvas;
  state: CanvasState;
  input: EditorInput;
  bindings: Bindings;
  problemIds: ReadonlySet<string>;
  /** Where the playtest is, while it's open. */
  playedId: string | null;
  /** The line that's on the screen, when it's in a Stack. */
  playedItemId: string | null;
  /** The links that its last step followed. */
  trail: ReadonlyArray<Source>;
  adding: Adding | undefined;
  onAdd: (kind: Addable) => void;
  onCancelAdd: () => void;
  onAction: (action: Action) => void;
  onDisconnect: (source: Source) => void;
  /** Has a link go through a portal instead. */
  onPortal: (source: Source) => void;
}

export const sourceOf = ({ cardId, optionId }: LinkEnd): Source => ({ nodeId: cardId === START_ID ? null : cardId, key: optionId ?? NEXT });
const endOf = ({ nodeId, key }: Source): LinkEnd => ({ cardId: nodeId ?? START_ID, optionId: key, failure: false });
const keyOf = ({ nodeId, key }: Source) => `${nodeId ?? START_ID}::${key}`;

/** How many of a card's items are above this height, going by their middles. */
export function itemsAbove(cardId: string, y: number): number {
  const card = document.querySelector<HTMLElement>(`[data-node-id="${CSS.escape(cardId)}"]`);
  const items = [...card?.querySelectorAll<HTMLElement>("[data-item]") ?? []];
  if (!card || items.length === 0) return card && y > card.offsetHeight / 2 ? 1 : 0;
  return items.filter((item) => item.offsetTop + item.offsetHeight / 2 < y).length;
}

/** Where things are on a drawn card, from its top-left corner. */
type Drawn = { height: number; inY: number; outY: Record<string, number> };

const ROW = "group relative flex min-h-9 items-center gap-2 pr-9 pl-3.5 pointer-coarse:min-h-11";
const CHIP = "inline-flex max-w-full items-center gap-1 rounded-[2px] border px-1.5 py-0.5 font-mono text-sm";

export function FlowCanvas(props: FlowCanvasProps) {
  let container: HTMLDivElement | undefined;
  const cards = new Map<string, HTMLDivElement>();
  const [drawn, setDrawn] = createSignal<ReadonlyMap<string, Drawn>>(new Map());
  const [hovered, setHovered] = createSignal<string | null>(null);

  const view = createMemo(() => props.state.view);
  const drag = createMemo(() => props.state.drag);
  const selected = createMemo(() => new Set(props.state.selection));
  const dragged = createMemo(() => { const current = drag(); return current?.kind === "cards" ? current.positions : undefined; });
  const linking = createMemo(() => { const current = drag(); return current?.kind === "link" ? current : undefined; });
  const known = createMemo(() => referencesOf(props.flow));
  const nodes = createMemo(() => new Map(props.flow.nodes.map((node) => [node.id, node])));
  const voices = createMemo(() => new Map(props.flow.voices.map((voice) => [voice.id, voice])));
  const followed = createMemo(() => new Set(props.trail.map(keyOf)));
  const voiceOf = (node: FlowNode | StackItem | undefined): Voice | undefined =>
    node?.kind === "passage" || node?.kind === "check" ? voices().get(node.voiceId ?? "") : undefined;
  const positionOf = (node: FlowNode) => dragged()?.get(node.id) ?? node.position;
  const startPosition = () => dragged()?.get(START_ID) ?? props.flow.startPosition;
  const mac = isMac();
  const hint = (action: Action) => waysTo(props.bindings, action, mac);
  const withHint = (label: string, action: Action) => titled(props.bindings, label, action, mac);

  // ---- Measuring ----

  const measure = () => {
    const next = new Map<string, Drawn>();
    for (const id of [START_ID, ...props.flow.nodes.map((node) => node.id)]) {
      const card = cards.get(id);
      if (!card?.isConnected) continue;
      const middleOf = (element: HTMLElement) => {
        let y = element.offsetHeight / 2;
        for (let each: HTMLElement | null = element; each && each !== card; each = each.offsetParent as HTMLElement | null) y += each.offsetTop;
        return y;
      };
      const arriving = card.querySelector<HTMLElement>("[data-port=in]");
      const outY: Record<string, number> = {};
      for (const row of card.querySelectorAll<HTMLElement>("[data-outlet]")) outY[row.dataset.outlet!] = middleOf(row);
      next.set(id, { height: card.offsetHeight, inY: arriving ? middleOf(arriving) : 20, outY });
    }
    if (JSON.stringify([...next]) !== JSON.stringify([...drawn()])) setDrawn(next);
  };
  let measuring: number | undefined;
  const measureSoon = () => {
    measuring ??= requestAnimationFrame(guard(() => {
      measuring = undefined;
      measure();
    }));
  };
  const resized = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(measureSoon);
  onCleanup(() => {
    resized?.disconnect();
    if (measuring !== undefined) cancelAnimationFrame(measuring);
  });
  const keep = (id: string, element: HTMLDivElement) => {
    cards.set(id, element);
    resized?.observe(element);
  };
  createEffect(() => props.flow, measureSoon);
  createEffect(() => [props.flow, drawn()] as const, ([flow, sizes]) => {
    props.canvas.show([
      { id: START_ID, position: flow.startPosition, height: sizes.get(START_ID)?.height, width: START_WIDTH, takesNoLinks: true },
      ...flow.nodes.map(({ id, kind, position }) => ({ id, position, width: KINDS[kind].width, height: sizes.get(id)?.height, takesNoLinks: kind === "exit" })),
    ]);
  });
  onSettled(() => {
    const element = container!;
    const sizeUp = () => props.canvas.resize({ width: element.clientWidth, height: element.clientHeight });
    const observer = new ResizeObserver(guard(sizeUp));
    observer.observe(element);
    sizeUp();
    const unfollow = followPointers(element, props.input);
    return () => {
      observer.disconnect();
      unfollow();
    };
  });

  // ---- Links ----

  const colorOf = (node: FlowNode | undefined, key: string): string => {
    if (!node) return "var(--color-brass-400)";
    if (node.kind === "check") return key === "success" ? "var(--valid-fg)" : "var(--color-vermilion-400)";
    return ownColor(node);
  };
  const ownColor = (node: FlowNode): string =>
    (node.kind === "portal" || node.kind === "exit" ? portalColor(props.flow, node) : voiceOf(node)?.color ?? KINDS[node.kind].color);
  const leavesAt = (node: FlowNode | undefined, key: string): Position => {
    const { x, y } = node ? positionOf(node) : startPosition();
    return { x: x + (node ? KINDS[node.kind].width : START_WIDTH), y: y + (drawn().get(node?.id ?? START_ID)?.outY[key] ?? 20) };
  };
  const arrivesAt = (node: FlowNode): Position => {
    const { x, y } = positionOf(node);
    return { x, y: y + (drawn().get(node.id)?.inY ?? 20) };
  };

  const edges = createMemo(() => {
    const line = props.state.line && keyOf(sourceOf(props.state.line));
    const picked = selected();
    const all = [
      { node: undefined as FlowNode | undefined, key: NEXT, target: props.flow.start },
      ...props.flow.nodes.flatMap((node) => outletsOf(node).map(({ key, target }) => ({ node, key, target }))),
    ];
    let loops = 0;
    return all.flatMap(({ node, key, target: targetId }) => {
      const target = targetId === null ? undefined : nodes().get(targetId);
      if (!target) return [];
      const source: Source = { nodeId: node?.id ?? null, key };
      const id = keyOf(source);
      const [start, end] = [leavesAt(node, key), arrivesAt(target)];
      return [{
        id, source, start, end, color: colorOf(node, key),
        ...(target === node ? linkLoop(start, end, positionOf(target).y, loops++) : linkCurve(start, end)),
        /** Such as back to a hub. Quieter, as there are many of them and they cross everything. */
        leadsBack: end.x < start.x,
        isFollowed: followed().has(id),
        isNear: picked.has(target.id) || picked.has(node?.id ?? START_ID),
        isHovered: hovered() === id || line === id,
        canPortal: target.kind !== "portal" && node?.kind !== "exit",
      }];
    });
  });

  /** From the portals to their exit, for the ones someone is looking at. */
  const passages = createMemo(() => {
    const picked = selected();
    return props.flow.nodes.flatMap((portal) => {
      const exit = portal.kind === "portal" ? nodes().get(portal.exit) : undefined;
      if (!exit || (!picked.has(portal.id) && !picked.has(exit.id))) return [];
      const { x, y } = positionOf(portal);
      const start = { x: x + KINDS.portal.width, y: y + (drawn().get(portal.id)?.height ?? 42) / 2 };
      const to = positionOf(exit);
      return [{ id: portal.id, color: ownColor(portal), ...linkCurve(start, { x: to.x, y: to.y + (drawn().get(exit.id)?.height ?? 42) / 2 }) }];
    });
  });
  /** Both ends light up together. */
  const isOtherEnd = (node: FlowNode) => {
    const picked = selected();
    if (node.kind === "portal") return picked.has(node.exit);
    return node.kind === "exit" && props.flow.nodes.some((portal) => portal.kind === "portal" && portal.exit === node.id && picked.has(portal.id));
  };

  const preview = createMemo(() => {
    const link = linking();
    const from = link ? sourceOf(link.end) : props.adding?.from;
    const loose = link?.to ?? props.adding?.position;
    if (!from || !loose) return undefined;
    const node = nodes().get(from.nodeId ?? "");
    if (from.nodeId !== null && !node) return undefined;
    const target = link?.target === undefined ? undefined : nodes().get(link.target);
    const [start, end] = [leavesAt(node, from.key), target ? arrivesAt(target) : loose];
    const shape = target && target === node ? linkLoop(start, end, positionOf(target).y, 0) : linkCurve(start, end);
    return { path: shape.path, end, color: colorOf(node, from.key), isSnapped: target !== undefined };
  });

  /** What the dragged node would go into, and where the line that shows its place is. */
  const landing = createMemo(() => {
    const current = drag();
    const onto = current?.kind === "cards" ? current.onto : undefined;
    if (current?.kind !== "cards" || !onto) return undefined;
    const index = placeIn(props.flow, [...current.positions.keys()][0], onto.cardId, itemsAbove(onto.cardId, onto.y));
    const card = cards.get(onto.cardId);
    const items = [...card?.querySelectorAll<HTMLElement>("[data-item]") ?? []];
    const last = items.at(-1);
    return { id: onto.cardId, y: items[index]?.offsetTop ?? (index === 0 ? 0 : last ? last.offsetTop + last.offsetHeight : card?.offsetHeight ?? 0) };
  });

  const box = createMemo(() => {
    const current = drag();
    if (current?.kind !== "box") return undefined;
    const { x, y, zoom } = view();
    return { left: x + current.box.x * zoom, top: y + current.box.y * zoom, width: current.box.width * zoom, height: current.box.height * zoom };
  });

  // ---- Cards ----

  const dot = (node: () => FlowNode | undefined, key: string, name: () => string, target: () => Target) => (
    <LinkControls
      end={endOf({ nodeId: node()?.id ?? null, key })}
      name={name()}
      targetTitle={(() => { const to = nodeIn(props.flow, target()); return to && titleOf(to, props.flow); })()}
      color={colorOf(node(), key)}
      hint={hint("drawLink")}
      isSelected={selected().has(node()?.id ?? START_ID)}
      canDetach
      onDisconnect={(end) => props.onDisconnect(sourceOf(end))}
    />
  );
  /** An outlet in a row of its own. */
  const outlet = (node: () => FlowNode, key: () => string, name: () => string, target: () => Target, content: JSX.Element) => (
    <div data-outlet={key()} class={`${ROW} ${followed().has(keyOf({ nodeId: node().id, key: key() })) ? "bg-brass-500/14" : "hover:bg-bone-100/[0.04]"}`}>
      {content}
      <Show when={target() === null}><span class="ml-auto shrink-0 font-mono text-sm text-bone-500">ends</span></Show>
      {dot(node, key(), name, target)}
    </div>
  );
  const checkChip = (check: () => CheckNode) => (
    <span class={`${CHIP} border-bone-200/45 bg-bone-100/[0.07] text-bone-100`} title={`Attempts ${check().code}`}>
      <Dices class="h-3.5 w-3.5 shrink-0" />
      <span class="truncate">{voices().get(check().voiceId ?? "")?.name ?? check().code} · {check().difficulty}</span>
    </span>
  );
  const conditionText = (text: () => string | undefined) => (
    <span class={`min-w-0 flex-1 py-1.5 font-mono text-sm break-words line-clamp-3 ${text() ? "text-violet-400" : "text-vermilion-400"}`} title={text()}>
      {text() || "needs a Condition"}
    </span>
  );

  const passage = (node: () => NodeOf<"passage">) => (
    <div data-outlet={NEXT} class="group relative flex items-start gap-3 px-3.5 pt-3 pb-3.5">
      <Portrait voice={voiceOf(node())} size="md" />
      <div class="min-w-0 flex-1">
        <p class="truncate pr-4 text-sm font-semibold tracking-[0.1em] uppercase" style={{ color: readableAccent(voiceOf(node())?.color ?? "#cfc5b0") }}>
          {voiceOf(node())?.name ?? "No Voice"}
        </p>
        <p class={`mt-1 font-serif text-[18px] leading-[1.42] line-clamp-5 ${node().text ? "text-bone-100" : "text-bone-500 italic"}`}>{node().text || "Empty Passage…"}</p>
        <Show when={node().next === null}><p class="mt-1 font-mono text-sm text-bone-500">ends the Conversation</p></Show>
      </div>
      {dot(node, NEXT, () => "Next", () => node().next)}
    </div>
  );
  const options = (node: () => NodeOf<"options">) => (
    <div class="py-1">
      <For each={node().options} keyed={(option) => option.id} fallback={<p class="px-3.5 py-2 font-mono text-sm text-vermilion-400">Nothing to choose yet</p>}>
        {(option, index) => outlet(node, () => option().id, () => `Option ${index() + 1}`, () => option().next, <>
          <span class="shrink-0 self-start pt-1.5 font-mono text-sm text-brass-400">{index() + 1}.</span>
          <div class="min-w-0 flex-1 py-1.5">
            <p class={`text-[17px] leading-[1.35] line-clamp-3 ${option().text ? "text-bone-100" : "text-bone-500 italic"}`}>{option().text || "Empty option…"}</p>
            <Show when={option().condition || option().toneTag || checkBehind(props.flow, option().next)}>
              <div class="mt-1 flex flex-wrap gap-1">
                <Show when={option().condition}>
                  {(condition) => (
                    <span
                      class={`${CHIP} border-violet-400/40 bg-violet-400/14 text-violet-400`}
                      title={`if ${formatCondition(condition(), known())}, otherwise ${option().hideWhenUnmet ? "hidden" : "locked"}`}
                    >
                      <Show when={option().hideWhenUnmet} fallback={<Lock class="h-3 w-3 shrink-0" />}><EyeOff class="h-3 w-3 shrink-0" /></Show>
                      <span class="truncate">{formatCondition(condition(), known())}</span>
                    </span>
                  )}
                </Show>
                <Show when={option().toneTag}><span class={`${CHIP} border-bone-400/25 bg-ink-850 text-bone-200 uppercase`}>{option().toneTag}</span></Show>
                <Show when={checkBehind(props.flow, option().next)}>{(check) => checkChip(check)}</Show>
              </div>
            </Show>
          </div>
        </>)}
      </For>
    </div>
  );
  const check = (node: () => NodeOf<"check">) => (
    <>
      <div class="flex items-center gap-2.5 px-3.5 py-2.5">
        <Show when={voiceOf(node())}>{(voice) => <Portrait voice={voice()} size="sm" />}</Show>
        <div class="min-w-0 flex-1">
          <p class="truncate font-mono text-sm text-bone-100">{node().code}</p>
          <p class="truncate text-sm text-bone-400">{[voiceOf(node())?.name, node().onceOnly && "Once Only"].filter(Boolean).join(" · ") || "No Voice"}</p>
        </div>
        <span class="font-serif text-2xl text-bone-100" title="Difficulty">{node().difficulty}</span>
      </div>
      <div class="border-t border-bone-300/12 py-1">
        {outlet(node, () => "success", () => "Success", () => node().success, <><CheckMark class="h-3.5 w-3.5 shrink-0" style={{ color: "var(--valid-fg)" }} /><span class="font-mono text-sm text-bone-200">Success</span></>)}
        {outlet(node, () => "failure", () => "Failure", () => node().failure, <><X class="h-3.5 w-3.5 shrink-0 text-vermilion-400" /><span class="font-mono text-sm text-bone-200">Failure</span></>)}
      </div>
    </>
  );
  const branch = (node: () => NodeOf<"branch">) => (
    <div class="py-1">
      <For each={node().cases} keyed={(each) => each.id}>
        {(each, index) => outlet(node, () => each().id, () => `Case ${index() + 1}`, () => each().next, <>
          <span class="shrink-0 font-mono text-sm text-bone-400">{index() === 0 ? "if" : "or if"}</span>
          {conditionText(() => formatCondition(each().condition, known()))}
        </>)}
      </For>
      {outlet(node, () => OTHERWISE, () => "Otherwise", () => node().otherwise, <span class="font-mono text-sm text-bone-400">otherwise</span>)}
    </div>
  );
  const sequence = (node: () => NodeOf<"sequence">) => (
    <div class="py-1">
      <For each={node().turns} keyed={(turn) => turn.id}>
        {(turn, index) => outlet(node, () => turn().id, () => `${ordinal(index() + 1)} time`, () => turn().next, (
          <span class="font-mono text-sm text-bone-200">
            {ordinal(index() + 1)} time
            <Show when={node().after === "stay" && index() === node().turns.length - 1 && index() > 0}><span class="text-bone-400"> and after</span></Show>
          </span>
        ))}
      </For>
      <Show when={node().after === "loop"}><p class="flex items-center gap-1.5 px-3.5 pb-1 font-mono text-sm text-bone-400"><Repeat class="h-3 w-3" /> then from the top</p></Show>
    </div>
  );
  const changes = (node: () => Pick<NodeOf<"effect">, "mutations" | "signals">) => (
    <>
      <For each={node().mutations} keyed={(mutation) => mutation.id}>
        {(mutation) => (
          <p class="flex items-center gap-1.5 font-mono text-sm text-blue-400"><Database class="h-3 w-3 shrink-0" /><span class="truncate">{formatMutationSummary(mutation(), known())}</span></p>
        )}
      </For>
      <For each={node().signals} keyed={(signal) => signal.id}>
        {(signal) => <p class="flex items-center gap-1.5 font-mono text-sm text-brass-400"><Radio class="h-3 w-3 shrink-0" /><span class="truncate">{signal().name || "signal"}</span></p>}
      </For>
      <Show when={node().mutations.length + node().signals.length === 0}><p class="font-mono text-sm text-bone-500">Does nothing yet</p></Show>
    </>
  );
  const effect = (node: () => NodeOf<"effect">) => (
    <div data-outlet={NEXT} class="group relative min-h-10 space-y-1 px-3.5 py-2.5 pr-8">
      {changes(node)}
      {dot(node, NEXT, () => "Next", () => node().next)}
    </div>
  );
  const stack = (node: () => NodeOf<"stack">) => (
    <div class="divide-y divide-bone-300/12">
      <For each={node().items} keyed={(item) => item.id} fallback={
        <div data-outlet={NEXT} class={ROW}><span class="font-mono text-sm text-bone-500">Nothing in it yet</span>{dot(node, NEXT, () => "Next", () => node().next)}</div>
      }>
        {(item, index) => {
          const isLast = () => index() === node().items.length - 1;
          const line = () => { const each = item(); return each.kind === "passage" ? each : undefined; };
          const change = () => { const each = item(); return each.kind === "effect" ? each : undefined; };
          return (
            <div data-item data-outlet={isLast() ? NEXT : undefined} class={`group relative px-3.5 py-2.5 ${props.playedItemId === item().id ? "bg-brass-500/14" : ""}`}>
              <div class="pointer-events-none absolute inset-y-0 left-0 w-[3px]" style={{ background: voiceOf(item())?.color ?? KINDS[item().kind].color }} />
              <Show when={line()}>
                {(line) => (
                  <div class="flex items-start gap-2.5">
                    <Portrait voice={voiceOf(line())} size="sm" />
                    <div class="min-w-0 flex-1">
                      <p class="truncate pr-4 text-sm font-semibold tracking-[0.1em] uppercase" style={{ color: readableAccent(voiceOf(line())?.color ?? "#cfc5b0") }}>{voiceOf(line())?.name ?? "No Voice"}</p>
                      <p class={`font-serif text-[18px] leading-[1.38] line-clamp-5 ${line().text ? "text-bone-100" : "text-bone-500 italic"}`}>{line().text || "Empty Passage…"}</p>
                    </div>
                  </div>
                )}
              </Show>
              <Show when={change()}>{(change) => <div class="space-y-1 pr-4">{changes(change)}</div>}</Show>
              <Show when={isLast()}>
                <Show when={node().next === null}><p class="mt-1 font-mono text-sm text-bone-500">ends the Conversation</p></Show>
                {dot(node, NEXT, () => "Next", () => node().next)}
              </Show>
            </div>
          );
        }}
      </For>
    </div>
  );
  const portal = (node: () => NodeOf<"portal"> | NodeOf<"exit">) => (
    <div data-outlet={node().kind === "exit" ? NEXT : undefined} class="group relative flex h-10 items-center gap-2 px-4" style={{ color: readableAccent(ownColor(node())) }}>
      <Show when={node().kind === "exit"} fallback={<ArrowRightToLine class="h-4 w-4 shrink-0" />}><ArrowRightFromLine class="h-4 w-4 shrink-0" /></Show>
      <span class="min-w-0 flex-1 truncate text-sm">{labelOf(node(), props.flow)}</span>
      <Show when={node().kind === "exit"}>{dot(node, NEXT, () => "Exit", () => { const exit = node(); return exit.kind === "exit" ? exit.next : null; })}</Show>
    </div>
  );
  /** Stays the same for as long as the node exists, as does its kind. */
  const body = (node: () => FlowNode): JSX.Element => {
    const of = <K extends Kind>(draw: (node: () => NodeOf<K>) => JSX.Element) => draw(node as () => NodeOf<K>);
    return (
      <>
        <Show when={node().kind === "passage"}>{of<"passage">(passage)}</Show>
        <Show when={node().kind === "options"}>{of<"options">(options)}</Show>
        <Show when={node().kind === "check"}>{of<"check">(check)}</Show>
        <Show when={node().kind === "branch"}>{of<"branch">(branch)}</Show>
        <Show when={node().kind === "sequence"}>{of<"sequence">(sequence)}</Show>
        <Show when={node().kind === "effect"}>{of<"effect">(effect)}</Show>
        <Show when={node().kind === "stack"}>{of<"stack">(stack)}</Show>
        <Show when={node().kind === "portal"}>{of<"portal">(portal)}</Show>
        <Show when={node().kind === "exit"}>{of<"exit">(portal)}</Show>
      </>
    );
  };

  const surface = (isSelected: boolean, isTarget: boolean, color: string): JSX.CSSProperties => ({
    background: isSelected
      ? "linear-gradient(180deg, var(--node-selected-top) 0%, var(--node-selected-bottom) 100%)"
      : "linear-gradient(180deg, var(--node-top) 0%, var(--node-bottom) 100%)",
    border: isTarget ? "1.5px solid var(--ring)" : isSelected ? `1.5px solid ${color}` : "1px solid var(--border)",
    "box-shadow": isTarget ? "0 0 0 4px color-mix(in srgb, var(--ring) 25%, transparent)"
      : isSelected ? "0 20px 44px -14px var(--node-shadow)" : "0 12px 28px -14px var(--node-shadow)",
  });

  const menuAt = createMemo(() => {
    const { adding } = props;
    if (!adding) return undefined;
    const { x, y, zoom } = view();
    return { left: x + adding.position.x * zoom, top: y + adding.position.y * zoom };
  });

  return (
    <div
      ref={container}
      class={`graph-canvas-bg relative h-full w-full flex-1 touch-none overflow-hidden select-none ${
        drag()?.kind === "view" ? "cursor-grabbing" : drag()?.kind === "link" ? "cursor-crosshair" : "cursor-default"
      }`}
      style={{
        "background-position": `0 0, ${view().x % (28 * view().zoom)}px ${view().y % (28 * view().zoom)}px`,
        "background-size": `100% 100%, ${28 * view().zoom}px ${28 * view().zoom}px`,
      }}
    >
      <Show when={box()}>
        {(at) => (
          <div
            class="pointer-events-none absolute z-40 border border-brass-400 bg-brass-400/15"
            style={{ left: `${at().left}px`, top: `${at().top}px`, width: `${at().width}px`, height: `${at().height}px` }}
          />
        )}
      </Show>

      <div
        data-canvas-world
        class={`absolute top-0 left-0 h-px w-px origin-top-left will-change-transform ${
          props.state.smooth ? "motion-safe:transition-transform motion-safe:duration-500 motion-safe:ease-out" : ""
        }`}
        style={{ transform: `translate(${view().x}px, ${view().y}px) scale(${view().zoom})` }}
      >
        <svg class="pointer-events-none absolute top-0 left-0 h-px w-px overflow-visible" style={{ "z-index": 2 }}>
          <For each={edges()} keyed={(edge) => edge.id}>
            {(edge) => {
              const isStrong = () => edge().isFollowed || edge().isHovered;
              const color = () => (edge().isFollowed ? "var(--color-brass-400)" : edge().color);
              const opacity = () => (isStrong() ? 1 : edge().isNear ? 0.9 : edge().leadsBack ? 0.22 : 0.55);
              return (
                <g onPointerEnter={() => setHovered(edge().id)} onPointerLeave={() => setHovered((id) => (id === edge().id ? null : id))}>
                  <path
                    d={edge().path} fill="none" stroke={color()} stroke-opacity={opacity()} stroke-linecap="round"
                    stroke-width={isStrong() ? 3 : edge().isNear ? 2.5 : 2}
                    class={edge().isFollowed ? "spline-flow" : ""}
                    stroke-dasharray={edge().isFollowed ? "9 7" : undefined}
                  />
                  <circle cx={edge().end.x - 1} cy={edge().end.y} r={isStrong() ? 5 : 3.5} fill={color()} fill-opacity={opacity()} />
                  <path
                    d={edge().path} fill="none" stroke="transparent" stroke-width="18" class="pointer-events-auto cursor-pointer"
                    data-line={edge().source.nodeId ?? START_ID} data-option={edge().source.key}
                  />
                  <Show when={edge().isHovered}>
                    <g
                      data-control class="pointer-events-auto cursor-pointer" transform={`translate(${edge().mid.x}, ${edge().mid.y})`}
                      onClick={() => {
                        props.onDisconnect(edge().source);
                        setHovered(null);
                      }}
                    >
                      <title>Take the link away</title>
                      <circle r="11" fill="var(--node-remove-bg)" stroke={edge().color} stroke-width="1.5" />
                      <path d="M -3.5 -3.5 L 3.5 3.5 M 3.5 -3.5 L -3.5 3.5" stroke="var(--node-port-fg)" stroke-width="1.6" stroke-linecap="round" />
                    </g>
                    <Show when={edge().canPortal}>
                      <g
                        data-control class="pointer-events-auto cursor-pointer" transform={`translate(${edge().mid.x + 26}, ${edge().mid.y})`}
                        onClick={() => {
                          props.onPortal(edge().source);
                          setHovered(null);
                        }}
                      >
                        <title>Go through a portal instead</title>
                        {/* So that the pointer doesn't leave the link on its way here. */}
                        <rect x="-26" y="-11" width="26" height="22" fill="transparent" />
                        <circle r="11" fill="var(--node-port-bg)" stroke={edge().color} stroke-width="1.5" />
                        <path d="M -5 0 H 2 M -0.5 -3 L 2.5 0 L -0.5 3 M 5 -4.5 V 4.5" fill="none" stroke="var(--color-bone-100)" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
                      </g>
                    </Show>
                  </Show>
                </g>
              );
            }}
          </For>
          <For each={passages()} keyed={(each) => each.id}>
            {(each) => <path d={each().path} fill="none" stroke={each().color} stroke-width="2" stroke-opacity="0.6" stroke-dasharray="2 9" stroke-linecap="round" />}
          </For>
          <Show when={preview()}>
            {(line) => (
              <g>
                <path
                  d={line().path} fill="none" stroke={line().color} stroke-width={line().isSnapped ? 3 : 2.2}
                  stroke-dasharray={line().isSnapped ? undefined : "7 6"} stroke-linecap="round"
                />
                <circle cx={line().end.x} cy={line().end.y} r={line().isSnapped ? 6 : 4} fill={line().color} />
              </g>
            )}
          </Show>
        </svg>

        <div
          ref={(element) => keep(START_ID, element)}
          data-node-id={START_ID} role="button" tabindex={0} aria-label="Start"
          class={`paper-grain absolute cursor-pointer rounded-full ${dragged()?.has(START_ID) ? "z-30" : "z-10"}`}
          style={{
            left: `${startPosition().x}px`, top: `${startPosition().y}px`, width: `${START_WIDTH}px`,
            ...surface(selected().has(START_ID), false, "var(--color-brass-400)"),
          }}
        >
          <div data-outlet={NEXT} class="group relative flex items-center gap-2 px-5 py-2.5 text-brass-400">
            <Flag class="h-4 w-4 shrink-0" />
            <span class="text-sm font-semibold tracking-[0.1em] uppercase">Start</span>
            <Show when={props.problemIds.has(START_ID)}><span class="h-2.5 w-2.5 rounded-full bg-vermilion-400" title="Leads nowhere" /></Show>
            {dot(() => undefined, NEXT, () => "Start", () => props.flow.start)}
          </div>
        </div>

        <For each={props.flow.nodes} keyed={(node) => node.id}>
          {(node) => {
            const color = () => ownColor(node());
            const isPortal = () => node().kind === "portal" || node().kind === "exit";
            const isTarget = () => linking()?.target === node().id || landing()?.id === node().id;
            const isLines = () => node().kind === "passage" || node().kind === "stack";
            const Icon = (iconProps: { class: string }) => <>{KINDS_WITH_HEADER.map((kind) => {
              const Each = KIND_ICONS[kind];
              return <Show when={node().kind === kind}><Each class={iconProps.class} /></Show>;
            })}</>;
            return (
              <div
                ref={(element) => keep(node().id, element)}
                data-node-id={node().id} data-kind={node().kind} role="button" tabindex={0} aria-label={titleOf(node(), props.flow)}
                class={`paper-grain absolute ${isPortal() ? "rounded-full" : "rounded-sm"} ${dragged()?.has(node().id) ? `z-30 cursor-grabbing ${landing() ? "opacity-45" : ""}` : "cursor-pointer"} ${
                  props.playedId === node().id ? "node-playtest-active z-20" : selected().has(node().id) ? "z-20" : "z-10"
                }`}
                style={{
                  left: `${positionOf(node()).x}px`, top: `${positionOf(node()).y}px`, width: `${KINDS[node().kind].width}px`,
                  ...surface(selected().has(node().id) || isOtherEnd(node()), isTarget(), color()),
                  ...(isPortal() && !selected().has(node().id) && !isTarget() && { border: `1px solid color-mix(in srgb, ${color()} 55%, transparent)` }),
                }}
              >
                <Show when={!isPortal()}><div class="pointer-events-none absolute inset-y-0 left-0 w-[3px] rounded-l-sm" style={{ background: color() }} /></Show>
                <Show when={landing()?.id === node().id ? landing() : undefined}>
                  {(at) => <div class="pointer-events-none absolute inset-x-0 z-10 -mt-[2.5px] h-[5px] rounded-full bg-brass-400" style={{ top: `${at().y}px` }} />}
                </Show>
                <Show when={node().kind !== "exit"}>
                <div
                  data-port="in"
                  class={`absolute -left-2 h-4 w-4 rounded-full border-2 ${isLines() ? "top-7" : isPortal() ? "top-3" : "top-2.5"}`}
                  style={{ background: isTarget() ? "var(--ring)" : "var(--node-port-bg)", "border-color": color(), transform: isTarget() ? "scale(1.35)" : undefined }}
                />
                </Show>
                <Show when={!isPortal() && (!isLines() || node().name)}>
                  <div class="flex h-9 items-center gap-2 border-b border-bone-300/12 px-3.5" style={{ color: KINDS[node().kind].color }}>
                    <Icon class="h-3.5 w-3.5 shrink-0" />
                    <span class="shrink-0 font-mono text-sm tracking-wider uppercase">{KINDS[node().kind].label}</span>
                    <span class="min-w-0 truncate text-sm text-bone-200">{node().name}</span>
                  </div>
                </Show>
                <Show when={props.problemIds.has(node().id)}>
                  <span class={`absolute h-2.5 w-2.5 rounded-full bg-vermilion-400 ${isPortal() ? "top-4 right-4" : "top-3 right-3"}`} title="Something here needs attention" />
                </Show>
                {body(node)}
              </div>
            );
          }}
        </For>
      </div>

      <Show when={menuAt()}>
        {(at) => <AddMenu left={at().left} top={at().top} isLinked={props.adding?.from !== undefined} onPick={props.onAdd} onClose={props.onCancelAdd} />}
      </Show>

      <Show when={linking()}>
        <div role="status" class="pointer-events-none absolute top-4 left-1/2 z-30 w-max max-w-[calc(100%-1.5rem)] -translate-x-1/2 rounded-sm border border-brass-400/55 bg-ink-900/95 px-3.5 py-2 font-mono text-sm text-brass-400 shadow-xl">
          Drop onto a node to link it, or onto nothing to add one
        </div>
      </Show>

      <Show when={landing()}>
        <div role="status" class="pointer-events-none absolute top-4 left-1/2 z-30 w-max max-w-[calc(100%-1.5rem)] -translate-x-1/2 rounded-sm border border-brass-400/55 bg-ink-900/95 px-3.5 py-2 font-mono text-sm text-brass-400 shadow-xl">
          Let go to stack them
        </div>
      </Show>

      <Show when={selected().size > 1 || props.state.picking}>
        <div role="toolbar" aria-label="Selection" data-control class="absolute top-4 left-1/2 z-30 flex -translate-x-1/2 items-center gap-1 rounded-sm border border-brass-400/55 bg-ink-900/95 p-1 pl-3 font-mono text-sm whitespace-nowrap text-bone-100 shadow-xl">
          <span role="status" class="pr-1">{selected().size} selected</span>
          <button type="button" class="flex h-8 items-center rounded-[2px] px-2.5 text-brass-400 hover:bg-ink-750 pointer-coarse:h-11" title={withHint("Stack what follows each other", "stackSelected")} onClick={() => props.onAction("stackSelected")}>Stack</button>
          <button type="button" class="flex h-8 items-center rounded-[2px] px-2.5 text-brass-400 hover:bg-ink-750 pointer-coarse:h-11" title={withHint("Have what follows them go through portals", "portalSelected")} onClick={() => props.onAction("portalSelected")}>Portal</button>
          <button type="button" class="flex h-8 items-center rounded-[2px] px-2.5 text-vermilion-400 hover:bg-ink-750 pointer-coarse:h-11" onClick={() => props.onAction("deleteSelected")}>Delete</button>
          <button type="button" class="flex h-8 items-center rounded-[2px] px-2.5 text-bone-200 hover:bg-ink-750 pointer-coarse:h-11" onClick={() => props.onAction("clearSelection")}>Done</button>
        </div>
      </Show>

      <div role="toolbar" aria-label="Canvas controls" data-control class="canvas-controls absolute right-4 bottom-4 z-20 flex items-center gap-1 rounded-sm border border-bone-300/20 bg-ink-900/92 p-1 shadow-2xl backdrop-blur">
        <For each={TOOLS}>
          {(tool) => (
            <button
              type="button" class="flex h-8 w-8 items-center justify-center rounded-[2px] text-bone-200 transition hover:bg-ink-750 hover:text-bone-100 disabled:opacity-35"
              title={withHint(tool.label, tool.action)} aria-label={tool.label} disabled={tool.onSelection === true && selected().size === 0}
              onClick={() => props.onAction(tool.action)}
            >
              <tool.icon class="h-4 w-4" />
            </button>
          )}
        </For>
        <button
          type="button" class="ml-1 flex h-8 items-center gap-1.5 rounded-[2px] bg-brass-500/22 px-3 font-mono text-sm font-medium text-brass-400 transition hover:bg-brass-500/32"
          title={withHint("Add a node", "createHere")} onClick={() => props.onAction("addPassage")}
        >
          <Plus class="h-3.5 w-3.5" /> Add
        </button>
      </div>
    </div>
  );
}

const KINDS_WITH_HEADER = KIND_ORDER.filter((kind) => kind !== "portal");

const TOOLS: ReadonlyArray<{ label: string; action: Action; icon: Component<{ class?: string }>; onSelection?: boolean }> = [
  { label: "Zoom out", action: "zoomOut", icon: Minus },
  { label: "Zoom in", action: "zoomIn", icon: Plus },
  { label: "Fit everything in view", action: "fitView", icon: Maximize2 },
  { label: "Arrange left to right", action: "autoLayout", icon: LayoutGrid },
  { label: "Turn into portals, or back into links", action: "portalSelected", icon: ArrowRightToLine, onSelection: true },
  { label: "Copy", action: "copyPassages", icon: Copy, onSelection: true },
  { label: "Cut", action: "cutPassages", icon: Scissors, onSelection: true },
  { label: "Paste", action: "pastePassages", icon: ClipboardPaste },
];

/** Picks what kind of node to add, by click or by its number. */
function AddMenu(props: { left: number; top: number; isLinked: boolean; onPick: (kind: Addable) => void; onClose: () => void }) {
  let menu: HTMLDivElement | undefined;
  onSettled(() => {
    const { clientWidth, clientHeight } = menu!.parentElement!;
    const keepIn = (at: number, size: number, room: number) => `${Math.max(8, Math.min(at, room - size - 8))}px`;
    menu!.style.left = keepIn(menu!.offsetLeft, menu!.offsetWidth, clientWidth);
    menu!.style.top = keepIn(menu!.offsetTop, menu!.offsetHeight, clientHeight);
    menu!.querySelector("button")?.focus({ preventScroll: true });
  });
  return (
    <div
      ref={menu} data-control role="menu" aria-label="Add a node"
      class="absolute z-40 w-[310px] max-w-[calc(100%-1rem)] rounded-sm border border-brass-400/55 bg-ink-900 p-1 shadow-2xl"
      style={{ left: `${props.left}px`, top: `${props.top}px` }}
      onKeyDown={(e) => {
        const kind = KIND_ORDER[Number(e.key) - 1];
        const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
        if (kind) props.onPick(kind);
        else if (e.key === "Escape") props.onClose();
        else if (step) {
          const buttons = [...menu!.querySelectorAll("button")];
          buttons.at((buttons.indexOf(document.activeElement as HTMLButtonElement) + step) % buttons.length)?.focus();
        } else return;
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      <p class="flex items-center gap-1.5 px-2 py-1.5 font-mono text-sm text-bone-400">
        <Show when={props.isLinked} fallback={<><Plus class="h-3.5 w-3.5" /> Add a node</>}><CornerDownRight class="h-3.5 w-3.5" /> What comes next?</Show>
      </p>
      <For each={KIND_ORDER}>
        {(kind, index) => {
          const Icon = KIND_ICONS[kind];
          return (
            <button
              type="button" role="menuitem" class="flex w-full items-center gap-2.5 rounded-[2px] px-2 py-1.5 text-left hover:bg-ink-750 focus-visible:bg-ink-750 pointer-coarse:min-h-11"
              onClick={() => props.onPick(kind)}
            >
              <span style={{ color: KINDS[kind].color }}><Icon class="h-4 w-4" /></span>
              <span class="min-w-0 flex-1"><span class="block text-sm text-bone-100">{KINDS[kind].label}</span><span class="block truncate text-sm text-bone-400">{KINDS[kind].hint}</span></span>
              <kbd class="font-mono text-sm text-bone-500">{index() + 1}</kbd>
            </button>
          );
        }}
      </For>
    </div>
  );
}
