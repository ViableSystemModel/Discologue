import { For, Show, createMemo, createSignal } from "solid-js";
import type { JSX } from "@solidjs/web";
import { ArrowRightFromLine, Copy, EyeOff, Lock, Play, Plus, Repeat, SeparatorHorizontal, Spline, Trash2, Ungroup, UserPlus } from "@lucide/solid";
import type { NewVoice, Place, Presence, VoiceChange } from "~/backend/conversation";
import { Textarea } from "~/components/ui/textarea";
import { nameInCode } from "~/domain/checks";
import { isHalfwayNumber } from "~/domain/expressions";
import {
  type Source, KINDS, KIND_ORDER, NEXT, OTHERWISE, checkBehind, freeCode, labelOf, lastVoice, newCase, newItem, newOption, newTurn, ordinal, outletsOf, titleOf,
} from "~/domain/nodes";
import {
  type Case, type ConversationGraph, type EffectNode, type GraphNode, type Kind, type NodeOf, type PassageNode, type ResponseOption, type StackItem, type Target, type Turn,
  DAMAGED_TEXT_HINT, MAX_LABEL_LENGTH, MAX_TEXT_LENGTH, buildReferences, usable, voiceLabel,
} from "~/domain/schema";
import { type Bindings, isMac, waysTo } from "~/input/bindings";
import { followText } from "~/lib/follow-text";
import { ChoiceBar } from "./ChoiceBar";
import { ConditionBuilder } from "./ConditionBuilder";
import { DeletedList } from "./DeletedList";
import { KindIcon } from "./KindIcon";
import { MutationEditor } from "./MutationEditor";
import { OrderButtons, movedBy } from "./OrderButtons";
import { Portrait } from "./Portrait";
import { PresenceAvatars } from "./PresenceAvatars";
import { PresenceField } from "./PresenceField";
import { ProseField } from "./ProseField";
import { SignalEditor } from "./SignalEditor";
import { VoiceForm } from "./VoiceForm";

interface InspectorPanelProps {
  /** Whether the person has Write. Without it, everything can still be read and playtested. */
  canWrite: boolean;
  /** Whether they have Write on one of the Game's Teams, which lets them change its Voices. */
  canWriteGame: boolean;
  graph: ConversationGraph;
  bindings: Bindings;
  /** Undefined for the start, and when there isn't exactly one. */
  node: GraphNode | undefined;
  isStart: boolean;
  /** Set even when that Node was deleted. */
  selectedId: string | null;
  selectedCount: number;
  onChange: (nodeId: string, change: (node: GraphNode) => GraphNode) => void;
  onLink: (source: Source, target: Target) => void;
  onSelect: (nodeId: string) => void;
  onPlayFrom: (nodeId: string) => void;
  onDuplicate: () => void;
  onDelete: () => void;
  onRestore: (nodeId: string) => void;
  /** Adds to a Stack, or makes one of a Node. */
  onStackMore: (nodeId: string, item: StackItem) => void;
  /** Takes a Stack apart, before one item or altogether. */
  onCut: (nodeId: string, before?: number) => void;
  /** Puts links where a portal was. */
  onClosePortal: (nodeId: string) => void;
  /** Gives the new Voice's id. */
  onCreateVoice: (voice: NewVoice) => Promise<string | undefined>;
  onUpdateVoice: (voiceId: string, change: VoiceChange) => Promise<void>;
  onDeleteVoice: (voiceId: string) => Promise<void>;
  onRestoreVoice: (voiceId: string) => Promise<void>;
  /** Where everyone else is. */
  presence: ReadonlyArray<Presence>;
  onPlace: (place: Place | undefined) => void;
}

const LABEL = "block font-mono text-sm tracking-[0.08em] text-bone-400 uppercase";
const INPUT = "w-full rounded-[2px] border border-bone-300/20 bg-ink-950 px-2.5 py-1.5 text-bone-100 outline-none focus:border-brass-400/70";
const SELECT = "w-full rounded-[2px] border border-bone-300/16 bg-ink-900 px-2 py-1 font-mono text-sm text-bone-200 outline-none focus:border-brass-400/70 pointer-coarse:min-h-11";
const BUTTON = "inline-flex items-center gap-1.5 rounded-[2px] border border-bone-300/20 bg-ink-850 px-2.5 py-1 font-mono text-sm text-bone-200 transition hover:border-brass-400/50 hover:text-bone-100 pointer-coarse:min-h-11";
const CARD = "space-y-2 rounded-[2px] border border-bone-300/16 bg-ink-950/60 p-2.5";

const WHEN_UNAVAILABLE = [
  { value: false, label: "Locked", icon: Lock, meaning: "Players see it, but can’t choose it." },
  { value: true, label: "Hidden", icon: EyeOff, meaning: "Players don’t know it’s there." },
];
const AFTER = [
  { value: "stay" as const, label: "Stay", meaning: "After that, the last one every time." },
  { value: "loop" as const, label: "Loop", icon: Repeat, meaning: "After that, from the top." },
];

/** Everything about the Node that's selected, or about the start. */
export function InspectorPanel(props: InspectorPanelProps) {
  const known = createMemo(() => buildReferences(props.graph));
  const damaged = createMemo(() => new Set(props.graph.damagedTexts.map(({ of, id }) => `${of} ${id}`)));
  const defaultVoice = () => usable(props.graph.voices)[0]?.id ?? null;

  /** Turns off every control inside of it for those who can only read. */
  const editable = (content: JSX.Element) => (
    <fieldset disabled={!props.canWrite} class="contents [&_button:disabled]:pointer-events-none [&_button:disabled]:opacity-45">{content}</fieldset>
  );
  /** The same, but on a line of its own: what's above and below keeps its distance. */
  const editableRow = (content: JSX.Element) => <div class="flex flex-wrap gap-2">{editable(content)}</div>;
  /** A field that shows who else is in it. */
  const field = (place: Place, content: JSX.Element, className?: string) => (
    <PresenceField place={place} presence={props.presence} onPlace={props.onPlace} class={className}>{editable(content)}</PresenceField>
  );
  const placeOf = ({ nodeId, key }: Source): Place =>
    (nodeId === null ? { subject: "conversation", id: props.graph.id, field: "start" } : { subject: "node", id: nodeId, field: `link/${key}` });

  /** Where an outlet leads, and a way to go there. */
  const target = (source: () => Source, label: () => string, value: () => Target) => (
    <div class="flex items-center gap-2">
      <span class="shrink-0 font-mono text-sm text-bone-400">→</span>
      {field(placeOf(source()), (
        <select aria-label={label()} value={value() ?? ""} onChange={(e) => props.onLink(source(), e.currentTarget.value || null)} class={SELECT}>
          <option value="" selected={value() === null}>— ends the Conversation —</option>
          <For each={KIND_ORDER}>
            {(kind) => (
              <Show when={props.graph.nodes.some((node) => node.kind === kind)}>
                <optgroup label={KINDS[kind].label}>
                  <For each={props.graph.nodes.filter((node) => node.kind === kind)} keyed={(node) => node.id}>
                    {(node) => <option value={node().id} selected={value() === node().id}>{titleOf(node(), props.graph)}</option>}
                  </For>
                </optgroup>
              </Show>
            )}
          </For>
        </select>
      ), "min-w-0 flex-1")}
      <Show when={value()}>{(id) => <button type="button" class="font-mono text-sm text-bone-300 hover:text-brass-400 pointer-coarse:min-h-11" onClick={() => props.onSelect(id())}>Go</button>}</Show>
    </div>
  );
  const leads = (title: string, source: () => Source, label: string, value: () => Target) => (
    <div><p class={LABEL}>{title}</p><div class="mt-1.5">{target(source, () => label, value)}</div></div>
  );

  /** To go on writing in the same Node. */
  const more = (node: () => GraphNode) => editableRow(
    <For each={["passage", "effect"] as const}>
      {(kind) => (
        <button
          type="button" class={BUTTON} title={`Put ${kind === "effect" ? "an Effect" : "a Passage"} under it, in the same node`}
          onClick={() => props.onStackMore(node().id, newItem(kind, lastVoice(node()) ?? defaultVoice()))}
        ><Plus class="h-3.5 w-3.5" /> {KINDS[kind].label}</button>
      )}
    </For>
  );

  const voice = (ownerId: () => string, voiceId: () => string | null, onPick: (voiceId: string | null) => void, isSmall = false) => (
    <VoiceField
      ownerId={ownerId()} voiceId={voiceId()} isSmall={isSmall} onPick={onPick} graph={props.graph} canWrite={props.canWrite} canWriteGame={props.canWriteGame}
      presence={props.presence} onPlace={props.onPlace} onCreate={props.onCreateVoice} onUpdate={props.onUpdateVoice} onDelete={props.onDeleteVoice} onRestore={props.onRestoreVoice}
    />
  );
  const prose = (passage: () => Pick<PassageNode, "id" | "text">, label: () => string, rows: number, onChange: (text: string) => void) => (
    <ProseField
      passageId={passage().id} text={passage().text} label={label()} rows={rows} isDamaged={damaged().has(`passage ${passage().id}`)}
      canWrite={props.canWrite} onChange={onChange} presence={props.presence} onPlace={props.onPlace}
    />
  );
  const changes = (effect: () => Pick<EffectNode, "id" | "mutations" | "signals">, onChange: (change: (effect: Pick<EffectNode, "mutations" | "signals">) => Partial<EffectNode>) => void) => (
    <>
      {field({ subject: "node", id: effect().id, field: "mutations" }, (
        <MutationEditor mutations={effect().mutations} known={known()} onChange={(update) => onChange(({ mutations }) => ({ mutations: update(mutations) }))} />
      ))}
      {field({ subject: "node", id: effect().id, field: "signals" }, (
        <SignalEditor signals={effect().signals} onChange={(update) => onChange(({ signals }) => ({ signals: update(signals) }))} />
      ))}
    </>
  );

  /** What only this kind of Node has. */
  const fields = (node: () => GraphNode): JSX.Element => {
    const change = <K extends Kind>(_kind: K, to: (node: NodeOf<K>) => Partial<NodeOf<K>>) => props.onChange(node().id, (old) => ({ ...old, ...to(old as NodeOf<K>) }) as GraphNode);
    const as = <K extends Kind>(kind: K) => () => (node().kind === kind ? (node() as NodeOf<K>) : undefined);
    const source = (key: string): Source => ({ nodeId: node().id, key });
    const place = (name: string): Place => ({ subject: "node", id: node().id, field: name });
    const parts = <Part extends { readonly id: string }>(update: (each: (parts: ReadonlyArray<Part>) => ReadonlyArray<Part>) => void) => ({
      patch: (id: string, next: Partial<Part>) => update((all) => all.map((part) => (part.id === id ? { ...part, ...next } : part))),
      edit: (id: string, to: (part: Part) => Part) => update((all) => all.map((part) => (part.id === id ? to(part) : part))),
      move: (id: string, by: -1 | 1) => update((all) => movedBy(all, id, by)),
      remove: (id: string) => update((all) => all.filter((part) => part.id !== id)),
      add: (part: Part) => update((all) => [...all, part]),
    });
    const options = parts<ResponseOption>((update) => change("options", (old) => ({ options: update(old.options) })));
    const cases = parts<Case>((update) => change("branch", (old) => ({ cases: update(old.cases) })));
    const items = parts<StackItem>((update) => change("stack", (old) => ({ items: update(old.items) })));
    const turns = parts<Turn>((update) => change("sequence", (old) => ({ turns: update(old.turns) })));
    const order = (of: Pick<typeof turns, "move" | "remove">, id: () => string, name: () => string, index: () => number, count: () => number) =>
      editable(<OrderButtons name={name()} index={index()} count={count()} onMove={(by) => of.move(id(), by)} onRemove={() => of.remove(id())} />);

    return (
      <>
        <Show when={as("passage")()}>
          {(passage) => (
            <>
              {voice(() => passage().id, () => passage().voiceId, (voiceId) => change("passage", () => ({ voiceId })))}
              <div class="space-y-1.5">
                <p class={LABEL}>Text</p>
                {prose(passage, () => "Passage text", 6, (text) => change("passage", () => ({ text })))}
              </div>
              {more(node)}
              {leads("Next", () => source(NEXT), "Next", () => passage().next)}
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
                          {editable(
                            <button
                              type="button" class="p-1 text-bone-300 hover:text-brass-400 pointer-coarse:size-11" aria-label={`Cut above ${name()}`}
                              title="Cut the Stack in two above this, so that something can lead here" onClick={() => props.onCut(stack().id, index())}
                            ><SeparatorHorizontal class="h-3.5 w-3.5" /></button>
                          )}
                        </Show>
                        {order(items, () => item().id, name, index, () => stack().items.length)}
                      </div>
                      <Show when={line()}>
                        {(line) => (
                          <>
                            {voice(() => line().id, () => line().voiceId, (voiceId) => items.patch(line().id, { voiceId }), true)}
                            {prose(line, () => `Text of ${name()}`, 2, (text) => items.patch(line().id, { text }))}
                          </>
                        )}
                      </Show>
                      <Show when={effect()}>{(effect) => changes(effect, (to) => items.edit(effect().id, (old) => (old.kind === "effect" ? { ...old, ...to(old) } : old)))}</Show>
                    </div>
                  );
                }}
              </For>
              {more(node)}
              {leads("Next", () => source(NEXT), "Next", () => stack().next)}
            </>
          )}
        </Show>

        <Show when={as("portal")()}>
          {(portal) => (
            <div>
              <p class={LABEL}>Goes on at</p>
              <div class="mt-1.5 flex items-center gap-2">
                {field(place("exit"), (
                  <select aria-label="Exit" value={portal().exit} onChange={(e) => { const exit = e.currentTarget.value; change("portal", () => ({ exit })); }} class={SELECT}>
                    <Show when={!props.graph.nodes.some(({ id }) => id === portal().exit)}><option value={portal().exit} selected disabled>— Its exit is gone —</option></Show>
                    <For each={props.graph.nodes.filter((each) => each.kind === "exit")} keyed={(exit) => exit.id}>
                      {(exit) => <option value={exit().id} selected={exit().id === portal().exit}>{labelOf(exit(), props.graph)}</option>}
                    </For>
                  </select>
                ), "min-w-0 flex-1")}
                <button type="button" class={BUTTON} onClick={() => props.onSelect(portal().exit)}><ArrowRightFromLine class="h-3.5 w-3.5" /> Go there</button>
              </div>
              <p class="mt-2 text-sm text-bone-400">Duplicate this to have something else go to the same place.</p>
            </div>
          )}
        </Show>

        <Show when={as("exit")()}>{(exit) => leads("Leads to", () => source(NEXT), "Exit", () => exit().next)}</Show>

        <Show when={as("options")()}>
          {(list) => (
            <>
              <For each={list().options} keyed={(option) => option.id}>
                {(option, index) => {
                  const behind = () => checkBehind(props.graph, option().next);
                  /** One that decides whether this can be chosen, which a secret one never does. */
                  const check = () => (behind()?.secret ? undefined : behind());
                  const [asksCondition, setAsksCondition] = createSignal(false);
                  const inOption = (name: string) => place(`option/${option().id}/${name}`);
                  let text: HTMLTextAreaElement | undefined;
                  followText(() => text, () => option().text);
                  return (
                    <div class={CARD}>
                      <div class="flex items-center gap-1">
                        <span class="flex-1 font-mono text-sm text-brass-400">{index() + 1}.</span>
                        {order(options, () => option().id, () => `option ${index() + 1}`, index, () => list().options.length)}
                      </div>
                      <PresenceField place={inOption("text")} presence={props.presence} onPlace={props.onPlace}>
                        <Textarea
                          ref={text} rows={2} maxlength={MAX_TEXT_LENGTH} readonly={!props.canWrite} aria-label={`Option ${index() + 1}`} placeholder="What the player says"
                          onInput={(e) => options.patch(option().id, { text: e.currentTarget.value })}
                          class="w-full rounded-[2px] border border-bone-300/20 bg-ink-900 px-2.5 py-1.5 text-[17px] text-bone-100 md:text-[17px]"
                        />
                      </PresenceField>
                      <Show when={damaged().has(`option ${option().id}`)}><p class="text-sm text-vermilion-400">Part of this text {DAMAGED_TEXT_HINT}</p></Show>
                      {target(() => source(option().id), () => `Where option ${index() + 1} leads`, () => option().next)}
                      <Show when={behind()}>
                        {(check) => (
                          <p class="text-sm text-bone-400">
                            Attempts the {check().secret ? "secret Check" : "Check"} <span class="font-mono text-bone-200">{check().code}</span>.{" "}
                            {check().secret ? "Players can’t tell." : "While that can’t be attempted, neither can this be chosen."}
                          </p>
                        )}
                      </Show>
                      <Show when={option().condition || asksCondition()}>
                        {field(inOption("condition"), (
                          <ConditionBuilder
                            condition={option().condition} known={known()}
                            onChange={(condition) => {
                              // So that what makes it unavailable later doesn't start out hiding it.
                              options.edit(option().id, (old) => ({ ...old, condition, hideWhenUnmet: condition || check() ? old.hideWhenUnmet : undefined }));
                              if (!condition) setAsksCondition(false);
                            }}
                          />
                        ))}
                      </Show>
                      <Show when={option().condition || check()}>
                        {field(inOption("hide"), (
                          <div class="flex flex-wrap items-center gap-2">
                            <ChoiceBar
                              label="While it’s unavailable" choices={WHEN_UNAVAILABLE} value={option().hideWhenUnmet ?? false}
                              onChange={(hides) => options.patch(option().id, { hideWhenUnmet: hides || undefined })}
                            />
                          </div>
                        ))}
                      </Show>
                      <div class="flex flex-wrap items-center gap-4">
                        <Show when={props.canWrite && !option().condition && !asksCondition()}>
                          <button type="button" class="font-mono text-sm text-violet-400 hover:underline pointer-coarse:min-h-11" onClick={() => setAsksCondition(true)}>+ only if…</button>
                        </Show>
                        {field(inOption("tag"), (
                          <input
                            type="text" aria-label={`Tone Tag of option ${index() + 1}`} placeholder="Tone Tag" maxlength={MAX_LABEL_LENGTH} value={option().toneTag ?? ""}
                            onInput={(e) => { const tag = e.currentTarget.value; options.patch(option().id, { toneTag: tag.trim() ? tag : undefined }); }}
                            class="w-36 rounded-[2px] border border-bone-300/14 bg-ink-900 px-2 py-1 font-mono text-sm text-bone-200 outline-none focus:border-brass-400/70"
                          />
                        ), "ml-auto")}
                      </div>
                    </div>
                  );
                }}
              </For>
              {editableRow(<button type="button" class={BUTTON} onClick={() => options.add(newOption())}><Plus class="h-3.5 w-3.5" /> Option</button>)}
            </>
          )}
        </Show>

        <Show when={as("check")()}>
          {(check) => (
            <>
              {voice(() => check().id, () => check().voiceId, (voiceId) => change("check", () => ({ voiceId })))}
              <div class="grid grid-cols-[minmax(0,1fr)_7rem] gap-3">
                <label class={LABEL}>
                  Name in code
                  {field(place("code"), (
                    <input
                      type="text" spellcheck={false} value={check().code} maxlength={MAX_LABEL_LENGTH} class={`${INPUT} mt-1.5 font-mono text-sm normal-case`}
                      onChange={(e) => {
                        const typed = nameInCode(e.currentTarget.value);
                        const code = typed ? freeCode(typed, props.graph, check().id) : check().code;
                        e.currentTarget.value = code;
                        change("check", () => ({ code }));
                      }}
                    />
                  ))}
                </label>
                <label class={LABEL}>
                  Difficulty
                  {field(place("difficulty"), (
                    <input
                      type="number" step="any" value={String(check().difficulty)} class={`${INPUT} mt-1.5 font-mono text-sm`}
                      onInput={(e) => {
                        const { value } = e.currentTarget;
                        if (!isHalfwayNumber(value) && Number.isFinite(Number(value))) change("check", () => ({ difficulty: Number(value) }));
                      }}
                      onBlur={(e) => { e.currentTarget.value = String(check().difficulty); }}
                    />
                  ))}
                </label>
              </div>
              {field(place("onceOnly"), (
                <label class="flex items-start gap-2 text-sm text-bone-200">
                  <input type="checkbox" class="mt-1" checked={check().onceOnly ?? false} onChange={(e) => { const onceOnly = e.currentTarget.checked || undefined; change("check", () => ({ onceOnly })); }} />
                  <span>Once Only<span class="block text-bone-400">Players get one attempt.</span></span>
                </label>
              ))}
              {field(place("secret"), (
                <label class="flex items-start gap-2 text-sm text-bone-200">
                  <input type="checkbox" class="mt-1" checked={check().secret ?? false} onChange={(e) => { const secret = e.currentTarget.checked || undefined; change("check", () => ({ secret })); }} />
                  <span>Secret<span class="block text-bone-400">Players only hear of it when it succeeds. Let failure lead to where things go on without it.</span></span>
                </label>
              ))}
              {leads("Success", () => source("success"), "Success", () => check().success)}
              {leads("Failure, or while it can’t be attempted", () => source("failure"), "Failure", () => check().failure)}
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
                      {order(cases, () => each().id, () => `case ${index() + 1}`, index, () => branch().cases.length)}
                    </div>
                    {field(place(`case/${each().id}/condition`), <ConditionBuilder condition={each().condition} known={known()} onChange={(condition) => cases.patch(each().id, { condition })} />)}
                    {target(() => source(each().id), () => `Where case ${index() + 1} leads`, () => each().next)}
                  </div>
                )}
              </For>
              {editableRow(<button type="button" class={BUTTON} onClick={() => cases.add(newCase())}><Plus class="h-3.5 w-3.5" /> Case</button>)}
              {leads("Otherwise", () => source(OTHERWISE), "Otherwise", () => branch().otherwise)}
            </>
          )}
        </Show>

        <Show when={as("sequence")()}>
          {(sequence) => (
            <>
              <For each={sequence().turns} keyed={(turn) => turn.id}>
                {(turn, index) => {
                  const time = () => `${ordinal(index() + 1)} time`;
                  return (
                    <div class="flex items-center gap-2">
                      <span class="w-20 shrink-0 font-mono text-sm text-bone-200">{time()}</span>
                      <div class="min-w-0 flex-1">{target(() => source(turn().id), () => `Where the ${time()} leads`, () => turn().next)}</div>
                      {order(turns, () => turn().id, () => `the ${time()}`, index, () => sequence().turns.length)}
                    </div>
                  );
                }}
              </For>
              {editableRow(<button type="button" class={BUTTON} onClick={() => turns.add(newTurn())}><Plus class="h-3.5 w-3.5" /> Time</button>)}
              {field(place("after"), (
                <div class="flex flex-wrap items-center gap-2">
                  <ChoiceBar label="After the last one" choices={AFTER} value={sequence().after} onChange={(after) => change("sequence", () => ({ after }))} />
                </div>
              ))}
            </>
          )}
        </Show>

        <Show when={as("effect")()}>
          {(effect) => (
            <>
              {changes(effect, (to) => change("effect", to))}
              <Show when={known().variables.size === 0}><p class="text-sm text-bone-400">Make a State Variable on the State tab first.</p></Show>
              {more(node)}
              {leads("Next", () => source(NEXT), "Next", () => effect().next)}
            </>
          )}
        </Show>
      </>
    );
  };

  /** The open Node, when someone else has just deleted it. */
  const deletedByOther = createMemo(() => props.graph.deletedNodes.find(({ node, deletedBy }) => node.id === props.selectedId && deletedBy));

  return (
    <div class="h-full overflow-y-auto px-4 pt-3.5 pb-10">
      <Show when={props.isStart}>
        {leads("Start leads to", () => ({ nodeId: null, key: NEXT }), "Start", () => props.graph.start)}
        <p class="mt-3 text-sm text-bone-400">To begin differently depending on what happened before, let this lead to a Branch or a Sequence.</p>
      </Show>
      <Show when={!props.isStart && !props.node}>
        <Show when={deletedByOther()}>
          {(gone) => (
            <div class="mb-6 space-y-3 rounded-[2px] border border-vermilion-400/40 bg-vermilion-500/10 px-5 py-4 text-center" role="status">
              <p class="text-bone-100">{gone().deletedBy} deleted “{titleOf(gone().node, props.graph)}”.</p>
              <Show when={props.canWrite}><button type="button" class={BUTTON} onClick={() => props.onRestore(gone().node.id)}>Restore it</button></Show>
            </div>
          )}
        </Show>
        <p class="pt-10 text-center font-serif text-lg text-bone-300">{props.selectedCount > 1 ? `${props.selectedCount} nodes selected` : "Select a node to edit it"}</p>
        <Show when={props.canWrite}>
          <p class="mt-2 text-center text-sm text-bone-400">To add one: {waysTo(props.bindings, "createHere", isMac())} on the canvas, or pull a link out of a dot and let go.</p>
        </Show>
      </Show>
      <Show when={props.isStart ? undefined : props.node}>
        {(node) => {
          const sources = () => props.graph.nodes.filter((each) => (each.kind === "portal" && each.exit === node().id) || outletsOf(each).some((outlet) => outlet.target === node().id));
          const people = () => props.presence.filter(({ subject, id }) => subject === "node" && id === node().id);
          return (
            <div class="space-y-4">
              <div class="flex items-center gap-1.5">
                <span class="inline-flex flex-1 items-center gap-2 font-mono text-sm tracking-wider uppercase" style={{ color: KINDS[node().kind].color }}>
                  <KindIcon kind={node().kind} class="h-4 w-4" />
                  {KINDS[node().kind].label}
                </span>
                <PresenceAvatars people={people()} />
                <button type="button" class={BUTTON} title="Playtest from here" onClick={() => props.onPlayFrom(node().id)}><Play class="h-3.5 w-3.5" /> Test</button>
                <Show when={props.canWrite}>
                  <Show when={node().kind === "portal" || node().kind === "exit"}>
                    <button type="button" class={BUTTON} title="Turn it back into a link" aria-label="Turn it back into a link" onClick={() => props.onClosePortal(node().id)}><Spline class="h-3.5 w-3.5" /></button>
                  </Show>
                  <Show when={node().kind === "stack"}>
                    <button type="button" class={BUTTON} title="Take the Stack apart" aria-label="Take the Stack apart" onClick={() => props.onCut(node().id)}><Ungroup class="h-3.5 w-3.5" /></button>
                  </Show>
                  <Show when={node().kind !== "exit"}><button type="button" class={BUTTON} title="Duplicate" aria-label="Duplicate" onClick={() => props.onDuplicate()}><Copy class="h-3.5 w-3.5" /></button></Show>
                  <button type="button" class={`${BUTTON} hover:text-vermilion-400`} title="Delete" aria-label="Delete" onClick={() => props.onDelete()}><Trash2 class="h-3.5 w-3.5" /></button>
                </Show>
              </div>
              <Show when={node().kind !== "portal"}>
                {field({ subject: "node", id: node().id, field: "name" }, (
                  <input
                    type="text" aria-label="Name" maxlength={MAX_LABEL_LENGTH} placeholder={node().kind === "exit" ? "Name, or it goes by where it leads" : "Name, just for you (optional)"}
                    value={node().name ?? ""} class={INPUT}
                    onInput={(e) => { const name = e.currentTarget.value || undefined; props.onChange(node().id, (old) => ({ ...old, name })); }}
                  />
                ))}
              </Show>
              {fields(node)}
              <div class="border-t border-bone-300/10 pt-3">
                <p class={LABEL}>Comes after</p>
                <ul class="mt-1.5 space-y-1">
                  <Show when={props.graph.start === node().id}><li class="text-sm text-brass-400">Start</li></Show>
                  <For each={sources()} keyed={(each) => each.id}>
                    {(each) => <li><button type="button" class="text-left text-sm text-bone-300 hover:text-brass-400 hover:underline pointer-coarse:min-h-11" onClick={() => props.onSelect(each().id)}>{titleOf(each(), props.graph)}</button></li>}
                  </For>
                  <Show when={sources().length === 0 && props.graph.start !== node().id}><li class="text-sm text-bone-500">Nothing leads here</li></Show>
                </ul>
              </div>
            </div>
          );
        }}
      </Show>
      <Show when={props.canWrite && !props.node}>
        <div class="mt-6">
          <DeletedList items={props.graph.deletedNodes.map(({ node }) => ({ id: node.id, name: titleOf(node, props.graph) }))} onRestore={async (id) => props.onRestore(id)} />
        </div>
      </Show>
    </div>
  );
}

interface VoiceFieldProps extends Pick<InspectorPanelProps, "graph" | "canWrite" | "canWriteGame" | "presence" | "onPlace"> {
  /** The Node that has it. */
  ownerId: string;
  voiceId: string | null;
  /** In a Stack, where there are many. */
  isSmall: boolean;
  onPick: (voiceId: string | null) => void;
  onCreate: InspectorPanelProps["onCreateVoice"];
  onUpdate: InspectorPanelProps["onUpdateVoice"];
  onDelete: InspectorPanelProps["onDeleteVoice"];
  onRestore: InspectorPanelProps["onRestoreVoice"];
}

/** Picks a Voice. They are the Game's, so changing them doesn't take Write here. */
function VoiceField(props: VoiceFieldProps) {
  /** The id of one, or "new". */
  const [inForm, setInForm] = createSignal<string>();
  const voice = () => props.graph.voices.find(({ id }) => id === props.voiceId);
  return (
    <div class="space-y-2">
      <div class={`flex items-center ${props.isSmall ? "gap-2" : "gap-3"}`}>
        <Portrait voice={voice()} size={props.isSmall ? "sm" : "md"} />
        <div class={`min-w-0 flex-1 ${props.isSmall ? "flex flex-row-reverse items-center gap-2" : ""}`}>
          <div class="flex items-center gap-3">
            <Show when={!props.isSmall}><span class={`${LABEL} flex-1`}>Voice</span></Show>
            <Show when={props.canWriteGame}>
              <Show when={voice() && !voice()!.deleted}>
                <PresenceAvatars people={props.presence.filter(({ subject, id }) => subject === "voice" && id === props.voiceId)} />
                <button type="button" class="font-mono text-sm text-bone-300 hover:text-brass-400 pointer-coarse:min-h-11" aria-label="Edit Voice" onClick={() => setInForm(props.voiceId!)}>Edit</button>
              </Show>
              <button type="button" class="inline-flex items-center gap-1 font-mono text-sm text-brass-400 hover:underline pointer-coarse:min-h-11" aria-label="New Voice" onClick={() => setInForm("new")}><UserPlus class="h-3 w-3" /> New</button>
            </Show>
          </div>
          <PresenceField
            place={{ subject: "node", id: props.ownerId, field: "voice" }} presence={props.presence} onPlace={props.onPlace}
            class={props.isSmall ? "min-w-0 flex-1" : "mt-1"}
          >
            <select aria-label="Voice" disabled={!props.canWrite} value={props.voiceId ?? ""} onChange={(e) => props.onPick(e.currentTarget.value || null)} class={`${INPUT} py-1`}>
              <option value="" selected={props.voiceId === null}>— No Voice —</option>
              <Show when={voice()?.deleted ? voice() : undefined}>{(gone) => <option value={gone().id} selected>{voiceLabel(gone(), props.graph.voices)} (deleted)</option>}</Show>
              <For each={usable(props.graph.voices)} keyed={(each) => each.id}>
                {(each) => <option value={each().id} selected={props.voiceId === each().id}>{voiceLabel(each(), usable(props.graph.voices))}</option>}
              </For>
            </select>
          </PresenceField>
        </div>
      </div>
      <Show when={props.canWriteGame ? inForm() : undefined} keyed>
        {(id) => (
          <>
            <VoiceForm
              voice={props.graph.voices.find((each) => each.id === id)} presence={props.presence} onPlace={props.onPlace}
              onCreate={async (voice) => {
                const created = await props.onCreate(voice);
                if (created && props.canWrite) props.onPick(created);
              }}
              onUpdate={props.onUpdate} onDelete={props.onDelete} onClose={() => setInForm(undefined)}
            />
            <DeletedList items={props.graph.voices.filter((each) => each.deleted).map((each) => ({ id: each.id, name: voiceLabel(each, props.graph.voices) }))} onRestore={props.onRestore} />
          </>
        )}
      </Show>
    </div>
  );
}
