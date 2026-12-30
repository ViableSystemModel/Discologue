import { createEffect, createSignal, onCleanup } from "solid-js";
import type { Profile } from "~/backend/profile";
import { server } from "~/backend/server";
import { connectWorkspace, EMPTY_WORKSPACE, type Workspace, type WorkspaceSession } from "~/backend/workspace";
import { ExpectedError } from "~/errors/errors";
import { useAccount } from "./account";

/** The signed-in person's Games, Teams and Conversations, kept live while the page is open. */
export function useWorkspace() {
  const { account, profile, freshToken } = useAccount();
  const [data, setData] = createSignal<Workspace>(EMPTY_WORKSPACE);
  const [ready, setReady] = createSignal(false);
  const [error, setError] = createSignal("");
  let session: WorkspaceSession | undefined;
  let latestProfile: Profile = {};

  // Before connecting, so that the connection starts with it.
  createEffect(profile, (current) => {
    latestProfile = current;
    session?.setProfile(current);
  });

  createEffect(account, (current) => {
    session?.close();
    session = undefined;
    setReady(false);
    setData(EMPTY_WORKSPACE);
    setError(current.status === "failed" ? "Could not confirm your sign-in. Reload the page to try again." : "");
    if (current.status !== "signed-in") return;
    session = connectWorkspace({ ...server, token: current.token, freshToken, profile: latestProfile }, {
      data: (next) => {
        setData(next);
        setReady(true);
        setError("");
      },
      error: (message) => {
        setError(message);
        setReady(false);
      },
    });
  });

  onCleanup(() => session?.close());

  return {
    games: () => data().games,
    teams: () => data().teams,
    conversations: () => data().conversations,
    members: () => data().members,
    invites: () => data().invites,
    /** Connected, and up to date. What was there stays while reconnecting. */
    ready,
    error,
    /** Asks the server to change something. Rejects with its reason if it refuses. */
    run: async (ask: (reducers: WorkspaceSession["reducers"]) => Promise<void>) => {
      if (!session) throw new ExpectedError("Sign in and wait for SpacetimeDB to connect.");
      await ask(session.reducers);
    },
  };
}
