import { createMemo, For, Show } from "solid-js";
import { Filter, FolderPlus, Plus, Trash2, X } from "@lucide/solid";
import {
  type CheckExpr,
  type CheckOutcome,
  type CompareExpr,
  type CompareOp,
  type ConditionExpr,
  type GroupExpr,
  type References,
  type StateVariable,
  CHECK_OUTCOME_LABELS,
  COMPARE_OP_LABELS,
  STATE_TYPE_META,
  MAX_LABEL_LENGTH,
  coerceValue,
  createCheckRule,
  createCompareRule,
  createGroupRule,
  formatCondition,
  getAllowedCompareOps,
  usable,
} from "~/domain/schema";
import { ReferenceSelect } from "./ReferenceSelect";

interface ConditionBuilderProps {
  condition: ConditionExpr | undefined;
  known: References;
  onChange: (next: ConditionExpr | undefined) => void;
}

interface GroupEditorProps {
  group: GroupExpr;
  depth: number;
  known: References;
  onUpdate: (next: GroupExpr) => void;
  onRemove?: () => void;
}

/** One comparison, of a State Variable or of the latest result of a Check. */
function RuleRow(props: {
  rule: CompareExpr | CheckExpr;
  known: References;
  onUpdate: (next: CompareExpr | CheckExpr) => void;
  onRemove: () => void;
}) {
  const compare = () => (props.rule.kind === "compare" ? props.rule : undefined);
  const check = () => (props.rule.kind === "check" ? props.rule : undefined);
  const picked = () => {
    const { rule } = props;
    if (rule.kind === "check") return { checkId: rule.checkId };
    return rule.variableId === null ? null : { variableId: rule.variableId };
  };

  const pickVariable = (next: StateVariable) => {
    const rule = compare() ?? createCompareRule(next);
    const nextOps = getAllowedCompareOps(next.type);
    props.onUpdate({
      ...rule,
      variableId: next.id,
      op: nextOps.includes(rule.op) ? rule.op : nextOps[0],
      value: coerceValue(rule.value, next),
    });
  };

  return (
    // On a narrow screen, names would be cut off without a line of their own.
    <div class="flex items-center justify-end gap-1 max-[720px]:flex-wrap">
      <ReferenceSelect
        known={props.known}
        value={picked()}
        onPickVariable={pickVariable}
        onPickCheck={({ id }) => props.onUpdate({ ...(check() ?? createCheckRule(id)), checkId: id })}
        class="min-w-0 flex-1 max-[720px]:basis-full rounded-[2px] border border-violet-400/30 bg-ink-950 px-2 py-1 font-mono text-sm text-bone-100 outline-none focus:border-violet-400"
      />

      <Show when={compare()}>{(rule) => <Comparison rule={rule()} known={props.known} onUpdate={props.onUpdate} />}</Show>
      <Show when={check()}>
        {(rule) => (
          <select
            aria-label="Latest result"
            value={rule().result}
            onChange={(e) => props.onUpdate({ ...rule(), result: e.currentTarget.value as CheckOutcome })}
            class="max-[720px]:flex-1 rounded-[2px] border border-bone-300/20 bg-ink-950 px-1.5 py-1 font-mono text-sm text-violet-400 outline-none focus:border-violet-400"
          >
            <For each={CHECK_OUTCOMES}>
              {(result) => <option value={result} selected={rule().result === result}>{CHECK_OUTCOME_LABELS[result]}</option>}
            </For>
          </select>
        )}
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

const CHECK_OUTCOMES = ["succeeded", "failed", "notAttempted"] as const;

/** What a State Variable is compared to, and how. */
function Comparison(props: { rule: CompareExpr; known: References; onUpdate: (next: CompareExpr) => void }) {
  const def = () => props.rule.variableId === null ? undefined : props.known.variables.get(props.rule.variableId);
  const allowedOps = () =>
    def() ? getAllowedCompareOps(def()!.type) : (["eq", "neq"] as const);
  const typeMeta = () => (def() ? STATE_TYPE_META[def()!.type] : undefined);

  return (
    <>
      {/* Operator dropdown filtered by variable type */}
      <select
        aria-label="Comparison operator"
        value={props.rule.op}
        onChange={(e) =>
          props.onUpdate({ ...props.rule, op: e.currentTarget.value as CompareOp })
        }
        class="rounded-[2px] border border-bone-300/20 bg-ink-950 px-1.5 py-1 font-mono text-sm text-violet-400 outline-none focus:border-violet-400"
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
                maxlength={MAX_LABEL_LENGTH}
                type={def()?.type === "number" ? "number" : "text"}
                value={String(props.rule.value)}
                onInput={(e) => {
                  const raw = e.currentTarget.value;
                  const nextDef = def();
                  const val = nextDef ? coerceValue(raw, nextDef) : raw;
                  props.onUpdate({ ...props.rule, value: val });
                }}
                placeholder="value"
                class="w-24 max-[720px]:flex-1 rounded-[2px] border border-bone-300/20 bg-ink-950 px-2 py-1 font-mono text-sm text-bone-100 outline-none focus:border-violet-400"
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
              class="max-w-[128px] rounded-[2px] border border-violet-400/40 bg-ink-950 px-1.5 py-1 font-mono text-sm text-bone-100 outline-none focus:border-violet-400"
            >
              <Show when={!def()?.enumValues?.includes(String(props.rule.value))}>
                <option value={String(props.rule.value)} selected>{String(props.rule.value)} (removed)</option>
              </Show>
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
          class="w-[78px] rounded-[2px] border border-blue-400/40 bg-ink-950 px-1.5 py-1 font-mono text-sm text-bone-100 outline-none focus:border-blue-400"
        >
          <option value="true" selected={props.rule.value === true}>
            true
          </option>
          <option value="false" selected={props.rule.value === false}>
            false
          </option>
        </select>
      </Show>
    </>
  );
}

/** To begin with something that exists. */
function newRule(known: References): CompareExpr | CheckExpr {
  const [variable] = usable([...known.variables.values()]);
  const [check] = usable([...known.checks.values()]);
  return !variable && check ? createCheckRule(check.id) : createCompareRule(variable);
}

function GroupEditor(props: GroupEditorProps) {

  const updateRule = (idx: number, next: ConditionExpr) => {
    const nextRules = props.group.rules.map((r, i) => (i === idx ? next : r));
    props.onUpdate({ ...props.group, rules: nextRules });
  };

  const removeRule = (idx: number) => {
    const nextRules = props.group.rules.filter((_, i) => i !== idx);
    props.onUpdate({ ...props.group, rules: nextRules });
  };

  const addCompare = () => {
    props.onUpdate({ ...props.group, rules: [...props.group.rules, newRule(props.known)] });
  };

  const addSubGroup = () => {
    const nextLogic = props.group.logic === "and" ? "or" : "and";
    const sub = createGroupRule(nextLogic, [newRule(props.known)]);
    props.onUpdate({ ...props.group, rules: [...props.group.rules, sub] });
  };

  return (
    <div
      class={`space-y-1.5 rounded-[2px] border p-1.5 ${
        props.depth === 0
          ? "border-violet-400/25 bg-violet-400/[0.04]"
          : "border-bone-300/15 bg-ink-900/75"
      }`}
    >
      {/* Group header */}
      <div class="flex flex-wrap items-center justify-between gap-1.5">
        <div class="flex items-center gap-1">
          <button
            type="button"
            aria-pressed={props.group.negate ? "true" : "false"}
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

          <div class="flex overflow-hidden rounded-[2px] border border-violet-400/35 bg-ink-950">
            <button
              type="button"
              aria-pressed={(props.group.logic === "and") ? "true" : "false"}
              class={`px-2 py-0.5 font-mono text-sm font-semibold uppercase transition ${
                props.group.logic === "and"
                  ? "bg-violet-400/25 text-violet-400"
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
                  ? "bg-violet-400/25 text-violet-400"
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
            class="inline-flex items-center gap-0.5 rounded-[2px] px-1.5 py-0.5 font-mono text-sm text-violet-400 hover:bg-violet-400/15"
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
          <For each={props.group.rules} keyed={false}>
            {(rule, idx) => (
              <Show
                when={rule().kind !== "group"}
                fallback={
                  <GroupEditor
                    group={rule() as GroupExpr}
                    depth={props.depth + 1}
                    known={props.known}
                    onUpdate={(next) => updateRule(idx, next)}
                    onRemove={() => removeRule(idx)}
                  />
                }
              >
                <RuleRow
                  rule={rule() as CompareExpr | CheckExpr}
                  known={props.known}
                  onUpdate={(next) => updateRule(idx, next)}
                  onRemove={() => removeRule(idx)}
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
  const rootGroup = createMemo<GroupExpr | null>(() => {
    const cond = props.condition;
    if (!cond) return null;
    if (cond.kind === "group") return cond;
    return createGroupRule("and", [cond]);
  });

  const canCompare = createMemo(() => usable([...props.known.variables.values(), ...props.known.checks.values()]).length > 0);
  const enableCondition = () => props.onChange(createGroupRule("and", [newRule(props.known)]));

  return (
    <div class="space-y-2 border-t border-bone-300/12 pt-2.5">
      <div class="flex items-center justify-between">
        <span class="inline-flex items-center gap-1.5 font-mono text-sm font-medium text-violet-400 uppercase">
          <Filter class="h-3 w-3" />
          Condition
        </span>
        <Show
          when={rootGroup()}
          fallback={
            <button
              type="button"
              class="font-mono text-sm text-violet-400 hover:underline disabled:opacity-40"
              disabled={!canCompare()}
              title={
                canCompare()
                  ? "Add a Condition that compares a State Variable or the result of a Check"
                  : "Needs a State Variable or a Check first, as a Condition compares one of them"
              }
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
              known={props.known}
              onUpdate={(next) => {
                if (next.rules.length === 0) props.onChange(undefined);
                else props.onChange(next);
              }}
            />
            <div class="truncate rounded-[2px] bg-ink-950/85 px-2.5 py-1.5 font-mono text-sm text-violet-400"
              title={formatCondition(props.condition, props.known)}
            >
              IF {formatCondition(props.condition, props.known)}
            </div>
          </>
        )}
      </Show>
    </div>
  );
}
