import { createMemo, createSignal, For, Show } from "solid-js";
import { useParams } from "@solidjs/router";
import { Show as ClerkShow } from "clerk-solidjs";
import { ArrowUpRight, Check, Copy, Link2, MessageSquarePlus, UserPlus, Users, XCircle } from "@lucide/solid";
import { PageShell } from "~/components/PageShell";
import { SignedOutNotice } from "~/components/SignedOutNotice";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import type { GameAccessLevel } from "~/backend";
import { useWorkspace } from "~/lib/workspace";

export default function GameDetailPage() {
  const params = useParams<{ gameId: string }>();
  const workspace = useWorkspace();

  const [recipientLabel, setRecipientLabel] = createSignal("");
  const [accessType, setAccessType] = createSignal<"Read" | "Write">("Write");
  const [creating, setCreating] = createSignal(false);
  const [busyId, setBusyId] = createSignal<string | null>(null);
  const [copiedId, setCopiedId] = createSignal<string | null>(null);
  const [inviteStatus, setInviteStatus] = createSignal<{ kind: "error" | "success"; text: string } | null>(null);
  const [memberStatus, setMemberStatus] = createSignal<{ kind: "error" | "success"; text: string } | null>(null);

  const game = createMemo(() =>
    workspace.games().find((g) => String(g.gameId) === params.gameId),
  );

  const members = createMemo(() =>
    workspace.gameMembers().filter((m) => String(m.gameId) === params.gameId),
  );

  const invites = createMemo(() =>
    workspace
      .gameInvites()
      .filter((i) => String(i.gameId) === params.gameId)
      .slice()
      .sort((a, b) => Number(b.inviteId - a.inviteId)),
  );

  const inviteUrl = (token: string) =>
    typeof window !== "undefined"
      ? `${window.location.origin}/invites/${encodeURIComponent(token)}`
      : `/invites/${encodeURIComponent(token)}`;

  const handleCopyInvite = async (inviteId: string, token: string) => {
    try {
      await navigator.clipboard.writeText(inviteUrl(token));
      setCopiedId(inviteId);
      window.setTimeout(() => {
        if (copiedId() === inviteId) setCopiedId(null);
      }, 2000);
    } catch {
      setInviteStatus({ kind: "error", text: `Copy manually: ${inviteUrl(token)}` });
    }
  };

  const handleCreateInvite = async (e: SubmitEvent) => {
    e.preventDefault();
    const current = game();
    if (!current) return;
    setCreating(true);
    setInviteStatus(null);
    try {
      await workspace.createGameInvite(current.gameId, accessType(), recipientLabel());
      setRecipientLabel("");
      setInviteStatus({ kind: "success", text: "Invite link created. Copy and share it below." });
    } catch (error) {
      setInviteStatus({
        kind: "error",
        text: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setCreating(false);
    }
  };

  const handleRevokeInvite = async (inviteId: bigint) => {
    setBusyId(`invite:${String(inviteId)}`);
    setInviteStatus(null);
    try {
      await workspace.revokeGameInvite(inviteId);
      setInviteStatus({ kind: "success", text: "Invite revoked." });
    } catch (error) {
      setInviteStatus({
        kind: "error",
        text: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleMemberAccessChange = async (memberUserId: bigint, nextAccess: GameAccessLevel) => {
    const current = game();
    if (!current) return;
    setBusyId(`member:${String(memberUserId)}`);
    setMemberStatus(null);
    try {
      await workspace.updateGameMemberAccess(current.gameId, memberUserId, nextAccess);
      setMemberStatus({ kind: "success", text: `Updated member #${String(memberUserId)} to ${nextAccess}.` });
    } catch (error) {
      setMemberStatus({
        kind: "error",
        text: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setBusyId(null);
    }
  };

  const shortSubject = (subject: string) =>
    subject.length > 18 ? `${subject.slice(0, 10)}…${subject.slice(-5)}` : subject;

  return (
    <PageShell
      active="games"
      eyebrow={`Game #${params.gameId}`}
      title={game()?.name ?? "Game"}
      subtitle="Conversations, collaborators, and invite links for this game."
    >
      <ClerkShow when="signed-out">
        <SignedOutNotice resource="game" />
      </ClerkShow>

      <ClerkShow when="signed-in">
        <Show when={workspace.error()}>
          <p class="rounded-[2px] border border-vermilion-400/45 bg-vermilion-500/15 px-3 py-2 font-mono text-xs text-vermilion-400" role="alert">
            {workspace.error()}
          </p>
        </Show>

        <Show
          when={game()}
          fallback={
            <div class="rounded-[2px] border border-bone-300/18 bg-ink-900/80 p-6 text-sm text-bone-300">
              {workspace.ready()
                ? `Game #${params.gameId} was not found or you do not have access to it.`
                : "Loading game from SpacetimeDB…"}
            </div>
          }
        >
          {(current) => (
            <div class="flex flex-col gap-6">
              <section class="flex flex-col gap-4 rounded-[2px] border border-bone-300/18 bg-ink-900/85 p-6 shadow-xl">
                <div class="flex flex-wrap items-center justify-between gap-3">
                  <div class="flex flex-wrap items-center gap-2 font-mono text-xs text-bone-300">
                    <span class="rounded-[2px] border border-brass-400/40 bg-brass-500/15 px-2 py-0.5 text-brass-400">
                      {current().owned ? "Owner" : current().canWrite ? "Write access" : "Read access"}
                    </span>
                    <span>
                      {current().conversations.length} conversation{current().conversations.length === 1 ? "" : "s"}
                    </span>
                  </div>
                  <a
                    href={`/conversations/new?gameId=${String(current().gameId)}`}
                    class="inline-flex h-8 items-center gap-1.5 rounded-[2px] border border-brass-400/60 bg-brass-500/20 px-3 font-mono text-xs font-medium text-brass-400 transition hover:bg-brass-500/30"
                  >
                    <MessageSquarePlus class="h-3.5 w-3.5" />
                    New conversation
                  </a>
                </div>

                <Show
                  when={current().conversations.length > 0}
                  fallback={<p class="text-sm text-bone-400">No conversations yet. Create the first one above.</p>}
                >
                  <ul class="flex flex-col gap-2">
                    <For each={current().conversations}>
                      {(conv) => (
                        <li class="flex items-center justify-between gap-3 rounded-[2px] border border-bone-300/15 bg-ink-950/75 px-4 py-3">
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

              <Show when={current().canWrite}>
                <section class="flex flex-col gap-4 rounded-[2px] border border-bone-300/18 bg-ink-900/85 p-6 shadow-xl">
                  <div class="flex flex-col gap-1">
                    <h2 class="flex items-center gap-2 font-mono text-xs tracking-[0.14em] text-bone-300 uppercase">
                      <UserPlus class="h-3.5 w-3.5 text-brass-400" />
                      Invite collaborators
                    </h2>
                    <p class="text-sm text-bone-400">
                      Generate a one-time invite link to grant read or write access to this game.
                    </p>
                  </div>

                  <form onSubmit={(e) => void handleCreateInvite(e)} class="flex flex-col gap-3 sm:flex-row sm:items-end">
                    <div class="flex min-w-0 flex-1 flex-col gap-1.5">
                      <Label for="invite-recipient" class="font-mono text-xs tracking-[0.12em] text-bone-300 uppercase">
                        Recipient (optional)
                      </Label>
                      <Input
                        id="invite-recipient"
                        type="text"
                        placeholder="e.g. alex@studio.com"
                        value={recipientLabel()}
                        onValueChange={(value) => setRecipientLabel(value)}
                        disabled={creating()}
                        class="h-9 rounded-[2px] border-bone-300/25 bg-ink-950 text-bone-100 placeholder:text-bone-500"
                      />
                    </div>

                    <div class="flex flex-col gap-1.5 sm:w-36">
                      <Label for="invite-access" class="font-mono text-xs tracking-[0.12em] text-bone-300 uppercase">
                        Access
                      </Label>
                      <select
                        id="invite-access"
                        value={accessType()}
                        onChange={(e) => setAccessType(e.currentTarget.value === "Read" ? "Read" : "Write")}
                        disabled={creating()}
                        class="h-9 w-full rounded-[2px] border border-bone-300/25 bg-ink-950 px-2.5 text-sm text-bone-100 outline-none focus:border-brass-400/65 disabled:opacity-50"
                      >
                        <option value="Write">Write</option>
                        <option value="Read">Read only</option>
                      </select>
                    </div>

                    <Button
                      type="submit"
                      disabled={!workspace.ready() || creating()}
                      class="h-9 shrink-0 rounded-[2px] border border-brass-400/65 bg-brass-500/25 px-4 font-mono text-xs font-medium text-brass-400 hover:bg-brass-500/35"
                    >
                      <Link2 class="h-3.5 w-3.5" />
                      {creating() ? "Creating…" : "Create link"}
                    </Button>
                  </form>

                  <Show when={inviteStatus()}>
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

                  <Show
                    when={invites().length > 0}
                    fallback={<p class="text-sm text-bone-400">No invite links created yet.</p>}
                  >
                    <ul class="flex flex-col gap-2">
                      <For each={invites()}>
                        {(invite) => {
                          const idKey = () => String(invite.inviteId);
                          const isBusy = () => busyId() === `invite:${idKey()}`;
                          const isCopied = () => copiedId() === idKey();
                          return (
                            <li class="flex flex-col gap-2 rounded-[2px] border border-bone-300/15 bg-ink-950/75 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
                              <div class="flex min-w-0 flex-col gap-1">
                                <div class="flex flex-wrap items-center gap-2">
                                  <span class="truncate text-sm font-medium text-bone-100">
                                    {invite.recipientLabel ?? "Invite link"}
                                  </span>
                                  <span class="rounded-[2px] border border-bone-300/20 bg-ink-900 px-1.5 py-0.5 font-mono text-[11px] text-bone-300">
                                    {invite.accessType}
                                  </span>
                                  <span
                                    class={`rounded-[2px] border px-1.5 py-0.5 font-mono text-[11px] ${
                                      invite.status === "Pending"
                                        ? "border-brass-400/40 bg-brass-500/15 text-brass-400"
                                        : invite.status === "Accepted"
                                          ? "border-intellect-400/40 bg-intellect-400/10 text-intellect-400"
                                          : "border-vermilion-400/40 bg-vermilion-500/15 text-vermilion-400"
                                    }`}
                                  >
                                    {invite.status}
                                  </span>
                                </div>
                                <code class="truncate font-mono text-[11px] text-bone-400">
                                  {inviteUrl(invite.token)}
                                </code>
                              </div>

                              <Show when={invite.status === "Pending"}>
                                <div class="flex shrink-0 items-center gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => void handleCopyInvite(idKey(), invite.token)}
                                    class="inline-flex h-8 items-center gap-1.5 rounded-[2px] border border-bone-300/20 bg-ink-850 px-2.5 font-mono text-xs text-bone-100 transition hover:border-brass-400/60"
                                  >
                                    <Show when={isCopied()} fallback={<Copy class="h-3.5 w-3.5" />}>
                                      <Check class="h-3.5 w-3.5 text-brass-400" />
                                    </Show>
                                    {isCopied() ? "Copied" : "Copy link"}
                                  </button>
                                  <button
                                    type="button"
                                    disabled={isBusy()}
                                    onClick={() => void handleRevokeInvite(invite.inviteId)}
                                    class="inline-flex h-8 items-center gap-1 rounded-[2px] border border-vermilion-400/40 bg-vermilion-500/10 px-2.5 font-mono text-xs text-vermilion-400 transition hover:bg-vermilion-500/20 disabled:opacity-50"
                                  >
                                    <XCircle class="h-3.5 w-3.5" />
                                    Revoke
                                  </button>
                                </div>
                              </Show>
                            </li>
                          );
                        }}
                      </For>
                    </ul>
                  </Show>
                </section>
              </Show>

              <section class="flex flex-col gap-3 rounded-[2px] border border-bone-300/18 bg-ink-900/75 p-6">
                <h2 class="flex items-center gap-2 font-mono text-xs tracking-[0.14em] text-bone-300 uppercase">
                  <Users class="h-3.5 w-3.5 text-brass-400" />
                  Collaborators ({members().length})
                </h2>

                <Show when={memberStatus()}>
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

                <Show
                  when={members().length > 0}
                  fallback={<p class="text-sm text-bone-400">No collaborators loaded yet.</p>}
                >
                  <ul class="flex flex-col gap-2">
                    <For each={members()}>
                      {(member) => (
                        <li class="flex items-center justify-between gap-3 rounded-[2px] border border-bone-300/15 bg-ink-950/70 px-4 py-2.5">
                          <div class="min-w-0">
                            <p class="truncate font-mono text-xs text-bone-100">
                              User #{String(member.userId)}
                              <span class="ml-2 text-bone-400">{shortSubject(member.authSubject)}</span>
                            </p>
                          </div>

                          <Show
                            when={current().owned && !member.owned}
                            fallback={
                              <span class="shrink-0 rounded-[2px] border border-brass-400/40 bg-brass-500/15 px-2 py-0.5 font-mono text-xs text-brass-400">
                                {member.owned ? "Owner" : member.accessType}
                              </span>
                            }
                          >
                            <select
                              aria-label={`Access level for user #${String(member.userId)}`}
                              value={member.accessType}
                              disabled={busyId() === `member:${String(member.userId)}`}
                              onChange={(e) =>
                                void handleMemberAccessChange(
                                  member.userId,
                                  e.currentTarget.value as GameAccessLevel,
                                )
                              }
                              class="h-8 rounded-[2px] border border-bone-300/25 bg-ink-900 px-2 font-mono text-xs text-bone-100 outline-none focus:border-brass-400/65 disabled:opacity-50"
                            >
                              <option value="Write">Write</option>
                              <option value="Read">Read</option>
                              <option value="Revoked">Revoked</option>
                            </select>
                          </Show>
                        </li>
                      )}
                    </For>
                  </ul>
                </Show>
              </section>
            </div>
          )}
        </Show>
      </ClerkShow>
    </PageShell>
  );
}
