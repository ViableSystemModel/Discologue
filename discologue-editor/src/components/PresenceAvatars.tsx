import { createEffect, createSignal, For, Show } from "solid-js";
import type { Presence } from "~/backend/conversation";

interface PresenceAvatarsProps {
  people: ReadonlyArray<Presence>;
  size?: "sm" | "md";
}

function PresenceAvatar(props: { person: Presence; sizeClass: string; zIndex: number }) {
  const [imageFailed, setImageFailed] = createSignal(false);
  createEffect(() => props.person.imageUrl, () => { setImageFailed(false); });
  const label = () => props.person.label || props.person.sessionId;
  const initial = () => (props.person.label || props.person.sessionId || "?").trim().charAt(0).toUpperCase();
  const showImage = () => Boolean(props.person.imageUrl) && !imageFailed();

  return (
    <span
      class={`relative inline-flex ${props.sizeClass} items-center justify-center overflow-hidden rounded-full border-2 border-ink-900 font-mono font-semibold uppercase text-ink-950 shadow-sm`}
      style={{ background: props.person.color, "z-index": props.zIndex }}
      title={label()}
      aria-label={label()}
    >
      <Show when={showImage()} fallback={initial()}>
        <img
          src={props.person.imageUrl}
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
  const people = () => props.people;
  return (
    <Show when={people().length > 0}>
      <div class="flex items-center" aria-label={`${people().length} editor${people().length === 1 ? "" : "s"} active`}>
        <For each={people()} keyed={(person) => person.sessionId}>
          {(person, index) => (
            <PresenceAvatar
              person={person()}
              sizeClass={sizeClass()}
              zIndex={people().length - index()}
            />
          )}
        </For>
      </div>
    </Show>
  );
}
