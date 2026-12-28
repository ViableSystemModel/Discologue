import { createSignal, For, Show } from "solid-js";
import { Show as ClerkShow } from "clerk-solidjs";
import { FolderPlus, MessageSquarePlus, Users } from "@lucide/solid";
import { PageShell } from "~/components/PageShell";
import { SignedOutNotice } from "~/components/SignedOutNotice";
import { ErrorNote, StatusNote } from "~/components/StatusNote";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { createTask } from "~/lib/task";
import { useWorkspace } from "~/lib/workspace";

export default function NewGamePage() {
  const workspace = useWorkspace();
  const [name, setName] = createSignal("");
  const task = createTask();

  const conversationCount = (gameId: bigint) =>
    workspace.conversations().filter((conversation) => conversation.gameId === gameId).length;

  const handleSubmit = async (e: SubmitEvent) => {
    e.preventDefault();
    const trimmed = name().trim();
    if (!trimmed) return task.fail("Enter a game name.");
    const worked = await task.run(
      () => workspace.run((server) => server.createGame({ name: trimmed })),
      `Created game “${trimmed}”, with a first Team for you to write in.`,
    );
    if (worked) setName("");
  };

  return (
    <PageShell
      active="games"
      eyebrow="Projects"
      title="Create a game"
      subtitle="A game has Teams, and each Team writes its own conversations."
    >
      <ClerkShow when="signed-out">
        <SignedOutNotice action="create a game" />
      </ClerkShow>

      <ClerkShow when="signed-in">
        <form
          onSubmit={(e) => void handleSubmit(e)}
          class="flex flex-col gap-4 rounded-[2px] border border-bone-300/18 bg-ink-900/90 p-6 shadow-xl"
        >
          <div class="flex flex-col gap-2">
            <Label for="game-name" class="font-mono text-xs tracking-[0.12em] text-bone-300 uppercase">
              Game name
            </Label>
            <Input
              id="game-name"
              type="text"
              placeholder="e.g. Harbor Lights"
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
              disabled={!workspace.ready() || task.busy() || !name().trim()}
              class="h-9 rounded-[2px] border border-brass-400/65 bg-brass-500/25 px-4 font-mono text-xs font-medium text-brass-400 hover:bg-brass-500/35"
            >
              <FolderPlus class="h-3.5 w-3.5" />
              {task.busy() ? "Creating…" : "Create game"}
            </Button>
          </div>
        </form>

        <section class="flex flex-col gap-3 rounded-[2px] border border-bone-300/18 bg-ink-900/70 p-6">
          <div class="flex items-center justify-between">
            <h2 class="font-mono text-xs tracking-[0.14em] text-bone-300 uppercase">
              Your games ({workspace.games().length})
            </h2>
          </div>

          <Show
            when={workspace.games().length > 0}
            fallback={<p class="text-sm text-bone-400">No games yet. Create your first one above.</p>}
          >
            <ul class="flex flex-col gap-2">
              <For each={workspace.games()}>
                {(game) => (
                  <li class="flex items-center justify-between gap-3 rounded-[2px] border border-bone-300/15 bg-ink-950/70 px-4 py-3">
                    <div class="min-w-0">
                      <a href={`/games/${String(game.gameId)}`} class="block truncate font-serif text-lg text-bone-100 transition hover:text-brass-400">{game.name}</a>
                      <p class="font-mono text-xs text-bone-400">
                        {conversationCount(game.gameId)} conversation{conversationCount(game.gameId) === 1 ? "" : "s"}
                      </p>
                    </div>
                    <div class="flex shrink-0 items-center gap-1.5">
                      <a
                        href={`/games/${String(game.gameId)}`}
                        class="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-[2px] border border-bone-300/20 bg-ink-850 px-3 font-mono text-xs text-bone-100 transition hover:border-brass-400/60"
                      >
                        <Users class="h-3.5 w-3.5" />
                        Teams
                      </a>
                      <a
                        href={`/conversations/new?gameId=${String(game.gameId)}`}
                        class="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-[2px] border border-bone-300/20 bg-ink-850 px-3 font-mono text-xs text-bone-100 transition hover:border-brass-400/60"
                      >
                        <MessageSquarePlus class="h-3.5 w-3.5" />
                        New conversation
                      </a>
                    </div>
                  </li>
                )}
              </For>
            </ul>
          </Show>
        </section>
      </ClerkShow>
    </PageShell>
  );
}
