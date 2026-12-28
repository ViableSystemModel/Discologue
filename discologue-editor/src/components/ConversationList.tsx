import { For, Show } from "solid-js";
import { ArrowUpRight } from "@lucide/solid";
import type { JSX } from "@solidjs/web";
import type { MyConversation, MyTeam } from "~/spacetime_bindings/types";

type ConversationListProps = {
  conversations: MyConversation[];
  teams: MyTeam[];
  empty: string;
  /** Extra controls under each Conversation. Takes an accessor, so they outlive changes to it. */
  children?: (conversation: () => MyConversation) => JSX.Element;
};

export function ConversationList(props: ConversationListProps) {
  const ownerName = (conversation: MyConversation) =>
    props.teams.find((team) => team.teamId === conversation.teamId)?.name ?? "Another Team";

  return (
    <Show when={props.conversations.length > 0} fallback={<p class="text-sm text-bone-400">{props.empty}</p>}>
      <ul class="flex flex-col gap-2">
        <For each={props.conversations} keyed={(conversation) => conversation.conversationId}>
          {(conversation) => (
            <li class="flex flex-col gap-3 rounded-[2px] border border-bone-300/15 bg-ink-950/75 px-4 py-3">
              <div class="flex items-center justify-between gap-3">
                <div class="min-w-0">
                  <p class="truncate font-serif text-lg text-bone-100">{conversation().name}</p>
                  <p class="truncate font-mono text-xs text-bone-400">
                    {ownerName(conversation())} · {conversation().access.tag === "Write" ? "Write" : "Read only"}
                  </p>
                </div>
                <a
                  href={`/editor?conversationId=${String(conversation().conversationId)}`}
                  class="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-[2px] border border-bone-300/20 bg-ink-850 px-3 font-mono text-xs text-bone-100 transition hover:border-brass-400/60"
                >
                  Open
                  <ArrowUpRight class="h-3.5 w-3.5" />
                </a>
              </div>
              {props.children?.(conversation)}
            </li>
          )}
        </For>
      </ul>
    </Show>
  );
}
