import { createMemo } from "solid-js";
import { useLocation } from "@solidjs/router";
import { SignIn } from "clerk-solidjs";
import { PageShell } from "~/components/PageShell";

function safeNextUrl(search: string): string {
  const next = new URLSearchParams(search).get("next") ?? "";
  return next.startsWith("/") && !next.startsWith("//") ? next : "/";
}

export default function LoginPage() {
  const location = useLocation();
  const redirectUrl = createMemo(() => safeNextUrl(location.search));
  const signUpUrl = createMemo(() =>
    redirectUrl() === "/" ? "/signup" : `/signup?next=${encodeURIComponent(redirectUrl())}`,
  );

  return (
    <PageShell
      active="login"
      eyebrow="Account"
      title="Log in to Discologue"
      subtitle="Sign in to access your games, teams, and shared dialogue scenes."
    >
      <div class="flex flex-col items-center justify-center rounded-[2px] border border-bone-300/18 bg-ink-900/90 p-6 shadow-xl">
        <SignIn
          routing="hash"
          signUpUrl={signUpUrl()}
          forceRedirectUrl={redirectUrl()}
          fallbackRedirectUrl={redirectUrl()}
          fallback={
            <p class="py-8 font-mono text-xs text-bone-400">Loading sign-in form…</p>
          }
        />
      </div>
    </PageShell>
  );
}
