import { Show } from "solid-js";
import type { TaskStatus } from "~/lib/task";

export function StatusNote(props: { status: TaskStatus | null }) {
  return (
    <Show when={props.status}>
      {(status) => (
        <p
          class={`rounded-[2px] border px-3 py-2 font-mono text-xs ${
            status().kind === "error"
              ? "border-vermilion-400/45 bg-vermilion-500/15 text-vermilion-400"
              : "border-brass-400/45 bg-brass-500/15 text-brass-400"
          }`}
          role={status().kind === "error" ? "alert" : "status"}
        >
          {status().text}
        </p>
      )}
    </Show>
  );
}

export function ErrorNote(props: { message: string }) {
  return <StatusNote status={props.message ? { kind: "error", text: props.message } : null} />;
}
