import { createMemo, createSignal, flush, For, onSettled, Show } from "solid-js";
import { Button } from "~/components/ui/button";
import { guard } from "~/errors/errors";
import { ACTIONS, type Action } from "~/input/actions";
import { type Input, type Where, PLACES, describeInput, parseInput } from "~/input/bindings";
import {
  type Choices, type Device, addInput, caution, clashesWith, combine, hasAlready, refusal, takesKeys, whyKept,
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
  mac: boolean;
  onUse: (input: Input) => void;
  onCancel: () => void;
}

const THINGS: Record<Where, string> = { background: "the background", card: "the Passage", dot: "the link dot", line: "the link" };

function instructions(action: Action, device: Device, mac: boolean): string {
  const { takes, on } = { on: undefined, ...ACTIONS[action] };
  const where = on ? THINGS[on] : "in the picture";
  const holding = `You can hold ${mac ? "Cmd" : "Ctrl"}, Shift, Alt or Space.`;
  if (takes === "pinch") return `Pinch ${where} with two fingers.`;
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

  const bindings = createMemo(() => combine(props.choices));
  const name = (input: string) => describeInput(input.split("@")[0] as Input, props.mac);
  /** Where a gesture was made, if people can choose whether that matters. */
  const place = createMemo(() => {
    const { where } = parseInput(heard() ?? "");
    return where && !("on" in ACTIONS[props.action]) && !refusal(props.action, heard()!) ? (where as Where) : undefined;
  });
  const input = createMemo(() => (place() && anywhere() ? heard()!.split("@")[0] : heard()));
  const refused = createMemo(() => { const text = input(); return text && refusal(props.action, text, props.mac); });

  /** What using it would mean, and whether it can be used. */
  const verdict = createMemo<{ usable: boolean; takes?: boolean; lines: string[] }>(() => {
    if (input() === undefined) return { usable: false, lines: [] };
    if (refused()) return { usable: false, lines: [refused()!] };
    const fits = input() as Input;
    if (hasAlready(bindings(), props.action, fits, props.instead)) return { usable: false, lines: ["It does this already."] };
    const others = [...new Set(clashesWith(bindings(), props.action, fits).map(({ action }) => `“${ACTIONS[action].label}”`))];
    const now = others.length > 0 ? [`This does ${others.join(" and ")} now.`] : [];
    const why = whyKept(bindings(), combine(addInput(props.choices, props.action, fits, props.instead)));
    if (why) return { usable: false, lines: [...now, why] };
    const warning = caution(fits);
    return {
      usable: true,
      takes: others.length > 0,
      lines: [...now, ...(others.length > 0 ? ["If you use it here, it won’t do that anymore."] : []), ...(warning ? [warning] : [])],
    };
  });

  const help = () => {
    if (!takesKeys(props.action)) return "Press Escape to stop";
    return listening() ? "Press Escape twice to stop" : "To try another key, go back to the picture. Press Escape to stop";
  };

  const choose = () => { if (verdict().usable) props.onUse(input() as Input); };

  onSettled(() => {
    let count = 0;
    const recorder = createRecorder(props.action, (text) => {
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
      (verdict().usable ? useButton : cancelButton).focus();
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
  const dimmed = (where: Where) => { const { on } = { on: undefined, ...ACTIONS[props.action] }; return on !== undefined && on !== where; };

  return (
    <>
      <div class="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 py-4">
        <p id="recorder-instructions" class="text-base text-bone-100">{instructions(props.action, props.device, props.mac)}</p>

        {/* Has the same things on it as the canvas, for the input layer to find. */}
        <div
          ref={pad}
          tabindex={0}
          onFocus={() => setListening(true)}
          onBlur={() => setListening(false)}
          role="application"
          aria-labelledby="recorder-instructions"
          aria-describedby="recorder-help"
          class="graph-canvas-bg relative h-56 shrink-0 touch-none overflow-hidden rounded-[2px] border border-bone-300/25 font-mono text-sm text-bone-400 outline-none select-none focus:border-brass-400 [-webkit-touch-callout:none]"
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
            {(line) => <p class={["text-sm", verdict().usable ? "text-bone-200" : "text-vermilion-400"]}>{line}</p>}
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
          disabled={!verdict().usable}
          class="h-8 rounded-[2px] bg-brass-500/25 px-3 font-mono text-sm font-medium text-brass-400 hover:bg-brass-500/35 focus:ring-1 focus:ring-ring pointer-coarse:h-11"
          onClick={choose}
        >
          {verdict().takes ? "Use it here instead" : "Use it"}
        </Button>
      </div>
    </>
  );
}
