import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import { AlertTriangle, Package, Pencil, RefreshCw } from "@lucide/solid";
import type { Unreleased } from "~/backend/workspace";
import { LocalTime } from "~/components/LocalTime";
import { StatusNote } from "~/components/StatusNote";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { Textarea } from "~/components/ui/textarea";
import { findMisfits, type Misfit, type SharedDefinitions, withShared } from "~/domain/releases";
import { createEditorRuntime } from "~/domain/runtime";
import type { ConversationGraph, GraphDiagnostic } from "~/domain/schema";
import { report } from "~/errors/errors";
import { createTask } from "~/lib/task";
import type { useWorkspace } from "~/lib/workspace";
import type { MyTeam, MyTeamRelease } from "~/spacetime_bindings/types";

type Workspace = ReturnType<typeof useWorkspace>;

/** How many to show at first, and more of each time. Each one shown is also checked. */
const PAGE = 10;
/** The server refuses longer ones. */
const MAX_NAME_LENGTH = 80;
const MAX_NOTES_LENGTH = 5000;

const count = (many: number, what: string) => `${many} ${what}${many === 1 ? "" : "s"}`;
const primary = "h-9 w-fit rounded-[2px] border border-brass-400/65 bg-brass-500/25 px-4 font-mono text-xs font-medium text-brass-400 hover:bg-brass-500/35";
const secondary = "h-9 w-fit rounded-[2px] border border-bone-300/20 bg-ink-850 px-4 font-mono text-xs text-bone-100 hover:border-brass-400/60";

/** A Team's releases for everyone on its Game, and making them for those who may. */
export function TeamReleases(props: { team: MyTeam; workspace: Workspace }) {
  const runtime = createEditorRuntime();
  onCleanup(() => void runtime.dispose());

  const [limit, setLimit] = createSignal(PAGE);
  const releases = createMemo(() =>
    props.workspace.releases().filter((release) => release.teamId === props.team.teamId).sort((a, b) => b.number - a.number));
  const shown = createMemo(() => releases().slice(0, limit()));

  const [shared, setShared] = createSignal<SharedDefinitions>();
  const gameId = createMemo(() => props.team.gameId);
  createEffect(gameId, (id) => {
    setShared(undefined);
    return props.workspace.watchShared(id, setShared);
  });

  /** What was released, by `conversationCopyId`. Null when it couldn't be read. */
  const [contents, setContents] = createSignal<ReadonlyMap<bigint, ConversationGraph | null>>(new Map());
  const [unchecked, setUnchecked] = createSignal(false);
  const asked = new Set<bigint>();
  createEffect(() => [props.workspace.ready(), shown()] as const, ([ready, releases]) => {
    const ids = [...new Set(releases.flatMap(({ conversations }) => conversations.map((each) => each.conversationCopyId)))]
      .filter((id) => !asked.has(id));
    if (!ready || ids.length === 0) return;
    for (const id of ids) asked.add(id);
    props.workspace.readReleased(ids).then((found) => {
      setContents((known) => new Map([...known, ...ids.map((id) => [id, found.get(id) ?? null] as const)]));
      setUnchecked(false);
    }, (error) => {
      report(error);
      // Again after the next change or reconnect.
      for (const id of ids) asked.delete(id);
      setUnchecked(true);
    });
  });

  const problemsIn = (graph: ConversationGraph, definitions: SharedDefinitions) =>
    runtime.validateGraph(withShared(graph, definitions));
  const checker = createMemo(() => {
    const definitions = shared();
    return definitions && ((graph: ConversationGraph) => problemsIn(graph, definitions));
  });
  /** What's wrong with each now. Releases have many in common. */
  const found = createMemo(() => {
    const definitions = shared();
    return definitions && new Map([...contents()].map(([id, graph]) => [id, graph ? problemsIn(graph, definitions) : []]));
  });
  const misfitsOf = (release: MyTeamRelease): Misfit[] | undefined => {
    const [diagnostics, definitions] = [found(), shared()];
    if (!diagnostics || !definitions || release.conversations.some((each) => !diagnostics.has(each.conversationCopyId))) return;
    return findMisfits(
      release.conversations.map((each) => ({ conversation: each.name, diagnostics: diagnostics.get(each.conversationCopyId)! })),
      definitions,
      Number(release.madeAt.microsSinceUnixEpoch) / 1000,
    );
  };

  const checking = () => !unchecked() && shown().some((release) => misfitsOf(release) === undefined);

  return (
    <section class="flex flex-col gap-4 rounded-[2px] border border-bone-300/18 bg-ink-900/75 p-6">
      <div class="flex flex-col gap-1">
        <h2 class="flex items-center gap-2 font-mono text-xs tracking-[0.14em] text-bone-300 uppercase">
          <Package class="h-3.5 w-3.5 text-brass-400" />
          Team Releases ({releases().length})
        </h2>
        <p class="text-sm text-bone-400">
          Each has all of this Team’s Conversations, as they were when it was made. Everyone on the Game can read them.
        </p>
      </div>

      <Show
        when={props.team.canRelease}
        fallback={
          <Show when={props.team.role !== undefined || props.team.canManage}>
            <p class="text-sm text-bone-400">
              {props.team.role === undefined
                ? "To make one, join this Team."
                : "This Team’s owners choose who may make them."}
            </p>
          </Show>
        }
      >
        <MakeRelease
          team={props.team}
          number={(releases()[0]?.number ?? 0) + 1}
          problemsIn={checker()}
          workspace={props.workspace}
        />
      </Show>

      <Show when={checking()}>
        <p class="text-sm text-bone-400">Checking whether these still fit the Game’s Voices and State Variables…</p>
      </Show>
      <Show when={unchecked()}>
        <p class="text-sm text-vermilion-400">
          Couldn’t check whether these still fit the Game’s Voices and State Variables. Reload the page to try again.
        </p>
      </Show>
      <Show when={releases().length > 0} fallback={<p class="text-sm text-bone-400">None yet.</p>}>
        <ul class="flex flex-col gap-2">
          <For each={shown()} keyed={(release) => release.teamReleaseId}>
            {(release) => (
              <ReleaseItem
                release={release()}
                misfits={misfitsOf(release())}
                canDescribe={props.team.canRelease}
                workspace={props.workspace}
              />
            )}
          </For>
        </ul>
      </Show>
      <Show when={releases().length > limit()}>
        <button
          type="button"
          onClick={() => setLimit((most) => most + PAGE)}
          class="w-fit font-mono text-xs text-brass-400 hover:underline"
        >
          Show older ones
        </button>
      </Show>
    </section>
  );
}

function MakeRelease(props: {
  team: MyTeam;
  number: number;
  /** Undefined until what the Game's Conversations share has arrived. */
  problemsIn: ((graph: ConversationGraph) => ReadonlyArray<GraphDiagnostic>) | undefined;
  workspace: Workspace;
}) {
  const [preview, setPreview] = createSignal<Unreleased[]>();
  const [name, setName] = createSignal("");
  const [notes, setNotes] = createSignal("");
  const looking = createTask();
  const making = createTask();
  const blocked = () => !props.workspace.ready() || looking.busy() || making.busy();

  const look = async () => {
    const { teamId } = props.team;
    making.clear();
    if (await looking.run(async () => { setPreview(await props.workspace.previewTeamRelease(teamId)); }, "")) looking.clear();
  };
  const close = () => {
    setPreview(undefined);
    setName("");
    setNotes("");
  };
  const make = async (e: SubmitEvent) => {
    e.preventDefault();
    const release = { teamId: props.team.teamId, name: name().trim() || undefined, notes: notes().trim() || undefined };
    if (await making.run(() => props.workspace.run((server) => server.makeTeamRelease(release)), "The release is made.")) close();
  };

  const named = (since: Unreleased["sinceLastRelease"]) =>
    (preview() ?? []).filter((each) => each.sinceLastRelease === since).map(({ graph }) => graph.title);
  const flawed = createMemo(() => {
    const find = props.problemsIn;
    return find && (preview() ?? []).map(({ graph }) => ({ graph, problems: find(graph) })).filter(({ problems }) => problems.length > 0);
  });

  return (
    <div class="flex flex-col gap-3">
      <Show
        when={preview()}
        fallback={
          <Button type="button" disabled={blocked()} onClick={() => void look()} class={primary}>
            <Package class="h-3.5 w-3.5" />
            {looking.busy() ? "Looking at what changed…" : "Make a release…"}
          </Button>
        }
      >
        {(conversations) => (
          <form
            onSubmit={(e) => void make(e)}
            aria-label={`Make release ${props.number}`}
            class="flex flex-col gap-4 rounded-[2px] border border-brass-400/35 bg-ink-950/70 p-4"
          >
            <Show
              when={conversations().length > 0}
              fallback={<p class="text-sm text-bone-300">This Team has no Conversations of its own to release yet.</p>}
            >
              <div class="flex flex-col gap-2 text-sm text-bone-200">
                <p class="font-serif text-lg text-bone-100">What release {props.number} will have</p>
                <Names label="New" names={named("New")} />
                <Names label="Changed" names={named("Changed")} />
                <Show when={named("Unchanged").length > 0}>
                  <p class="text-bone-400">
                    {named("Unchanged").length === conversations().length
                      ? "Nothing has changed since the last release."
                      : `${count(named("Unchanged").length, "Conversation")} the same as in the last release.`}
                  </p>
                </Show>
              </div>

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

              <Description
                id="new-release"
                name={name()} setName={setName}
                notes={notes()} setNotes={setNotes}
                disabled={making.busy()}
              />
              <p class="text-sm text-bone-300">
                Everyone on this Game’s Teams, and the Game’s owner, will be able to read these Conversations as they are
                when you make the release, also those who can’t open them. It can’t be changed or deleted afterwards, apart
                from its name and notes.
              </p>
            </Show>
            <div class="flex flex-wrap gap-2">
              <Show when={conversations().length > 0}>
                <Button type="submit" disabled={blocked()} class={primary}>
                  <Package class="h-3.5 w-3.5" />
                  Make release {props.number}
                </Button>
              </Show>
              <Button type="button" disabled={blocked()} onClick={() => void look()} class={secondary}>
                <RefreshCw class="h-3.5 w-3.5" />
                Look again
              </Button>
              <Button type="button" disabled={making.busy()} onClick={close} class={secondary}>
                Cancel
              </Button>
            </div>
          </form>
        )}
      </Show>
      <StatusNote status={looking.status()} />
      <StatusNote status={making.status()} />
    </div>
  );
}

const Names = (props: { label: string; names: string[] }) => (
  <Show when={props.names.length > 0}>
    <p>
      <span class="font-mono text-xs text-brass-400">{props.label}:</span> {props.names.join(", ")}
    </p>
  </Show>
);

function ReleaseItem(props: {
  release: MyTeamRelease;
  /** Undefined until they're looked for. */
  misfits: Misfit[] | undefined;
  canDescribe: boolean;
  workspace: Workspace;
}) {
  const [editing, setEditing] = createSignal(false);
  const [name, setName] = createSignal("");
  const [notes, setNotes] = createSignal("");
  const task = createTask();
  const misfits = createMemo(() => props.misfits ?? []);
  const renamed = () => props.release.conversations.filter((each) => each.currentIdentifier !== undefined && each.currentIdentifier !== each.identifier);

  const edit = () => {
    setName(props.release.name ?? "");
    setNotes(props.release.notes ?? "");
    task.clear();
    setEditing(true);
  };
  const save = async (e: SubmitEvent) => {
    e.preventDefault();
    const description = {
      teamReleaseId: props.release.teamReleaseId, name: name().trim() || undefined, notes: notes().trim() || undefined,
    };
    if (await task.run(() => props.workspace.run((server) => server.describeTeamRelease(description)), "Saved.")) setEditing(false);
  };

  return (
    <li class="flex flex-col gap-2 rounded-[2px] border border-bone-300/15 bg-ink-950/70 px-4 py-3 text-sm text-bone-300">
      <div class="flex items-start justify-between gap-3">
        <div class="min-w-0">
          <p class="font-serif text-lg break-words text-bone-100">
            Release {props.release.number}
            <Show when={props.release.name}>{(name) => <>: {name()}</>}</Show>
          </p>
          <p class="font-mono text-xs text-bone-400">
            <LocalTime at={props.release.madeAt.toDate()} /> · {props.release.madeBy}
          </p>
        </div>
        <Show when={props.canDescribe && !editing()}>
          <button
            type="button"
            aria-label={`Edit the name and notes of release ${props.release.number}`}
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
            id={`release-${props.release.teamReleaseId}`}
            name={name()} setName={setName}
            notes={notes()} setNotes={setNotes}
            disabled={task.busy()}
          />
          <div class="flex gap-2">
            <Button type="submit" disabled={!props.workspace.ready() || task.busy()} class={primary}>Save</Button>
            <Button type="button" disabled={task.busy()} onClick={() => setEditing(false)} class={secondary}>Cancel</Button>
          </div>
        </form>
      </Show>
      <StatusNote status={task.status()} />

      <details>
        <summary class="cursor-pointer">{count(props.release.conversations.length, "Conversation")}</summary>
        <ul class="mt-1 list-disc pl-5">
          <For each={props.release.conversations} keyed={(each) => each.conversationCopyId}>
            {(each) => <li>{each().name}</li>}
          </For>
        </ul>
      </details>

      <Show when={misfits().length + renamed().length > 0}>
        <ul class="flex flex-col gap-2 rounded-[2px] border border-brass-400/40 bg-brass-500/12 px-3 py-2 text-brass-400">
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
    </li>
  );
}

function Description(props: {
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
