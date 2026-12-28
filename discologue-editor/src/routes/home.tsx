import { createMemo, createSignal, For, onSettled, Show } from "solid-js";
import { Show as ClerkShow } from "clerk-solidjs";
import { ArrowUpRight, FolderPlus, Gamepad2, MessageSquarePlus, Users } from "@lucide/solid";
import { PageShell } from "~/components/PageShell";
import {
  formatRelativeTime,
  readRecentConversations,
  type RecentConversation,
} from "~/lib/recents";
import { useWorkspace } from "~/lib/workspace";

export default function LandingPage() {
  const workspace = useWorkspace();
  const [recents, setRecents] = createSignal<RecentConversation[]>([]);

  onSettled(() => {
    setRecents(readRecentConversations());
  });

  const gamesById = createMemo(() => {
    const map = new Map<string, ReturnType<typeof workspace.games>[number]>();
    for (const game of workspace.games()) {
      map.set(String(game.gameId), game);
    }
    return map;
  });

  const teamsById = createMemo(() => {
    const map = new Map<string, ReturnType<typeof workspace.teams>[number]>();
    for (const team of workspace.teams()) {
      map.set(String(team.teamId), team);
    }
    return map;
  });

  const hydratedRecents = createMemo(() =>
    recents().map((item) => {
      const liveGame = gamesById().get(item.gameId);
      const liveConv = liveGame?.conversations.find(
        (c) => String(c.conversationId) === item.conversationId,
      );
      const liveTeam = item.teamId ? teamsById().get(item.teamId) : undefined;
      return {
        ...item,
        name: liveConv?.name ?? item.name,
        gameName: liveGame?.name ?? item.gameName ?? `Game #${item.gameId}`,
        teamName: liveTeam?.name ?? item.teamName,
      };
    }),
  );

  return (
    <PageShell
      eyebrow="Workspace"
      title="Recent conversations"
      subtitle="Jump back into scenes you’ve opened recently, or browse their game and team."
    >
      <div class="flex flex-wrap gap-2">
        <a
          href="/games/new"
          class="inline-flex h-9 items-center gap-1.5 rounded-[2px] border border-bone-300/20 bg-ink-900/90 px-3.5 font-mono text-xs text-bone-100 transition hover:border-brass-400/60"
        >
          <FolderPlus class="h-3.5 w-3.5 text-brass-400" />
          New game
        </a>
        <a
          href="/teams/new"
          class="inline-flex h-9 items-center gap-1.5 rounded-[2px] border border-bone-300/20 bg-ink-900/90 px-3.5 font-mono text-xs text-bone-100 transition hover:border-brass-400/60"
        >
          <Users class="h-3.5 w-3.5 text-brass-400" />
          New team
        </a>
        <a
          href="/conversations/new"
          class="inline-flex h-9 items-center gap-1.5 rounded-[2px] border border-brass-400/60 bg-brass-500/20 px-3.5 font-mono text-xs font-medium text-brass-400 transition hover:bg-brass-500/30"
        >
          <MessageSquarePlus class="h-3.5 w-3.5" />
          New conversation
        </a>
      </div>

      <section class="flex flex-col gap-3 rounded-[2px] border border-bone-300/18 bg-ink-900/85 p-6 shadow-xl">
        <div class="flex items-center justify-between gap-3">
          <h2 class="font-mono text-xs tracking-[0.14em] text-bone-300 uppercase">
            Recently accessed ({hydratedRecents().length})
          </h2>
          <a
            href="/editor"
            class="font-mono text-xs text-brass-400 transition hover:underline"
          >
            Open default editor
          </a>
        </div>

        <Show
          when={hydratedRecents().length > 0}
          fallback={
            <div class="flex flex-col gap-3 rounded-[2px] border border-dashed border-bone-300/20 bg-ink-950/60 p-6 text-center">
              <p class="text-sm text-bone-300">
                No conversations opened yet.
              </p>
              <div class="flex flex-wrap justify-center gap-2">
                <a
                  href="/editor"
                  class="inline-flex h-8 items-center gap-1.5 rounded-[2px] border border-brass-400/60 bg-brass-500/20 px-3 font-mono text-xs text-brass-400 transition hover:bg-brass-500/30"
                >
                  Open editor
                  <ArrowUpRight class="h-3.5 w-3.5" />
                </a>
                <a
                  href="/conversations/new"
                  class="inline-flex h-8 items-center gap-1.5 rounded-[2px] border border-bone-300/20 bg-ink-850 px-3 font-mono text-xs text-bone-100 transition hover:border-brass-400/60"
                >
                  Create conversation
                </a>
              </div>
            </div>
          }
        >
          <ul class="flex flex-col gap-2.5">
            <For each={hydratedRecents()}>
              {(item) => (
                <li class="flex flex-col gap-2.5 rounded-[2px] border border-bone-300/15 bg-ink-950/75 p-4 transition hover:border-brass-400/45 sm:flex-row sm:items-center sm:justify-between">
                  <div class="flex min-w-0 flex-col gap-1.5">
                    <div class="flex flex-wrap items-baseline gap-2">
                      <a
                        href={`/editor?conversationId=${encodeURIComponent(item.conversationId)}`}
                        class="truncate font-serif text-xl text-bone-100 transition hover:text-brass-400"
                      >
                        {item.name}
                      </a>
                      <span class="font-mono text-xs text-bone-400">
                        {formatRelativeTime(item.accessedAt)}
                      </span>
                    </div>

                    <div class="flex flex-wrap items-center gap-2">
                      <a
                        href={`/games/${encodeURIComponent(item.gameId)}`}
                        class="inline-flex items-center gap-1.5 rounded-[2px] border border-bone-300/18 bg-ink-900 px-2 py-0.5 font-mono text-xs text-bone-200 transition hover:border-brass-400/55 hover:text-brass-400"
                      >
                        <Gamepad2 class="h-3 w-3 text-brass-400" />
                        {item.gameName}
                      </a>
                      <a
                        href={
                          item.teamId
                            ? `/teams/${encodeURIComponent(item.teamId)}`
                            : "/teams/new"
                        }
                        class="inline-flex items-center gap-1.5 rounded-[2px] border border-bone-300/18 bg-ink-900 px-2 py-0.5 font-mono text-xs text-bone-200 transition hover:border-brass-400/55 hover:text-brass-400"
                        title={
                          item.teamId
                            ? `View team ${item.teamName ?? item.teamId}`
                            : "No team linked to this game yet — view or create teams"
                        }
                      >
                        <Users class="h-3 w-3 text-intellect-400" />
                        {item.teamName ?? "Teams"}
                      </a>
                    </div>
                  </div>

                  <a
                    href={`/editor?conversationId=${encodeURIComponent(item.conversationId)}`}
                    class="inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-[2px] border border-bone-300/20 bg-ink-850 px-3 font-mono text-xs text-bone-100 transition hover:border-brass-400/60"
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

      <ClerkShow when="signed-in">
        <div class="grid gap-4 sm:grid-cols-2">
          <section class="flex flex-col gap-3 rounded-[2px] border border-bone-300/18 bg-ink-900/70 p-5">
            <div class="flex items-center justify-between">
              <h2 class="font-mono text-xs tracking-[0.14em] text-bone-300 uppercase">
                Your games ({workspace.games().length})
              </h2>
              <a href="/games/new" class="font-mono text-xs text-brass-400 hover:underline">
                New
              </a>
            </div>
            <Show
              when={workspace.games().length > 0}
              fallback={<p class="text-sm text-bone-400">No games yet.</p>}
            >
              <ul class="flex flex-col gap-1.5">
                <For each={workspace.games()}>
                  {(game) => (
                    <li>
                      <a
                        href={`/games/${String(game.gameId)}`}
                        class="flex items-center justify-between gap-2 rounded-[2px] border border-bone-300/12 bg-ink-950/60 px-3 py-2 text-sm text-bone-100 transition hover:border-brass-400/50"
                      >
                        <span class="truncate">{game.name}</span>
                        <span class="shrink-0 font-mono text-xs text-bone-400">
                          {game.conversations.length}
                        </span>
                      </a>
                    </li>
                  )}
                </For>
              </ul>
            </Show>
          </section>

          <section class="flex flex-col gap-3 rounded-[2px] border border-bone-300/18 bg-ink-900/70 p-5">
            <div class="flex items-center justify-between">
              <h2 class="font-mono text-xs tracking-[0.14em] text-bone-300 uppercase">
                Your teams ({workspace.teams().length})
              </h2>
              <a href="/teams/new" class="font-mono text-xs text-brass-400 hover:underline">
                New
              </a>
            </div>
            <Show
              when={workspace.teams().length > 0}
              fallback={<p class="text-sm text-bone-400">No teams yet.</p>}
            >
              <ul class="flex flex-col gap-1.5">
                <For each={workspace.teams()}>
                  {(team) => (
                    <li>
                      <a
                        href={`/teams/${String(team.teamId)}`}
                        class="flex items-center justify-between gap-2 rounded-[2px] border border-bone-300/12 bg-ink-950/60 px-3 py-2 text-sm text-bone-100 transition hover:border-brass-400/50"
                      >
                        <span class="truncate">{team.name}</span>
                        <span class="shrink-0 font-mono text-xs text-brass-400">
                          {team.role}
                        </span>
                      </a>
                    </li>
                  )}
                </For>
              </ul>
            </Show>
          </section>
        </div>
      </ClerkShow>
    </PageShell>
  );
}
