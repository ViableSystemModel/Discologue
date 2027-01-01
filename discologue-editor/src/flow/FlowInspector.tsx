import { For, Show, createMemo, createSignal } from "solid-js";
import type { JSX } from "@solidjs/web";
import { ArrowRightFromLine, Copy, EyeOff, Lock, Play, Plus, Repeat, SeparatorHorizontal, Spline, Ungroup, Trash2, UserPlus } from "@lucide/solid";
import type { NewVoice, VoiceChange } from "~/backend/conversation";
import { ChoiceBar } from "~/components/ChoiceBar";
import { ConditionBuilder } from "~/components/ConditionBuilder";
import { MutationEditor } from "~/components/MutationEditor";
import { OrderButtons, movedBy } from "~/components/OrderButtons";
import { Portrait } from "~/components/Portrait";
import { SignalEditor } from "~/components/SignalEditor";
import { VoiceForm } from "~/components/VoiceForm";
import { Textarea } from "~/components/ui/textarea";
import { nameInCode } from "~/domain/checks";
import { isHalfwayNumber } from "~/domain/expressions";
import { MAX_LABEL_LENGTH, MAX_TEXT_LENGTH, usable, voiceLabel } from "~/domain/schema";
import { KIND_ICONS } from "./FlowCanvas";
import {
  type Case, type Flow, type FlowNode, type Kind, type NodeOf, type Option, type Source, type StackItem, type Target, type Turn, KINDS, KIND_ORDER, NEXT, OTHERWISE,
  checkBehind, freeCode, labelOf, lastVoice, newCase, newOption, newItem, newTurn, ordinal, outletsOf, referencesOf, titleOf,
} from "./model";

interface FlowInspectorProps {
  flow: Flow;
  /** Undefined for the start. */
  node: FlowNode | undefined;
  isStart: boolean;
  selectedCount: number;
  /** With a field, it's typing in that one. */
  onChange: (nodeId: string, change: (node: FlowNode) => FlowNode, field?: string) => void;
  onLink: (source: Source, target: Target) => void;
  onSelect: (nodeId: string) => void;
  onPlayFrom: (nodeId: string) => void;
  onDuplicate: () => void;
  /** Adds to a Stack, or makes one of a node. */
  onStackMore: (nodeId: string, item: StackItem) => void;
  /** Takes a Stack apart, before one item or altogether. */
  onClosePortal: (nodeId: string) => void;
  onCut: (nodeId: string, before?: number) => void;
  onDelete: () => void;
  onCreateVoice: (voice: NewVoice) => Promise<string>;
  onUpdateVoice: (voiceId: string, change: VoiceChange) => Promise<void>;
  onDeleteVoice: (voiceId: string) => Promise<void>;
}

const LABEL = "block font-mono text-sm tracking-[0.08em] text-bone-400 uppercase";
const INPUT = "w-full rounded-[2px] border border-bone-300/20 bg-ink-950 px-2.5 py-1.5 text-bone-100 outline-none focus:border-brass-400/70";
const BUTTON = "inline-flex items-center gap-1.5 rounded-[2px] border border-bone-300/20 bg-ink-850 px-2.5 py-1 font-mono text-sm text-bone-200 transition hover:border-brass-400/50 hover:text-bone-100 pointer-coarse:min-h-11";
const CARD = "space-y-2 rounded-[2px] border border-bone-300/16 bg-ink-950/60 p-2.5";

export function FlowInspector(props: FlowInspectorProps) {
  const known = createMemo(() => referencesOf(props.flow));

  /** Where an outlet leads, and a way to go there. */
  const target = (source: () => Source, label: () => string, value: () => Target) => (
    <div class="flex items-center gap-2">
      <span class="shrink-0 font-mono text-sm text-bone-400">→</span>
      <select
        aria-label={label()} value={value() ?? ""} onChange={(e) => props.onLink(source(), e.currentTarget.value || null)}
        class="min-w-0 flex-1 rounded-[2px] border border-bone-300/16 bg-ink-900 px-2 py-1 font-mono text-sm text-bone-200 outline-none focus:border-brass-400/70"
      >
        <option value="" selected={value() === null}>— ends the Conversation —</option>
        <For each={KIND_ORDER}>
          {(kind) => (
            <Show when={props.flow.nodes.some((node) => node.kind === kind)}>
              <optgroup label={KINDS[kind].label}>
                <For each={props.flow.nodes.filter((node) => node.kind === kind)} keyed={(node) => node.id}>
                  {(node) => <option value={node().id} selected={value() === node().id}>{titleOf(node(), props.flow)}</option>}
                </For>
              </optgroup>
            </Show>
          )}
        </For>
      </select>
      <Show when={value()}>{(id) => <button type="button" class="font-mono text-sm text-bone-300 hover:text-brass-400" onClick={() => props.onSelect(id())}>Go</button>}</Show>
    </div>
  );

  /** To go on writing in the same node. */
  const more = (node: () => FlowNode) => (
    <div class="flex flex-wrap gap-2">
      <For each={["passage", "effect"] as const}>
        {(kind) => <button type="button" class={BUTTON} title={`Put ${kind === "effect" ? "an Effect" : "a Passage"} under it, in the same node`} onClick={() => props.onStackMore(node().id, newItem(kind, props.flow, lastVoice(node())))}><Plus class="h-3.5 w-3.5" /> {KINDS[kind].label}</button>}
      </For>
    </div>
  );

  /** What only this kind of node has. */
  const fields = (node: () => FlowNode): JSX.Element => {
    const change = <N extends FlowNode>(to: (node: N) => Partial<N>, field?: string) =>
      props.onChange(node().id, (old) => ({ ...old, ...to(old as N) }), field && `${node().id} ${field}`);
    const as = <K extends Kind>(kind: K) => () => (node().kind === kind ? (node() as NodeOf<K>) : undefined);
    const source = (key: string): Source => ({ nodeId: node().id, key });
    const parts = <Part extends { readonly id: string }>(update: (each: (parts: ReadonlyArray<Part>) => ReadonlyArray<Part>, field?: string) => void) => ({
      patch: (id: string, next: Partial<Part>, field?: string) => update((all) => all.map((part) => (part.id === id ? { ...part, ...next } : part)), field && `${id} ${field}`),
      move: (id: string, by: -1 | 1) => update((all) => movedBy(all, id, by)),
      remove: (id: string) => update((all) => all.filter((part) => part.id !== id)),
      add: (part: Part) => update((all) => [...all, part]),
    });
    const options = parts<Option>((update, field) => change<NodeOf<"options">>((old) => ({ options: update(old.options) }), field));
    const cases = parts<Case>((update, field) => change<NodeOf<"branch">>((old) => ({ cases: update(old.cases) }), field));
    const items = parts<StackItem>((update, field) => change<NodeOf<"stack">>((old) => ({ items: update(old.items) }), field));
    const turns = parts<Turn>((update) => change<NodeOf<"sequence">>((old) => ({ turns: update(old.turns) })));

    return (
      <>
        <Show when={as("passage")()}>
          {(passage) => (
            <>
              <VoiceField {...voiceProps()} voiceId={passage().voiceId} onPick={(voiceId) => change<NodeOf<"passage">>(() => ({ voiceId }))} />
              <label class={LABEL}>
                Text
                <Textarea
                  rows={6} maxlength={MAX_TEXT_LENGTH} value={passage().text}
                  onInput={(e) => { const text = e.currentTarget.value; change<NodeOf<"passage">>(() => ({ text }), "text"); }}
                  class="mt-1.5 w-full rounded-[2px] border border-bone-300/20 bg-ink-950 px-3 py-2 font-serif text-[19px] leading-[1.5] tracking-normal text-bone-100 normal-case md:text-[19px]"
                />
              </label>
              {more(node)}
              <div><p class={LABEL}>Next</p><div class="mt-1.5">{target(() => source(NEXT), () => "Next", () => passage().next)}</div></div>
            </>
          )}
        </Show>

        <Show when={as("stack")()}>
          {(stack) => (
            <>
              <For each={stack().items} keyed={(item) => item.id}>
                {(item, index) => {
                  const line = () => { const each = item(); return each.kind === "passage" ? each : undefined; };
                  const effect = () => { const each = item(); return each.kind === "effect" ? each : undefined; };
                  const name = () => `${KINDS[item().kind].label} ${index() + 1}`;
                  return (
                    <div class={CARD}>
                      <div class="flex items-center gap-1">
                        <span class="flex-1 font-mono text-sm" style={{ color: KINDS[item().kind].color }}>{index() + 1}. {KINDS[item().kind].label}</span>
                        <Show when={index() > 0}>
                          <button type="button" class="p-1 text-bone-300 hover:text-brass-400 pointer-coarse:size-11" title="Cut the Stack in two above this, so that something can lead here" aria-label={`Cut above ${name()}`} onClick={() => props.onCut(stack().id, index())}><SeparatorHorizontal class="h-3.5 w-3.5" /></button>
                        </Show>
                        <OrderButtons name={name()} index={index()} count={stack().items.length} onMove={(by) => items.move(item().id, by)} onRemove={() => items.remove(item().id)} />
                      </div>
                      <Show when={line()}>
                        {(line) => (
                          <>
                            <VoiceField {...voiceProps()} isSmall voiceId={line().voiceId} onPick={(voiceId) => items.patch(line().id, { voiceId })} />
                            <Textarea
                              rows={2} maxlength={MAX_TEXT_LENGTH} aria-label={`Text of ${name()}`} placeholder="What’s said" value={line().text}
                              onInput={(e) => items.patch(line().id, { text: e.currentTarget.value }, "text")}
                              class="w-full rounded-[2px] border border-bone-300/20 bg-ink-900 px-2.5 py-1.5 font-serif text-[18px] leading-[1.45] text-bone-100 md:text-[18px]"
                            />
                          </>
                        )}
                      </Show>
                      <Show when={effect()}>
                        {(effect) => (
                          <>
                            <MutationEditor mutations={effect().mutations} known={known()} onChange={(update) => items.patch(effect().id, { mutations: update(effect().mutations) }, "mutations")} />
                            <SignalEditor signals={effect().signals} onChange={(update) => items.patch(effect().id, { signals: update(effect().signals) }, "signals")} />
                          </>
                        )}
                      </Show>
                    </div>
                  );
                }}
              </For>
              {more(node)}
              <div><p class={LABEL}>Next</p><div class="mt-1.5">{target(() => source(NEXT), () => "Next", () => stack().next)}</div></div>
            </>
          )}
        </Show>

        <Show when={as("portal")()}>
          {(portal) => (
            <div>
              <p class={LABEL}>Goes on at</p>
              <div class="mt-1.5 flex items-center gap-2">
                <select
                  aria-label="Exit" value={portal().exit} onChange={(e) => { const exit = e.currentTarget.value; change<NodeOf<"portal">>(() => ({ exit })); }}
                  class="min-w-0 flex-1 rounded-[2px] border border-bone-300/16 bg-ink-900 px-2 py-1 font-mono text-sm text-bone-200 outline-none focus:border-brass-400/70"
                >
                  <For each={props.flow.nodes.filter((each) => each.kind === "exit")} keyed={(exit) => exit.id}>
                    {(exit) => <option value={exit().id} selected={exit().id === portal().exit}>{labelOf(exit(), props.flow)}</option>}
                  </For>
                </select>
                <button type="button" class={BUTTON} onClick={() => props.onSelect(portal().exit)}><ArrowRightFromLine class="h-3.5 w-3.5" /> Go there</button>
              </div>
              <p class="mt-2 text-sm text-bone-400">Duplicate this to have something else go to the same place.</p>
            </div>
          )}
        </Show>

        <Show when={as("exit")()}>
          {(exit) => <div><p class={LABEL}>Leads to</p><div class="mt-1.5">{target(() => source(NEXT), () => "Exit", () => exit().next)}</div></div>}
        </Show>

        <Show when={as("options")()}>
          {(list) => (
            <>
              <For each={list().options} keyed={(option) => option.id}>
                {(option, index) => {
                  const check = () => checkBehind(props.flow, option().next);
                  const [asksCondition, setAsksCondition] = createSignal(false);
                  return (
                    <div class={CARD}>
                      <div class="flex items-center gap-1">
                        <span class="flex-1 font-mono text-sm text-brass-400">{index() + 1}.</span>
                        <OrderButtons name={`option ${index() + 1}`} index={index()} count={list().options.length} onMove={(by) => options.move(option().id, by)} onRemove={() => options.remove(option().id)} />
                      </div>
                      <Textarea
                        rows={2} maxlength={MAX_TEXT_LENGTH} aria-label={`Option ${index() + 1}`} placeholder="What the player says" value={option().text}
                        onInput={(e) => options.patch(option().id, { text: e.currentTarget.value }, "text")}
                        class="w-full rounded-[2px] border border-bone-300/20 bg-ink-900 px-2.5 py-1.5 text-[17px] text-bone-100 md:text-[17px]"
                      />
                      {target(() => source(option().id), () => `Where option ${index() + 1} leads`, () => option().next)}
                      <Show when={check()}>
                        {(check) => <p class="text-sm text-bone-400">Attempts the Check <span class="font-mono text-bone-200">{check().code}</span>. While that can’t be attempted, neither can this be chosen.</p>}
                      </Show>
                      <Show when={option().condition || asksCondition()}>
                        <ConditionBuilder
                          condition={option().condition} known={known()}
                          onChange={(condition) => { options.patch(option().id, { condition }); if (!condition) setAsksCondition(false); }}
                        />
                      </Show>
                      <Show when={option().condition || check()}>
                        <div class="flex flex-wrap items-center gap-2">
                          <ChoiceBar label="While it’s unavailable" choices={WHEN_UNAVAILABLE} value={option().hideWhenUnmet ?? false} onChange={(hide) => options.patch(option().id, { hideWhenUnmet: hide || undefined })} />
                        </div>
                      </Show>
                      <div class="flex flex-wrap items-center gap-4">
                        <Show when={!option().condition && !asksCondition()}>
                          <button type="button" class="font-mono text-sm text-violet-400 hover:underline pointer-coarse:min-h-11" onClick={() => setAsksCondition(true)}>+ only if…</button>
                        </Show>
                        <input
                          type="text" aria-label="Tone Tag" placeholder="Tone Tag" maxlength={MAX_LABEL_LENGTH} value={option().toneTag ?? ""}
                          onInput={(e) => options.patch(option().id, { toneTag: e.currentTarget.value || undefined }, "tone")}
                          class="ml-auto w-36 rounded-[2px] border border-bone-300/14 bg-ink-900 px-2 py-1 font-mono text-sm text-bone-200 outline-none focus:border-brass-400/70"
                        />
                      </div>
                    </div>
                  );
                }}
              </For>
              <button type="button" class={BUTTON} onClick={() => options.add(newOption())}><Plus class="h-3.5 w-3.5" /> Option</button>
            </>
          )}
        </Show>

        <Show when={as("check")()}>
          {(check) => (
            <>
              <VoiceField {...voiceProps()} voiceId={check().voiceId} onPick={(voiceId) => change<NodeOf<"check">>(() => ({ voiceId }))} />
              <div class="grid grid-cols-[minmax(0,1fr)_7rem] gap-3">
                <label class={LABEL}>
                  Name in code
                  <input
                    type="text" spellcheck={false} value={check().code} class={`${INPUT} mt-1.5 font-mono text-sm normal-case`}
                    onChange={(e) => {
                      const typed = nameInCode(e.currentTarget.value);
                      const code = typed ? freeCode(typed, props.flow, check().id) : check().code;
                      e.currentTarget.value = code;
                      change<NodeOf<"check">>(() => ({ code }));
                    }}
                  />
                </label>
                <label class={LABEL}>
                  Difficulty
                  <input
                    type="number" step="any" value={String(check().difficulty)} class={`${INPUT} mt-1.5 font-mono text-sm`}
                    onInput={(e) => {
                      const { value } = e.currentTarget;
                      if (!isHalfwayNumber(value) && Number.isFinite(Number(value))) change<NodeOf<"check">>(() => ({ difficulty: Number(value) }), "difficulty");
                    }}
                  />
                </label>
              </div>
              <label class="flex items-start gap-2 text-sm text-bone-200">
                <input type="checkbox" class="mt-1" checked={check().onceOnly ?? false} onChange={(e) => { const onceOnly = e.currentTarget.checked || undefined; change<NodeOf<"check">>(() => ({ onceOnly })); }} />
                <span>Once Only<span class="block text-bone-400">Players get one attempt.</span></span>
              </label>
              <div><p class={LABEL}>Success</p><div class="mt-1.5">{target(() => source("success"), () => "Success", () => check().success)}</div></div>
              <div><p class={LABEL}>Failure, or while it can’t be attempted</p><div class="mt-1.5">{target(() => source("failure"), () => "Failure", () => check().failure)}</div></div>
            </>
          )}
        </Show>

        <Show when={as("branch")()}>
          {(branch) => (
            <>
              <For each={branch().cases} keyed={(each) => each.id}>
                {(each, index) => (
                  <div class={CARD}>
                    <div class="flex items-center gap-1">
                      <span class="flex-1 font-mono text-sm text-violet-400">{index() === 0 ? "if" : "or if"}</span>
                      <OrderButtons name={`case ${index() + 1}`} index={index()} count={branch().cases.length} onMove={(by) => cases.move(each().id, by)} onRemove={() => cases.remove(each().id)} />
                    </div>
                    <ConditionBuilder condition={each().condition} known={known()} onChange={(condition) => cases.patch(each().id, { condition })} />
                    {target(() => source(each().id), () => `Where case ${index() + 1} leads`, () => each().next)}
                  </div>
                )}
              </For>
              <button type="button" class={BUTTON} onClick={() => cases.add(newCase())}><Plus class="h-3.5 w-3.5" /> Case</button>
              <div><p class={LABEL}>Otherwise</p><div class="mt-1.5">{target(() => source(OTHERWISE), () => "Otherwise", () => branch().otherwise)}</div></div>
            </>
          )}
        </Show>

        <Show when={as("sequence")()}>
          {(sequence) => (
            <>
              <For each={sequence().turns} keyed={(turn) => turn.id}>
                {(turn, index) => (
                  <div class="flex items-center gap-2">
                    <span class="w-20 shrink-0 font-mono text-sm text-bone-200">{ordinal(index() + 1)} time</span>
                    <div class="min-w-0 flex-1">{target(() => source(turn().id), () => `Where the ${ordinal(index() + 1)} time leads`, () => turn().next)}</div>
                    <OrderButtons name={`the ${ordinal(index() + 1)} time`} index={index()} count={sequence().turns.length} onMove={(by) => turns.move(turn().id, by)} onRemove={() => turns.remove(turn().id)} />
                  </div>
                )}
              </For>
              <button type="button" class={BUTTON} onClick={() => turns.add(newTurn())}><Plus class="h-3.5 w-3.5" /> Time</button>
              <div class="flex flex-wrap items-center gap-2">
                <ChoiceBar label="After the last one" choices={AFTER} value={sequence().after} onChange={(after) => change<NodeOf<"sequence">>(() => ({ after }))} />
              </div>
            </>
          )}
        </Show>

        <Show when={as("effect")()}>
          {(effect) => (
            <>
              <MutationEditor mutations={effect().mutations} known={known()} onChange={(update) => change<NodeOf<"effect">>((old) => ({ mutations: update(old.mutations) }), "mutations")} />
              <Show when={known().variables.size === 0}><p class="text-sm text-bone-400">Make a State Variable on the State tab first.</p></Show>
              <SignalEditor signals={effect().signals} onChange={(update) => change<NodeOf<"effect">>((old) => ({ signals: update(old.signals) }), "signals")} />
              {more(node)}
              <div><p class={LABEL}>Next</p><div class="mt-1.5">{target(() => source(NEXT), () => "Next", () => effect().next)}</div></div>
            </>
          )}
        </Show>
      </>
    );
  };
  const voiceProps = () => ({ flow: props.flow, onCreate: props.onCreateVoice, onUpdate: props.onUpdateVoice, onDelete: props.onDeleteVoice });

  return (
    <div class="h-full overflow-y-auto px-4 pt-3.5 pb-10">
      <Show when={props.isStart}>
        <p class={LABEL}>Start leads to</p>
        <div class="mt-1.5">{target(() => ({ nodeId: null, key: NEXT }), () => "Start", () => props.flow.start)}</div>
        <p class="mt-3 text-sm text-bone-400">To begin differently depending on what happened before, let this lead to a Branch or a Sequence.</p>
      </Show>
      <Show when={!props.isStart && !props.node}>
        <p class="pt-10 text-center font-serif text-lg text-bone-300">{props.selectedCount > 1 ? `${props.selectedCount} nodes selected` : "Select a node to edit it"}</p>
        <p class="mt-2 text-center text-sm text-bone-400">Double-click the canvas to add one, or pull a link out of a dot and let go.</p>
      </Show>
      <Show when={props.isStart ? undefined : props.node}>
        {(node) => {
          const sources = () => props.flow.nodes.filter((each) => (each.kind === "portal" && each.exit === node().id) || outletsOf(each).some((outlet) => outlet.target === node().id));
          return (
            <div class="space-y-4">
              <div class="flex items-center gap-1.5">
                <span class="inline-flex flex-1 items-center gap-2 font-mono text-sm tracking-wider uppercase" style={{ color: KINDS[node().kind].color }}>
                  <For each={Object.keys(KINDS) as Kind[]}>{(kind) => { const Icon = KIND_ICONS[kind]; return <Show when={node().kind === kind}><Icon class="h-4 w-4" /></Show>; }}</For>
                  {KINDS[node().kind].label}
                </span>
                <button type="button" class={BUTTON} title="Playtest from here" onClick={() => props.onPlayFrom(node().id)}><Play class="h-3.5 w-3.5" /> Test</button>
                <Show when={node().kind === "portal" || node().kind === "exit"}>
                  <button type="button" class={BUTTON} title="Turn it back into a link" aria-label="Turn it back into a link" onClick={() => props.onClosePortal(node().id)}><Spline class="h-3.5 w-3.5" /></button>
                </Show>
                <Show when={node().kind === "stack"}>
                  <button type="button" class={BUTTON} title="Take the Stack apart" aria-label="Take the Stack apart" onClick={() => props.onCut(node().id)}><Ungroup class="h-3.5 w-3.5" /></button>
                </Show>
                <Show when={node().kind !== "exit"}><button type="button" class={BUTTON} title="Duplicate" aria-label="Duplicate" onClick={() => props.onDuplicate()}><Copy class="h-3.5 w-3.5" /></button></Show>
                <button type="button" class={`${BUTTON} hover:text-vermilion-400`} title="Delete" aria-label="Delete" onClick={() => props.onDelete()}><Trash2 class="h-3.5 w-3.5" /></button>
              </div>
              <Show when={node().kind !== "portal"}><input
                type="text" aria-label="Name" maxlength={MAX_LABEL_LENGTH} placeholder={node().kind === "exit" ? "Name, or it goes by where it leads" : "Name, just for you (optional)"} value={node().name ?? ""} class={INPUT}
                onInput={(e) => { const name = e.currentTarget.value || undefined; props.onChange(node().id, (old) => ({ ...old, name }), `${node().id} name`); }}
              /></Show>
              {fields(node)}
              <div class="border-t border-bone-300/10 pt-3">
                <p class={LABEL}>Comes after</p>
                <ul class="mt-1.5 space-y-1">
                  <Show when={props.flow.start === node().id}><li class="text-sm text-brass-400">Start</li></Show>
                  <For each={sources()} keyed={(each) => each.id}>
                    {(each) => <li><button type="button" class="text-left text-sm text-bone-300 hover:text-brass-400 hover:underline" onClick={() => props.onSelect(each().id)}>{titleOf(each(), props.flow)}</button></li>}
                  </For>
                  <Show when={sources().length === 0 && props.flow.start !== node().id}><li class="text-sm text-bone-500">Nothing leads here</li></Show>
                </ul>
              </div>
            </div>
          );
        }}
      </Show>
    </div>
  );
}

const WHEN_UNAVAILABLE = [
  { value: false, label: "Locked", icon: Lock, meaning: "Players see it, but can’t choose it." },
  { value: true, label: "Hidden", icon: EyeOff, meaning: "Players don’t know it’s there." },
];
const AFTER = [
  { value: "stay" as const, label: "Stay", meaning: "After that, the last one every time." },
  { value: "loop" as const, label: "Loop", icon: Repeat, meaning: "After that, from the top." },
];

function VoiceField(props: {
  flow: Flow;
  voiceId: string | null;
  /** In a Stack, where there are many. */
  isSmall?: boolean;
  onPick: (voiceId: string | null) => void;
  onCreate: FlowInspectorProps["onCreateVoice"];
  onUpdate: FlowInspectorProps["onUpdateVoice"];
  onDelete: FlowInspectorProps["onDeleteVoice"];
}) {
  /** The id of one, or "new". */
  const [inForm, setInForm] = createSignal<string>();
  const voice = () => props.flow.voices.find(({ id }) => id === props.voiceId);
  return (
    <div class="space-y-2">
      <div class={`flex items-center ${props.isSmall ? "gap-2" : "gap-3"}`}>
        <Portrait voice={voice()} size={props.isSmall ? "sm" : "md"} />
        <div class={`min-w-0 flex-1 ${props.isSmall ? "flex flex-row-reverse items-center gap-2" : ""}`}>
          <div class="flex items-center gap-3">
            <Show when={!props.isSmall}><span class={`${LABEL} flex-1`}>Voice</span></Show>
            <Show when={voice() && !voice()!.deleted}><button type="button" class="font-mono text-sm text-bone-300 hover:text-brass-400" aria-label="Edit Voice" onClick={() => setInForm(props.voiceId!)}>Edit</button></Show>
            <button type="button" class="inline-flex items-center gap-1 font-mono text-sm text-brass-400 hover:underline" aria-label="New Voice" onClick={() => setInForm("new")}><UserPlus class="h-3 w-3" /> New</button>
          </div>
          <select aria-label="Voice" value={props.voiceId ?? ""} onChange={(e) => props.onPick(e.currentTarget.value || null)} class={`${INPUT} py-1 ${props.isSmall ? "" : "mt-1"}`}>
            <option value="" selected={props.voiceId === null}>— No Voice —</option>
            <Show when={voice()?.deleted ? voice() : undefined}>{(gone) => <option value={gone().id} selected>{gone().name} (deleted)</option>}</Show>
            <For each={usable(props.flow.voices)} keyed={(each) => each.id}>
              {(each) => <option value={each().id} selected={props.voiceId === each().id}>{voiceLabel(each(), usable(props.flow.voices))}</option>}
            </For>
          </select>
        </div>
      </div>
      <Show when={inForm()} keyed>
        {(id) => (
          <VoiceForm
            voice={props.flow.voices.find((each) => each.id === id)} presence={[]} onPlace={() => {}}
            onCreate={async (voice) => props.onPick(await props.onCreate(voice))} onUpdate={props.onUpdate} onDelete={props.onDelete} onClose={() => setInForm(undefined)}
          />
        )}
      </Show>
    </div>
  );
}
