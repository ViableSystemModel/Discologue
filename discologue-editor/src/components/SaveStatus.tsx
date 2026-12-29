import { Show } from "solid-js";
import type { ConversationState } from "~/backend/conversation";

const SHOWN = {
  saved: { label: "Saved", title: "Everything you changed is saved", class: "text-bone-400" },
  saving: { label: "Saving…", title: "Your last changes are on their way", class: "text-bone-300" },
  reconnecting: {
    label: "Reconnecting…",
    title: "The connection was lost. You can go on for a few seconds, and it's saved once you're back",
    class: "text-brass-400",
  },
  paused: {
    label: "Reconnecting… (paused)",
    title: "Nothing can be changed until the connection is back. What you did before is kept until then",
    class: "text-vermilion-400",
  },
};

/** Whether what the person did is safe. Readers only need to know when they've stopped following. */
export function SaveStatus(props: { conversation: Extract<ConversationState, { phase: "open" }> | undefined }) {
  const shown = () => {
    const { conversation } = props;
    if (!conversation) return undefined;
    const online = conversation.saving === "saved" || conversation.saving === "saving";
    return conversation.info.access.tag === "Read" && online ? undefined : SHOWN[conversation.saving];
  };
  return (
    <Show when={shown()}>
      {(status) => (
        <span role="status" class={`shrink-0 font-mono text-sm ${status().class}`} title={status().title}>
          {status().label}
        </span>
      )}
    </Show>
  );
}
