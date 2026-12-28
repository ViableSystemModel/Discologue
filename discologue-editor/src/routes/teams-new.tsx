import { createEffect, createMemo, createSignal, For, Show } from "solid-js";
import { useLocation } from "@solidjs/router";
import { Show as ClerkShow } from "clerk-solidjs";
import { Users } from "@lucide/solid";
import { PageShell } from "~/components/PageShell";
import { SignedOutNotice } from "~/components/SignedOutNotice";
import { ErrorNote, StatusNote } from "~/components/StatusNote";
import { TeamList } from "~/components/TeamList";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { createTask } from "~/lib/task";
import { useWorkspace } from "~/lib/workspace";

export default function NewTeamPage() {
  const workspace = useWorkspace();
  const [name, setName] = createSignal("");
  const [selectedGameId, setSelectedGameId] = createSignal("");
  const location = useLocation();
  const task = createTask();

  const ownedGames = createMemo(() => workspace.games().filter((game) => game.owned));
  const myTeams = createMemo(() => workspace.teams().filter((team) => team.role !== undefined || team.canManage));

  createEffect(
    () => [ownedGames(), new URLSearchParams(location.search).get("gameId")] as const,
    ([games, requested]) => {
      const has = (id: string | null) => games.some((game) => String(game.gameId) === id);
      setSelectedGameId((current) =>
        has(current) ? current : has(requested) ? requested! : games[0] ? String(games[0].gameId) : "",
      );
    },
  );

  const handleSubmit = async (e: SubmitEvent) => {
    e.preventDefault();
    const trimmed = name().trim();
    if (!trimmed) return task.fail("Enter a team name.");
    if (!selectedGameId()) return task.fail("Select a game first.");
    const gameId = BigInt(selectedGameId());
    const worked = await task.run(
      () => workspace.run((server) => server.createTeam({ gameId, name: trimmed })),
      `Created team “${trimmed}”.`,
    );
    if (worked) setName("");
  };

  return (
    <PageShell
      active="teams"
      eyebrow="Collaboration"
      title="Create a team"
      subtitle="A Team belongs to one game and owns its own conversations. Only the game’s owner can add Teams."
    >
      <ClerkShow when="signed-out">
        <SignedOutNotice action="create a team" />
      </ClerkShow>

      <ClerkShow when="signed-in">
        <Show
          when={!workspace.ready() || ownedGames().length > 0}
          fallback={
            <div class="flex flex-col gap-4 rounded-[2px] border border-bone-300/18 bg-ink-900/90 p-6">
              <p class="text-sm text-bone-200">Create a game first. It comes with its first Team.</p>
              <a href="/games/new" class="w-fit font-mono text-xs text-brass-400 hover:underline">
                Create a game
              </a>
            </div>
          }
        >
        <form
          onSubmit={(e) => void handleSubmit(e)}
          class="flex flex-col gap-4 rounded-[2px] border border-bone-300/18 bg-ink-900/90 p-6 shadow-xl"
        >
          <div class="flex flex-col gap-2">
            <Label for="team-game" class="font-mono text-xs tracking-[0.12em] text-bone-300 uppercase">
              Game
            </Label>
            <select
              id="team-game"
              value={selectedGameId()}
              onChange={(e) => setSelectedGameId(e.currentTarget.value)}
              disabled={task.busy() || ownedGames().length === 0}
              class="h-10 w-full rounded-[2px] border border-bone-300/25 bg-ink-950 px-3 text-sm text-bone-100 outline-none focus:border-brass-400/65 disabled:opacity-50"
            >
              <For each={ownedGames()}>
                {(game) => (
                  <option value={String(game.gameId)} selected={selectedGameId() === String(game.gameId)}>
                    {game.name}
                  </option>
                )}
              </For>
            </select>
          </div>

          <div class="flex flex-col gap-2">
            <Label for="team-name" class="font-mono text-xs tracking-[0.12em] text-bone-300 uppercase">
              Team name
            </Label>
            <Input
              id="team-name"
              type="text"
              placeholder="e.g. Narrative Unit"
              value={name()}
              onValueChange={(value) => setName(value)}
              disabled={task.busy()}
              class="h-10 rounded-[2px] border-bone-300/25 bg-ink-950 text-bone-100 placeholder:text-bone-500"
            />
          </div>

          <ErrorNote message={workspace.error()} />

          <StatusNote status={task.status()} />

          <div class="flex items-center justify-between gap-3 pt-1">
            <span class="font-mono text-xs text-bone-400">
              {workspace.ready() ? "Connected to SpacetimeDB" : "Connecting to SpacetimeDB…"}
            </span>
            <Button
              type="submit"
              disabled={!workspace.ready() || task.busy() || !name().trim() || !selectedGameId()}
              class="h-9 rounded-[2px] border border-brass-400/65 bg-brass-500/25 px-4 font-mono text-xs font-medium text-brass-400 hover:bg-brass-500/35"
            >
              <Users class="h-3.5 w-3.5" />
              {task.busy() ? "Creating…" : "Create team"}
            </Button>
          </div>
        </form>
        </Show>

        <section class="flex flex-col gap-3 rounded-[2px] border border-bone-300/18 bg-ink-900/70 p-6">
          <h2 class="font-mono text-xs tracking-[0.14em] text-bone-300 uppercase">
            Your teams ({myTeams().length})
          </h2>
          <TeamList
            teams={myTeams()}
            gameName={(team) => workspace.games().find((game) => game.gameId === team.gameId)?.name}
            empty="No teams yet."
          />
        </section>
      </ClerkShow>
    </PageShell>
  );
}
