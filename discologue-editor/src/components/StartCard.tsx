import { createMemo, For, Show } from "solid-js";
import { Filter, Flag } from "@lucide/solid";
import type { LinkEnd } from "~/canvas/canvas";
import type { Presence } from "~/backend/conversation";
import { START_WIDTH } from "~/domain/layout";
import { type ConversationGraph, type Position, type References, OTHERWISE, START_ID, formatCondition } from "~/domain/schema";
import { LinkControls } from "./LinkControls";
import { PresenceAvatars } from "./PresenceAvatars";

interface StartCardProps {
  graph: ConversationGraph;
  known: References;
  position: Position;
  isSelected: boolean;
  isDragged: boolean;
  hasWarning: boolean;
  canWrite: boolean;
  /** Others editing the Openings. */
  presence: ReadonlyArray<Presence>;
  /** What each Passage is called, also deleted ones. */
  titles: ReadonlyMap<string, string>;
  color: string;
  linkHint: string;
  ref: (element: HTMLDivElement) => void;
  onDisconnect: (end: LinkEnd) => void;
}

/** Where a Conversation begins. The first Opening whose Condition is met decides, or else it's the Entry Point. */
export function StartCard(props: StartCardProps) {
  const openings = createMemo(() => props.graph.openings ?? []);
  const isGone = (targetId: string | null) => targetId !== null && !props.graph.nodes.some(({ id }) => id === targetId);
  const titleOf = (targetId: string) => props.titles.get(targetId) ?? "a missing Passage";

  /** Which Passage a line leads to. */
  const target = (targetId: () => string | null) => (
    <p class={`truncate font-mono text-sm ${targetId() === null || isGone(targetId()) ? "text-vermilion-400" : "text-bone-400"}`}>
      {targetId() === null ? "→ choose a Passage" : `→ ${isGone(targetId()) ? "deleted " : ""}${titleOf(targetId()!)}`}
    </p>
  );
  const controls = (optionId: () => string, name: () => string, targetId: () => string | null, canDetach: () => boolean) => (
    <LinkControls
      end={{ cardId: START_ID, optionId: optionId(), failure: false }}
      name={name()}
      targetTitle={targetId() === null ? undefined : titleOf(targetId()!)}
      color={props.color}
      hint={props.linkHint}
      isSelected={props.isSelected}
      canDetach={canDetach()}
      onDisconnect={props.onDisconnect}
    />
  );

  return (
    <div
      ref={(element) => props.ref(element)}
      data-node-id={START_ID}
      role="button"
      tabindex={0}
      aria-label={`Start, ${openings().length} Opening${openings().length === 1 ? "" : "s"}`}
      class={`paper-grain absolute rounded-sm transition-shadow duration-150 ${
        props.isDragged ? "z-30 cursor-grabbing" : "cursor-pointer"
      } ${props.isSelected ? "z-20" : "z-10"}`}
      style={{
        left: `${props.position.x}px`,
        top: `${props.position.y}px`,
        width: `${START_WIDTH}px`,
        background: props.isSelected
          ? "linear-gradient(180deg, var(--node-selected-top) 0%, var(--node-selected-bottom) 100%)"
          : "linear-gradient(180deg, var(--node-top) 0%, var(--node-bottom) 100%)",
        border: props.isSelected ? "1.5px solid var(--color-brass-400)" : "1px solid var(--border)",
        "box-shadow": props.isSelected ? "0 20px 44px -14px var(--node-shadow)" : "0 14px 32px -12px var(--node-shadow)",
      }}
    >
      <div class="pointer-events-none absolute -top-4 -right-3 z-30">
        <PresenceAvatars people={[...props.presence]} size="md" />
      </div>
      <div class="flex items-center gap-2 px-4 py-3 text-brass-400">
        <Flag class="h-4 w-4 shrink-0" />
        <span class="flex-1 text-sm font-semibold tracking-[0.1em] uppercase">Start</span>
        <Show when={props.hasWarning}>
          <span class="h-2.5 w-2.5 rounded-full bg-vermilion-400" title="Something about the start needs attention" />
        </Show>
      </div>
      <div class="border-t border-bone-300/12 bg-ink-950/45 py-1.5">
        <For each={openings()} keyed={(opening) => opening.id}>
          {(opening, index) => (
            <div data-option={opening().id} class="group relative flex items-start gap-2 py-2 pr-9 pl-4 pointer-coarse:pr-14 hover:bg-bone-100/[0.04]">
              <span class="mt-0.5 shrink-0 font-mono text-sm font-medium text-bone-300">{index() + 1}.</span>
              <div class="min-w-0 flex-1 space-y-0.5">
                <p
                  class={`line-clamp-2 font-mono text-sm break-words ${opening().condition ? "text-violet-400" : "text-vermilion-400"}`}
                  title={opening().condition ? `IF ${formatCondition(opening().condition, props.known)}` : undefined}
                >
                  <Filter class="mr-1 inline h-3 w-3" />
                  {opening().condition ? `if ${formatCondition(opening().condition, props.known)}` : "needs a Condition"}
                </p>
                {target(() => opening().targetId)}
              </div>
              {controls(() => opening().id, () => `Opening ${index() + 1}`, () => opening().targetId, () => props.canWrite)}
            </div>
          )}
        </For>
        {/* There's always somewhere to begin, so this one can't be taken away. */}
        <div data-option={OTHERWISE} class="group relative space-y-0.5 py-2 pr-9 pl-4 hover:bg-bone-100/[0.04]">
          <p class="font-mono text-sm text-bone-200">{openings().length > 0 ? "otherwise" : "always"}</p>
          {target(() => props.graph.startNodeId)}
          {controls(() => OTHERWISE, () => "Entry Point", () => props.graph.startNodeId, () => false)}
        </div>
      </div>
    </div>
  );
}
