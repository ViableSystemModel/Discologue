import { createMemo, createSignal, flush, For, onSettled, Show } from "solid-js";
import { Button } from "~/components/ui/button";
import { guard } from "~/errors/errors";
import { type Action, infoOf } from "~/input/actions";
import { type Input, type Where, PLACES, describeInput, describeUse, isMac, parseInput } from "~/input/bindings";
import {
  type Choices, type Device, addInput, caution, clashesWith, combine, hasAlready, labelled, refusal, swapInput, takesKeys, whyKept,
} from "~/input/choices";
import { followPointers, heldKeys, keyName } from "~/input/dom";
import { createRecorder } from "~/input/record";

interface InputRecorderProps {
  action: Action;
  /** What it's most likely done with. Anything else is heard too. */
  device: Device;
  /** The input it replaces. */
  instead?: Input;
  choices: Choices;
  onUse: (choices: Choices, input: Input, swappedWith?: Action) => void;
  onCancel: () => void;
}

const THINGS: Record<Where, string> = { background: "the background", card: "the Passage", dot: "the link dot", line: "the link" };

function instructions(action: Action, device: Device, mac: boolean): string {
  const { takes, on, keysOnly } = infoOf(action);
  const where = on ? THINGS[on] : "in the picture";
  const holding = `You can hold ${mac ? "Cmd" : "Ctrl"}, Shift, Alt or Space.`;
  if (keysOnly) return "Press a key or combination.";
  if (takes === "scroll") return `Scroll ${where}. ${holding}`;
  if (takes === "drag") return device === "touch" ? `Drag ${where} with one finger. You can press long first.` : `Drag ${where} with any mouse button. ${holding}`;
  if (device === "touch") return `Tap, double-tap or long press ${where}.`;
  return takesKeys(action) ? `Press a key or combination, or click ${where}.` : `Click ${where} with any mouse button.`;
}

/** Hears which key, click or gesture someone makes, and says what using it would mean. */
export function InputRecorder(props: InputRecorderProps) {
  const [heard, setHeard] = createSignal<string>();
  const [anywhere, setAnywhere] = createSignal(false);
  /** Whether the picture has the keyboard. */
  const [listening, setListening] = createSignal(false);
  let pad!: HTMLDivElement;
  let useButton!: HTMLButtonElement;
  let cancelButton!: HTMLButtonElement;

  const mac = isMac();
  const bindings = createMemo(() => combine(props.choices));
  const name = (input: string) => describeInput(input.split("@")[0] as Input, mac);
  /** Where a gesture was made, if people can choose whether that matters. */
  const place = createMemo(() => {
    const { where } = parseInput(heard() ?? "");
    return where && !infoOf(props.action).on && !refusal(props.action, heard()!) ? (where as Where) : undefined;
  });
  const input = createMemo(() => (place() && anywhere() ? heard()!.split("@")[0] : heard()));
  const refused = createMemo(() => { const text = input(); return text && refusal(props.action, text, mac); });

  /** What using it would mean, and what would change if it can be used. */
  const verdict = createMemo<{ next?: Choices; swappedWith?: Action; button?: string; lines: string[] }>(() => {
    if (input() === undefined) return { lines: [] };
    if (refused()) return { lines: [refused()!] };
    const { action, instead } = props;
    const fits = input() as Input;
    if (hasAlready(bindings(), action, fits, instead)) return { lines: ["It does this already."] };
    const others = [...new Set(clashesWith(bindings(), action, fits).map((use) => labelled(use.action)))];
    const now = others.length > 0 ? [`This does ${others.join(" and ")} now.`] : [];
    const swap = instead && swapInput(props.choices, action, fits, instead);
    const next = swap ? swap.choices : addInput(props.choices, action, fits, instead);
    const why = whyKept(bindings(), combine(next));
    if (why) return { lines: [...now, why] };
    const warning = caution(fits);
    const lines = [...now, ...(warning ? [warning] : [])];
    if (swap) return { next, swappedWith: swap.other, button: "Swap them", lines: [...lines, `If you swap them, “${describeUse(swap.other, instead!, mac)}” will do that.`] };
    if (others.length > 0) return { next, button: "Use it here instead", lines: [...lines, "If you use it here, it won’t do that anymore."] };
    return { next, lines };
  });

  const help = () => {
    if (!takesKeys(props.action)) return "Press Escape to stop";
    return listening() ? "Press Escape twice to stop" : "To try another key, go back to the picture. Press Escape to stop";
  };

  const choose = () => {
    const { next, swappedWith } = verdict();
    if (next) props.onUse(next, input() as Input, swappedWith);
  };

  onSettled(() => {
    let count = 0;
    const recorder = createRecorder(props.action, (text) => {
      // Someone scrolls to read on, which shouldn't lose what they recorded.
      if (parseInput(text).takes === "scroll" && infoOf(props.action).takes !== "scroll" && verdict().next) return;
      count++;
      setHeard(text);
    });
    const withKeys = takesKeys(props.action);
    const swallow = (e: Event) => {
      e.preventDefault();
      e.stopPropagation();
    };
    /** After a key, the keyboard is for the buttons again. That's also the way out for those who only have keys. */
    const listen = (e: KeyboardEvent, tell: (name: string, held: ReturnType<typeof heldKeys>) => void) => {
      const before = count;
      swallow(e);
      tell(keyName(e), heldKeys(e));
      if (count === before) return;
      flush();
      if (refused()) return;
      (verdict().next ? useButton : cancelButton).focus();
    };
    const onKeyDown = guard((e: KeyboardEvent) => {
      // Holding the key that was just recorded shouldn't press the button that has the focus now.
      if (e.repeat) return swallow(e);
      const listening = document.activeElement === pad;
      if (e.key === "Escape" && !(listening && withKeys)) {
        swallow(e);
        props.onCancel();
      } else if (listening && (withKeys || e.key !== "Tab")) {
        listen(e, recorder.keyDown);
      } else if (e.key === "Control" || e.key === "Meta") {
        // Tells scrolling with Ctrl from pinching on a trackpad.
        recorder.keyDown(e.key, heldKeys(e));
      }
    });
    const onKeyUp = guard((e: KeyboardEvent) => {
      if (document.activeElement === pad) listen(e, recorder.keyUp);
      else recorder.keyUp(e.key, heldKeys(e));
    });
    const onBlur = guard(recorder.reset);

    const unfollow = followPointers(pad, recorder);
    // Before the dialog hears of them, which has keys of its own.
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    window.addEventListener("blur", onBlur);
    pad.focus({ preventScroll: true });
    return () => {
      unfollow();
      recorder.reset();
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
      window.removeEventListener("blur", onBlur);
    };
  });

  /** Makes the place that an action needs stand out. */
  const dimmed = (where: Where) => { const { on } = infoOf(props.action); return on !== undefined && on !== where; };

  return (
    <>
      {/* The picture is beside the rest when there's no room for it above. It can't move while someone clicks twice. */}
      <div class="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 py-4 short:grid short:grid-cols-2 short:grid-rows-[repeat(3,auto)_1fr] short:gap-x-4 short:py-3 [&>*]:short:col-start-2">
        <p id="recorder-instructions" class="text-base text-bone-100">{instructions(props.action, props.device, mac)}</p>

        {/* Has the same things on it as the canvas, for the input layer to find. */}
        <div
          ref={pad}
          tabindex={0}
          onFocus={() => setListening(true)}
          onBlur={() => setListening(false)}
          role="application"
          aria-labelledby="recorder-instructions"
          aria-describedby="recorder-help"
          class="graph-canvas-bg relative h-[clamp(9rem,28dvh,14rem)] shrink-0 short:sticky short:top-0 short:col-start-1! short:row-span-4 short:row-start-1 short:h-[calc(100dvh-11rem)] touch-none overflow-hidden rounded-[2px] border border-bone-300/25 font-mono text-sm text-bone-400 outline-none select-none focus:border-brass-400 [-webkit-touch-callout:none]"
        >
          <span class={["pointer-events-none absolute bottom-2 left-3", { "opacity-40": dimmed("background") }]}>background</span>
          <svg class="pointer-events-none absolute inset-0 h-full w-full" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
            <g class={{ "opacity-40": dimmed("line") }}>
              <path d="M40 64 C52 64 50 36 62 36" fill="none" stroke="var(--palette-brass-400)" stroke-width="2.4" vector-effect="non-scaling-stroke" />
              <path data-line="a" data-option="o" class="pointer-events-auto" d="M40 64 C52 64 50 36 62 36" fill="none" stroke="transparent" stroke-width="28" vector-effect="non-scaling-stroke" />
            </g>
          </svg>
          <span class={["pointer-events-none absolute top-[70%] left-[52%]", { "opacity-40": dimmed("line") }]}>link</span>
          <For each={[{ id: "a", at: "top-[22%] left-[6%]" }, { id: "b", at: "top-[14%] left-[62%]" }]}>
            {({ id, at }) => (
              <div
                data-node-id={id}
                class={["paper-grain absolute h-[52%] w-[34%] rounded-sm border border-bone-300/30 bg-ink-900 p-2.5 shadow-lg", at, { "opacity-40": dimmed("card") && dimmed("dot") }]}
              >
                <span class={{ "opacity-40": dimmed("card") }}>Passage</span>
                <Show when={id === "a"}>
                  <span class={["pointer-events-none absolute top-[81%] right-3.5 -translate-y-1/2", { "opacity-40": dimmed("dot") }]}>link dot</span>
                  <span
                    data-dot="o"
                    class={["absolute top-[81%] -right-2 h-4 w-4 -translate-y-1/2 rounded-full border-2 border-brass-400 bg-ink-900 before:absolute before:-inset-3 before:content-['']", { "opacity-40": dimmed("dot") }]}
                  />
                </Show>
              </div>
            )}
          </For>
        </div>

        <p id="recorder-help" class="text-sm text-bone-400 pointer-coarse:hidden">
          {help()} without changing anything.
        </p>

        <div id="recorder-result" role="status" class="space-y-1">
          <Show when={input()} fallback={<p class="font-mono text-base text-bone-400">Waiting for you…</p>}>
            {(text) => (
              <p class="font-mono text-lg text-brass-400">
                {name(text())}
                <Show when={place()}>{(where) => <span class="text-bone-300"> {anywhere() ? "anywhere" : PLACES[where()]}</span>}</Show>
              </p>
            )}
          </Show>
          <For each={verdict().lines}>
            {(line) => <p class={["text-sm", verdict().next ? "text-bone-200" : "text-vermilion-400"]}>{line}</p>}
          </For>
        </div>

        <Show when={place()}>
          {(where) => (
            <fieldset class="flex flex-wrap gap-x-5 font-mono text-sm text-bone-200">
              <legend class="sr-only">Where it works</legend>
              <For each={[false, true]}>
                {(everywhere) => (
                  <label class="flex items-center gap-2 pointer-coarse:min-h-11">
                    <input type="radio" name="recorder-place" class="accent-brass-500" checked={anywhere() === everywhere} onChange={() => setAnywhere(everywhere)} />
                    {everywhere ? "Anywhere" : `Only ${PLACES[where()]}`}
                  </label>
                )}
              </For>
            </fieldset>
          )}
        </Show>
      </div>

      <div class="flex items-center justify-end gap-2 border-t border-bone-300/12 px-4 py-3">
        <Button
          ref={(el: HTMLElement) => { cancelButton = el as HTMLButtonElement; }}
          variant="outline"
          type="button"
          class="h-8 rounded-[2px] border border-bone-300/20 bg-ink-850 px-3 font-mono text-sm text-bone-200 hover:border-brass-400/50 focus:ring-1 focus:ring-ring pointer-coarse:h-11"
          onClick={() => props.onCancel()}
        >
          Cancel
        </Button>
        <Button
          ref={(el: HTMLElement) => { useButton = el as HTMLButtonElement; }}
          variant="default"
          type="button"
          aria-describedby="recorder-result"
          disabled={!verdict().next}
          class="h-8 rounded-[2px] bg-brass-500/25 px-3 font-mono text-sm font-medium text-brass-400 hover:bg-brass-500/35 focus:ring-1 focus:ring-ring pointer-coarse:h-11"
          onClick={choose}
        >
          {verdict().button ?? "Use it"}
        </Button>
      </div>
    </>
  );
}
