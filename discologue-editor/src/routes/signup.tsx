import { createMemo } from "solid-js";
import { useLocation } from "@solidjs/router";
import { SignUp } from "clerk-solidjs";
import { PageShell } from "~/components/PageShell";

function safeNextUrl(search: string): string {
  const next = new URLSearchParams(search).get("next") ?? "";
  return next.startsWith("/") && !next.startsWith("//") ? next : "/";
}

export default function SignUpPage() {
  const location = useLocation();
  const redirectUrl = createMemo(() => safeNextUrl(location.search));
  const signInUrl = createMemo(() =>
    redirectUrl() === "/" ? "/login" : `/login?next=${encodeURIComponent(redirectUrl())}`,
  );

  return (
    <PageShell
      active="signup"
      eyebrow="Account"
      title="Create a Discologue account"
      subtitle="Register to start creating games, teams, and branching dialogue."
    >
      <div class="flex flex-col items-center justify-center rounded-[2px] border border-bone-300/18 bg-ink-900/90 p-6 shadow-xl">
        <SignUp
          routing="hash"
          signInUrl={signInUrl()}
          forceRedirectUrl={redirectUrl()}
          fallbackRedirectUrl={redirectUrl()}
          fallback={
            <p class="py-8 font-mono text-xs text-bone-400">Loading sign-up form…</p>
          }
        />
      </div>
    </PageShell>
  );
}
