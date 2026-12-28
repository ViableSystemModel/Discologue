import { createMemo, For, Show } from "solid-js";
import { Filter, FolderPlus, Plus, Trash2, X } from "@lucide/solid";
import {
  type CompareExpr,
  type CompareOp,
  type ConditionExpr,
  type GroupExpr,
  type Voice,
  type StateVariableDef,
  COMPARE_OP_LABELS,
  STATE_TYPE_META,
  coerceValueForDef,
  createCompareRule,
  createGroupRule,
  createId,
  formatCondition,
  getAllowedCompareOps,
} from "~/domain/schema";
import { StateVariableSelect } from "./StateVariableSelect";

interface ConditionBuilderProps {
  condition: ConditionExpr | undefined;
  stateSchema: ReadonlyArray<StateVariableDef>;
  voices: ReadonlyArray<Voice>;
  onChange: (next: ConditionExpr | undefined) => void;
}

interface GroupEditorProps {
  group: GroupExpr;
  depth: number;
  stateSchema: ReadonlyArray<StateVariableDef>;
  voices: ReadonlyArray<Voice>;
  schemaMap: ReadonlyMap<string, StateVariableDef>;
  onUpdate: (next: GroupExpr) => void;
  onRemove?: () => void;
}

function CompareRow(props: {
  rule: CompareExpr;
  stateSchema: ReadonlyArray<StateVariableDef>;
  voices: ReadonlyArray<Voice>;
  schemaMap: ReadonlyMap<string, StateVariableDef>;
  onUpdate: (next: CompareExpr) => void;
  onRemove: () => void;
}) {
  const def = () => props.schemaMap.get(props.rule.key);
  const allowedOps = () =>
    def() ? getAllowedCompareOps(def()!.type) : (["eq", "neq"] as const);
  const typeMeta = () => (def() ? STATE_TYPE_META[def()!.type] : undefined);

  const handleKeyChange = (nextKey: string) => {
    const nextDef = props.schemaMap.get(nextKey);
    if (!nextDef) {
      props.onUpdate({ ...props.rule, key: nextKey });
      return;
    }
    const nextOps = getAllowedCompareOps(nextDef.type);
    const nextOp = nextOps.includes(props.rule.op) ? props.rule.op : nextOps[0];
    const nextValue = coerceValueForDef(props.rule.value, nextDef);
    props.onUpdate({ ...props.rule, key: nextKey, op: nextOp, value: nextValue });
  };

  return (
    <div class="flex items-center gap-1">
      <StateVariableSelect
        stateSchema={props.stateSchema}
        voices={props.voices}
        value={props.rule.key}
        onChange={handleKeyChange}
        class="min-w-0 flex-1 rounded-[2px] border border-psyche-400/30 bg-ink-950 px-2 py-1 font-mono text-sm text-bone-100 outline-none focus:border-psyche-400"
      />

      {/* Operator dropdown filtered by variable type */}
      <select
        aria-label="Comparison operator"
        value={props.rule.op}
        onChange={(e) =>
          props.onUpdate({ ...props.rule, op: e.currentTarget.value as CompareOp })
        }
        class="rounded-[2px] border border-bone-300/20 bg-ink-950 px-1.5 py-1 font-mono text-sm text-psyche-400 outline-none focus:border-psyche-400"
      >
        <For each={allowedOps()}>
          {(op) => (
            <option value={op} selected={props.rule.op === op}>
              {COMPARE_OP_LABELS[op]}
            </option>
          )}
        </For>
      </select>

      {/* Type-appropriate value editor */}
      <Show
        when={def()?.type === "boolean"}
        fallback={
          <Show
            when={def()?.type === "enum" && (def()?.enumValues?.length ?? 0) > 0}
            fallback={
              <input
                aria-label="Comparison value"
                type={def()?.type === "number" ? "number" : "text"}
                value={String(props.rule.value)}
                onInput={(e) => {
                  const raw = e.currentTarget.value;
                  const nextDef = def();
                  const val = nextDef ? coerceValueForDef(raw, nextDef) : raw;
                  props.onUpdate({ ...props.rule, value: val });
                }}
                placeholder="value"
                class="w-24 rounded-[2px] border border-bone-300/20 bg-ink-950 px-2 py-1 font-mono text-sm text-bone-100 outline-none focus:border-psyche-400"
                style={{
                  "border-color": typeMeta()?.border,
                }}
              />
            }
          >
            <select
              aria-label="Enum value"
              value={String(props.rule.value)}
              onChange={(e) =>
                props.onUpdate({ ...props.rule, value: e.currentTarget.value })
              }
              class="max-w-[128px] rounded-[2px] border border-psyche-400/40 bg-ink-950 px-1.5 py-1 font-mono text-sm text-bone-100 outline-none focus:border-psyche-400"
            >
              <For each={def()?.enumValues ?? []}>
                {(opt) => (
                  <option value={opt} selected={String(props.rule.value) === opt}>
                    {opt}
                  </option>
                )}
              </For>
            </select>
          </Show>
        }
      >
        <select
          aria-label="Boolean value"
          value={String(props.rule.value)}
          onChange={(e) =>
            props.onUpdate({
              ...props.rule,
              value: e.currentTarget.value === "true",
            })
          }
          class="w-[78px] rounded-[2px] border border-intellect-400/40 bg-ink-950 px-1.5 py-1 font-mono text-sm text-bone-100 outline-none focus:border-intellect-400"
        >
          <option value="true" selected={props.rule.value === true}>
            true
          </option>
          <option value="false" selected={props.rule.value === false}>
            false
          </option>
        </select>
      </Show>

      <button
        type="button"
        class="shrink-0 rounded-[2px] p-1 text-bone-400 hover:bg-ink-800 hover:text-vermilion-400"
        title="Remove rule"
        aria-label="Remove condition rule"
        onClick={() => props.onRemove()}
      >
        <X class="h-3.5 w-3.5" />
      </button>
    </div>
  );
}

function GroupEditor(props: GroupEditorProps) {
  const defaultDef = () => props.stateSchema[0];

  const updateRule = (idx: number, next: ConditionExpr) => {
    const nextRules = props.group.rules.map((r, i) => (i === idx ? next : r));
    props.onUpdate({ ...props.group, rules: nextRules });
  };

  const removeRule = (idx: number) => {
    const nextRules = props.group.rules.filter((_, i) => i !== idx);
    props.onUpdate({ ...props.group, rules: nextRules });
  };

  const addCompare = () => {
    const rule = createCompareRule(defaultDef(), createId);
    props.onUpdate({ ...props.group, rules: [...props.group.rules, rule] });
  };

  const addSubGroup = () => {
    const nextLogic = props.group.logic === "and" ? "or" : "and";
    const sub = createGroupRule(nextLogic, [createCompareRule(defaultDef(), createId)], createId);
    props.onUpdate({ ...props.group, rules: [...props.group.rules, sub] });
  };

  return (
    <div
      class={`space-y-1.5 rounded-[2px] border p-1.5 ${
        props.depth === 0
          ? "border-psyche-400/25 bg-psyche-400/[0.04]"
          : "border-bone-300/15 bg-ink-900/75"
      }`}
    >
      {/* Group header */}
      <div class="flex flex-wrap items-center justify-between gap-1.5">
        <div class="flex items-center gap-1">
          <button
            type="button"
            aria-pressed={(Boolean(props.group.negate)) ? "true" : "false"}
            class={`rounded-[2px] border px-2 py-0.5 font-mono text-sm font-semibold tracking-wider uppercase transition ${
              props.group.negate
                ? "border-vermilion-400/60 bg-vermilion-500/22 text-vermilion-400"
                : "border-bone-300/20 bg-ink-950 text-bone-400 hover:text-bone-200"
            }`}
            title="Toggle NOT negation for this group"
            onClick={() => props.onUpdate({ ...props.group, negate: !props.group.negate })}
          >
            NOT
          </button>

          <div class="flex overflow-hidden rounded-[2px] border border-psyche-400/35 bg-ink-950">
            <button
              type="button"
              aria-pressed={(props.group.logic === "and") ? "true" : "false"}
              class={`px-2 py-0.5 font-mono text-sm font-semibold uppercase transition ${
                props.group.logic === "and"
                  ? "bg-psyche-400/25 text-psyche-400"
                  : "text-bone-400 hover:text-bone-200"
              }`}
              onClick={() => props.onUpdate({ ...props.group, logic: "and" })}
            >
              AND
            </button>
            <button
              type="button"
              aria-pressed={(props.group.logic === "or") ? "true" : "false"}
              class={`px-2 py-0.5 font-mono text-sm font-semibold uppercase transition ${
                props.group.logic === "or"
                  ? "bg-psyche-400/25 text-psyche-400"
                  : "text-bone-400 hover:text-bone-200"
              }`}
              onClick={() => props.onUpdate({ ...props.group, logic: "or" })}
            >
              OR
            </button>
          </div>
        </div>

        <div class="flex items-center gap-1">
          <button
            type="button"
            class="inline-flex items-center gap-0.5 rounded-[2px] px-1.5 py-0.5 font-mono text-sm text-psyche-400 hover:bg-psyche-400/15"
            onClick={addCompare}
            title="Add comparison rule"
          >
            <Plus class="h-3 w-3" />
            rule
          </button>
          <Show when={props.depth < 2}>
            <button
              type="button"
              class="inline-flex items-center gap-0.5 rounded-[2px] px-1.5 py-0.5 font-mono text-sm text-bone-300 hover:bg-bone-300/12"
              onClick={addSubGroup}
              title="Add nested AND/OR group"
            >
              <FolderPlus class="h-3 w-3" />
              group
            </button>
          </Show>
          <Show when={props.onRemove}>
            <button
              type="button"
              class="rounded-[2px] p-1 text-bone-400 hover:bg-ink-800 hover:text-vermilion-400"
              title="Remove condition group"
              aria-label="Remove condition group"
              onClick={() => props.onRemove?.()}
            >
              <Trash2 class="h-3.5 w-3.5" />
            </button>
          </Show>
        </div>
      </div>

      {/* Group children */}
      <Show
        when={props.group.rules.length > 0}
        fallback={
          <div class="px-1 py-1 font-mono text-sm text-bone-400 italic">
            Empty group ({props.group.negate ? "always false" : "always true"})
          </div>
        }
      >
        <div class="space-y-1.5">
          <For each={props.group.rules}>
            {(rule, idx) => (
              <Show
                when={rule.kind === "compare"}
                fallback={
                  <GroupEditor
                    group={rule as GroupExpr}
                    depth={props.depth + 1}
                    stateSchema={props.stateSchema}
                    voices={props.voices}
                    schemaMap={props.schemaMap}
                    onUpdate={(next) => updateRule(idx(), next)}
                    onRemove={() => removeRule(idx())}
                  />
                }
              >
                <CompareRow
                  rule={rule as CompareExpr}
                  stateSchema={props.stateSchema}
                  voices={props.voices}
                  schemaMap={props.schemaMap}
                  onUpdate={(next) => updateRule(idx(), next)}
                  onRemove={() => removeRule(idx())}
                />
              </Show>
            )}
          </For>
        </div>
      </Show>
    </div>
  );
}

export function ConditionBuilder(props: ConditionBuilderProps) {
  const schemaMap = createMemo(() => {
    const map = new Map<string, StateVariableDef>();
    for (const def of props.stateSchema) map.set(def.key, def);
    return map;
  });

  const rootGroup = createMemo<GroupExpr | null>(() => {
    const cond = props.condition;
    if (!cond) return null;
    if (cond.kind === "group") return cond;
    return createGroupRule("and", [cond], createId);
  });

  const enableCondition = () => {
    const firstDef = props.stateSchema[0];
    props.onChange(
      createGroupRule("and", [createCompareRule(firstDef, createId)], createId)
    );
  };

  return (
    <div class="space-y-2 border-t border-bone-300/12 pt-2.5">
      <div class="flex items-center justify-between">
        <span class="inline-flex items-center gap-1.5 font-mono text-sm font-medium text-psyche-400 uppercase">
          <Filter class="h-3 w-3" />
          Display Condition
        </span>
        <Show
          when={rootGroup()}
          fallback={
            <button
              type="button"
              class="font-mono text-sm text-psyche-400 hover:underline disabled:opacity-40"
              disabled={props.stateSchema.length === 0}
              onClick={enableCondition}
            >
              + if
            </button>
          }
        >
          <button
            type="button"
            class="font-mono text-sm text-bone-300 hover:text-vermilion-400"
            onClick={() => props.onChange(undefined)}
          >
            clear
          </button>
        </Show>
      </div>

      <Show when={rootGroup()}>
        {(group) => (
          <>
            <GroupEditor
              group={group()}
              depth={0}
              stateSchema={props.stateSchema}
              voices={props.voices}
              schemaMap={schemaMap()}
              onUpdate={(next) => {
                if (next.rules.length === 0) props.onChange(undefined);
                else props.onChange(next);
              }}
            />
            <div class="truncate rounded-[2px] bg-ink-950/85 px-2.5 py-1.5 font-mono text-sm text-psyche-400"
              title={formatCondition(props.condition)}
            >
              IF {formatCondition(props.condition)}
            </div>
          </>
        )}
      </Show>
    </div>
  );
}
