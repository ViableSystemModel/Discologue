import { createMemo, createSignal, For, onSettled, Show } from "solid-js";
import { Boxes, RefreshCw } from "@lucide/solid";
import type { Unreleased } from "~/backend/workspace";
import {
  count, Description, Flaws, Misfits, primary, ReleaseCard, secondary, WhatChanged,
} from "~/components/release-parts";
import { StatusNote } from "~/components/StatusNote";
import { Button } from "~/components/ui/button";
import { createReleaseChecks } from "~/lib/release-checks";
import { createTask } from "~/lib/task";
import type { useWorkspace } from "~/lib/workspace";
import type { MyGame, MyGameRelease, MyTeam, MyTeamRelease } from "~/spacetime_bindings/types";

type Workspace = ReturnType<typeof useWorkspace>;

/** How many to show at first, and more of each time. */
const PAGE = 10;

const titleOf = (release: MyTeamRelease) => `Release ${release.number}${release.name ? `: ${release.name}` : ""}`;

/** A Game's releases for everyone on it, making them for those who may, and who that is for its owner. */
export function GameReleases(props: { game: MyGame; workspace: Workspace }) {
  const [limit, setLimit] = createSignal(PAGE);
  const [making, setMaking] = createSignal(false);
  const [made, setMade] = createSignal(false);
  const releases = createMemo(() =>
    props.workspace.gameReleases().filter((release) => release.gameId === props.game.gameId).sort((a, b) => b.number - a.number));
  const teams = createMemo(() =>
    props.workspace.teams().filter((team) => team.gameId === props.game.gameId).sort((a, b) => Number(a.teamId - b.teamId)));
  const mayRelease = () => props.game.owned ||
    props.workspace.gameReleasers().some((releaser) => releaser.isMe && releaser.gameId === props.game.gameId);

  return (
    <section class="flex flex-col gap-4 rounded-[2px] border border-bone-300/18 bg-ink-900/75 p-6">
      <div class="flex flex-col gap-1">
        <h2 class="flex items-center gap-2 font-mono text-xs tracking-[0.14em] text-bone-300 uppercase">
          <Boxes class="h-3.5 w-3.5 text-brass-400" />
          Game Releases ({releases().length})
        </h2>
        <p class="text-sm text-bone-400">
          Each has one Team Release from every Team it includes, along with the Game’s Voices, State Variables and Identifiers
          as they were. Later changes never reach it.
        </p>
      </div>

      <Show
        when={mayRelease()}
        fallback={<p class="text-sm text-bone-400">The Game’s owner chooses who may make them.</p>}
      >
        <Show
          when={making()}
          fallback={
            <Button
              type="button"
              disabled={!props.workspace.ready()}
              onClick={() => { setMade(false); setMaking(true); }}
              class={primary}
            >
              <Boxes class="h-3.5 w-3.5" />
              Make a Game Release…
            </Button>
          }
        >
          <MakeGameRelease
            game={props.game}
            teams={teams()}
            number={(releases()[0]?.number ?? 0) + 1}
            workspace={props.workspace}
            close={(worked) => { setMade(worked); setMaking(false); }}
          />
        </Show>
      </Show>
      <StatusNote status={made() ? { kind: "success", text: "The Game Release is made." } : null} />

      <Show when={releases().length > 0} fallback={<p class="text-sm text-bone-400">None yet.</p>}>
        <ul class="flex flex-col gap-2">
          <For each={releases().slice(0, limit())} keyed={(release) => release.gameReleaseId}>
            {(release) => (
              <ReleaseCard
                id={`game-release-${release().gameReleaseId}`}
                what="Game Release"
                release={release()}
                canDescribe={mayRelease()}
                describe={({ name, notes }) => {
                  const { gameReleaseId } = release();
                  return props.workspace.run((server) => server.describeGameRelease({ gameReleaseId, name, notes }));
                }}
                ready={props.workspace.ready()}
              >
                <MadeOf release={release()} teams={teams()} teamReleases={props.workspace.releases()} />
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

      <Show when={props.game.owned}>
        <Releasers game={props.game} teams={teams()} workspace={props.workspace} />
      </Show>
    </section>
  );
}

function MadeOf(props: { release: MyGameRelease; teams: MyTeam[]; teamReleases: MyTeamRelease[] }) {
  const parts = createMemo(() => props.release.teamReleaseIds.flatMap((id) => {
    const release = props.teamReleases.find((each) => each.teamReleaseId === id);
    return release ? [{ release, team: props.teams.find((team) => team.teamId === release.teamId)?.name ?? "A Team" }] : [];
  }));
  const names = createMemo(() => new Map(parts().flatMap(({ release }) =>
    release.conversations.map((each) => [each.conversationCopyId, each.name] as const))));
  return (
    <>
      <ul class="flex flex-col gap-0.5 break-words">
        <For each={parts()} keyed={({ release }) => release.teamReleaseId}>
          {(part) => <li><span class="text-bone-100">{part().team}</span>: {titleOf(part().release)}</li>}
        </For>
      </ul>
      <details>
        <summary class="cursor-pointer">{count(props.release.conversations.length, "Conversation")}</summary>
        <ul class="mt-1 list-disc pl-5 break-words">
          <For each={props.release.conversations} keyed={(each) => each.conversationCopyId}>
            {(each) => <li>{names().get(each().conversationCopyId)} <code class="text-bone-400">{each().identifier}</code></li>}
          </For>
        </ul>
      </details>
    </>
  );
}

/** What a Game Release will have of a Team: one of its releases by id, a new one, or nothing. */
type Choice = bigint | "now" | "out";

function MakeGameRelease(props: {
  game: MyGame;
  teams: MyTeam[];
  number: number;
  workspace: Workspace;
  close: (made: boolean) => void;
}) {
  const [picked, setPicked] = createSignal<ReadonlyMap<bigint, Choice>>(new Map());
  const [name, setName] = createSignal("");
  const [notes, setNotes] = createSignal("");
  const task = createTask();

  /** Newest first. */
  const releasesOf = (team: MyTeam) =>
    props.workspace.releases().filter((release) => release.teamId === team.teamId).sort((a, b) => b.number - a.number);
  const choiceFor = (team: MyTeam): Choice => picked().get(team.teamId) ?? "out";
  const chosen = createMemo(() => props.teams.flatMap((team) => releasesOf(team).find((release) => release.teamReleaseId === choiceFor(team)) ?? []));
  const releasedNow = createMemo(() => props.teams.filter((team) => choiceFor(team) === "now"));
  const checks = createReleaseChecks(props.workspace, () => props.game.gameId, chosen);

  // Only once, so that what someone looked at doesn't change right before they release it.
  onSettled(() => {
    const alone = props.teams.length === 1;
    setPicked(new Map(props.teams.map((team) =>
      [team.teamId, alone && team.canRelease ? "now" : releasesOf(team)[0]?.teamReleaseId ?? "out"])));
  });

  const make = async (e: SubmitEvent) => {
    e.preventDefault();
    const release = {
      gameId: props.game.gameId, name: name().trim() || undefined, notes: notes().trim() || undefined,
      teamReleaseIds: chosen().map((each) => each.teamReleaseId), releaseNowTeamIds: releasedNow().map((team) => team.teamId),
    };
    if (await task.run(() => props.workspace.run((server) => server.makeGameRelease(release)), "")) props.close(true);
  };

  return (
    <form
      onSubmit={(e) => void make(e)}
      aria-label={`Make Game Release ${props.number}`}
      class="flex flex-col gap-4 rounded-[2px] border border-brass-400/35 bg-ink-950/70 p-4"
    >
      <p class="font-serif text-lg text-bone-100">What Game Release {props.number} will have</p>
      <ul class="flex flex-col gap-4">
        <For each={props.teams} keyed={(team) => team.teamId}>
          {(team) => (
            <li class="flex flex-col gap-2 text-sm text-bone-300">
              <div class="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
                <span class="min-w-0 break-words text-bone-100">{team().name}</span>
                <Show when={releasesOf(team()).length > 0 || team().canRelease}>
                  <select
                    aria-label={`What to include of ${team().name}`}
                    disabled={task.busy()}
                    onChange={(e) => {
                      const { value } = e.currentTarget;
                      const { teamId } = team();
                      setPicked((known) => new Map(known).set(teamId, value === "now" || value === "out" ? value : BigInt(value)));
                    }}
                    class="h-9 max-w-full min-w-0 rounded-[2px] border border-bone-300/25 bg-ink-950 px-2.5 text-sm text-bone-100 outline-none focus:border-brass-400/65 disabled:opacity-50"
                  >
                    <Show when={team().canRelease}>
                      <option value="now" selected={choiceFor(team()) === "now"}>As it is now, in a new Team Release</option>
                    </Show>
                    <For each={releasesOf(team())} keyed={(release) => release.teamReleaseId}>
                      {(release) => (
                        <option value={String(release().teamReleaseId)} selected={choiceFor(team()) === release().teamReleaseId}>
                          {titleOf(release())} ({release().madeAt.toDate().toLocaleDateString([], { dateStyle: "medium" })})
                        </option>
                      )}
                    </For>
                    <option value="out" selected={choiceFor(team()) === "out"}>Leave this Team out</option>
                  </select>
                </Show>
              </div>
              <Show when={releasesOf(team()).length === 0 && choiceFor(team()) !== "now"}>
                <p class="text-bone-400">This Team has no Team Release yet, so it’s left out.</p>
              </Show>
              <Show when={choiceFor(team()) === "now"}>
                <ReleaseNow team={team()} problemsIn={checks.problemsIn()} workspace={props.workspace} />
              </Show>
              <Show when={chosen().find((release) => release.teamId === team().teamId)}>
                {(release) => <Misfits release={release()} misfits={checks.misfitsOf(release())} />}
              </Show>
            </li>
          )}
        </For>
      </ul>
      <Show when={checks.checking()}>
        <p class="text-sm text-bone-400">Checking whether these still fit the Game’s Voices and State Variables…</p>
      </Show>
      <Show when={checks.failed()}>
        <p class="text-sm text-vermilion-400">
          Couldn’t check whether these still fit the Game’s Voices and State Variables. Reload the page to try again.
        </p>
      </Show>

      <Description
        id="new-game-release"
        name={name()} setName={setName}
        notes={notes()} setNotes={setNotes}
        disabled={task.busy()}
      />
      <p class="text-sm text-bone-300">
        It also has the Game’s Voices, State Variables and Identifiers as they are when you make it.{" "}
        <Show when={releasedNow().length > 0}>
          Everyone on this Game’s Teams, and the Game’s owner, will be able to read what{" "}
          {releasedNow().map((team) => team.name).join(", ")} {releasedNow().length === 1 ? "has" : "have"} now, also those
          who can’t open those Conversations.{" "}
        </Show>
        It can’t be changed or deleted afterwards, apart from its name and notes.
      </p>
      <StatusNote status={task.status()} />
      <div class="flex flex-wrap gap-2">
        <Button
          type="submit"
          disabled={!props.workspace.ready() || task.busy() || chosen().length + releasedNow().length === 0}
          class={primary}
        >
          <Boxes class="h-3.5 w-3.5" />
          Make Game Release {props.number}
        </Button>
        <Button type="button" disabled={task.busy()} onClick={() => props.close(false)} class={secondary}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

/** What a Team Release made along with the Game Release will have. */
function ReleaseNow(props: {
  team: MyTeam;
  problemsIn: ReturnType<ReturnType<typeof createReleaseChecks>["problemsIn"]>;
  workspace: Workspace;
}) {
  const [preview, setPreview] = createSignal<Unreleased[]>();
  const looking = createTask();
  const look = async () => {
    const { teamId } = props.team;
    if (await looking.run(async () => { setPreview(await props.workspace.previewTeamRelease(teamId)); }, "")) looking.clear();
  };
  onSettled(() => void look());

  return (
    <div class="flex flex-col gap-2 border-l border-bone-300/20 pl-3">
      <Show when={preview()} fallback={<Show when={looking.busy()}><p class="text-bone-400">Looking at what changed…</p></Show>}>
        {(conversations) => (
          <Show
            when={conversations().length > 0}
            fallback={<p>This Team has no Conversations of its own to release yet.</p>}
          >
            <WhatChanged
              conversations={conversations()}
              unchanged="Nothing has changed since the last Team Release, so that one is used."
            />
            <Flaws conversations={conversations()} problemsIn={props.problemsIn} />
          </Show>
        )}
      </Show>
      <StatusNote status={looking.status()} />
      <button
        type="button"
        disabled={!props.workspace.ready() || looking.busy()}
        onClick={() => void look()}
        class="inline-flex w-fit items-center gap-1.5 font-mono text-xs text-brass-400 hover:underline disabled:opacity-50"
      >
        <RefreshCw class="h-3 w-3" />
        Look again
      </button>
    </div>
  );
}

/** Lets the Game's owner choose who else may make its releases. */
function Releasers(props: { game: MyGame; teams: MyTeam[]; workspace: Workspace }) {
  const task = createTask();
  /** Everyone else on its Teams, once each. */
  const people = createMemo(() => {
    const teams = new Set(props.teams.map((team) => team.teamId));
    const others = props.workspace.members().filter((member) => teams.has(member.teamId) && !member.isMe);
    return [...new Map(others.map((member) => [member.userId, member])).values()].sort((a, b) => a.label.localeCompare(b.label));
  });
  const may = (userId: bigint) =>
    props.workspace.gameReleasers().some((releaser) => releaser.gameId === props.game.gameId && releaser.userId === userId);

  const change = async (person: { userId: bigint; label: string }, box: HTMLInputElement) => {
    const canRelease = box.checked;
    const { gameId } = props.game;
    const worked = await task.run(
      () => props.workspace.run((server) => server.setCanReleaseGame({ gameId, memberUserId: person.userId, canRelease })),
      `${person.label} ${canRelease ? "may make Game Releases now" : "may no longer make Game Releases"}.`,
    );
    if (!worked) box.checked = may(person.userId);
  };

  return (
    <div class="flex flex-col gap-2 border-t border-bone-300/12 pt-4 text-sm text-bone-300">
      <h3 class="font-mono text-xs tracking-[0.12em] uppercase">Who may make Game Releases</h3>
      <p class="text-bone-400">
        You always may.{" "}
        {people().length > 0 ? "Others may while they’re on one of this Game’s Teams:" : "Nobody else is on this Game’s Teams yet."}
      </p>
      <StatusNote status={task.status()} />
      <ul class="flex flex-col gap-1.5">
        <For each={people()} keyed={(person) => person.userId}>
          {(person) => (
            <li>
              <label class="flex w-fit max-w-full items-center gap-2 py-1">
                <input
                  type="checkbox"
                  aria-label={`${person().label} may make Game Releases`}
                  checked={may(person().userId)}
                  disabled={!props.workspace.ready() || task.busy()}
                  onChange={(e) => void change(person(), e.currentTarget)}
                  class="shrink-0 accent-brass-400"
                />
                <span class="min-w-0 truncate text-bone-100">{person().label}</span>
              </label>
            </li>
          )}
        </For>
      </ul>
    </div>
  );
}
