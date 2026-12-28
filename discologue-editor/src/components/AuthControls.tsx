import { ClerkLoaded, ClerkLoading, Show as ClerkShow, UserButton } from "clerk-solidjs";

export function AuthControls() {
  return (
    <div class="flex shrink-0 items-center gap-1.5">
      <ClerkLoading>
        <span class="inline-flex h-8 w-16 items-center justify-center rounded-[2px] border border-bone-300/15 bg-ink-950/50 font-mono text-xs text-bone-400">
          …
        </span>
      </ClerkLoading>
      <ClerkLoaded>
        <ClerkShow when="signed-in">
          <div class="flex h-8 items-center justify-center pl-1">
            <UserButton />
          </div>
        </ClerkShow>
        <ClerkShow when="signed-out">
          <a
            href="/login"
            class="inline-flex h-8 items-center rounded-[2px] border border-bone-300/20 bg-ink-850 px-2.5 font-mono text-xs text-bone-100 transition hover:border-brass-400/60"
          >
            Log in
          </a>
          <a
            href="/signup"
            class="inline-flex h-8 items-center rounded-[2px] border border-brass-400/60 bg-brass-500/20 px-2.5 font-mono text-xs font-medium text-brass-400 transition hover:bg-brass-500/30"
          >
            Sign up
          </a>
        </ClerkShow>
      </ClerkLoaded>
    </div>
  );
}
