import { createSignal } from "solid-js";
import { report } from "~/errors/errors";

export type TaskStatus = { kind: "error" | "success"; text: string };

/** Something the person asked for: whether it's still going, and how it went. */
export function createTask() {
  const [busy, setBusy] = createSignal(false);
  const [status, setStatus] = createSignal<TaskStatus | null>(null);
  return {
    busy,
    status,
    clear: () => setStatus(null),
    fail: (text: string) => setStatus({ kind: "error", text }),
    /** Resolves to whether it worked. */
    run: async (work: () => Promise<void>, success: string) => {
      setBusy(true);
      setStatus(null);
      try {
        await work();
        setStatus({ kind: "success", text: success });
        return true;
      } catch (error) {
        report(error);
        setStatus({ kind: "error", text: error instanceof Error ? error.message : String(error) });
        return false;
      } finally {
        setBusy(false);
      }
    },
  };
}
