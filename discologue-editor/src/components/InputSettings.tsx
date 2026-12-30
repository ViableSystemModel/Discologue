import { createEffect, createMemo, createSignal, For, Show } from "solid-js";
import { Plus, RotateCcw, X } from "@lucide/solid";
import { InputRecorder } from "~/components/InputRecorder";
import { Button } from "~/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "~/components/ui/dialog";
import { ACTIONS, type Action, infoOf } from "~/input/actions";
import { type Bindings, type Input, DEFAULT_BINDINGS, describeInput, describeUse, isMac } from "~/input/bindings";
import {
  type Choices, type Device, COVERS, canChange, clashesWith, combine, labelled, onDevice, removeInput, resetAction, whyKept,
} from "~/input/choices";

interface InputSettingsProps {
  open: boolean;
  choices: Choices;
  /** Says whether the browser keeps them. */
  onChange: (choices: Choices) => boolean;
  onClose: () => void;
}

const ALL = Object.keys(ACTIONS) as Action[];
const HEADINGS: Record<Device, string> = { mouse: "With a mouse and keyboard", touch: "On a touch screen" };
const SMALL_BUTTON = "h-8 gap-1.5 rounded-[2px] border border-bone-300/20 bg-ink-850 px-3 font-mono text-sm text-bone-200 hover:border-brass-400/50 hover:bg-ink-850 hover:text-bone-100 pointer-coarse:h-11";

/** Where people choose which keys, clicks and gestures do what. */
export function InputSettings(props: InputSettingsProps) {
  const [recording, setRecording] = createSignal<{ action: Action; device: Device; instead?: Input }>();
  const [status, setStatus] = createSignal<{ text: string; bad?: boolean; undo?: Choices }>();
  const bindings = createMemo(() => combine(props.choices));
  const devices = createMemo<Device[]>(() =>
    props.open && window.matchMedia("(pointer: coarse)").matches ? ["touch", "mouse"] : ["mouse", "touch"]);
  const mac = isMac();
  let list: HTMLDivElement | undefined;

  createEffect(() => props.open, (open) => {
    if (open) return;
    setRecording(undefined);
    setStatus(undefined);
  });

  /** What was pressed may be gone, and with it the keyboard's place in the list. */
  const returnTo = (action: Action, device: Device) => requestAnimationFrame(() =>
    list?.querySelector<HTMLElement>(`[data-row="${device}-${action}"] [data-add]`)?.focus());

  /** Makes a change, unless something couldn't be done anymore. */
  const change = (next: Choices, done: string, undo?: Choices) => {
    const why = whyKept(bindings(), combine(next));
    if (why) {
      setStatus({ text: why, bad: true });
      return false;
    }
    const kept = props.onChange(next);
    setStatus({ text: kept ? done : `${done} This browser doesn’t keep settings, so it lasts until you close the page.`, undo });
    return true;
  };

  const handleUse = (next: Choices, input: Input, swappedWith?: Action) => {
    const { action, device, instead } = recording()!;
    const swapped = swappedWith ? ` “${describeUse(swappedWith, instead!, mac)}” now does ${labelled(swappedWith)}.` : "";
    if (!change(next, `“${describeUse(action, input, mac)}” now does ${labelled(action)}.${swapped}`)) return;
    setRecording(undefined);
    returnTo(action, device);
  };

  const handleRemove = (action: Action, device: Device, input: Input) => {
    if (change(removeInput(props.choices, action, input), `“${describeUse(action, input, mac)}” no longer does ${labelled(action)}.`)) {
      returnTo(action, device);
    }
  };

  const handleReset = (action: Action, device: Device) => {
    const next = resetAction(props.choices, action, device);
    const taken = onDevice(DEFAULT_BINDINGS[action], device).flatMap((input) => clashesWith(combine(next), action, input))
      .map((use) => `“${describeUse(use.action, use.input, mac)}” does ${labelled(use.action)} now.`).join(" ");
    if (change(next, `${labelled(action)} is back to the default${taken && `, except for what another action has: ${taken}`}`.replace(/\.?$/, "."))) returnTo(action, device);
    // It needs what another action was given.
    else if (taken) setStatus({ text: `${taken} Change that first, or reset all.`, bad: true });
  };

  return (
    <Dialog open={props.open} onOpenChange={(open) => !open && props.onClose()}>
      <DialogContent
        class="flex h-[min(100dvh-1rem,46rem)] w-[calc(100%-1rem)] max-w-3xl flex-col gap-0 overflow-hidden rounded-sm border border-bone-300/25 bg-ink-900 p-0 text-bone-100 shadow-2xl sm:max-w-3xl"
        showCloseButton={false}
      >
        <div class="flex items-center justify-between gap-3 border-b border-bone-300/12 px-4 py-3">
          <div class="min-w-0">
            <DialogTitle class="font-serif text-xl text-bone-100">Keys, clicks and gestures</DialogTitle>
            <p class="font-mono text-sm text-bone-400">
              <Show when={recording()} fallback="What does what in the editor, in this browser">
                {(what) => (
                  <>{what().instead ? `Instead of “${describeUse(what().action, what().instead!, mac)}” for` : "Another way to do"} {labelled(what().action)}</>
                )}
              </Show>
            </p>
          </div>
          <Button
            variant="ghost"
            size="icon-sm"
            type="button"
            aria-label="Close keys, clicks and gestures"
            class="rounded-[2px] p-1.5 text-bone-400 hover:bg-ink-800 hover:text-bone-100 pointer-coarse:size-11"
            onClick={() => props.onClose()}
          >
            <X class="h-4 w-4" />
          </Button>
        </div>

        <Show when={recording()}>
          {(what) => (
            <InputRecorder
              action={what().action}
              device={what().device}
              instead={what().instead}
              choices={props.choices}
              onUse={handleUse}
              onCancel={() => {
                const { action, device } = what();
                setRecording(undefined);
                returnTo(action, device);
              }}
            />
          )}
        </Show>

        {/* Stays, so that it's still in the same place afterwards. */}
        <div ref={list} class={["min-h-0 flex-1 overflow-y-auto overscroll-contain", { hidden: recording() !== undefined }]}>
          <For each={devices()}>
            {(device) => (
              <section aria-label={HEADINGS[device]}>
                <h3 class="sticky top-0 z-10 border-b border-bone-300/12 bg-ink-950 px-4 py-2 font-mono text-sm tracking-[0.06em] text-brass-400 uppercase">
                  {HEADINGS[device]}
                </h3>
                <ul>
                  <For each={ALL}>
                    {(action) => (
                      <ActionRow
                        action={action}
                        device={device}
                        bindings={bindings()}
                        changed={action in props.choices}
                        onRecord={(instead) => {
                          setStatus(undefined);
                          setRecording({ action, device, instead });
                        }}
                        onRemove={(input) => handleRemove(action, device, input)}
                        onReset={() => handleReset(action, device)}
                      />
                    )}
                  </For>
                </ul>
              </section>
            )}
          </For>
        </div>

        <div class={["flex flex-wrap items-center justify-between gap-2 border-t border-bone-300/12 px-4 py-3", { hidden: recording() !== undefined }]}>
          <div role="status" class={["min-w-0 flex-1 basis-64 text-sm", status()?.bad ? "text-vermilion-400" : "text-bone-200"]}>
            {status()?.text}
            <Show when={status()?.undo}>
              {(before) => (
                <button
                  type="button"
                  class="ml-2 font-mono text-brass-400 hover:underline pointer-coarse:py-3"
                  onClick={() => change(before(), "Your own choices are back.")}
                >
                  Undo
                </button>
              )}
            </Show>
          </div>
          <Button
            variant="outline"
            type="button"
            class={`${SMALL_BUTTON} ml-auto`}
            disabled={Object.keys(props.choices).length === 0}
            onClick={() => change({}, "Everything is back to the default.", props.choices)}
          >
            <RotateCcw class="h-3.5 w-3.5" />
            Reset all
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function ActionRow(props: {
  action: Action;
  device: Device;
  bindings: Bindings;
  /** Whether the person changed it, on any device. */
  changed: boolean;
  onRecord: (instead?: Input) => void;
  onRemove: (input: Input) => void;
  onReset: () => void;
}) {
  const mac = isMac();
  const label = () => infoOf(props.action).label;
  const changeable = () => canChange(props.action, props.device);
  const inputs = createMemo(() => onDevice(props.bindings[props.action], props.device));
  const differs = () => props.changed && inputs().join() !== onDevice(DEFAULT_BINDINGS[props.action], props.device).join();
  const describe = (input: Input) => describeUse(props.action, input, mac);
  /** How it's done when there's nothing to choose. */
  const otherwise = () => {
    if (inputs().length > 0) return inputs().map(describe).join(" or ");
    const cover = COVERS[props.device][props.action];
    if (!cover) return "Only with its button";
    return `Instead: ${onDevice(props.bindings[cover], props.device).map((input) => describeInput(input, mac)).join(" or ")}`;
  };

  return (
    <li
      data-row={`${props.device}-${props.action}`}
      class="grid grid-cols-[1fr_auto] items-center gap-x-3 gap-y-1.5 border-b border-bone-300/10 px-4 py-2.5 sm:flex sm:items-start sm:gap-4"
    >
      <span class="text-base text-bone-100 sm:w-56 sm:shrink-0 sm:py-0.5">{label()}</span>
      <div class="flex min-w-0 flex-1 flex-wrap items-center gap-1.5 max-sm:order-last max-sm:col-span-2">
        <Show when={inputs().length === 0 || !changeable()}>
          <span class="flex min-h-8 items-center font-mono text-sm text-bone-400 max-sm:min-h-0">{otherwise()}</span>
        </Show>
        <For each={changeable() ? inputs() : []}>
          {(input) => (
            <span class="inline-flex min-h-8 items-stretch rounded-[2px] border border-bone-300/20 bg-ink-850 font-mono text-sm text-bone-200 pointer-coarse:min-h-11">
              <button
                type="button"
                class="px-2.5 py-1 text-left transition hover:text-brass-400 pointer-coarse:min-w-11"
                aria-label={`Change ${describe(input)} for ${label()}`}
                title="Change"
                onClick={() => props.onRecord(input)}
              >
                {describe(input)}
              </button>
              <button
                type="button"
                class="flex w-8 shrink-0 items-center justify-center border-l border-bone-300/15 text-bone-400 transition hover:text-vermilion-400 pointer-coarse:w-11"
                aria-label={`Remove ${describe(input)} from ${label()}`}
                title="Remove"
                onClick={() => props.onRemove(input)}
              >
                <X class="h-3.5 w-3.5" />
              </button>
            </span>
          )}
        </For>
      </div>
      <div class="flex shrink-0 items-center gap-1.5">
        <Show when={differs()}>
          <Button
            variant="ghost"
            type="button"
            class="h-8 rounded-[2px] px-2 font-mono text-sm text-bone-300 hover:text-bone-100 pointer-coarse:h-11"
            aria-label={`Reset ${label()}`}
            onClick={() => props.onReset()}
          >
            <RotateCcw class="h-3.5 w-3.5" />
            Reset
          </Button>
        </Show>
        <Show when={changeable()}>
          <Button data-add variant="outline" type="button" class={SMALL_BUTTON} aria-label={`Add a way to do ${label()}`} onClick={() => props.onRecord()}>
            <Plus class="h-3.5 w-3.5" />
            Add
          </Button>
        </Show>
      </div>
    </li>
  );
}
