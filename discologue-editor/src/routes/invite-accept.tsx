import { createSignal, Show } from "solid-js";
import { useParams } from "@solidjs/router";
import { Show as ClerkShow } from "clerk-solidjs";
import { ArrowUpRight, CheckCircle2, UserPlus } from "@lucide/solid";
import { PageShell } from "~/components/PageShell";
import { ErrorNote } from "~/components/StatusNote";
import { Button } from "~/components/ui/button";
import { report } from "~/errors/errors";
import { useWorkspace } from "~/lib/workspace";

export default function AcceptInvitePage() {
  const params = useParams<{ token: string }>();
  const workspace = useWorkspace();
  const [submitting, setSubmitting] = createSignal(false);
  const [accepted, setAccepted] = createSignal(false);
  const [error, setError] = createSignal("");

  const nextParam = () => encodeURIComponent(`/invites/${encodeURIComponent(params.token)}`);

  const handleAccept = async () => {
    setSubmitting(true);
    setError("");
    try {
      await workspace.run((server) => server.acceptTeamInvite({ token: params.token }));
      setAccepted(true);
    } catch (err) {
      report(err);
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <PageShell
      active="teams"
      eyebrow="Invitation"
      title="Join a Team"
      subtitle="Accept this invite link to get access to the Team’s conversations."
    >
      <ClerkShow when="signed-out">
        <div class="flex flex-col gap-4 rounded-[2px] border border-brass-400/35 bg-ink-900/90 p-6">
          <p class="text-sm text-bone-200">
            Log in or create an account to accept this invitation.
          </p>
          <div class="flex flex-wrap gap-2">
            <a
              href={`/login?next=${nextParam()}`}
              class="inline-flex h-9 items-center rounded-[2px] border border-bone-300/25 bg-ink-850 px-4 font-mono text-xs text-bone-100 transition hover:border-brass-400/60"
            >
              Log in
            </a>
            <a
              href={`/signup?next=${nextParam()}`}
              class="inline-flex h-9 items-center rounded-[2px] border border-brass-400/65 bg-brass-500/20 px-4 font-mono text-xs font-medium text-brass-400 transition hover:bg-brass-500/30"
            >
              Sign up
            </a>
          </div>
        </div>
      </ClerkShow>

      <ClerkShow when="signed-in">
        <Show
          when={!accepted()}
          fallback={
            <div class="flex flex-col gap-4 rounded-[2px] border border-brass-400/45 bg-ink-900/90 p-6 shadow-xl">
              <div class="flex items-center gap-2 text-brass-400">
                <CheckCircle2 class="h-5 w-5" />
                <p class="font-serif text-xl text-bone-100">Invitation accepted</p>
              </div>
              <p class="text-sm text-bone-300">
                You’re on the Team, and can open all of its conversations.
              </p>
              <div class="flex flex-wrap gap-2">
                <a
                  href="/teams/new"
                  class="inline-flex h-9 items-center gap-1.5 rounded-[2px] border border-brass-400/65 bg-brass-500/20 px-4 font-mono text-xs font-medium text-brass-400 transition hover:bg-brass-500/30"
                >
                  View your teams
                  <ArrowUpRight class="h-3.5 w-3.5" />
                </a>
                <a
                  href="/"
                  class="inline-flex h-9 items-center rounded-[2px] border border-bone-300/20 bg-ink-850 px-4 font-mono text-xs text-bone-100 transition hover:border-brass-400/60"
                >
                  Go to home
                </a>
              </div>
            </div>
          }
        >
          <div class="flex flex-col gap-4 rounded-[2px] border border-bone-300/18 bg-ink-900/90 p-6 shadow-xl">
            <p class="text-sm text-bone-200">
              You’ve been invited to join a Team on Discologue.
            </p>

            <ErrorNote message={workspace.error()} />

            <ErrorNote message={error()} />

            <div class="flex items-center justify-between gap-3 pt-1">
              <span class="font-mono text-xs text-bone-400">
                {workspace.ready() ? "Connected to SpacetimeDB" : "Connecting to SpacetimeDB…"}
              </span>
              <Button
                type="button"
                disabled={!workspace.ready() || submitting()}
                onClick={() => void handleAccept()}
                class="h-9 rounded-[2px] border border-brass-400/65 bg-brass-500/25 px-4 font-mono text-xs font-medium text-brass-400 hover:bg-brass-500/35"
              >
                <UserPlus class="h-3.5 w-3.5" />
                {submitting() ? "Accepting…" : "Accept invite"}
              </Button>
            </div>
          </div>
        </Show>
      </ClerkShow>
    </PageShell>
  );
}
