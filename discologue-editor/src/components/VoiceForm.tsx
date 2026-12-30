import { createSignal, For, onCleanup, Show } from "solid-js";
import { ImageOff, ImagePlus, Trash2, X } from "@lucide/solid";
import type { NewVoice, Place, Presence, VoiceChange } from "~/backend/conversation";
import type { Voice } from "~/domain/schema";
import { PORTRAIT_PRESETS } from "~/domain/seed";
import { shrinkPortrait } from "~/lib/portrait";
import { createTask } from "~/lib/task";
import { PresenceField } from "./PresenceField";
import { ErrorNote } from "./StatusNote";

const NEW_VOICE_COLOR = "#cfc5b0";

interface VoiceFormProps {
  /** Missing for a new one. */
  voice: Voice | undefined;
  presence: ReadonlyArray<Presence>;
  onPlace: (place: Place | undefined) => void;
  onCreate: (voice: NewVoice) => Promise<void>;
  onUpdate: (voiceId: string, change: VoiceChange) => Promise<void>;
  onDelete: (voiceId: string) => Promise<void>;
  onClose: () => void;
}

/**
 * Holds only what the person has changed. The rest goes on following what others change, and isn't
 * sent, so that two people changing different things both keep theirs.
 */
export function VoiceForm(props: VoiceFormProps) {
  const [name, setName] = createSignal<string>();
  const [identifier, setIdentifier] = createSignal<string>();
  const [title, setTitle] = createSignal<string>();
  const [color, setColor] = createSignal<string>();
  /** Null to take it away. */
  const [portrait, setPortrait] = createSignal<{ bytes: Uint8Array<ArrayBuffer>; preview: string } | null>();
  const task = createTask();

  let preview: string | undefined;
  const forgetPreview = () => { if (preview) URL.revokeObjectURL(preview); };
  onCleanup(forgetPreview);

  const shownName = () => name() ?? props.voice?.name ?? "";
  const shownIdentifier = () => identifier() ?? props.voice?.identifier ?? "";
  const shownTitle = () => title() ?? props.voice?.title ?? "";
  const shownColor = () => color() ?? props.voice?.color ?? NEW_VOICE_COLOR;
  const shownPortrait = () => (portrait() === undefined ? props.voice?.portraitUrl : portrait()?.preview);
  const place = (field: string): Place | undefined =>
    props.voice && { subject: "voice", id: props.voice.id, field };

  const run = async (work: () => Promise<void>) => {
    if (!(await task.run(work, "Saved."))) return false;
    props.onClose();
    return true;
  };

  const pickPortrait = (read: () => Promise<Blob>) =>
    task.run(async () => {
      const bytes = await shrinkPortrait(await read());
      forgetPreview();
      preview = URL.createObjectURL(new Blob([bytes]));
      setPortrait({ bytes, preview });
    }, "");

  const save = () => {
    const voice = props.voice;
    const picture = portrait();
    if (!shownName().trim()) return task.fail("A Voice needs a name.");
    if (!voice) {
      return run(() => props.onCreate({
        name: shownName(), identifier: shownIdentifier(), title: shownTitle(), color: shownColor(), portrait: picture?.bytes,
      }));
    }
    const changed = <T,>(next: T | undefined, current: T) => (next === current ? undefined : next);
    return run(() => props.onUpdate(voice.id, {
      name: changed(name(), voice.name),
      identifier: changed(identifier()?.trim(), voice.identifier),
      title: changed(title(), voice.title ?? ""),
      color: changed(color(), voice.color),
      portrait: picture ? picture.bytes : picture === null && voice.portraitUrl ? null : undefined,
    }));
  };

  const inputClass =
    "w-full rounded-[2px] border border-bone-300/20 bg-ink-950 px-2 py-1 text-sm text-bone-100 outline-none focus:border-brass-400/70";

  return (
    <div data-own-undo class="space-y-2.5 rounded-[2px] border border-brass-400/35 bg-ink-850 p-3">
      <div class="flex items-center justify-between">
        <span class="font-mono text-sm font-medium tracking-wider text-brass-400 uppercase">
          {props.voice ? "Edit Voice" : "New Voice"}
        </span>
        <button
          type="button"
          class="text-bone-400 hover:text-bone-100"
          aria-label="Close voice editor"
          onClick={() => props.onClose()}
        >
          <X class="h-3.5 w-3.5" />
        </button>
      </div>
      <p class="text-sm text-bone-400">Every Team in this Game shares its Voices.</p>

      <div class="grid grid-cols-2 gap-2">
        <PresenceField place={place("name")} presence={props.presence} onPlace={props.onPlace}>
          <input
            type="text"
            aria-label="Voice name"
            value={shownName()}
            onInput={(e) => setName(e.currentTarget.value)}
            placeholder="Voice name"
            class={inputClass}
          />
        </PresenceField>
        <PresenceField place={place("title")} presence={props.presence} onPlace={props.onPlace}>
          <input
            type="text"
            aria-label="Voice title"
            value={shownTitle()}
            onInput={(e) => setTitle(e.currentTarget.value)}
            placeholder="Role / skill tag"
            class={inputClass}
          />
        </PresenceField>
      </div>

      <PresenceField place={place("identifier")} presence={props.presence} onPlace={props.onPlace}>
        <label
          class="flex items-center gap-2 font-mono text-sm text-bone-400"
          title="What game code calls this Voice. It stays the same when the Voice is renamed."
        >
          <span class="shrink-0">In code</span>
          <input
            type="text"
            spellcheck="false"
            autocapitalize="off"
            aria-label="Voice identifier"
            value={shownIdentifier()}
            onInput={(e) => setIdentifier(e.currentTarget.value)}
            placeholder={props.voice ? "" : "made from the name"}
            class={`${inputClass} font-mono`}
          />
        </label>
      </PresenceField>

      <PresenceField place={place("color")} presence={props.presence} onPlace={props.onPlace}>
        <label class="flex items-center justify-between font-mono text-sm text-bone-400 uppercase">
          Voice color
          <input
            aria-label="Voice color"
            type="color"
            value={shownColor()}
            onInput={(e) => setColor(e.currentTarget.value)}
            class="h-7 w-10 cursor-pointer rounded-[2px] border border-bone-300/20 bg-ink-950 p-0.5"
          />
        </label>
      </PresenceField>

      <PresenceField place={place("portrait")} presence={props.presence} onPlace={props.onPlace} class="space-y-1.5">
        <div class="flex items-center justify-between">
          <span class="font-mono text-sm text-bone-400 uppercase">Portrait</span>
          <label class="inline-flex cursor-pointer items-center gap-1 font-mono text-sm text-brass-400 focus-within:underline hover:underline">
            <ImagePlus class="h-3 w-3" />
            Upload image
            <input
              type="file"
              accept="image/*"
              class="sr-only"
              onChange={(e) => {
                const file = e.currentTarget.files?.[0];
                e.currentTarget.value = "";
                if (file) void pickPortrait(async () => file);
              }}
            />
          </label>
        </div>
        <div class="flex items-center gap-1.5">
          <span class="flex h-14 w-14 shrink-0 items-center justify-center overflow-hidden rounded-[2px] border border-brass-400/60 bg-ink-950 text-bone-400">
            <Show when={shownPortrait()} fallback={<ImageOff class="h-4 w-4" />}>
              {(src) => <img src={src()} alt="Chosen portrait" class="h-full w-full object-cover object-top" />}
            </Show>
          </span>
          <For each={PORTRAIT_PRESETS}>
            {(preset) => (
              <button
                type="button"
                class="h-9 w-9 overflow-hidden rounded-[2px] border border-bone-300/20 opacity-70 transition hover:opacity-100"
                title={preset.label}
                aria-label={`Use the ${preset.label} portrait`}
                onClick={() => void pickPortrait(async () => (await fetch(preset.url)).blob())}
              >
                <img src={preset.url} alt="" class="h-full w-full object-cover" />
              </button>
            )}
          </For>
          <Show when={shownPortrait()}>
            <button
              type="button"
              class="ml-auto font-mono text-sm text-bone-300 hover:text-vermilion-400"
              onClick={() => setPortrait(null)}
            >
              No portrait
            </button>
          </Show>
        </div>
      </PresenceField>

      <ErrorNote message={task.status()?.kind === "error" ? task.status()!.text : ""} />

      <div class="flex items-center justify-end gap-2 pt-1">
        <Show when={props.voice}>
          {(voice) => (
            <button
              type="button"
              class="mr-auto inline-flex items-center gap-1 rounded-[2px] px-1.5 py-1 font-mono text-sm text-bone-300 hover:text-vermilion-400 disabled:opacity-40"
              title="Passages using it keep it, marked as deleted. Players can’t choose an option whose Skill Check has it as the skill, and never get to a Passage whose Skill Check does. You can restore it."
              disabled={task.busy()}
              onClick={() => void run(() => props.onDelete(voice().id))}
            >
              <Trash2 class="h-3 w-3" />
              Delete Voice
            </button>
          )}
        </Show>
        <button
          type="button"
          class="rounded-[2px] px-2.5 py-1 font-mono text-sm text-bone-300 hover:text-bone-100"
          onClick={() => props.onClose()}
        >
          Cancel
        </button>
        <button
          type="button"
          class="rounded-[2px] bg-brass-500/25 px-3 py-1 font-mono text-sm font-medium text-brass-400 hover:bg-brass-500/35 disabled:opacity-40"
          disabled={task.busy()}
          onClick={() => void save()}
        >
          Save Voice
        </button>
      </div>
    </div>
  );
}
