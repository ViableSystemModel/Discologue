import { For, Show, createEffect, createMemo, createSignal, onCleanup } from "solid-js";
import type { Place, Presence } from "~/backend/conversation";
import { DAMAGED_TEXT_HINT, MAX_TEXT_LENGTH } from "~/domain/schema";
import { guard } from "~/errors/errors";
import { followText } from "~/lib/follow-text";
import { Textarea } from "~/components/ui/textarea";
import { PresenceAvatars } from "./PresenceAvatars";

type Decoration =
  | { key: string; kind: "selection"; left: number; top: number; width: number; height: number; color: string }
  | { key: string; kind: "cursor"; left: number; top: number; height: number; label: string; color: string };

interface ProseFieldProps {
  id?: string;
  label: string;
  /** The Passage that says this. */
  passageId: string;
  text: string;
  rows: number;
  isDamaged: boolean;
  canWrite: boolean;
  onChange: (text: string) => void;
  presence: ReadonlyArray<Presence>;
  onPlace: (place: Place | undefined) => void;
}

const TYPE = "px-3 py-2 font-serif text-[19px] leading-[1.55] md:text-[19px]";

/** What a Passage says, with the carets and selections of others who are in it. */
export function ProseField(props: ProseFieldProps) {
  let field: HTMLTextAreaElement | undefined;
  let layer: HTMLDivElement | undefined;
  const [selection, setSelection] = createSignal({ start: 0, end: 0 });
  const [scrollTop, setScrollTop] = createSignal(0);
  const others = createMemo(() => props.presence.filter(({ subject, id, field }) => subject === "node" && id === props.passageId && field === "text"));
  // Carets and selections are measured on the page, which gets new text only after memos have run.
  // So measure again once it's there.
  const [shown, setShown] = createSignal(0);
  createEffect(() => props.text, () => { setShown((count) => count + 1); });
  followText(() => field, () => props.text);

  const decorations = createMemo((): Decoration[] => {
    shown();
    scrollTop();
    const cursors = others();
    const local = selection();
    const node = layer?.querySelector("[data-prose-text]")?.firstChild;
    if (!layer || !node || node.nodeType !== Node.TEXT_NODE) return [];

    const { length } = node as Text;
    const within = (at: number) => Math.max(0, Math.min(length, at));
    const bounds = layer.getBoundingClientRect();
    const measure = (start: number, end: number) => {
      const range = document.createRange();
      range.setStart(node, start);
      range.setEnd(node, end);
      return range;
    };
    const selected = (key: string, one: number, other: number, color: string): Decoration[] => {
      const [start, end] = [within(Math.min(one, other)), within(Math.max(one, other))];
      if (start === end) return [];
      return [...measure(start, end).getClientRects()].map((rect, index) => ({
        key: `${key}-${index}`, kind: "selection", left: rect.left - bounds.left, top: rect.top - bounds.top, width: rect.width, height: rect.height, color,
      }));
    };
    return [
      ...selected("own", local.start, local.end, "rgba(230, 187, 98, 0.34)"),
      ...cursors.flatMap(({ sessionId, anchor, head, color, label }): Decoration[] => {
        const at = within(head);
        let rect = measure(at, at).getBoundingClientRect();
        if (!rect.height && at > 0) {
          const before = measure(at - 1, at).getBoundingClientRect();
          rect = new DOMRect(before.right, before.top, 0, before.height);
        } else if (!rect.height && at < length) rect = measure(at, at + 1).getBoundingClientRect();
        return [
          ...selected(`selection-${sessionId}`, anchor, head, `color-mix(in srgb, ${color} 35%, transparent)`),
          { key: `caret-${sessionId}`, kind: "cursor", left: rect.left - bounds.left, top: rect.top - bounds.top, height: rect.height || 22, label, color },
        ];
      }),
    ];
  });

  let heartbeat: number | undefined;
  let leave: (() => void) | undefined;
  const publish = () => {
    if (!field) return;
    const { passageId, onPlace } = props;
    setSelection({ start: field.selectionStart, end: field.selectionEnd });
    leave = () => {
      leave = undefined;
      clearInterval(heartbeat);
      onPlace(undefined);
    };
    onPlace({ subject: "node", id: passageId, field: "text", anchor: field.selectionStart, head: field.selectionEnd });
  };
  onCleanup(() => leave?.());

  return (
    <div>
      <div class="relative">
        <div aria-hidden="true" class="pointer-events-none absolute inset-0 z-0 overflow-hidden rounded-[2px] [scrollbar-gutter:stable]">
          <div ref={layer} class={`absolute inset-[1px] ${TYPE} break-words whitespace-pre-wrap text-bone-100`} style={{ transform: `translateY(-${scrollTop()}px)` }}>
            <span class="relative z-10" data-prose-text>{props.text}</span>
            <For each={decorations()} keyed={(each) => each.key}>
              {(each) => {
                const selected = () => { const one = each(); return one.kind === "selection" ? one : undefined; };
                const cursor = () => { const one = each(); return one.kind === "cursor" ? one : undefined; };
                return (
                  <>
                    <Show when={selected()}>
                      {(at) => <span class="absolute z-0 rounded-[1px]" style={{ left: `${at().left}px`, top: `${at().top}px`, width: `${at().width}px`, height: `${at().height}px`, background: at().color }} />}
                    </Show>
                    <Show when={cursor()}>
                      {(at) => (
                        <span class="absolute z-20" style={{ left: `${at().left}px`, top: `${at().top}px`, height: `${at().height}px`, "border-left": `2px solid ${at().color}` }}>
                          <span class="absolute -top-5 left-0 rounded-sm px-1 py-0.5 font-sans text-[11px] leading-tight whitespace-nowrap text-white shadow" style={{ background: at().color }}>{at().label}</span>
                        </span>
                      )}
                    </Show>
                  </>
                );
              }}
            </For>
          </div>
        </div>
        {/* Read-only rather than disabled, so that it can be scrolled and copied. */}
        <Textarea
          ref={field} id={props.id} aria-label={props.label} rows={props.rows} readonly={!props.canWrite} maxlength={MAX_TEXT_LENGTH} placeholder="What’s said"
          onFocus={() => {
            publish();
            clearInterval(heartbeat);
            heartbeat = window.setInterval(guard(() => { if (document.activeElement === field) publish(); }), 2000);
          }}
          onBlur={() => {
            // Still in it when it's only the window that lost focus.
            if (document.activeElement !== field) leave?.();
          }}
          onInput={(e) => {
            props.onChange(e.currentTarget.value);
            publish();
          }}
          onKeyUp={publish} onClick={publish} onSelect={publish}
          onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
          class={`relative z-10 w-full resize-y overflow-y-auto rounded-[2px] border border-bone-300/18 bg-transparent ${TYPE} text-transparent caret-bone-100 outline-none transition [scrollbar-gutter:stable] selection:bg-transparent selection:text-transparent placeholder:text-bone-500 focus:border-brass-400/70`}
        />
        <div class="pointer-events-none absolute -top-3.5 -right-1.5 z-20"><PresenceAvatars people={others()} /></div>
      </div>
      <Show when={props.isDamaged}><p class="mt-1 text-sm text-vermilion-400">Part of this text {DAMAGED_TEXT_HINT}</p></Show>
    </div>
  );
}
