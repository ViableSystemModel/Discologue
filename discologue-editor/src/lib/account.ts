import { createMemo } from "solid-js";
import { useAuth, useUser } from "clerk-solidjs";
import { useAuthToken } from "~/app";
import type { Profile } from "~/backend/profile";
import { ExpectedError } from "~/errors/errors";

export type Account =
  | { status: "loading" }
  | { status: "signed-out" }
  /** Signed in, but Clerk couldn't give us a token to show the server. */
  | { status: "failed" }
  | { status: "signed-in" };

export const NOT_CONFIRMED = "Could not confirm your sign-in. Reload the page to try again.";

/** Who is signed in, once Clerk knows. */
export function useAccount() {
  const token = useAuthToken();
  const auth = useAuth();
  const clerkUser = useUser();

  const account = createMemo<Account>(() => {
    if (!auth.isLoaded()) return { status: "loading" };
    if (!auth.isSignedIn()) return { status: "signed-out" };
    const current = token();
    if (current === undefined) return { status: "loading" };
    return current === null ? { status: "failed" } : { status: "signed-in" };
  }, { equals: (a, b) => JSON.stringify(a) === JSON.stringify(b) });

  // Not their email address: other Developers see this.
  const profile = createMemo<Profile>(() => {
    const user = clerkUser.isLoaded() ? clerkUser.user() : undefined;
    return {
      displayName: user?.username || user?.fullName || user?.firstName || undefined,
      imageUrl: user?.hasImage ? user.imageUrl : undefined,
    };
  }, { equals: (a, b) => a.displayName === b.displayName && a.imageUrl === b.imageUrl });

  /** For each time something connects, as a token only works for a short time. */
  const freshToken = async () => {
    const current = await auth.getToken();
    if (!current) throw new ExpectedError("You're signed out.");
    return current;
  };

  return { account, profile, freshToken };
}

/** Where to send someone who has to sign in first, so that they come back here after. */
export const loginUrl = (next: string) => `/login?next=${encodeURIComponent(next)}`;
