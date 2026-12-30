import { createMemo, For, Show } from "solid-js";
import { Database, X } from "@lucide/solid";
import {
  type LockMutation, type References, type StateMutation, type VariableMutation, coerceValue, createId, getAllowedMutationOps, usable,
} from "~/domain/schema";
import { ReferenceSelect } from "./ReferenceSelect";

interface MutationEditorProps {
  mutations: ReadonlyArray<StateMutation>;
  known: References;
  onChange: (update: (mutations: ReadonlyArray<StateMutation>) => ReadonlyArray<StateMutation>) => void;
}

/** The State Mutations of a Response Option, or of an outcome of its Skill Check. */
export function MutationEditor(props: MutationEditorProps) {
  /** What a new one begins with, for as long as there's anything to change. */
  const first = createMemo((): Omit<VariableMutation, "id"> | Omit<LockMutation, "id"> | undefined => {
    const [variable] = usable([...props.known.variables.values()]);
    if (variable) return { variableId: variable.id, op: "set", value: variable.defaultValue };
    const [check] = usable([...props.known.checks.values()]);
    return check && { checkId: check.id, op: "lock" };
  });

  const add = () => {
    const change = first();
    if (change) props.onChange((mutations) => [...mutations, { id: createId("mut"), ...change }]);
  };
  const replace = (next: StateMutation) =>
    props.onChange((mutations) => mutations.map((each) => (each.id === next.id ? next : each)));
  const remove = (id: string) => props.onChange((mutations) => mutations.filter((each) => each.id !== id));

  return (
    <div class="space-y-1.5">
      <div class="flex items-center justify-between">
        <span class="inline-flex items-center gap-1 font-mono text-sm text-intellect-400 uppercase">
          <Database class="h-3 w-3" />
          State Mutations
        </span>
        <button
          type="button"
          class="font-mono text-sm text-intellect-400 hover:underline disabled:opacity-40"
          disabled={!first()}
          onClick={add}
        >
          + state or lock
        </button>
      </div>

      <For each={props.mutations} keyed={(mutation) => mutation.id}>
        {(mut) => {
          const lock = () => { const each = mut(); return "checkId" in each ? each : undefined; };
          const change = () => { const each = mut(); return "checkId" in each ? undefined : each; };
          const picked = () => {
            const each = mut();
            if ("checkId" in each) return { checkId: each.checkId };
            return each.variableId === null ? null : { variableId: each.variableId };
          };

          return (
            // On a narrow screen, names would be cut off without a line of their own.
            <div class="flex items-center justify-end gap-1 max-[720px]:flex-wrap">
              <ReferenceSelect
                known={props.known}
                value={picked()}
                onPickVariable={(next) => {
                  const nextOps = getAllowedMutationOps(next.type);
                  const { op, value } = change() ?? { op: "set", value: next.defaultValue };
                  const nextOp = nextOps.includes(op) ? op : nextOps[0];
                  replace({
                    id: mut().id,
                    variableId: next.id,
                    op: nextOp,
                    value: nextOp === "increment" ? 1 : nextOp === "toggle" ? true : coerceValue(value, next),
                  });
                }}
                onPickCheck={({ id }) => replace({ id: mut().id, checkId: id, op: lock()?.op ?? "lock" })}
                class="min-w-0 flex-1 max-[720px]:basis-full rounded-[2px] border border-intellect-400/25 bg-ink-900 px-1.5 py-1 font-mono text-sm text-bone-100 outline-none focus:border-intellect-400"
              />

              <Show when={change()}>{(change) => <ValueChange change={change()} known={props.known} onChange={replace} />}</Show>
              <Show when={lock()}>
                {(lock) => (
                  <select
                    aria-label="What it does to the Skill Check"
                    value={lock().op}
                    onChange={(e) => replace({ ...lock(), op: e.currentTarget.value as LockMutation["op"] })}
                    class="max-[720px]:flex-1 rounded-[2px] border border-bone-300/15 bg-ink-900 px-1 py-1 font-mono text-sm text-bone-200 outline-none"
                  >
                    <option value="lock" selected={lock().op === "lock"}>lock</option>
                    <option value="unlock" selected={lock().op === "unlock"}>unlock</option>
                  </select>
                )}
              </Show>

              <button
                type="button"
                class="shrink-0 p-0.5 text-bone-400 hover:text-vermilion-400"
                aria-label="Remove state mutation" onClick={() => remove(mut().id)}
              >
                <X class="h-3 w-3" />
              </button>
            </div>
          );
        }}
      </For>
    </div>
  );
}

/** How the value of a State Variable changes. */
function ValueChange(props: { change: VariableMutation; known: References; onChange: (next: VariableMutation) => void }) {
  const mut = () => props.change;
  const def = () => props.known.variables.get(mut().variableId ?? "");
  const allowedOps = () =>
    def()
      ? getAllowedMutationOps(def()!.type)
      : (["set", "increment", "toggle"] as const);
  const update = (patch: Partial<VariableMutation>) => props.onChange({ ...mut(), ...patch });

  return (
    <>
      <select
        aria-label="How it changes"
        value={mut().op}
        onChange={(e) => {
          const op = e.currentTarget.value as VariableMutation["op"];
          update({ op, value: op === "increment" ? 1 : op === "toggle" ? true : def()?.defaultValue ?? mut().value });
        }}
        class="rounded-[2px] border border-bone-300/15 bg-ink-900 px-1 py-1 font-mono text-sm text-bone-200 outline-none"
      >
        <For each={allowedOps()}>
          {(op) => (
            <option value={op} selected={mut().op === op}>
              {op === "set" ? "=" : op === "increment" ? "+=" : "!"}
            </option>
          )}
        </For>
      </select>

      <Show when={mut().op !== "toggle"}>
        <Show
          when={def()?.type === "boolean" && mut().op === "set"}
          fallback={
            <Show
              when={
                def()?.type === "enum" &&
                mut().op === "set" &&
                (def()?.enumValues?.length ?? 0) > 0
              }
              fallback={
                <input
                  type={
                    def()?.type === "number" || mut().op === "increment"
                      ? "number"
                      : "text"
                  }
                  value={String(mut().value)}
                  onInput={(e) => {
                    const raw = e.currentTarget.value;
                    const val =
                      mut().op === "increment"
                        ? Number(raw) || 0
                        : def()
                          ? coerceValue(raw, def()!)
                          : raw;
                    update({ value: val });
                  }}
                  class="w-24 max-[720px]:flex-1 rounded-[2px] border border-bone-300/15 bg-ink-900 px-1.5 py-1 font-mono text-sm text-bone-100 outline-none"
                />
              }
            >
              <select
                value={String(mut().value)}
                onChange={(e) =>
                  update({
                    value: e.currentTarget.value,
                  })
                }
                class="max-w-[128px] rounded-[2px] border border-psyche-400/35 bg-ink-900 px-1 py-1 font-mono text-sm text-bone-100 outline-none"
              >
                <Show when={!def()?.enumValues?.includes(String(mut().value))}>
                  <option value={String(mut().value)} selected>{String(mut().value)} (removed)</option>
                </Show>
                <For each={def()?.enumValues ?? []}>
                  {(val) => (
                    <option
                      value={val}
                      selected={String(mut().value) === val}
                    >
                      {val}
                    </option>
                  )}
                </For>
              </select>
            </Show>
          }
        >
          <select
            value={String(mut().value)}
            onChange={(e) =>
              update({
                value: e.currentTarget.value === "true",
              })
            }
            class="w-[78px] rounded-[2px] border border-intellect-400/35 bg-ink-900 px-1 py-1 font-mono text-sm text-bone-100 outline-none"
          >
            <option value="true" selected={mut().value === true}>
              true
            </option>
            <option value="false" selected={mut().value === false}>
              false
            </option>
          </select>
        </Show>
      </Show>
    </>
  );
}
