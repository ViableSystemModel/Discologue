import { createSignal, For, Show } from "solid-js";
import { Show as ClerkShow } from "clerk-solidjs";
import { FolderPlus, MessageSquarePlus, UserPlus } from "@lucide/solid";
import { PageShell } from "~/components/PageShell";
import { SignedOutNotice } from "~/components/SignedOutNotice";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { useWorkspace } from "~/lib/workspace";

export default function NewGamePage() {
  const workspace = useWorkspace();
  const [name, setName] = createSignal("");
  const [submitting, setSubmitting] = createSignal(false);
  const [status, setStatus] = createSignal<{ kind: "error" | "success"; text: string } | null>(null);

  const handleSubmit = async (e: SubmitEvent) => {
    e.preventDefault();
    const trimmed = name().trim();
    if (!trimmed) {
      setStatus({ kind: "error", text: "Enter a game name." });
      return;
    }
    setSubmitting(true);
    setStatus(null);
    try {
      await workspace.createGame(trimmed);
      setName("");
      setStatus({ kind: "success", text: `Created game “${trimmed}”.` });
    } catch (error) {
      setStatus({ kind: "error", text: error instanceof Error ? error.message : String(error) });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <PageShell
      active="games"
      eyebrow="Projects"
      title="Create a game"
      subtitle="A game holds your conversations, voices, state schema, and signal hooks."
    >
      <ClerkShow when="signed-out">
        <SignedOutNotice resource="game" />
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
              disabled={!workspace.ready() || submitting() || !name().trim()}
              class="h-9 rounded-[2px] border border-brass-400/65 bg-brass-500/25 px-4 font-mono text-xs font-medium text-brass-400 hover:bg-brass-500/35"
            >
              <FolderPlus class="h-3.5 w-3.5" />
              {submitting() ? "Creating…" : "Create game"}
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
                        #{String(game.gameId)} · {game.conversations.length} conversation{game.conversations.length === 1 ? "" : "s"}
                      </p>
                    </div>
                    <div class="flex shrink-0 items-center gap-1.5">
                      <a
                        href={`/games/${String(game.gameId)}`}
                        class="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-[2px] border border-bone-300/20 bg-ink-850 px-3 font-mono text-xs text-bone-100 transition hover:border-brass-400/60"
                      >
                        <UserPlus class="h-3.5 w-3.5" />
                        Invite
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
