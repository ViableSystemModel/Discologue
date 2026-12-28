import { useLocation } from "@solidjs/router";

export function SignedOutNotice(props: { action: string }) {
  const location = useLocation();
  const next = () => `?next=${encodeURIComponent(location.pathname + location.search)}`;
  return (
    <div class="flex flex-col gap-4 rounded-[2px] border border-brass-400/35 bg-ink-900/90 p-6">
      <div class="flex flex-col gap-1">
        <p class="font-mono text-xs tracking-[0.14em] text-brass-400 uppercase">
          Authentication required
        </p>
        <p class="text-sm text-bone-200">
          Log in or create an account to {props.action}.
        </p>
      </div>
      <div class="flex flex-wrap gap-2">
        <a
          href={`/login${next()}`}
          class="inline-flex h-9 items-center rounded-[2px] border border-bone-300/25 bg-ink-850 px-4 font-mono text-xs text-bone-100 transition hover:border-brass-400/60"
        >
          Log in
        </a>
        <a
          href={`/signup${next()}`}
          class="inline-flex h-9 items-center rounded-[2px] border border-brass-400/65 bg-brass-500/20 px-4 font-mono text-xs font-medium text-brass-400 transition hover:bg-brass-500/30"
        >
          Sign up
        </a>
      </div>
    </div>
  );
}
