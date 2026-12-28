import { createEffect, createMemo, createSignal, For, Show } from "solid-js";
import { Show as ClerkShow } from "clerk-solidjs";
import { useLocation } from "@solidjs/router";
import { FolderPlus, MessageSquarePlus } from "@lucide/solid";
import { ConversationList } from "~/components/ConversationList";
import { PageShell } from "~/components/PageShell";
import { SignedOutNotice } from "~/components/SignedOutNotice";
import { ErrorNote, StatusNote } from "~/components/StatusNote";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { createTask } from "~/lib/task";
import { useWorkspace } from "~/lib/workspace";

export default function NewConversationPage() {
  const workspace = useWorkspace();
  const location = useLocation();
  const [selectedTeamId, setSelectedTeamId] = createSignal("");
  const [name, setName] = createSignal("");
  const task = createTask();

  const writableTeams = createMemo(() =>
    workspace.teams().filter((team) => team.role !== undefined && team.role.tag !== "Reader"),
  );
  const gameName = (gameId: bigint) => workspace.games().find((game) => game.gameId === gameId)?.name ?? "Game";

  createEffect(
    () => [writableTeams(), new URLSearchParams(location.search)] as const,
    ([teams, query]) => {
      const preferred =
        teams.find((team) => String(team.teamId) === query.get("teamId")) ??
        teams.find((team) => String(team.gameId) === query.get("gameId")) ??
        teams[0];
      setSelectedTeamId((current) =>
        teams.some((team) => String(team.teamId) === current) ? current : preferred ? String(preferred.teamId) : "",
      );
    },
  );

  const selectedTeam = createMemo(() => writableTeams().find((team) => String(team.teamId) === selectedTeamId()));
  const teamConversations = createMemo(() =>
    workspace.conversations().filter((conversation) => conversation.teamId === selectedTeam()?.teamId),
  );

  const handleSubmit = async (e: SubmitEvent) => {
    e.preventDefault();
    const trimmed = name().trim();
    const team = selectedTeam();
    if (!team) return task.fail("Select a team first.");
    if (!trimmed) return task.fail("Enter a conversation name.");
    const worked = await task.run(
      () => workspace.run((server) => server.createConversation({ teamId: team.teamId, name: trimmed })),
      `Created conversation “${trimmed}”.`,
    );
    if (worked) setName("");
  };

  return (
    <PageShell
      active="conversations"
      eyebrow="Dialogue Scenes"
      title="Create a conversation"
      subtitle="Start a new branching dialogue scene, owned by one of your Teams."
    >
      <ClerkShow when="signed-out">
        <SignedOutNotice action="create a conversation" />
      </ClerkShow>

      <ClerkShow when="signed-in">
        <Show
          when={!workspace.ready() || writableTeams().length > 0}
          fallback={
            <div class="flex flex-col gap-4 rounded-[2px] border border-bone-300/18 bg-ink-900/90 p-6">
              <p class="text-sm text-bone-200">
                You need to be on a Team with Write before creating a conversation. Creating a game gives you one.
              </p>
              <div>
                <a
                  href="/games/new"
                  class="inline-flex h-9 items-center gap-1.5 rounded-[2px] border border-brass-400/65 bg-brass-500/20 px-4 font-mono text-xs font-medium text-brass-400 transition hover:bg-brass-500/30"
                >
                  <FolderPlus class="h-3.5 w-3.5" />
                  Create a game
                </a>
              </div>
            </div>
          }
        >
          <form
            onSubmit={(e) => void handleSubmit(e)}
            class="flex flex-col gap-4 rounded-[2px] border border-bone-300/18 bg-ink-900/90 p-6 shadow-xl"
          >
            <div class="flex flex-col gap-2">
              <Label for="conversation-team" class="font-mono text-xs tracking-[0.12em] text-bone-300 uppercase">
                Team
              </Label>
              <select
                id="conversation-team"
                value={selectedTeamId()}
                onChange={(e) => setSelectedTeamId(e.currentTarget.value)}
                disabled={task.busy() || writableTeams().length === 0}
                class="h-10 w-full rounded-[2px] border border-bone-300/25 bg-ink-950 px-3 text-sm text-bone-100 outline-none focus:border-brass-400/65 disabled:opacity-50"
              >
                <For each={writableTeams()}>
                  {(team) => (
                    <option value={String(team.teamId)} selected={selectedTeamId() === String(team.teamId)}>
                      {team.name} · {gameName(team.gameId)}
                    </option>
                  )}
                </For>
              </select>
            </div>

            <div class="flex flex-col gap-2">
              <Label for="conversation-name" class="font-mono text-xs tracking-[0.12em] text-bone-300 uppercase">
                Conversation name
              </Label>
              <Input
                id="conversation-name"
                type="text"
                placeholder="e.g. Dockside Interrogation"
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
                disabled={!workspace.ready() || task.busy() || !name().trim() || !selectedTeamId()}
                class="h-9 rounded-[2px] border border-brass-400/65 bg-brass-500/25 px-4 font-mono text-xs font-medium text-brass-400 hover:bg-brass-500/35"
              >
                <MessageSquarePlus class="h-3.5 w-3.5" />
                {task.busy() ? "Creating…" : "Create conversation"}
              </Button>
            </div>
          </form>
        </Show>

        <Show when={selectedTeam()}>
          {(team) => (
            <section class="flex flex-col gap-3 rounded-[2px] border border-bone-300/18 bg-ink-900/70 p-6">
              <h2 class="font-mono text-xs tracking-[0.14em] text-bone-300 uppercase">
                Conversations owned by {team().name} ({teamConversations().length})
              </h2>
              <ConversationList
                conversations={teamConversations()}
                teams={workspace.teams()}
                empty="No conversations in this team yet."
              />
            </section>
          )}
        </Show>
      </ClerkShow>
    </PageShell>
  );
}
