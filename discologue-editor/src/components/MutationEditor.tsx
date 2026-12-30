import { createMemo, For, Show } from "solid-js";
import { Database, X } from "@lucide/solid";
import {
  type StateMutation, type VariableMap, coerceValue, createId, getAllowedMutationOps, usable,
} from "~/domain/schema";
import { StateVariableSelect } from "./StateVariableSelect";

interface MutationEditorProps {
  mutations: ReadonlyArray<StateMutation>;
  variables: VariableMap;
  onChange: (update: (mutations: ReadonlyArray<StateMutation>) => ReadonlyArray<StateMutation>) => void;
}

/** The State Mutations of a Response Option, or of an outcome of its Skill Check. */
export function MutationEditor(props: MutationEditorProps) {
  const firstVariable = createMemo(() => usable([...props.variables.values()])[0]);

  const add = () => {
    const variable = firstVariable();
    if (!variable) return;
    const mutation: StateMutation = { id: createId("mut"), variableId: variable.id, op: "set", value: variable.defaultValue };
    props.onChange((mutations) => [...mutations, mutation]);
  };
  const update = (id: string, patch: Partial<StateMutation>) =>
    props.onChange((mutations) => mutations.map((each) => (each.id === id ? { ...each, ...patch } : each)));
  const remove = (id: string) => props.onChange((mutations) => mutations.filter((each) => each.id !== id));

  return (
    <div class="space-y-1.5">
      <div class="flex items-center justify-between">
        <span class="inline-flex items-center gap-1 font-mono text-sm text-intellect-400 uppercase">
          <Database class="h-3 w-3" />
          Set State (Typed)
        </span>
        <button
          type="button"
          class="font-mono text-sm text-intellect-400 hover:underline disabled:opacity-40"
          disabled={!firstVariable()}
          onClick={add}
        >
          + state
        </button>
      </div>

      <For each={props.mutations} keyed={(mutation) => mutation.id}>
        {(mut) => {
          const def = () => props.variables.get(mut().variableId ?? "");
          const allowedOps = () =>
            def()
              ? getAllowedMutationOps(def()!.type)
              : (["set", "increment", "toggle"] as const);

          return (
            <div class="flex items-center gap-1">
              <StateVariableSelect
                variables={props.variables}
                value={mut().variableId}
                onChange={(next) => {
                  const nextOps = getAllowedMutationOps(next.type);
                  const nextOp = nextOps.includes(mut().op) ? mut().op : nextOps[0];
                  update(mut().id, {
                    variableId: next.id,
                    op: nextOp,
                    value:
                      nextOp === "increment"
                        ? 1
                        : nextOp === "toggle"
                          ? true
                          : coerceValue(mut().value, next),
                  });
                }}
                class="min-w-0 flex-1 rounded-[2px] border border-intellect-400/25 bg-ink-900 px-1.5 py-1 font-mono text-sm text-bone-100 outline-none focus:border-intellect-400"
              />

              <select
                value={mut().op}
                onChange={(e) => {
                  const op = e.currentTarget.value as StateMutation["op"];
                  const curDef = def();
                  update(mut().id, {
                    op,
                    value:
                      op === "increment"
                        ? 1
                        : op === "toggle"
                          ? true
                          : curDef
                            ? curDef.defaultValue
                            : mut().value,
                  });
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
                            update(mut().id, { value: val });
                          }}
                          class="w-24 rounded-[2px] border border-bone-300/15 bg-ink-900 px-1.5 py-1 font-mono text-sm text-bone-100 outline-none"
                        />
                      }
                    >
                      <select
                        value={String(mut().value)}
                        onChange={(e) =>
                          update(mut().id, {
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
                      update(mut().id, {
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
