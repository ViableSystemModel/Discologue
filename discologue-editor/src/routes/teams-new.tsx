import { createSignal, For, Show } from "solid-js";
import { Show as ClerkShow } from "clerk-solidjs";
import { Users } from "@lucide/solid";
import { PageShell } from "~/components/PageShell";
import { SignedOutNotice } from "~/components/SignedOutNotice";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { useWorkspace } from "~/lib/workspace";

export default function NewTeamPage() {
  const workspace = useWorkspace();
  const [name, setName] = createSignal("");
  const [submitting, setSubmitting] = createSignal(false);
  const [status, setStatus] = createSignal<{ kind: "error" | "success"; text: string } | null>(null);

  const handleSubmit = async (e: SubmitEvent) => {
    e.preventDefault();
    const trimmed = name().trim();
    if (!trimmed) {
      setStatus({ kind: "error", text: "Enter a team name." });
      return;
    }
    setSubmitting(true);
    setStatus(null);
    try {
      await workspace.createTeam(trimmed);
      setName("");
      setStatus({ kind: "success", text: `Created team “${trimmed}”.` });
    } catch (error) {
      setStatus({ kind: "error", text: error instanceof Error ? error.message : String(error) });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <PageShell
      active="teams"
      eyebrow="Collaboration"
      title="Create a team"
      subtitle="Organize collaborators working together on dialogue and reviews."
    >
      <ClerkShow when="signed-out">
        <SignedOutNotice resource="team" />
      </ClerkShow>

      <ClerkShow when="signed-in">
        <form
          onSubmit={(e) => void handleSubmit(e)}
          class="flex flex-col gap-4 rounded-[2px] border border-bone-300/18 bg-ink-900/90 p-6 shadow-xl"
        >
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
              <Users class="h-3.5 w-3.5" />
              {submitting() ? "Creating…" : "Create team"}
            </Button>
          </div>
        </form>

        <section class="flex flex-col gap-3 rounded-[2px] border border-bone-300/18 bg-ink-900/70 p-6">
          <h2 class="font-mono text-xs tracking-[0.14em] text-bone-300 uppercase">
            Your teams ({workspace.teams().length})
          </h2>

          <Show
            when={workspace.teams().length > 0}
            fallback={<p class="text-sm text-bone-400">No teams yet. Create your first one above.</p>}
          >
            <ul class="flex flex-col gap-2">
              <For each={workspace.teams()}>
                {(team) => (
                  <li class="flex items-center justify-between gap-3 rounded-[2px] border border-bone-300/15 bg-ink-950/70 px-4 py-3">
                    <div class="min-w-0">
                      <a href={`/teams/${String(team.teamId)}`} class="block truncate font-serif text-lg text-bone-100 transition hover:text-brass-400">{team.name}</a>
                      <p class="font-mono text-xs text-bone-400">#{String(team.teamId)}</p>
                    </div>
                    <span class="inline-flex shrink-0 items-center rounded-[2px] border border-brass-400/40 bg-brass-500/15 px-2.5 py-0.5 font-mono text-xs text-brass-400">
                      {team.role}
                    </span>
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
