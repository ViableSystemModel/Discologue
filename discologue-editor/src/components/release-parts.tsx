import { createMemo, createSignal, For, Show } from "solid-js";
import { AlertTriangle, Pencil } from "@lucide/solid";
import type { JSX } from "@solidjs/web";
import type { Unreleased } from "~/backend/workspace";
import { LocalTime } from "~/components/LocalTime";
import { StatusNote } from "~/components/StatusNote";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { Textarea } from "~/components/ui/textarea";
import type { Misfit } from "~/domain/releases";
import type { ConversationGraph, GraphDiagnostic } from "~/domain/schema";
import { createTask } from "~/lib/task";
import type { MyGameRelease, MyTeamRelease } from "~/spacetime_bindings/types";

/** What Team Releases and Game Releases show alike. */

/** The server refuses longer ones. */
const MAX_NAME_LENGTH = 80;
const MAX_NOTES_LENGTH = 5000;

export const count = (many: number, what: string) => `${many} ${what}${many === 1 ? "" : "s"}`;
export const primary = "h-9 w-fit rounded-[2px] border border-brass-400/65 bg-brass-500/25 px-4 font-mono text-xs font-medium text-brass-400 hover:bg-brass-500/35";
export const secondary = "h-9 w-fit rounded-[2px] border border-bone-300/20 bg-ink-850 px-4 font-mono text-xs text-bone-100 hover:border-brass-400/60";

/** What every release says of itself, with its name and notes to change for those who may. */
export function ReleaseCard(props: {
  /** Tells its fields from those of other releases on the page. */
  id: string;
  /** Such as "Release", before its number. */
  what: string;
  release: Pick<MyTeamRelease | MyGameRelease, "number" | "name" | "notes" | "madeBy" | "madeAt">;
  canDescribe: boolean;
  /** Asks the server to change the name and notes. */
  describe: (description: { name?: string; notes?: string }) => Promise<void>;
  ready: boolean;
  children: JSX.Element;
}) {
  const [editing, setEditing] = createSignal(false);
  const [name, setName] = createSignal("");
  const [notes, setNotes] = createSignal("");
  const task = createTask();

  const edit = () => {
    setName(props.release.name ?? "");
    setNotes(props.release.notes ?? "");
    task.clear();
    setEditing(true);
  };
  const save = async (e: SubmitEvent) => {
    e.preventDefault();
    const description = { name: name().trim() || undefined, notes: notes().trim() || undefined };
    if (await task.run(() => props.describe(description), "Saved.")) setEditing(false);
  };

  return (
    <li class="flex flex-col gap-2 rounded-[2px] border border-bone-300/15 bg-ink-950/70 px-4 py-3 text-sm text-bone-300">
      <div class="flex items-start justify-between gap-3">
        <div class="min-w-0">
          <p class="font-serif text-lg break-words text-bone-100">
            {props.what} {props.release.number}
            <Show when={props.release.name}>{(name) => <>: {name()}</>}</Show>
          </p>
          <p class="font-mono text-xs text-bone-400">
            <LocalTime at={props.release.madeAt.toDate()} /> · {props.release.madeBy}
          </p>
        </div>
        <Show when={props.canDescribe && !editing()}>
          <button
            type="button"
            aria-label={`Edit the name and notes of ${props.what} ${props.release.number}`}
            onClick={edit}
            class="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-[2px] border border-bone-300/20 bg-ink-850 px-2.5 font-mono text-xs text-bone-100 transition hover:border-brass-400/60"
          >
            <Pencil class="h-3.5 w-3.5" />
            Edit
          </button>
        </Show>
      </div>

      <Show
        when={editing()}
        fallback={
          <Show when={props.release.notes}>{(notes) => <p class="break-words whitespace-pre-wrap text-bone-200">{notes()}</p>}</Show>
        }
      >
        <form onSubmit={(e) => void save(e)} class="flex flex-col gap-3">
          <Description
            id={props.id}
            name={name()} setName={setName}
            notes={notes()} setNotes={setNotes}
            disabled={task.busy()}
          />
          <div class="flex gap-2">
            <Button type="submit" disabled={!props.ready || task.busy()} class={primary}>Save</Button>
            <Button type="button" disabled={task.busy()} onClick={() => setEditing(false)} class={secondary}>Cancel</Button>
          </div>
        </form>
      </Show>
      <StatusNote status={task.status()} />

      {props.children}
    </li>
  );
}

/** The Conversations in a Team Release. */
export const ReleasedNames = (props: { release: MyTeamRelease }) => (
  <details>
    <summary class="cursor-pointer">{count(props.release.conversations.length, "Conversation")}</summary>
    <ul class="mt-1 list-disc pl-5 break-words">
      <For each={props.release.conversations} keyed={(each) => each.conversationCopyId}>
        {(each) => <li>{each().name}</li>}
      </For>
    </ul>
  </details>
);

/** What no longer fits a Team Release, or changed its name in game code, since it was made. */
export function Misfits(props: {
  release: MyTeamRelease;
  /** Undefined until they're looked for. */
  misfits: Misfit[] | undefined;
}) {
  const misfits = createMemo(() => props.misfits ?? []);
  const renamed = () => props.release.conversations.filter((each) => each.currentIdentifier !== undefined && each.currentIdentifier !== each.identifier);
  return (
    <Show when={misfits().length + renamed().length > 0}>
      <ul class="flex flex-col gap-2 rounded-[2px] border border-brass-400/40 break-words bg-brass-500/12 px-3 py-2 text-brass-400">
        <For each={misfits()} keyed={(misfit) => `${misfit.of} ${misfit.id}`}>
          {(misfit) => (
            <li>
              <details>
                <summary class="cursor-pointer">
                  The {misfit().of === "voice" ? "Voice" : "State Variable"} “{misfit().name}”{" "}
                  {misfit().deleted ? "was deleted" : "last changed"} on <LocalTime at={new Date(misfit().changedAt)} />, after
                  this release. {count(misfit().problems.length, "place")} in it no longer {misfit().problems.length === 1 ? "fits" : "fit"}.
                </summary>
                <ul class="mt-1 list-disc pl-5 text-bone-200">
                  <For each={misfit().problems}>
                    {({ conversation, message }) => <li>{conversation}: {message}</li>}
                  </For>
                </ul>
              </details>
            </li>
          )}
        </For>
        <For each={renamed()} keyed={(each) => each.conversationCopyId}>
          {(each) => (
            <li>
              The Identifier of “{each().name}” was <code>{each().identifier}</code> in this release. It changed to{" "}
              <code>{each().currentIdentifier}</code>
              <Show when={each().identifiedAt}>{(at) => <> on <LocalTime at={at().toDate()} />, after this release</>}</Show>.
            </li>
          )}
        </For>
      </ul>
    </Show>
  );
}

/** What's different in Conversations as they are now from the last release of their Team. */
export function WhatChanged(props: { conversations: Unreleased[]; /** What to say when nothing is. */ unchanged: string }) {
  const named = (since: Unreleased["sinceLastRelease"]) =>
    props.conversations.filter((each) => each.sinceLastRelease === since).map(({ graph }) => graph.title);
  return (
    <>
      <Names label="New" names={named("New")} />
      <Names label="Changed" names={named("Changed")} />
      <Show when={named("Unchanged").length > 0}>
        <p class="text-bone-400">
          {named("Unchanged").length === props.conversations.length
            ? props.unchanged
            : `${count(named("Unchanged").length, "Conversation")} the same as in the last release.`}
        </p>
      </Show>
    </>
  );
}

/** What someone may want to look at before releasing Conversations as they are now. */
export function Flaws(props: {
  conversations: Unreleased[];
  /** Undefined until what the Game's Conversations share has arrived. */
  problemsIn: ((graph: ConversationGraph) => ReadonlyArray<GraphDiagnostic>) | undefined;
}) {
  const flawed = createMemo(() => {
    const find = props.problemsIn;
    return find && props.conversations.map(({ graph }) => ({ graph, problems: find(graph) })).filter(({ problems }) => problems.length > 0);
  });
  return (
    <>
      <Show when={!flawed()}>
        <p class="text-sm text-bone-400">Looking for problems in them…</p>
      </Show>
      <Show when={flawed()?.length}>
        <div class="flex flex-col gap-2">
          <p class="flex items-center gap-2 text-sm text-brass-400">
            <AlertTriangle class="h-4 w-4 shrink-0" />
            You can release these as they are, but there’s something to look at first:
          </p>
          <For each={flawed() ?? []} keyed={({ graph }) => graph.id}>
            {(each) => (
              <details class="rounded-[2px] border border-bone-300/15 px-3 py-2 text-sm text-bone-200">
                <summary class="cursor-pointer">
                  {each().graph.title} ({each().problems.length})
                </summary>
                <ul class="mt-2 flex list-disc flex-col gap-1 pl-5 text-bone-300">
                  <For each={each().problems}>{(problem) => <li>{problem.message}</li>}</For>
                </ul>
                <a
                  href={`/editor?conversationId=${each().graph.id}`}
                  class="mt-2 inline-block font-mono text-xs text-brass-400 hover:underline"
                >
                  Open this Conversation
                </a>
              </details>
            )}
          </For>
        </div>
      </Show>
    </>
  );
}

const Names = (props: { label: string; names: string[] }) => (
  <Show when={props.names.length > 0}>
    <p>
      <span class="font-mono text-xs text-brass-400">{props.label}:</span> {props.names.join(", ")}
    </p>
  </Show>
);

/** The fields for a name and notes. */
export function Description(props: {
  id: string;
  name: string;
  setName: (name: string) => void;
  notes: string;
  setNotes: (notes: string) => void;
  disabled: boolean;
}) {
  const label = "font-mono text-xs tracking-[0.12em] text-bone-300 uppercase";
  const field = "rounded-[2px] border-bone-300/25 bg-ink-950 text-bone-100 placeholder:text-bone-500";
  return (
    <>
      <div class="flex flex-col gap-1.5">
        <Label for={`${props.id}-name`} class={label}>Name (optional)</Label>
        <Input
          id={`${props.id}-name`}
          type="text"
          placeholder="e.g. Vertical slice"
          maxlength={MAX_NAME_LENGTH}
          value={props.name}
          onValueChange={(value) => props.setName(value)}
          disabled={props.disabled}
          class={`h-9 ${field}`}
        />
      </div>
      <div class="flex flex-col gap-1.5">
        <Label for={`${props.id}-notes`} class={label}>Notes (optional)</Label>
        <Textarea
          id={`${props.id}-notes`}
          placeholder="What others should know about it"
          maxlength={MAX_NOTES_LENGTH}
          value={props.notes}
          onInput={(e) => props.setNotes(e.currentTarget.value)}
          disabled={props.disabled}
          class={field}
        />
      </div>
    </>
  );
}
