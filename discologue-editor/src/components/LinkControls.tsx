import { Show } from "solid-js";
import { Unlink } from "@lucide/solid";
import type { LinkEnd } from "~/canvas/canvas";

interface LinkControlsProps {
  /** Where the link comes from. */
  end: LinkEnd;
  /** What it's called, for screen readers. */
  name: string;
  /** What it leads to, if anything. */
  targetTitle: string | undefined;
  color: string;
  /** How to draw a link, such as "Drag". */
  hint: string;
  /** Whether what it's on is selected. That's when fingers get the button. */
  isSelected: boolean;
  canDetach: boolean;
  onDisconnect: (end: LinkEnd) => void;
}

/** The dot to link from, and the button that takes the link away. */
export function LinkControls(props: LinkControlsProps) {
  return (
    <>
      <button
        type="button"
        data-port="out"
        data-dot={props.end.optionId ?? ""}
        data-failure={props.end.failure ? "" : undefined}
        aria-label={
          props.targetTitle === undefined
            ? `${props.name} link handle, unconnected`
            : `${props.name} link handle, connected to ${props.targetTitle}`
        }
        class={`absolute top-1/2 flex -translate-y-1/2 cursor-crosshair pointer-coarse:before:absolute pointer-coarse:before:-inset-3 pointer-coarse:before:content-[''] items-center justify-center border-2 transition-transform hover:scale-125 ${
          props.end.failure ? "-right-[7px] h-3.5 w-3.5 rotate-45 rounded-[1px] pointer-coarse:before:-rotate-45" : "-right-[8px] h-4 w-4 rounded-full"
        }`}
        style={{
          background: props.targetTitle === undefined ? "var(--node-port-bg)" : props.color,
          "border-color": props.color,
        }}
        title={
          props.targetTitle === undefined
            ? `Link to another passage: ${props.hint}`
            : `Linked to ${props.targetTitle} — relink: ${props.hint}`
        }
      />
      <Show when={props.canDetach && props.targetTitle !== undefined}>
        <button
          type="button"
          aria-label={`Detach link: ${props.name}`}
          class={`absolute top-1.5 right-2.5 hidden rounded-sm bg-ink-850 p-1 text-bone-300 hover:text-vermilion-400 group-hover:flex ${
            props.isSelected ? "pointer-coarse:top-0.5 pointer-coarse:right-5 pointer-coarse:flex pointer-coarse:p-2.5" : ""
          }`}
          title="Detach spline"
          onClick={() => props.onDisconnect(props.end)}
        >
          <Unlink class="h-3 w-3" />
        </button>
      </Show>
    </>
  );
}
