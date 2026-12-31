import { createMemo, createSignal, For, Show } from "solid-js";
import { Package, RefreshCw } from "@lucide/solid";
import type { Unreleased } from "~/backend/workspace";
import {
  Description, Flaws, Misfits, primary, ReleaseCard, ReleasedNames, secondary, WhatChanged,
} from "~/components/release-parts";
import { StatusNote } from "~/components/StatusNote";
import { Button } from "~/components/ui/button";
import type { ConversationGraph, GraphDiagnostic } from "~/domain/schema";
import { createReleaseChecks } from "~/lib/release-checks";
import { createTask } from "~/lib/task";
import type { useWorkspace } from "~/lib/workspace";
import type { MyTeam } from "~/spacetime_bindings/types";

type Workspace = ReturnType<typeof useWorkspace>;

/** How many to show at first, and more of each time. Each one shown is also checked. */
const PAGE = 10;
/** A Team's releases for everyone on its Game, and making them for those who may. */
export function TeamReleases(props: { team: MyTeam; workspace: Workspace }) {
  const [limit, setLimit] = createSignal(PAGE);
  const releases = createMemo(() =>
    props.workspace.releases().filter((release) => release.teamId === props.team.teamId).sort((a, b) => b.number - a.number));
  const shown = createMemo(() => releases().slice(0, limit()));

  const checks = createReleaseChecks(props.workspace, () => props.team.gameId, shown);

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
          problemsIn={checks.problemsIn()}
          workspace={props.workspace}
        />
      </Show>

      <Show when={checks.checking()}>
        <p class="text-sm text-bone-400">Checking whether these still fit the Game’s Voices and State Variables…</p>
      </Show>
      <Show when={checks.failed()}>
        <p class="text-sm text-vermilion-400">
          Couldn’t check whether these still fit the Game’s Voices and State Variables. Reload the page to try again.
        </p>
      </Show>
      <Show when={releases().length > 0} fallback={<p class="text-sm text-bone-400">None yet.</p>}>
        <ul class="flex flex-col gap-2">
          <For each={shown()} keyed={(release) => release.teamReleaseId}>
            {(release) => (
              <ReleaseCard
                id={`release-${release().teamReleaseId}`}
                what="Release"
                release={release()}
                canDescribe={props.team.canRelease}
                describe={(description) => {
                  const { teamReleaseId } = release();
                  return props.workspace.run((server) =>
                    server.describeTeamRelease({ teamReleaseId, name: description.name, notes: description.notes }));
                }}
                ready={props.workspace.ready()}
              >
                <ReleasedNames release={release()} />
                <Misfits release={release()} misfits={checks.misfitsOf(release())} />
              </ReleaseCard>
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
                <WhatChanged conversations={conversations()} unchanged="Nothing has changed since the last release." />
              </div>

              <Flaws conversations={conversations()} problemsIn={props.problemsIn} />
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
