import { createMemo, For, Show } from "solid-js";
import { Flag, Plus } from "@lucide/solid";
import type { Place, Presence } from "~/backend/conversation";
import { type ConversationGraph, type Opening, OTHERWISE, buildReferences, createId } from "~/domain/schema";
import { ConditionBuilder } from "./ConditionBuilder";
import { OrderButtons, movedBy } from "./OrderButtons";
import { PassageSelect } from "./PassageSelect";
import { PresenceField } from "./PresenceField";

interface StartPanelProps {
  /** Whether the person has Write. */
  canWrite: boolean;
  graph: ConversationGraph;
  onChangeOpenings: (change: (openings: ReadonlyArray<Opening>) => ReadonlyArray<Opening>) => void;
  onSetStartNode: (nodeId: string) => void;
  onSelectNode: (nodeId: string) => void;
  /** Where everyone else is. */
  presence: ReadonlyArray<Presence>;
  onPlace: (place: Place | undefined) => void;
}

/** The server refuses more. */
const MAX_OPENINGS = 50;

/** Where a Conversation begins, and on what Conditions. */
export function StartPanel(props: StartPanelProps) {
  const known = createMemo(() => buildReferences(props.graph));
  const openings = createMemo(() => props.graph.openings ?? []);
  const update = (id: string, change: Partial<Opening>) =>
    props.onChangeOpenings((all) => all.map((each) => (each.id === id ? { ...each, ...change } : each)));
  const place = (field: string): Place => ({ subject: "conversation", id: props.graph.id, field });

  return (
    <div class="flex h-full flex-col overflow-y-auto px-4 pt-3.5 pb-10">
      <h2 class="inline-flex items-center gap-2 font-mono text-sm font-medium tracking-[0.1em] text-brass-400 uppercase">
        <Flag class="h-3.5 w-3.5" />
        Start
      </h2>
      <p class="mt-2 text-sm leading-relaxed text-bone-400">
        When the Conversation starts, its Openings are checked from the top. It begins with the first whose Condition
        is met, or else at the Entry Point.
      </p>

      <fieldset disabled={!props.canWrite} class="contents [&_button:disabled]:pointer-events-none [&_button:disabled]:opacity-45">
        <div class="mt-4 space-y-2.5 border-t border-bone-300/10 pt-3.5">
          <div class="flex items-center justify-between gap-2">
            <div class="flex items-center gap-2">
              <span class="font-mono text-sm tracking-[0.12em] text-bone-300 uppercase">Openings</span>
              <Show when={openings().length > 0}>
                <span class="rounded-[2px] bg-ink-800 px-1.5 py-1 font-mono text-sm text-bone-300">{openings().length}</span>
              </Show>
            </div>
            <Show when={props.canWrite && openings().length < MAX_OPENINGS}>
              <button
                type="button"
                class="inline-flex items-center gap-1 rounded-[2px] border border-brass-400/40 bg-brass-500/15 px-2 py-1 font-mono text-sm font-medium text-brass-400 transition hover:bg-brass-500/25 pointer-coarse:min-h-10"
                onClick={() => props.onChangeOpenings((all) => [...all, { id: createId("opening"), targetId: null }])}
              >
                <Plus class="h-3 w-3" />
                Add Opening
              </button>
            </Show>
          </div>

          <For each={openings()} keyed={(opening) => opening.id}>
            {(opening, index) => (
              <section
                aria-label={`Opening ${index() + 1}`}
                class="space-y-2 rounded-[2px] border border-bone-300/16 bg-ink-950/80 p-2.5"
              >
                <div class="flex items-center justify-between gap-2">
                  <span class="font-mono text-sm font-semibold tracking-wider text-brass-400 uppercase">Opening {index() + 1}</span>
                  <div class="flex items-center gap-0.5">
                    <OrderButtons
                      name={`Opening ${index() + 1}`}
                      index={index()}
                      count={openings().length}
                      onMove={(by) => props.onChangeOpenings((all) => movedBy(all, opening().id, by))}
                      onRemove={() => props.onChangeOpenings((all) => all.filter((each) => each.id !== opening().id))}
                    />
                  </div>
                </div>
                <PresenceField place={place(`${opening().id}/condition`)} presence={props.presence} onPlace={props.onPlace}>
                  <ConditionBuilder
                    condition={opening().condition}
                    known={known()}
                    onChange={(condition) => update(opening().id, { condition })}
                  />
                </PresenceField>
                <Show when={!opening().condition}>
                  <p class="text-sm text-vermilion-400">The Conversation never begins with it without a Condition.</p>
                </Show>
                <PassageSelect
                  graph={props.graph}
                  label={`Passage that Opening ${index() + 1} leads to`}
                  value={opening().targetId ?? undefined}
                  mustLead
                  onChange={(targetId) => update(opening().id, { targetId })}
                  onSelectNode={props.onSelectNode}
                  place={place(`${opening().id}/link`)}
                  presence={props.presence}
                  onPlace={props.onPlace}
                />
              </section>
            )}
          </For>

          <section aria-label="Otherwise" class="space-y-2 rounded-[2px] border border-bone-300/16 bg-ink-950/80 p-2.5">
            <span class="font-mono text-sm font-semibold tracking-wider text-bone-200 uppercase">
              {openings().length > 0 ? "Otherwise" : "Always"}
            </span>
            <PassageSelect
              graph={props.graph}
              label="Entry Point"
              value={props.graph.startNodeId}
              mustLead
              onChange={(targetId) => { if (targetId !== null) props.onSetStartNode(targetId); }}
              onSelectNode={props.onSelectNode}
              place={place(OTHERWISE)}
              presence={props.presence}
              onPlace={props.onPlace}
            />
          </section>
        </div>
      </fieldset>
    </div>
  );
}
