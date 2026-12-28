import { createEffect, createSignal, For, Show } from "solid-js";
import type { RemoteCursor } from "~/backend/conversation";

interface PresenceAvatarsProps {
  cursors: RemoteCursor[];
  size?: "sm" | "md";
}

function PresenceAvatar(props: { cursor: RemoteCursor; sizeClass: string; zIndex: number }) {
  const [imageFailed, setImageFailed] = createSignal(false);
  createEffect(() => props.cursor.imageUrl, () => { setImageFailed(false); });
  const label = () => props.cursor.label || props.cursor.sessionId;
  const initial = () => (props.cursor.label || props.cursor.sessionId || "?").trim().charAt(0).toUpperCase();
  const showImage = () => Boolean(props.cursor.imageUrl) && !imageFailed();

  return (
    <span
      class={`relative inline-flex ${props.sizeClass} items-center justify-center overflow-hidden rounded-full border-2 border-ink-900 font-mono font-semibold uppercase text-ink-950 shadow-sm`}
      style={{ background: props.cursor.color, "z-index": props.zIndex }}
      title={label()}
      aria-label={label()}
    >
      <Show when={showImage()} fallback={initial()}>
        <img
          src={props.cursor.imageUrl}
          alt={label()}
          class="h-full w-full object-cover"
          onError={() => setImageFailed(true)}
        />
      </Show>
    </span>
  );
}

export function PresenceAvatars(props: PresenceAvatarsProps) {
  const sizeClass = () => props.size === "md" ? "h-9 w-9 text-sm" : "h-7 w-7 text-xs";
  const cursors = () => props.cursors;
  return (
    <Show when={cursors().length > 0}>
      <div class="flex items-center" aria-label={`${cursors().length} editor${cursors().length === 1 ? "" : "s"} active`}>
        <For each={cursors()} keyed={(cursor) => cursor.sessionId}>
          {(cursorAccessor, index) => (
            <PresenceAvatar
              cursor={cursorAccessor()}
              sizeClass={sizeClass()}
              zIndex={cursors().length - index()}
            />
          )}
        </For>
      </div>
    </Show>
  );
}
