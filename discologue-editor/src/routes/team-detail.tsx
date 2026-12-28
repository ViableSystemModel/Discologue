import { createMemo, Show } from "solid-js";
import { useParams } from "@solidjs/router";
import { Show as ClerkShow } from "clerk-solidjs";
import { Users } from "@lucide/solid";
import { PageShell } from "~/components/PageShell";
import { SignedOutNotice } from "~/components/SignedOutNotice";
import { useWorkspace } from "~/lib/workspace";

export default function TeamDetailPage() {
  const params = useParams<{ teamId: string }>();
  const workspace = useWorkspace();

  const team = createMemo(() =>
    workspace.teams().find((t) => String(t.teamId) === params.teamId),
  );

  return (
    <PageShell
      active="teams"
      eyebrow={`Team #${params.teamId}`}
      title={team()?.name ?? "Team"}
      subtitle="Team details and membership role."
    >
      <ClerkShow when="signed-out">
        <SignedOutNotice resource="team" />
      </ClerkShow>

      <ClerkShow when="signed-in">
        <Show when={workspace.error()}>
          <p class="rounded-[2px] border border-vermilion-400/45 bg-vermilion-500/15 px-3 py-2 font-mono text-xs text-vermilion-400" role="alert">
            {workspace.error()}
          </p>
        </Show>

        <Show
          when={team()}
          fallback={
            <div class="rounded-[2px] border border-bone-300/18 bg-ink-900/80 p-6 text-sm text-bone-300">
              {workspace.ready()
                ? `Team #${params.teamId} was not found or you are not a member.`
                : "Loading team from SpacetimeDB…"}
            </div>
          }
        >
          {(current) => (
            <section class="flex flex-col gap-4 rounded-[2px] border border-bone-300/18 bg-ink-900/85 p-6 shadow-xl">
              <div class="flex items-center justify-between gap-3">
                <div class="flex items-center gap-2">
                  <Users class="h-4 w-4 text-brass-400" />
                  <span class="font-mono text-xs text-bone-300">Team #{String(current().teamId)}</span>
                </div>
                <span class="rounded-[2px] border border-brass-400/40 bg-brass-500/15 px-2.5 py-0.5 font-mono text-xs text-brass-400">
                  {current().role}
                </span>
              </div>
              <p class="text-sm text-bone-300">
                Linking teams to games and inviting collaborators isn’t wired on the server yet.
              </p>
              <div>
                <a
                  href="/teams/new"
                  class="inline-flex h-8 items-center rounded-[2px] border border-bone-300/20 bg-ink-850 px-3 font-mono text-xs text-bone-100 transition hover:border-brass-400/60"
                >
                  Back to teams
                </a>
              </div>
            </section>
          )}
        </Show>
      </ClerkShow>
    </PageShell>
  );
}
