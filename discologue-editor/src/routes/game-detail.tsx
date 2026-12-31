import { createMemo, Show } from "solid-js";
import { useParams } from "@solidjs/router";
import { Show as ClerkShow } from "clerk-solidjs";
import { MessageSquarePlus, Users } from "@lucide/solid";
import { ConversationList } from "~/components/ConversationList";
import { GameReleases } from "~/components/GameReleases";
import { PageShell } from "~/components/PageShell";
import { SignedOutNotice } from "~/components/SignedOutNotice";
import { ErrorNote } from "~/components/StatusNote";
import { TeamList } from "~/components/TeamList";
import { useWorkspace } from "~/lib/workspace";

export default function GameDetailPage() {
  const params = useParams<{ gameId: string }>();
  const workspace = useWorkspace();

  const game = createMemo(() => workspace.games().find((g) => String(g.gameId) === params.gameId));
  const teams = createMemo(() => workspace.teams().filter((t) => String(t.gameId) === params.gameId));
  const conversations = createMemo(() =>
    workspace.conversations().filter((c) => String(c.gameId) === params.gameId),
  );
  const canAddConversations = () => teams().some((t) => t.role !== undefined && t.role.tag !== "Reader");

  return (
    <PageShell
      active="games"
      eyebrow="Game"
      title={game()?.name ?? "Game"}
      subtitle="Its Teams, and the Conversations you have access to."
    >
      <ClerkShow when="signed-out">
        <SignedOutNotice action="see this Game" />
      </ClerkShow>

      <ClerkShow when="signed-in">
        <ErrorNote message={workspace.error()} />
        <Show
          when={game()}
          fallback={
            <div class="rounded-[2px] border border-bone-300/18 bg-ink-900/80 p-6 text-sm text-bone-300">
              {workspace.loaded()
                ? "This Game doesn’t exist or you don’t have access to it."
                : workspace.error() ? "This Game couldn’t be loaded." : "Loading Game from SpacetimeDB…"}
            </div>
          }
        >
          {(current) => (
            <div class="flex flex-col gap-6">
              <section class="flex flex-col gap-4 rounded-[2px] border border-bone-300/18 bg-ink-900/85 p-6 shadow-xl">
                <div class="flex flex-wrap items-center justify-between gap-3">
                  <h2 class="font-mono text-xs tracking-[0.14em] text-bone-300 uppercase">
                    Conversations ({conversations().length})
                  </h2>
                  <Show when={canAddConversations()}>
                    <a
                      href={`/conversations/new?gameId=${String(current().gameId)}`}
                      class="inline-flex h-8 items-center gap-1.5 rounded-[2px] border border-brass-400/60 bg-brass-500/20 px-3 font-mono text-xs font-medium text-brass-400 transition hover:bg-brass-500/30"
                    >
                      <MessageSquarePlus class="h-3.5 w-3.5" />
                      New conversation
                    </a>
                  </Show>
                </div>
                <ConversationList
                  conversations={conversations()}
                  teams={teams()}
                  empty="None yet, or none that your Teams have access to."
                />
              </section>

              <section class="flex flex-col gap-4 rounded-[2px] border border-bone-300/18 bg-ink-900/75 p-6">
                <div class="flex flex-wrap items-center justify-between gap-3">
                  <h2 class="flex items-center gap-2 font-mono text-xs tracking-[0.14em] text-bone-300 uppercase">
                    <Users class="h-3.5 w-3.5 text-brass-400" />
                    Teams ({teams().length})
                  </h2>
                  <Show when={current().owned}>
                    <a
                      href={`/teams/new?gameId=${String(current().gameId)}`}
                      class="font-mono text-xs text-brass-400 hover:underline"
                    >
                      New team
                    </a>
                  </Show>
                </div>
                <Show when={teams().some((team) => team.canManage)}>
                  <p class="text-sm text-bone-400">Open a Team to invite people or change who’s on it.</p>
                </Show>
                <TeamList teams={teams()} empty="No teams yet." />
              </section>

              <GameReleases game={current()} workspace={workspace} />
            </div>
          )}
        </Show>
      </ClerkShow>
    </PageShell>
  );
}
