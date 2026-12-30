import { readableAccent } from "~/lib/theme";
import { createMemo, createSignal, For, Show } from "solid-js";
import {
  AlertTriangle,
  ChevronDown,
  Database,
  Dices,
  Eraser,
  Globe,
  Info,
  MessageSquare,
  Pencil,
  Plus,
  Radio,
  RotateCcw,
  Trash2,
  User,
} from "@lucide/solid";
import {
  type ConversationGraph,
  type GraphDiagnostic,
  type StateValue,
  type StateVariable,
  type Voice,
  STATE_TYPE_META,
  buildVariableMap,
  checksOf,
  coerceValue,
  formatGdscriptEmit,
  usable,
} from "~/domain/schema";
import type { EmittedSignal, State } from "~/playtest/rules";
import type { NewStateVariable, Place, Presence, StateVariableChange } from "~/backend/conversation";
import { createTask } from "~/lib/task";
import { CheckList } from "./CheckList";
import { ConversationIdentifier } from "./ConversationIdentifier";
import { DeletedList } from "./DeletedList";
import { Portrait } from "./Portrait";
import { PresenceAvatars } from "./PresenceAvatars";
import { StateVariableForm } from "./StateVariableForm";
import { ErrorNote } from "./StatusNote";

interface StateAndSignalsPanelProps {
  /** Whether the person has Write. Without it, they can still set values for their own playtest. */
  canWrite: boolean;
  /** Whether they have Write on one of the Game's Teams, which lets them change what it shares. */
  canWriteGame: boolean;
  /** The Conversation's own. */
  identifier: string;
  onSetIdentifier: (identifier: string) => Promise<void>;
  graph: Pick<ConversationGraph, "stateVariables" | "voices" | "nodes">;
  /** As it is in the playtest. */
  state: State;
  signals: ReadonlyArray<EmittedSignal>;
  diagnostics: ReadonlyArray<GraphDiagnostic>;
  presence: ReadonlyArray<Presence>;
  onPlace: (place: Place | undefined) => void;
  onCreateVariable: (variable: NewStateVariable) => Promise<void>;
  onUpdateVariable: (variableId: string, change: StateVariableChange) => Promise<void>;
  onDeleteVariable: (variableId: string) => Promise<void>;
  onRestoreVariable: (variableId: string) => Promise<void>;
  onSetValue: (variableId: string, value: StateValue) => void;
  onSetLocked: (checkId: string, locked: boolean) => void;
  onResetValues: () => void;
  onClearSignals: () => void;
  onSelectNode: (nodeId: string) => void;
}

const timeOfDay = (time: number) =>
  new Date(time).toLocaleTimeString([], { hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit" });

export function StateAndSignalsPanel(props: StateAndSignalsPanelProps) {
  /** A State Variable's id, or "new". */
  const [inForm, setInForm] = createSignal<string>();
  const deletion = createTask();
  const [stateSearch, setStateSearch] = createSignal("");
  const [collapsedCategories, setCollapsedCategories] = createSignal<Record<string, boolean>>({});

  const toggleCategory = (category: string) =>
    setCollapsedCategories((current) => ({ ...current, [category]: !current[category] }));

  const voiceMap = createMemo(() => {
    const map = new Map<string, Voice>();
    for (const s of props.graph.voices) map.set(s.id, s);
    return map;
  });

  const mayChange = (variable: StateVariable) =>
    variable.scope === "conversation" ? props.canWrite : props.canWriteGame;

  /** Those that went away with their Voice come back with it. */
  const restorable = createMemo(() => {
    const labels = buildVariableMap(props.graph);
    return props.graph.stateVariables
      .filter((variable) => variable.deleted === "itself" && mayChange(variable))
      .filter((variable) => variable.voiceId === undefined || !voiceMap().get(variable.voiceId)?.deleted)
      .map(({ id }) => ({ id, name: labels.get(id)!.label }));
  });

  const grouped = createMemo(() => {
    const globalVars: StateVariable[] = [];
    const charVars = new Map<string, StateVariable[]>();
    const convVars: StateVariable[] = [];

    for (const def of usable(props.graph.stateVariables)) {
      if (def.scope === "global") {
        globalVars.push(def);
      } else if (def.scope === "character") {
        const spkId = def.voiceId ?? "__unassigned__";
        const list = charVars.get(spkId) ?? [];
        list.push(def);
        charVars.set(spkId, list);
      } else {
        convVars.push(def);
      }
    }

    return {
      globalVars,
      charGroups: Array.from(charVars.entries()),
      convVars,
    };
  });

  const filteredGrouped = createMemo(() => {
    const query = stateSearch().trim().toLocaleLowerCase();
    if (!query) return grouped();

    const matchesKey = (def: StateVariable) =>
      def.name.toLocaleLowerCase().includes(query);
    return {
      globalVars: grouped().globalVars.filter(matchesKey),
      convVars: grouped().convVars.filter(matchesKey),
      charGroups: grouped().charGroups.flatMap(([voiceId, vars]) => {
        const voice = voiceMap().get(voiceId);
        const matchesCharacter = [voice?.name ?? "Unassigned", voice?.identifier ?? ""]
          .some((each) => each.toLocaleLowerCase().includes(query));
        const matchingVars = matchesCharacter ? vars : vars.filter(matchesKey);
        return matchingVars.length ? [[voiceId, matchingVars] as const] : [];
      }),
    };
  });

  const form = (variable: () => StateVariable | undefined) => (
    <StateVariableForm
      variable={variable()}
      voices={usable(props.graph.voices)}
      canWrite={props.canWrite}
      presence={props.presence}
      onPlace={props.onPlace}
      onCreate={props.onCreateVariable}
      onUpdate={props.onUpdateVariable}
      onClose={() => setInForm(undefined)}
    />
  );

  const renderVarRow = (def: () => StateVariable) => {
    const meta = () => STATE_TYPE_META[def().type];
    const currentValue = () =>
      props.state.values[def().id] ?? def().defaultValue;

    return (
      <>
      <div class="flex items-center gap-2 px-3 py-2">
        <div class="min-w-0 flex-1">
          <div class="flex items-center gap-1.5">
            <span class="truncate font-mono text-sm text-bone-100">{def().name}</span>
            <span
              class="shrink-0 rounded-[2px] border px-1.5 py-[1px] font-mono text-sm uppercase"
              style={{
                color: meta().color,
                background: meta().bg,
                "border-color": meta().border,
              }}
            >
              {meta().short}
            </span>
            <Show when={def().autoReset}>
              <span
                class="shrink-0 rounded-[2px] border border-bone-300/25 px-1.5 py-[1px] font-mono text-sm text-bone-300"
                title="Returns to its default each time the Conversation starts"
              >
                auto-reset
              </span>
            </Show>
            <PresenceAvatars
              people={props.presence.filter((each) => each.subject === "stateVariable" && each.id === def().id)}
            />
          </div>
          <Show when={def().description}>
            <p class="truncate text-sm text-bone-400" title={def().description}>
              {def().description}
            </p>
          </Show>
        </div>

        <Show
          when={def().type === "boolean"}
          fallback={
            <Show
              when={def().type === "enum" && (def().enumValues?.length ?? 0) > 0}
              fallback={
                <input
                  aria-label={`${def().name} value`}
                  type={def().type === "number" ? "number" : "text"}
                  value={String(currentValue())}
                  onInput={(e) =>
                    props.onSetValue(def().id, coerceValue(e.currentTarget.value, def()))
                  }
                  placeholder={def().type === "string" ? '""' : "0"}
                  class="w-24 shrink-0 rounded-[2px] border border-bone-300/20 bg-ink-900 px-2 py-1 text-right font-mono text-sm text-bone-100 outline-none focus:border-intellect-400"
                />
              }
            >
              <select
                aria-label={`${def().name} value`}
                value={String(currentValue())}
                onChange={(e) => props.onSetValue(def().id, e.currentTarget.value)}
                class="max-w-[136px] shrink-0 rounded-[2px] border border-psyche-400/40 bg-ink-900 px-2 py-1 font-mono text-sm text-psyche-400 outline-none focus:border-psyche-400"
              >
                <For each={def().enumValues ?? []}>
                  {(opt) => (
                    <option value={opt} selected={String(currentValue()) === opt}>
                      {opt}
                    </option>
                  )}
                </For>
              </select>
            </Show>
          }
        >
          <button
            type="button"
            aria-label={`Toggle ${def().name} (currently ${String(currentValue() === true)})`}
            aria-pressed={(currentValue() === true) ? "true" : "false"}
            class={`w-20 shrink-0 rounded-[2px] border px-2 py-1 font-mono text-sm transition ${
              currentValue() === true
                ? "border-intellect-400/55 bg-intellect-400/20 text-intellect-400"
                : "border-bone-400/25 bg-ink-900 text-bone-300"
            }`}
            onClick={() => props.onSetValue(def().id, !(currentValue() === true))}
          >
            {String(currentValue() === true)}
          </button>
        </Show>

        <Show when={mayChange(def())}>
          <button
            type="button"
            class="shrink-0 rounded-[2px] p-1 text-bone-400 hover:bg-ink-800 hover:text-intellect-400"
            title={`Edit "${def().name}"`}
            aria-label={`Edit State Variable ${def().name}`}
            onClick={() => setInForm(def().id)}
          >
            <Pencil class="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            class="shrink-0 rounded-[2px] p-1 text-bone-400 hover:bg-ink-800 hover:text-vermilion-400"
            title={`Delete "${def().name}". What uses it keeps it, marked as deleted, and you can restore it.`}
            aria-label={`Delete State Variable ${def().name}`}
            disabled={deletion.busy()}
            onClick={() => void deletion.run(() => props.onDeleteVariable(def().id), "Deleted.")}
          >
            <Trash2 class="h-3.5 w-3.5" />
          </button>
        </Show>
      </div>
      <Show when={mayChange(def()) && inForm() === def().id}>
        <div class="p-1.5">{form(def)}</div>
      </Show>
      </>
    );
  };

  return (
    <div data-own-undo class="flex h-full flex-col overflow-y-auto px-4 pt-3.5 pb-10 space-y-5">
      {/* Typed & Scoped State Registry */}
      <section class="space-y-3">
        <div class="flex items-center justify-between gap-2">
          <div class="flex items-center gap-1.5">
            <Database class="h-4 w-4 text-intellect-400" />
            <h3 class="font-mono text-sm font-medium tracking-[0.1em] text-bone-100 uppercase">
              Typed State
            </h3>
            <span class="rounded-[2px] bg-ink-800 px-1.5 py-0.5 font-mono text-sm text-bone-300">
              {usable(props.graph.stateVariables).length}
            </span>
          </div>
          <div class="flex items-center gap-2">
            <button
              type="button"
              class="inline-flex items-center gap-1 font-mono text-sm text-bone-300 hover:text-brass-400"
              onClick={() => props.onResetValues()}
              title="Put every value in the playtest back at its default, and forget the results and Check Locks of Skill Checks"
            >
              <RotateCcw class="h-3.5 w-3.5" />
              Reset
            </button>
            <Show when={props.canWriteGame}>
              <button
                type="button"
                class="inline-flex items-center gap-1 rounded-[2px] border border-intellect-400/45 bg-intellect-400/15 px-2 py-0.5 font-mono text-sm text-intellect-400 hover:bg-intellect-400/25"
                aria-label="New State Variable"
                onClick={() => setInForm("new")}
              >
                <Plus class="h-3 w-3" />
                Var
              </button>
            </Show>
          </div>
        </div>

        <input
          type="search"
          aria-label="Search states"
          placeholder="Search states or characters…"
          value={stateSearch()}
          onInput={(e) => setStateSearch(e.currentTarget.value)}
          class="w-full rounded-[2px] border border-bone-300/20 bg-ink-950 px-2.5 py-1.5 font-mono text-sm text-bone-100 outline-none placeholder:text-bone-500 focus:border-intellect-400"
        />

        <Show when={props.canWriteGame && inForm() === "new"}>{form(() => undefined)}</Show>
        <ErrorNote message={deletion.status()?.kind === "error" ? deletion.status()!.text : ""} />

        {/* Global Scope */}
        <div class="space-y-1.5">
          <button type="button" aria-expanded={collapsedCategories().global ? "false" : "true"} onClick={() => toggleCategory("global")} class="flex w-full items-center gap-1.5 text-left font-mono text-sm tracking-wider text-brass-400 uppercase">
            <ChevronDown class={`h-3.5 w-3.5 transition-transform ${collapsedCategories().global ? "-rotate-90" : ""}`} />
            <Globe class="h-3.5 w-3.5" /> Global
            <span class="text-bone-400">({grouped().globalVars.length})</span>
          </button>
          <Show when={!collapsedCategories().global}>
          <div class="overflow-hidden rounded-[2px] border border-brass-400/25 bg-ink-950/75 divide-y divide-bone-300/12">
            <Show
              when={filteredGrouped().globalVars.length > 0}
              fallback={
                <p class="px-3 py-2.5 font-mono text-sm text-bone-400">No global variables</p>
              }
            >
              <For each={filteredGrouped().globalVars} keyed={(variable) => variable.id}>{renderVarRow}</For>
            </Show>
          </div>
          </Show>
        </div>

        {/* Character Scope */}
        <div class="space-y-1.5">
          <button type="button" aria-expanded={collapsedCategories().character ? "false" : "true"} onClick={() => toggleCategory("character")} class="flex w-full items-center gap-1.5 text-left font-mono text-sm tracking-wider text-psyche-400 uppercase">
            <ChevronDown class={`h-3.5 w-3.5 transition-transform ${collapsedCategories().character ? "-rotate-90" : ""}`} />
            <User class="h-3.5 w-3.5" /> Character
          </button>
          <Show when={!collapsedCategories().character}>
          <Show
            when={filteredGrouped().charGroups.length > 0}
            fallback={
              <div class="rounded-[2px] border border-bone-300/15 bg-ink-950/60 px-3 py-2.5 font-mono text-sm text-bone-400">
                No character-scoped variables
              </div>
            }
          >
            <div class="space-y-2">
              <For each={filteredGrouped().charGroups.map(([spkId]) => spkId)}>
                {(spkId) => {
                  const vars = () =>
                    filteredGrouped().charGroups.find(([id]) => id === spkId)?.[1] ?? [];
                  const spk = () => voiceMap().get(spkId);
                  return (
                    <div class="overflow-hidden rounded-[2px] border border-psyche-400/25 bg-ink-950/75">
                      <div class="flex items-center gap-2 border-b border-bone-300/12 bg-ink-900/75 px-3 py-1.5">
                        <Portrait voice={spk()} size="sm" class="!h-6 !w-6" />
                        <span
                          class="text-sm font-semibold tracking-wider uppercase"
                          style={{ color: readableAccent(spk()?.color ?? "#b89bf0") }}
                        >
                          {spk()?.name ?? "Unassigned"}
                        </span>
                        <span class="truncate font-mono text-sm text-bone-400" title="What game code calls this Voice">
                          {spk()?.identifier}
                        </span>
                      </div>
                      <div class="divide-y divide-bone-300/12">
                        <For each={vars()} keyed={(variable) => variable.id}>{renderVarRow}</For>
                      </div>
                    </div>
                  );
                }}
              </For>
            </div>
          </Show>
          </Show>
        </div>

        {/* Conversation Scope */}
        <div class="space-y-1.5">
          <button type="button" aria-expanded={collapsedCategories().conversation ? "false" : "true"} onClick={() => toggleCategory("conversation")} class="flex w-full items-center gap-1.5 text-left font-mono text-sm tracking-wider text-intellect-400 uppercase">
            <ChevronDown class={`h-3.5 w-3.5 transition-transform ${collapsedCategories().conversation ? "-rotate-90" : ""}`} />
            <MessageSquare class="h-3.5 w-3.5" /> Conversation
            <span class="text-bone-400">({grouped().convVars.length})</span>
          </button>
          <Show when={!collapsedCategories().conversation}>
          <ConversationIdentifier identifier={props.identifier} canWrite={props.canWrite} onChange={props.onSetIdentifier} />
          <div class="overflow-hidden rounded-[2px] border border-intellect-400/25 bg-ink-950/75 divide-y divide-bone-300/12">
            <Show
              when={filteredGrouped().convVars.length > 0}
              fallback={
                <p class="px-3 py-2.5 font-mono text-sm text-bone-400">
                  No conversation-local variables
                </p>
              }
            >
              <For each={filteredGrouped().convVars} keyed={(variable) => variable.id}>{renderVarRow}</For>
            </Show>
          </div>
          </Show>
        </div>
        <DeletedList items={restorable()} onRestore={props.onRestoreVariable} />
      </section>

      <Show when={checksOf(props.graph.nodes).length > 0}>
        <section class="space-y-2.5 border-t border-bone-300/12 pt-4">
          <div class="flex items-center gap-1.5">
            <Dices class="h-4 w-4 text-bone-200" />
            <h3 class="font-mono text-sm font-medium tracking-[0.1em] text-bone-100 uppercase">Skill Checks</h3>
            <span class="rounded-[2px] bg-ink-800 px-1.5 py-0.5 font-mono text-sm text-bone-300">
              {checksOf(props.graph.nodes).length}
            </span>
          </div>
          <div class="overflow-hidden rounded-[2px] border border-bone-300/20 bg-ink-950/75">
            <CheckList graph={props.graph} state={props.state} onSetLocked={props.onSetLocked} />
          </div>
        </section>
      </Show>

      {/* Godot Signal Bus Log */}
      <section class="space-y-2.5 border-t border-bone-300/12 pt-4">
        <div class="flex items-center justify-between">
          <div class="flex items-center gap-1.5">
            <Radio class="h-4 w-4 text-brass-400" />
            <h3 class="font-mono text-sm font-medium tracking-[0.1em] text-bone-100 uppercase">
              Godot Signal Bus
            </h3>
            <span class="rounded-[2px] bg-ink-800 px-1.5 py-0.5 font-mono text-sm text-brass-400">
              {props.signals.length}
            </span>
          </div>
          <button
            type="button"
            class="inline-flex items-center gap-1 font-mono text-sm text-bone-300 hover:text-bone-100"
            onClick={() => props.onClearSignals()}
          >
            <Eraser class="h-3.5 w-3.5" />
            Clear
          </button>
        </div>

        <Show
          when={props.signals.length > 0}
          fallback={
            <div class="rounded-[2px] border border-dashed border-bone-300/20 bg-ink-950/50 px-3 py-4 text-center font-mono text-sm text-bone-400">
              No signals emitted yet.
              <br />
              <span>Choose options in Playtest mode to fire them.</span>
            </div>
          }
        >
          <div class="space-y-2">
            <For each={props.signals} keyed={(signal) => signal.id}>
              {(signal) => (
                <div class="rounded-[2px] border border-brass-400/25 bg-ink-950/90 p-2.5 space-y-1.5">
                  <div class="flex items-center justify-between gap-2">
                    <span class="truncate font-mono text-sm font-medium text-brass-400">
                      {signal().name}
                    </span>
                    <span class="shrink-0 font-mono text-sm text-bone-400">
                      {timeOfDay(signal().time)}
                    </span>
                  </div>
                  <code class="block overflow-x-auto rounded-[2px] bg-ink-900 px-2 py-1 font-mono text-sm text-bone-200">
                    {formatGdscriptEmit(signal().name, signal().payload)}
                  </code>
                  <div class="truncate font-mono text-sm text-bone-400">
                    from "{(signal().from || "Continue…").slice(0, 34)}"
                  </div>
                </div>
              )}
            </For>
          </div>
        </Show>
      </section>

      {/* Effect GraphValidator Diagnostics */}
      <section class="space-y-2 border-t border-bone-300/12 pt-4">
        <div class="flex items-center gap-1.5">
          <AlertTriangle class="h-4 w-4 text-bone-200" />
          <h3 class="font-mono text-sm font-medium tracking-[0.1em] text-bone-100 uppercase">
            Graph Diagnostics
          </h3>
          <span class="rounded-[2px] bg-ink-800 px-1.5 py-0.5 font-mono text-sm text-bone-300">
            Effect
          </span>
        </div>

        <Show
          when={props.diagnostics.length > 0}
          fallback={
            <div class="rounded-[2px] border px-3 py-2.5 font-mono text-sm" style={{ color: "var(--valid-fg)", background: "var(--valid-bg)", "border-color": "var(--valid-border)" }}>
              All passages, conditions, typed states & signals valid.
            </div>
          }
        >
          <div class="space-y-1.5">
            <For each={props.diagnostics} keyed={(diag) => diag.id}>
              {(diag) => (
                <button
                  type="button"
                  class={`flex w-full items-start gap-2 rounded-[2px] border px-3 py-2 text-left transition hover:brightness-110 ${
                    diag().severity === "error"
                      ? "border-vermilion-400/45 bg-vermilion-500/12 text-vermilion-400"
                      : diag().severity === "warning"
                        ? "border-brass-400/40 bg-brass-500/12 text-brass-400"
                        : "border-bone-400/25 bg-ink-950/75 text-bone-200"
                  }`}
                  onClick={() => {
                    const { nodeId } = diag();
                    if (nodeId) props.onSelectNode(nodeId);
                  }}
                >
                  <Show
                    when={diag().severity !== "info"}
                    fallback={<Info class="mt-0.5 h-4 w-4 shrink-0" />}
                  >
                    <AlertTriangle class="mt-0.5 h-4 w-4 shrink-0" />
                  </Show>
                  <span class="text-sm leading-[1.45]">{diag().message}</span>
                </button>
              )}
            </For>
          </div>
        </Show>
      </section>
    </div>
  );
}
