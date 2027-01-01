import type { Flow } from "./model";

/** Typing in the same field within this time is undone together. */
const BURST_MS = 1000;
const MAX_STEPS = 200;

/** A flow that one person works on, with everything they can undo. */
export function createSketch(initial: Flow, changed: (flow: Flow) => void) {
  let flow = initial;
  let past: Flow[] = [];
  let future: Flow[] = [];
  let last = { field: "", at: 0 };
  const show = (next: Flow) => {
    flow = next;
    changed(flow);
  };
  return {
    /** With a field, it's typing in that one. */
    change: (update: (flow: Flow) => Flow, field = "") => {
      const next = update(flow);
      if (next === flow) return;
      const now = Date.now();
      if (!field || field !== last.field || now - last.at > BURST_MS) past = [...past.slice(1 - MAX_STEPS), flow];
      last = { field, at: now };
      future = [];
      show(next);
    },
    undo: () => {
      const before = past.pop();
      if (!before) return;
      future.push(flow);
      last = { field: "", at: 0 };
      show(before);
    },
    redo: () => {
      const after = future.pop();
      if (!after) return;
      past.push(flow);
      last = { field: "", at: 0 };
      show(after);
    },
    canUndo: () => past.length > 0,
    canRedo: () => future.length > 0,
  };
}

/** From a file or the browser's storage. Undefined when it's something else. */
export function readFlow(json: string): Flow | undefined {
  try {
    const flow: Partial<Flow> | null = JSON.parse(json);
    const isFlow = flow?.flowVersion === 1 && [flow.nodes, flow.voices, flow.stateVariables].every(Array.isArray);
    return isFlow ? (flow as Flow) : undefined;
  } catch {
    return undefined;
  }
}
