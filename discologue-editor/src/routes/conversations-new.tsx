import { createEffect, createMemo, createSignal, For, Show } from "solid-js";
import { Show as ClerkShow } from "clerk-solidjs";
import { useLocation } from "@solidjs/router";
import { ArrowUpRight, FolderPlus, MessageSquarePlus } from "@lucide/solid";
import { PageShell } from "~/components/PageShell";
import { SignedOutNotice } from "~/components/SignedOutNotice";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { useWorkspace } from "~/lib/workspace";

export default function NewConversationPage() {
  const workspace = useWorkspace();
  const location = useLocation();
  const [selectedGameId, setSelectedGameId] = createSignal("");
  const [name, setName] = createSignal("");
  const [submitting, setSubmitting] = createSignal(false);
  const [status, setStatus] = createSignal<{ kind: "error" | "success"; text: string } | null>(null);

  const requestedGameId = createMemo(
    () => new URLSearchParams(location.search).get("gameId") ?? "",
  );

  const writableGames = createMemo(() =>
    workspace.games().filter((game) => game.canWrite),
  );

  createEffect(
    () => [writableGames(), requestedGameId()] as const,
    ([games, queryGameId]) => {
      if (games.length === 0) {
        setSelectedGameId("");
        return;
      }
      if (queryGameId && games.some((g) => String(g.gameId) === queryGameId)) {
        setSelectedGameId(queryGameId);
        return;
      }
      if (!selectedGameId() || !games.some((g) => String(g.gameId) === selectedGameId())) {
        setSelectedGameId(String(games[0].gameId));
      }
    },
  );

  const selectedGame = createMemo(() =>
    workspace.games().find((g) => String(g.gameId) === selectedGameId()),
  );

  const handleSubmit = async (e: SubmitEvent) => {
    e.preventDefault();
    const trimmed = name().trim();
    const gameIdStr = selectedGameId();
    if (!gameIdStr || !/^\d+$/.test(gameIdStr)) {
      setStatus({ kind: "error", text: "Select a game first." });
      return;
    }
    if (!trimmed) {
      setStatus({ kind: "error", text: "Enter a conversation name." });
      return;
    }
    setSubmitting(true);
    setStatus(null);
    try {
      await workspace.createConversation(BigInt(gameIdStr), trimmed);
      setName("");
      setStatus({ kind: "success", text: `Created conversation “${trimmed}”.` });
    } catch (error) {
      setStatus({ kind: "error", text: error instanceof Error ? error.message : String(error) });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <PageShell
      active="conversations"
      eyebrow="Dialogue Scenes"
      title="Create a conversation"
      subtitle="Start a new branching dialogue scene inside one of your games."
    >
      <ClerkShow when="signed-out">
        <SignedOutNotice resource="conversation" />
      </ClerkShow>

      <ClerkShow when="signed-in">
        <Show
          when={!workspace.ready() || writableGames().length > 0}
          fallback={
            <div class="flex flex-col gap-4 rounded-[2px] border border-bone-300/18 bg-ink-900/90 p-6">
              <p class="text-sm text-bone-200">
                You need a game with write access before creating a conversation.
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
              <Label for="conversation-game" class="font-mono text-xs tracking-[0.12em] text-bone-300 uppercase">
                Game
              </Label>
              <select
                id="conversation-game"
                value={selectedGameId()}
                onChange={(e) => setSelectedGameId(e.currentTarget.value)}
                disabled={submitting() || writableGames().length === 0}
                class="h-10 w-full rounded-[2px] border border-bone-300/25 bg-ink-950 px-3 text-sm text-bone-100 outline-none focus:border-brass-400/65 disabled:opacity-50"
              >
                <For each={writableGames()}>
                  {(game) => (
                    <option value={String(game.gameId)}>
                      {game.name} (#{String(game.gameId)})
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
                disabled={submitting()}
                class="h-10 rounded-[2px] border-bone-300/25 bg-ink-950 text-bone-100 placeholder:text-bone-500"
              />
            </div>

            <Show when={workspace.error()}>
              <p class="rounded-[2px] border border-vermilion-400/45 bg-vermilion-500/15 px-3 py-2 font-mono text-xs text-vermilion-400" role="alert">
                {workspace.error()}
              </p>
            </Show>

            <Show when={status()}>
              {(msg) => (
                <p
                  class={`rounded-[2px] border px-3 py-2 font-mono text-xs ${
                    msg().kind === "error"
                      ? "border-vermilion-400/45 bg-vermilion-500/15 text-vermilion-400"
                      : "border-brass-400/45 bg-brass-500/15 text-brass-400"
                  }`}
                  role={msg().kind === "error" ? "alert" : "status"}
                >
                  {msg().text}
                </p>
              )}
            </Show>

            <div class="flex items-center justify-between gap-3 pt-1">
              <span class="font-mono text-xs text-bone-400">
                {workspace.ready() ? "Connected to SpacetimeDB" : "Connecting to SpacetimeDB…"}
              </span>
              <Button
                type="submit"
                disabled={!workspace.ready() || submitting() || !name().trim() || !selectedGameId()}
                class="h-9 rounded-[2px] border border-brass-400/65 bg-brass-500/25 px-4 font-mono text-xs font-medium text-brass-400 hover:bg-brass-500/35"
              >
                <MessageSquarePlus class="h-3.5 w-3.5" />
                {submitting() ? "Creating…" : "Create conversation"}
              </Button>
            </div>
          </form>
        </Show>

        <Show when={selectedGame()}>
          {(game) => (
            <section class="flex flex-col gap-3 rounded-[2px] border border-bone-300/18 bg-ink-900/70 p-6">
              <h2 class="font-mono text-xs tracking-[0.14em] text-bone-300 uppercase">
                Conversations in {game().name} ({game().conversations.length})
              </h2>
              <Show
                when={game().conversations.length > 0}
                fallback={<p class="text-sm text-bone-400">No conversations in this game yet.</p>}
              >
                <ul class="flex flex-col gap-2">
                  <For each={game().conversations}>
                    {(conv) => (
                      <li class="flex items-center justify-between gap-3 rounded-[2px] border border-bone-300/15 bg-ink-950/70 px-4 py-3">
                        <div class="min-w-0">
                          <p class="truncate font-serif text-lg text-bone-100">{conv.name}</p>
                          <p class="font-mono text-xs text-bone-400">#{String(conv.conversationId)}</p>
                        </div>
                        <a
                          href={`/editor?conversationId=${String(conv.conversationId)}`}
                          class="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-[2px] border border-bone-300/20 bg-ink-850 px-3 font-mono text-xs text-bone-100 transition hover:border-brass-400/60"
                        >
                          Open
                          <ArrowUpRight class="h-3.5 w-3.5" />
                        </a>
                      </li>
                    )}
                  </For>
                </ul>
              </Show>
            </section>
          )}
        </Show>
      </ClerkShow>
    </PageShell>
  );
}
