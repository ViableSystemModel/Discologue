import { readableAccent } from "~/lib/theme";
import { createMemo, createSignal, For, Show } from "solid-js";
import {
  AlertTriangle,
  ChevronDown,
  Database,
  Eraser,
  Globe,
  Info,
  MessageSquare,
  Plus,
  Radio,
  RotateCcw,
  Trash2,
  User,
} from "@lucide/solid";
import {
  type GodotSignalEvent,
  type GraphDiagnostic,
  type KvPrimitive,
  type Voice,
  type StateVarScope,
  type StateVarType,
  type StateVariableDef,
  STATE_SCOPE_META,
  STATE_TYPE_META,
  coerceValueForDef,
  defaultValueForType,
  formatGdscriptEmit,
} from "~/domain/schema";
import { Portrait } from "./Portrait";

interface StateAndSignalsPanelProps {
  /** Whether the person has Write. Without it, they can still set values for their own playtest. */
  canWrite: boolean;
  stateSchema: ReadonlyArray<StateVariableDef>;
  voices: ReadonlyArray<Voice>;
  kvState: Record<string, KvPrimitive>;
  signalLog: ReadonlyArray<GodotSignalEvent>;
  diagnostics: ReadonlyArray<GraphDiagnostic>;
  onAddStateVar: (def: StateVariableDef) => void;
  onRemoveStateVar: (key: string) => void;
  onSetKv: (key: string, value: KvPrimitive) => void;
  onResetSession: () => void;
  onClearSignals: () => void;
  onSelectNode: (nodeId: string) => void;
}

export function StateAndSignalsPanel(props: StateAndSignalsPanelProps) {
  const [showAddForm, setShowAddForm] = createSignal(false);
  const [newKey, setNewKey] = createSignal("");
  const [newType, setNewType] = createSignal<StateVarType>("boolean");
  const [newScope, setNewScope] = createSignal<StateVarScope>("conversation");
  const [newVoiceId, setNewVoiceId] = createSignal("");
  const [newDefault, setNewDefault] = createSignal("false");
  const [newEnumRaw, setNewEnumRaw] = createSignal("neutral, warm, cold");
  const [stateSearch, setStateSearch] = createSignal("");
  const [collapsedCategories, setCollapsedCategories] = createSignal<Record<string, boolean>>({});

  const toggleCategory = (category: string) =>
    setCollapsedCategories((current) => ({ ...current, [category]: !current[category] }));

  const voiceMap = createMemo(() => {
    const map = new Map<string, Voice>();
    for (const s of props.voices) map.set(s.id, s);
    return map;
  });

  const grouped = createMemo(() => {
    const globalVars: StateVariableDef[] = [];
    const charVars = new Map<string, StateVariableDef[]>();
    const convVars: StateVariableDef[] = [];

    for (const def of props.stateSchema) {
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

    const matchesKey = (def: StateVariableDef) =>
      def.key.toLocaleLowerCase().includes(query);
    return {
      globalVars: grouped().globalVars.filter(matchesKey),
      convVars: grouped().convVars.filter(matchesKey),
      charGroups: grouped().charGroups.flatMap(([voiceId, vars]) => {
        const voiceName = voiceMap().get(voiceId)?.name ?? "Unassigned";
        const matchesCharacter = voiceName.toLocaleLowerCase().includes(query);
        const matchingVars = matchesCharacter ? vars : vars.filter(matchesKey);
        return matchingVars.length ? [[voiceId, matchingVars] as const] : [];
      }),
    };
  });

  const openAddForm = () => {
    setNewKey("");
    setNewType("boolean");
    setNewScope("conversation");
    setNewVoiceId(props.voices[0]?.id ?? "");
    setNewDefault("false");
    setNewEnumRaw("neutral, warm, cold");
    setShowAddForm(true);
  };

  const handleCreateVar = () => {
    const key = newKey()
      .trim()
      .replace(/\s+/g, "_")
      .replace(/[^a-zA-Z0-9_]/g, "");
    if (!key) return;
    if (props.stateSchema.some((d) => d.key === key)) return;

    const type = newType();
    const scope = newScope();
    const enumValues =
      type === "enum"
        ? newEnumRaw()
            .split(",")
            .map((v) => v.trim())
            .filter(Boolean)
        : undefined;

    const candidate: StateVariableDef = {
      key,
      type,
      scope,
      voiceId: scope === "character" ? newVoiceId() || props.voices[0]?.id : undefined,
      enumValues: type === "enum" ? (enumValues?.length ? enumValues : ["default"]) : undefined,
      defaultValue: defaultValueForType(
        type,
        type === "enum" ? (enumValues?.length ? enumValues : ["default"]) : undefined
      ),
    };

    const def: StateVariableDef = {
      ...candidate,
      defaultValue: coerceValueForDef(newDefault(), candidate),
    };

    props.onAddStateVar(def);
    setShowAddForm(false);
  };

  const renderVarRow = (def: StateVariableDef) => {
    const meta = STATE_TYPE_META[def.type];
    const currentValue = () =>
      def.key in props.kvState ? props.kvState[def.key] : def.defaultValue;

    return (
      <div class="flex items-center gap-2 px-3 py-2">
        <div class="min-w-0 flex-1">
          <div class="flex items-center gap-1.5">
            <span class="truncate font-mono text-sm text-bone-100">{def.key}</span>
            <span
              class="shrink-0 rounded-[2px] border px-1.5 py-[1px] font-mono text-sm uppercase"
              style={{
                color: meta.color,
                background: meta.bg,
                "border-color": meta.border,
              }}
            >
              {meta.short}
            </span>
          </div>
          <Show when={def.description}>
            <p class="truncate text-sm text-bone-400" title={def.description}>
              {def.description}
            </p>
          </Show>
        </div>

        <Show
          when={def.type === "boolean"}
          fallback={
            <Show
              when={def.type === "enum" && (def.enumValues?.length ?? 0) > 0}
              fallback={
                <input
                  aria-label={`${def.key} value`}
                  type={def.type === "number" ? "number" : "text"}
                  value={String(currentValue())}
                  onInput={(e) =>
                    props.onSetKv(def.key, coerceValueForDef(e.currentTarget.value, def))
                  }
                  placeholder={def.type === "string" ? '""' : "0"}
                  class="w-24 shrink-0 rounded-[2px] border border-bone-300/20 bg-ink-900 px-2 py-1 text-right font-mono text-sm text-bone-100 outline-none focus:border-intellect-400"
                />
              }
            >
              <select
                aria-label={`${def.key} value`}
                value={String(currentValue())}
                onChange={(e) => props.onSetKv(def.key, e.currentTarget.value)}
                class="max-w-[136px] shrink-0 rounded-[2px] border border-psyche-400/40 bg-ink-900 px-2 py-1 font-mono text-sm text-psyche-400 outline-none focus:border-psyche-400"
              >
                <For each={def.enumValues ?? []}>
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
            aria-label={`Toggle ${def.key} (currently ${String(currentValue() === true)})`}
            aria-pressed={(currentValue() === true) ? "true" : "false"}
            class={`w-20 shrink-0 rounded-[2px] border px-2 py-1 font-mono text-sm transition ${
              currentValue() === true
                ? "border-intellect-400/55 bg-intellect-400/20 text-intellect-400"
                : "border-bone-400/25 bg-ink-900 text-bone-300"
            }`}
            onClick={() => props.onSetKv(def.key, !(currentValue() === true))}
          >
            {String(currentValue() === true)}
          </button>
        </Show>

        <Show when={props.canWrite}>
          <button
            type="button"
            class="shrink-0 rounded-[2px] p-1 text-bone-400 hover:bg-ink-800 hover:text-vermilion-400"
            title={`Delete state variable "${def.key}"`}
            aria-label={`Delete state variable ${def.key}`}
            onClick={() => props.onRemoveStateVar(def.key)}
          >
            <Trash2 class="h-3.5 w-3.5" />
          </button>
        </Show>
      </div>
    );
  };

  return (
    <div class="flex h-full flex-col overflow-y-auto px-4 pt-3.5 pb-10 space-y-5">
      {/* Typed & Scoped State Registry */}
      <section class="space-y-3">
        <div class="flex items-center justify-between gap-2">
          <div class="flex items-center gap-1.5">
            <Database class="h-4 w-4 text-intellect-400" />
            <h3 class="font-mono text-sm font-medium tracking-[0.1em] text-bone-100 uppercase">
              Typed State
            </h3>
            <span class="rounded-[2px] bg-ink-800 px-1.5 py-0.5 font-mono text-sm text-bone-300">
              {props.stateSchema.length}
            </span>
          </div>
          <div class="flex items-center gap-2">
            <button
              type="button"
              class="inline-flex items-center gap-1 font-mono text-sm text-bone-300 hover:text-brass-400"
              onClick={() => props.onResetSession()}
              title="Reset runtime values to schema defaults"
            >
              <RotateCcw class="h-3.5 w-3.5" />
              Reset
            </button>
            <Show when={props.canWrite}>
              <button
                type="button"
                class="inline-flex items-center gap-1 rounded-[2px] border border-intellect-400/45 bg-intellect-400/15 px-2 py-0.5 font-mono text-sm text-intellect-400 hover:bg-intellect-400/25"
                onClick={openAddForm}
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

        {/* Add Typed & Scoped Variable Form */}
        <Show when={props.canWrite && showAddForm()}>
          <div class="space-y-2.5 rounded-[2px] border border-intellect-400/35 bg-ink-850 p-3">
            <div class="flex items-center justify-between">
              <span class="font-mono text-sm font-medium tracking-wider text-intellect-400 uppercase">
                New State Variable
              </span>
              <button
                type="button"
                class="font-mono text-sm text-bone-300 hover:text-bone-100"
                onClick={() => setShowAddForm(false)}
              >
                cancel
              </button>
            </div>

            <div class="grid grid-cols-2 gap-1.5">
              <input
                type="text"
                aria-label="Variable key"
                value={newKey()}
                onInput={(e) => setNewKey(e.currentTarget.value)}
                placeholder="variable_key"
                class="rounded-[2px] border border-bone-300/20 bg-ink-950 px-2 py-1 font-mono text-sm text-bone-100 outline-none focus:border-intellect-400"
              />
              <select
                aria-label="Variable type"
                value={newType()}
                onChange={(e) => {
                  const t = e.currentTarget.value as StateVarType;
                  setNewType(t);
                  setNewDefault(String(defaultValueForType(t, ["neutral"])));
                }}
                class="rounded-[2px] border border-bone-300/20 bg-ink-950 px-2 py-1 font-mono text-sm text-bone-100 outline-none focus:border-intellect-400"
              >
                <option value="boolean" selected={newType() === "boolean"}>
                  boolean
                </option>
                <option value="number" selected={newType() === "number"}>
                  number
                </option>
                <option value="string" selected={newType() === "string"}>
                  string
                </option>
                <option value="enum" selected={newType() === "enum"}>
                  enum
                </option>
              </select>
            </div>

            {/* Scope Picker */}
            <div class="grid grid-cols-3 gap-1">
              {(["global", "character", "conversation"] as const).map((scope) => {
                const sm = STATE_SCOPE_META[scope];
                return (
                  <button
                    type="button"
                    aria-pressed={(newScope() === scope) ? "true" : "false"}
                    class={`rounded-[2px] border py-1 font-mono text-sm uppercase transition ${
                      newScope() === scope
                        ? "text-bone-100"
                        : "border-bone-300/20 bg-ink-950 text-bone-400 hover:text-bone-200"
                    }`}
                    style={
                      newScope() === scope
                        ? {
                            background: sm.bg,
                            "border-color": sm.border,
                            color: sm.color,
                          }
                        : undefined
                    }
                    onClick={() => setNewScope(scope)}
                  >
                    {sm.label}
                  </button>
                );
              })}
            </div>

            {/* Character picker when scope === character */}
            <Show when={newScope() === "character"}>
              <select
                aria-label="Character owner"
                value={newVoiceId()}
                onChange={(e) => setNewVoiceId(e.currentTarget.value)}
                class="w-full rounded-[2px] border border-psyche-400/40 bg-ink-950 px-2 py-1 font-mono text-sm text-bone-100 outline-none"
              >
                <For each={props.voices}>
                  {(spk) => (
                    <option value={spk.id} selected={newVoiceId() === spk.id}>
                      Owner: {spk.name}
                    </option>
                  )}
                </For>
              </select>
            </Show>

            {/* Enum allowed values */}
            <Show when={newType() === "enum"}>
              <input
                type="text"
                aria-label="Allowed enum values"
                value={newEnumRaw()}
                onInput={(e) => setNewEnumRaw(e.currentTarget.value)}
                placeholder="comma-separated values (e.g. calm, tense, hostile)"
                class="w-full rounded-[2px] border border-psyche-400/35 bg-ink-950 px-2 py-1 font-mono text-sm text-bone-100 outline-none"
              />
            </Show>

            {/* Default value + Add */}
            <div class="flex items-center gap-1.5">
              <span class="font-mono text-sm text-bone-300 uppercase">Default</span>
              <Show
                when={newType() === "boolean"}
                fallback={
                  <input
                    aria-label="Default value"
                    type={newType() === "number" ? "number" : "text"}
                    value={newDefault()}
                    onInput={(e) => setNewDefault(e.currentTarget.value)}
                    class="min-w-0 flex-1 rounded-[2px] border border-bone-300/20 bg-ink-950 px-2 py-1 font-mono text-sm text-bone-100 outline-none"
                  />
                }
              >
                <select
                  aria-label="Default boolean value"
                  value={newDefault()}
                  onChange={(e) => setNewDefault(e.currentTarget.value)}
                  class="flex-1 rounded-[2px] border border-bone-300/20 bg-ink-950 px-2 py-1 font-mono text-sm text-bone-100 outline-none"
                >
                  <option value="true">true</option>
                  <option value="false">false</option>
                </select>
              </Show>
              <button
                type="button"
                class="rounded-[2px] bg-intellect-400/25 px-3 py-1 font-mono text-sm font-medium text-intellect-400 hover:bg-intellect-400/35"
                onClick={handleCreateVar}
              >
                Create
              </button>
            </div>
          </div>
        </Show>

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
              <For each={filteredGrouped().globalVars}>{renderVarRow}</For>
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
                          style={{ color: readableAccent(spk()?.accent ?? "#b89bf0") }}
                        >
                          {spk()?.name ?? "Unassigned"}
                        </span>
                      </div>
                      <div class="divide-y divide-bone-300/12">
                        <For each={vars()}>{renderVarRow}</For>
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
          <div class="overflow-hidden rounded-[2px] border border-intellect-400/25 bg-ink-950/75 divide-y divide-bone-300/12">
            <Show
              when={filteredGrouped().convVars.length > 0}
              fallback={
                <p class="px-3 py-2.5 font-mono text-sm text-bone-400">
                  No conversation-local variables
                </p>
              }
            >
              <For each={filteredGrouped().convVars}>{renderVarRow}</For>
            </Show>
          </div>
          </Show>
        </div>
      </section>

      {/* Godot Signal Bus Log */}
      <section class="space-y-2.5 border-t border-bone-300/12 pt-4">
        <div class="flex items-center justify-between">
          <div class="flex items-center gap-1.5">
            <Radio class="h-4 w-4 text-brass-400" />
            <h3 class="font-mono text-sm font-medium tracking-[0.1em] text-bone-100 uppercase">
              Godot Signal Bus
            </h3>
            <span class="rounded-[2px] bg-ink-800 px-1.5 py-0.5 font-mono text-sm text-brass-400">
              {props.signalLog.length}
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
          when={props.signalLog.length > 0}
          fallback={
            <div class="rounded-[2px] border border-dashed border-bone-300/20 bg-ink-950/50 px-3 py-4 text-center font-mono text-sm text-bone-400">
              No signals emitted yet.
              <br />
              <span>Choose options in Playtest mode to fire them.</span>
            </div>
          }
        >
          <div class="space-y-2">
            <For each={props.signalLog}>
              {(evt) => (
                <div class="rounded-[2px] border border-brass-400/25 bg-ink-950/90 p-2.5 space-y-1.5">
                  <div class="flex items-center justify-between gap-2">
                    <span class="truncate font-mono text-sm font-medium text-brass-400">
                      {evt.signalName}
                    </span>
                    <span class="shrink-0 font-mono text-sm text-bone-400">
                      {evt.timestamp}
                    </span>
                  </div>
                  <code class="block overflow-x-auto rounded-[2px] bg-ink-900 px-2 py-1 font-mono text-sm text-bone-200">
                    {formatGdscriptEmit(evt.signalName, evt.payload)}
                  </code>
                  <div class="truncate font-mono text-sm text-bone-400">
                    from {evt.sourceNodeId} · "{evt.sourceOptionText.slice(0, 34)}"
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
            <For each={props.diagnostics}>
              {(diag) => (
                <button
                  type="button"
                  class={`flex w-full items-start gap-2 rounded-[2px] border px-3 py-2 text-left transition hover:brightness-110 ${
                    diag.severity === "error"
                      ? "border-vermilion-400/45 bg-vermilion-500/12 text-vermilion-400"
                      : diag.severity === "warning"
                        ? "border-brass-400/40 bg-brass-500/12 text-brass-400"
                        : "border-bone-400/25 bg-ink-950/75 text-bone-200"
                  }`}
                  onClick={() => diag.nodeId && props.onSelectNode(diag.nodeId)}
                >
                  <Show
                    when={diag.severity !== "info"}
                    fallback={<Info class="mt-0.5 h-4 w-4 shrink-0" />}
                  >
                    <AlertTriangle class="mt-0.5 h-4 w-4 shrink-0" />
                  </Show>
                  <span class="text-sm leading-[1.45]">{diag.message}</span>
                </button>
              )}
            </For>
          </div>
        </Show>
      </section>
    </div>
  );
}
