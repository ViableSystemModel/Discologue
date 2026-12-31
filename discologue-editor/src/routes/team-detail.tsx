import { createMemo, createSignal, For, Show } from "solid-js";
import { useParams } from "@solidjs/router";
import { Show as ClerkShow } from "clerk-solidjs";
import { Check, Copy, Link2, LogOut, MessageSquarePlus, UserPlus, Users, XCircle } from "@lucide/solid";
import { ConversationList } from "~/components/ConversationList";
import { PageShell } from "~/components/PageShell";
import { ShareControl } from "~/components/ShareControl";
import { SignedOutNotice } from "~/components/SignedOutNotice";
import { ErrorNote, StatusNote } from "~/components/StatusNote";
import { TeamReleases } from "~/components/TeamReleases";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { guard } from "~/errors/errors";
import { createTask } from "~/lib/task";
import { useWorkspace } from "~/lib/workspace";
import type { MyTeamMember, TeamRole } from "~/spacetime_bindings/types";

const ROLES: { tag: TeamRole["tag"]; label: string }[] = [
  { tag: "Owner", label: "Owner" },
  { tag: "Writer", label: "Write" },
  { tag: "Reader", label: "Read" },
];
const roleLabel = (role: TeamRole) => ROLES.find((option) => option.tag === role.tag)!.label;

export default function TeamDetailPage() {
  const params = useParams<{ teamId: string }>();
  const workspace = useWorkspace();

  const team = createMemo(() => workspace.teams().find((t) => String(t.teamId) === params.teamId));
  const game = createMemo(() => workspace.games().find((g) => g.gameId === team()?.gameId));
  const members = createMemo(() => workspace.members().filter((m) => String(m.teamId) === params.teamId));
  const canWrite = () => team()?.role !== undefined && team()?.role?.tag !== "Reader";
  const conversations = createMemo(() =>
    workspace.conversations().filter(
      (c) => String(c.teamId) === params.teamId || c.sharedWith.some((s) => String(s.teamId) === params.teamId),
    ),
  );

  const joining = createTask();
  const join = () => {
    const current = team();
    if (!current) return;
    void joining.run(() => workspace.run((server) => server.joinTeam({ teamId: current.teamId })), "You’re on this Team.");
  };

  return (
    <PageShell
      active="teams"
      eyebrow={game() ? `Team in ${game()!.name}` : "Team"}
      title={team()?.name ?? "Team"}
      subtitle="Everyone on a Team has access to all of its Conversations."
    >
      <ClerkShow when="signed-out">
        <SignedOutNotice action="see this Team" />
      </ClerkShow>

      <ClerkShow when="signed-in">
        <ErrorNote message={workspace.error()} />
        <Show
          when={team()}
          fallback={
            <div class="rounded-[2px] border border-bone-300/18 bg-ink-900/80 p-6 text-sm text-bone-300">
              {workspace.loaded()
                ? "This Team doesn’t exist or you don’t have access to it."
                : workspace.error() ? "This Team couldn’t be loaded." : "Loading Team from SpacetimeDB…"}
            </div>
          }
        >
          {(current) => (
            <div class="flex flex-col gap-6">
              <section class="flex flex-col gap-4 rounded-[2px] border border-bone-300/18 bg-ink-900/85 p-6 shadow-xl">
                <div class="flex flex-wrap items-center justify-between gap-3">
                  <a href={`/games/${String(current().gameId)}`} class="font-mono text-xs text-brass-400 hover:underline">
                    {game()?.name ?? "Game"}
                  </a>
                  <Show when={canWrite()}>
                    <a
                      href={`/conversations/new?teamId=${String(current().teamId)}`}
                      class="inline-flex h-8 items-center gap-1.5 rounded-[2px] border border-brass-400/60 bg-brass-500/20 px-3 font-mono text-xs font-medium text-brass-400 transition hover:bg-brass-500/30"
                    >
                      <MessageSquarePlus class="h-3.5 w-3.5" />
                      New conversation
                    </a>
                  </Show>
                </div>

                <Show
                  when={current().role !== undefined}
                  fallback={
                    <div class="flex flex-col gap-3">
                      <p class="text-sm text-bone-300">
                        You aren’t on this Team, so you can’t open its Conversations. You can read what it has released.
                      </p>
                      <Show when={game()?.owned}>
                        <Button
                          type="button"
                          disabled={!workspace.ready() || joining.busy()}
                          onClick={join}
                          class="h-9 w-fit rounded-[2px] border border-brass-400/65 bg-brass-500/25 px-4 font-mono text-xs font-medium text-brass-400 hover:bg-brass-500/35"
                        >
                          <UserPlus class="h-3.5 w-3.5" />
                          Join this Team
                        </Button>
                      </Show>
                      <StatusNote status={joining.status()} />
                    </div>
                  }
                >
                  <ConversationList
                    conversations={conversations()}
                    teams={workspace.teams()}
                    empty="No conversations yet."
                  >
                    {(conversation) => (
                      <ShareControl conversation={conversation()} workspace={workspace} />
                    )}
                  </ConversationList>
                </Show>
              </section>

              <TeamReleases team={current()} workspace={workspace} />

              <Show when={current().canManage}>
                <InviteSection teamId={current().teamId} workspace={workspace} />
              </Show>

              <Show when={current().role !== undefined || current().canManage}>
                <MemberSection members={members()} canManage={current().canManage} workspace={workspace} />
              </Show>
            </div>
          )}
        </Show>
      </ClerkShow>
    </PageShell>
  );
}

type Workspace = ReturnType<typeof useWorkspace>;

function MemberSection(props: { members: MyTeamMember[]; canManage: boolean; workspace: Workspace }) {
  const task = createTask();

  const changeRole = async (member: MyTeamMember, select: HTMLSelectElement) => {
    const role = { tag: select.value } as TeamRole;
    const worked = await task.run(
      () =>
        props.workspace.run((server) =>
          server.setTeamMemberRole({ teamId: member.teamId, memberUserId: member.userId, role }),
        ),
      `${member.label} is now ${roleLabel(role)}.`,
    );
    if (!worked) select.value = member.role.tag;
  };

  const changeRelease = async (member: MyTeamMember, box: HTMLInputElement) => {
    const canRelease = box.checked;
    const worked = await task.run(
      () =>
        props.workspace.run((server) =>
          server.setTeamMemberCanRelease({ teamId: member.teamId, memberUserId: member.userId, canRelease }),
        ),
      `${member.label} ${canRelease ? "may make Team Releases now" : "may no longer make Team Releases"}.`,
    );
    if (!worked) box.checked = member.canRelease;
  };

  const remove = (member: MyTeamMember) => {
    const question = member.isMe
      ? "Leave this Team? You’ll lose access to its Conversations."
      : `Remove ${member.label} from this Team? They’ll lose access to its Conversations.`;
    if (!window.confirm(question)) return;
    void task.run(
      () =>
        props.workspace.run((server) =>
          server.removeTeamMember({ teamId: member.teamId, memberUserId: member.userId }),
        ),
      member.isMe ? "You’ve left this Team." : `${member.label} was removed.`,
    );
  };

  return (
    <section class="flex flex-col gap-3 rounded-[2px] border border-bone-300/18 bg-ink-900/75 p-6">
      <h2 class="flex items-center gap-2 font-mono text-xs tracking-[0.14em] text-bone-300 uppercase">
        <Users class="h-3.5 w-3.5 text-brass-400" />
        Members ({props.members.length})
      </h2>
      <StatusNote status={task.status()} />
      <Show when={props.members.length > 0} fallback={<p class="text-sm text-bone-400">Nobody is on this Team.</p>}>
        <ul class="flex flex-col gap-2">
          <For each={props.members} keyed={(member) => member.userId}>
            {(member) => (
              <li class="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded-[2px] border border-bone-300/15 bg-ink-950/70 px-4 py-2.5">
                <p class="min-w-0 truncate text-sm text-bone-100">
                  {member().label}
                  <Show when={member().isMe}>
                    <span class="ml-2 font-mono text-xs text-bone-400">you</span>
                  </Show>
                </p>
                <div class="flex flex-wrap items-center gap-2">
                  <Show
                    when={props.canManage}
                    fallback={
                      <Show when={member().canRelease}>
                        <span class="font-mono text-xs text-bone-400">May release</span>
                      </Show>
                    }
                  >
                    <label
                      class="flex h-8 items-center gap-1.5 font-mono text-xs text-bone-300"
                      title={member().role.tag === "Owner" ? "A Team’s owners always may" : undefined}
                    >
                      <input
                        type="checkbox"
                        aria-label={`${member().label} may make Team Releases`}
                        checked={member().canRelease}
                        disabled={member().role.tag === "Owner" || !props.workspace.ready() || task.busy()}
                        onChange={(e) => void changeRelease(member(), e.currentTarget)}
                        class="accent-brass-400"
                      />
                      May release
                    </label>
                  </Show>
                  <Show
                    when={props.canManage}
                    fallback={
                      <span class="rounded-[2px] border border-brass-400/40 bg-brass-500/15 px-2 py-0.5 font-mono text-xs text-brass-400">
                        {roleLabel(member().role)}
                      </span>
                    }
                  >
                    <select
                      aria-label={`Role of ${member().label}`}
                      disabled={!props.workspace.ready() || task.busy()}
                      onChange={(e) => void changeRole(member(), e.currentTarget)}
                      class="h-8 rounded-[2px] border border-bone-300/25 bg-ink-900 px-2 font-mono text-xs text-bone-100 outline-none focus:border-brass-400/65 disabled:opacity-50"
                    >
                      <For each={ROLES}>
                        {(role) => (
                          <option value={role.tag} selected={member().role.tag === role.tag}>
                            {role.label}
                          </option>
                        )}
                      </For>
                    </select>
                  </Show>
                  <Show when={member().isMe || props.canManage}>
                    <button
                      type="button"
                      disabled={!props.workspace.ready() || task.busy()}
                      onClick={() => remove(member())}
                      class="inline-flex h-8 items-center gap-1 rounded-[2px] border border-vermilion-400/40 bg-vermilion-500/10 px-2.5 font-mono text-xs text-vermilion-400 transition hover:bg-vermilion-500/20 disabled:opacity-50"
                    >
                      <Show when={member().isMe} fallback={<XCircle class="h-3.5 w-3.5" />}>
                        <LogOut class="h-3.5 w-3.5" />
                      </Show>
                      {member().isMe ? "Leave" : "Remove"}
                    </button>
                  </Show>
                </div>
              </li>
            )}
          </For>
        </ul>
      </Show>
    </section>
  );
}

function InviteSection(props: { teamId: bigint; workspace: Workspace }) {
  const [recipient, setRecipient] = createSignal("");
  const [level, setLevel] = createSignal<"Read" | "Write">("Write");
  const [copiedId, setCopiedId] = createSignal<bigint | null>(null);
  const task = createTask();

  const invites = createMemo(() =>
    props.workspace
      .invites()
      .filter((invite) => invite.teamId === props.teamId)
      .sort((a, b) => Number(b.inviteId - a.inviteId)),
  );
  const inviteUrl = (token: string) => `${window.location.origin}/invites/${encodeURIComponent(token)}`;

  const create = async (e: SubmitEvent) => {
    e.preventDefault();
    const invite = { teamId: props.teamId, access: { tag: level() }, recipientLabel: recipient() || undefined };
    const worked = await task.run(
      () => props.workspace.run((server) => server.createTeamInvite(invite)),
      "Invite link created. Copy and send it below.",
    );
    if (worked) setRecipient("");
  };

  const copy = async (inviteId: bigint, token: string) => {
    try {
      await navigator.clipboard.writeText(inviteUrl(token));
      setCopiedId(inviteId);
      window.setTimeout(guard(() => setCopiedId((current) => (current === inviteId ? null : current))), 2000);
    } catch {
      task.fail(`Copy it yourself: ${inviteUrl(token)}`);
    }
  };

  return (
    <section class="flex flex-col gap-4 rounded-[2px] border border-bone-300/18 bg-ink-900/85 p-6 shadow-xl">
      <div class="flex flex-col gap-1">
        <h2 class="flex items-center gap-2 font-mono text-xs tracking-[0.14em] text-bone-300 uppercase">
          <UserPlus class="h-3.5 w-3.5 text-brass-400" />
          Invite people
        </h2>
        <p class="text-sm text-bone-400">Each link lets one person onto this Team, once.</p>
      </div>

      <form onSubmit={(e) => void create(e)} class="flex flex-col gap-3 sm:flex-row sm:items-end">
        <div class="flex min-w-0 flex-1 flex-col gap-1.5">
          <Label for="invite-recipient" class="font-mono text-xs tracking-[0.12em] text-bone-300 uppercase">
            Who it’s for (optional)
          </Label>
          <Input
            id="invite-recipient"
            type="text"
            placeholder="e.g. Alex"
            value={recipient()}
            onValueChange={(value) => setRecipient(value)}
            disabled={task.busy()}
            class="h-9 rounded-[2px] border-bone-300/25 bg-ink-950 text-bone-100 placeholder:text-bone-500"
          />
        </div>
        <div class="flex flex-col gap-1.5 sm:w-36">
          <Label for="invite-access" class="font-mono text-xs tracking-[0.12em] text-bone-300 uppercase">
            Access
          </Label>
          <select
            id="invite-access"
            value={level()}
            onChange={(e) => setLevel(e.currentTarget.value === "Read" ? "Read" : "Write")}
            disabled={task.busy()}
            class="h-9 w-full rounded-[2px] border border-bone-300/25 bg-ink-950 px-2.5 text-sm text-bone-100 outline-none focus:border-brass-400/65 disabled:opacity-50"
          >
            <option value="Write">Write</option>
            <option value="Read">Read only</option>
          </select>
        </div>
        <Button
          type="submit"
          disabled={!props.workspace.ready() || task.busy()}
          class="h-9 shrink-0 rounded-[2px] border border-brass-400/65 bg-brass-500/25 px-4 font-mono text-xs font-medium text-brass-400 hover:bg-brass-500/35"
        >
          <Link2 class="h-3.5 w-3.5" />
          Create link
        </Button>
      </form>

      <StatusNote status={task.status()} />

      <Show when={invites().length > 0} fallback={<p class="text-sm text-bone-400">No invite links yet.</p>}>
        <ul class="flex flex-col gap-2">
          <For each={invites()} keyed={(invite) => invite.inviteId}>
            {(invite) => (
              <li class="flex flex-col gap-2 rounded-[2px] border border-bone-300/15 bg-ink-950/75 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
                <div class="flex min-w-0 flex-col gap-1">
                  <div class="flex flex-wrap items-center gap-2">
                    <span class="truncate text-sm font-medium text-bone-100">
                      {invite().recipientLabel ?? "Invite link"}
                    </span>
                    <span class="rounded-[2px] border border-bone-300/20 bg-ink-900 px-1.5 py-0.5 font-mono text-[11px] text-bone-300">
                      {invite().access.tag}
                    </span>
                    <span
                      class={`rounded-[2px] border px-1.5 py-0.5 font-mono text-[11px] ${
                        invite().status.tag === "Pending"
                          ? "border-brass-400/40 bg-brass-500/15 text-brass-400"
                          : invite().status.tag === "Accepted"
                            ? "border-intellect-400/40 bg-intellect-400/10 text-intellect-400"
                            : "border-vermilion-400/40 bg-vermilion-500/15 text-vermilion-400"
                      }`}
                    >
                      {invite().status.tag}
                    </span>
                  </div>
                  <Show when={invite().status.tag === "Pending"}>
                    <code class="truncate font-mono text-[11px] text-bone-400">{inviteUrl(invite().token)}</code>
                  </Show>
                </div>
                <Show when={invite().status.tag === "Pending"}>
                  <div class="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => void copy(invite().inviteId, invite().token)}
                      class="inline-flex h-8 items-center gap-1.5 rounded-[2px] border border-bone-300/20 bg-ink-850 px-2.5 font-mono text-xs text-bone-100 transition hover:border-brass-400/60"
                    >
                      <Show when={copiedId() === invite().inviteId} fallback={<Copy class="h-3.5 w-3.5" />}>
                        <Check class="h-3.5 w-3.5 text-brass-400" />
                      </Show>
                      {copiedId() === invite().inviteId ? "Copied" : "Copy link"}
                    </button>
                    <button
                      type="button"
                      disabled={!props.workspace.ready() || task.busy()}
                      onClick={() => {
                        const { inviteId } = invite();
                        void task.run(
                          () => props.workspace.run((server) => server.revokeTeamInvite({ inviteId })),
                          "Invite revoked.",
                        );
                      }}
                      class="inline-flex h-8 items-center gap-1 rounded-[2px] border border-vermilion-400/40 bg-vermilion-500/10 px-2.5 font-mono text-xs text-vermilion-400 transition hover:bg-vermilion-500/20 disabled:opacity-50"
                    >
                      <XCircle class="h-3.5 w-3.5" />
                      Revoke
                    </button>
                  </div>
                </Show>
              </li>
            )}
          </For>
        </ul>
      </Show>
    </section>
  );
}
