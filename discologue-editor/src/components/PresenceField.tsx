import { createMemo, onCleanup, Show } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { Place, Presence } from "~/backend/conversation";
import { PresenceAvatars } from "./PresenceAvatars";

interface PresenceFieldProps {
  /** Missing for something that isn't there for others yet. */
  place: Place | undefined;
  presence: ReadonlyArray<Presence>;
  onPlace: (place: Place | undefined) => void;
  class?: string;
  children: JSX.Element;
}

/** Outlines a field that someone else is in, and tells others when the person is in it. */
export function PresenceField(props: PresenceFieldProps) {
  const others = createMemo(() => {
    const place = props.place;
    return place
      ? props.presence.filter((each) =>
          each.subject === place.subject && each.id === place.id && each.field === place.field)
      : [];
  });

  let leave: (() => void) | undefined;
  onCleanup(() => leave?.());

  return (
    <div
      class={`relative rounded-[2px] ${props.class ?? ""}`}
      style={{ "box-shadow": others().length > 0 ? `0 0 0 2px ${others()[0].color}` : "none" }}
      onFocusIn={() => {
        const { place, onPlace } = props;
        if (!place) return;
        leave = () => { leave = undefined; onPlace(undefined); };
        onPlace(place);
      }}
      onFocusOut={(e) => {
        // Still in the field when it's only the window that lost focus.
        if (document.activeElement !== e.target) leave?.();
      }}
    >
      {props.children}
      <Show when={others().length > 0}>
        <div class="pointer-events-none absolute -top-3.5 -right-1.5 z-20">
          <PresenceAvatars people={others()} />
        </div>
      </Show>
    </div>
  );
}
