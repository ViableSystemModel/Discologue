import type { JSX } from "@solidjs/web";
import { Errored } from "solid-js";

/** Shows a way to go on when something inside it can't be drawn. */
export function ErrorBoundary(props: { children: JSX.Element }) {
  return <Errored fallback={<ErrorPage />}>{props.children}</Errored>;
}

function ErrorPage() {
  return (
    <main class="flex h-dvh w-screen items-center justify-center bg-ink-950 p-4 text-bone-100">
      <div role="alert" class="flex max-w-md flex-col gap-4 rounded-[2px] border border-bone-300/18 bg-ink-900/90 p-6 shadow-xl">
        <h1 class="font-serif text-2xl font-medium">Something went wrong</h1>
        <p class="text-sm text-bone-300">
          Discologue can’t show this page anymore. Reload it to go on. Your very last changes may not have been saved.
        </p>
        <button
          type="button"
          onClick={() => window.location.reload()}
          class="h-9 w-fit rounded-[2px] border border-brass-400/65 bg-brass-500/20 px-4 font-mono text-xs font-medium text-brass-400 transition hover:bg-brass-500/30"
        >
          Reload
        </button>
      </div>
    </main>
  );
}
