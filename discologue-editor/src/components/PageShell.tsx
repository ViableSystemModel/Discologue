import type { JSX } from "@solidjs/web";
import { BookOpen, FolderPlus, MessageSquarePlus, Users } from "@lucide/solid";
import { AuthControls } from "./AuthControls";

type PageShellProps = {
  active?: "editor" | "games" | "teams" | "conversations" | "login" | "signup";
  eyebrow?: string;
  title: string;
  subtitle?: string;
  children: JSX.Element;
};

export function PageShell(props: PageShellProps) {
  const navClass = (key: PageShellProps["active"]) =>
    `inline-flex h-8 items-center gap-1.5 rounded-[2px] border px-2.5 font-mono text-xs transition ${
      props.active === key
        ? "border-brass-400/65 bg-brass-500/20 text-brass-400"
        : "border-transparent text-bone-300 hover:border-bone-300/20 hover:bg-ink-850 hover:text-bone-100"
    }`;

  return (
    <div class="flex h-screen w-screen flex-col overflow-hidden bg-ink-950 text-bone-100">
      <header class="z-30 flex h-14 shrink-0 items-center justify-between gap-4 border-b border-bone-300/14 bg-ink-900/95 px-4 backdrop-blur">
        <div class="flex min-w-0 items-center gap-3">
          <a href="/" class="flex shrink-0 items-center gap-2 transition hover:opacity-85">
            <span class="flex h-6 w-6 items-center justify-center rounded-[2px] border border-brass-400/50 bg-brass-500/15 font-serif text-sm font-semibold text-brass-400">
              D
            </span>
            <span class="hidden font-mono text-sm font-semibold tracking-[0.18em] text-bone-200 uppercase sm:inline">
              Discologue
            </span>
          </a>

          <span class="h-4 w-px bg-bone-300/20" />

          <nav aria-label="Workspace navigation" class="flex items-center gap-1 overflow-x-auto">
            <a href="/editor" class={navClass("editor")}>
              <BookOpen class="h-3.5 w-3.5" />
              <span class="hidden sm:inline">Editor</span>
            </a>
            <a href="/games/new" class={navClass("games")}>
              <FolderPlus class="h-3.5 w-3.5" />
              <span class="hidden sm:inline">New Game</span>
            </a>
            <a href="/teams/new" class={navClass("teams")}>
              <Users class="h-3.5 w-3.5" />
              <span class="hidden sm:inline">New Team</span>
            </a>
            <a href="/conversations/new" class={navClass("conversations")}>
              <MessageSquarePlus class="h-3.5 w-3.5" />
              <span class="hidden sm:inline">New Conversation</span>
            </a>
          </nav>
        </div>

        <AuthControls />
      </header>

      <main class="graph-canvas-bg min-h-0 flex-1 overflow-y-auto px-4 py-10">
        <div class="mx-auto flex w-full max-w-2xl flex-col gap-6">
          <div class="flex flex-col gap-1.5">
            {props.eyebrow && (
              <p class="font-mono text-xs tracking-[0.16em] text-brass-400 uppercase">
                {props.eyebrow}
              </p>
            )}
            <h1 class="font-serif text-3xl font-medium tracking-tight text-bone-100">
              {props.title}
            </h1>
            {props.subtitle && (
              <p class="text-sm text-bone-300">{props.subtitle}</p>
            )}
          </div>
          {props.children}
        </div>
      </main>
    </div>
  );
}
