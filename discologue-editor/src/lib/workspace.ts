import { createEffect, createSignal, onCleanup } from "solid-js";
import type { Profile } from "~/backend/profile";
import { server } from "~/backend/server";
import { connectWorkspace, EMPTY_WORKSPACE, type Workspace, type WorkspaceSession } from "~/backend/workspace";
import type { SharedDefinitions } from "~/domain/releases";
import { ExpectedError, report } from "~/errors/errors";
import { NOT_CONFIRMED, useAccount } from "./account";

/** The signed-in person's Games, Teams and Conversations, kept live while the page is open. */
export function useWorkspace() {
  const { account, profile, freshToken } = useAccount();
  const [data, setData] = createSignal<Workspace>(EMPTY_WORKSPACE);
  const [loaded, setLoaded] = createSignal(false);
  const [ready, setReady] = createSignal(false);
  const [error, setError] = createSignal("");
  let session: WorkspaceSession | undefined;
  let connecting = 0;
  let latestProfile: Profile = {};

  // Before connecting, so that the connection starts with it.
  createEffect(profile, (current) => {
    latestProfile = current;
    session?.setProfile(current);
  });

  createEffect(account, (current) => {
    disconnect();
    setLoaded(false);
    setReady(false);
    setData(EMPTY_WORKSPACE);
    setError(current.status === "failed" ? NOT_CONFIRMED : "");
    if (current.status !== "signed-in") return;
    void connect(connecting);
  });

  const connect = async (turn: number) => {
    const token = await freshToken().catch(report);
    // The page was left, or someone else signed in.
    if (turn !== connecting) return;
    if (!token) return setError(NOT_CONFIRMED);
    session = connectWorkspace({ ...server, token, freshToken, profile: latestProfile }, {
      data: (next) => {
        setData(next);
        setLoaded(true);
        setReady(true);
        setError("");
      },
      error: (message) => {
        setError(message);
        setReady(false);
      },
    });
  };
  const disconnect = () => {
    connecting++;
    session?.close();
    session = undefined;
  };

  onCleanup(disconnect);

  const connected = () => {
    if (!session) throw new ExpectedError("Sign in and wait for SpacetimeDB to connect.");
    return session;
  };

  return {
    games: () => data().games,
    teams: () => data().teams,
    conversations: () => data().conversations,
    members: () => data().members,
    invites: () => data().invites,
    /** Of Teams. */
    releases: () => data().releases,
    gameReleases: () => data().gameReleases,
    gameReleasers: () => data().gameReleasers,
    /** Whether what's there is from the server. It stays while reconnecting. */
    loaded,
    /** Connected, and up to date. Nothing can be changed otherwise. */
    ready,
    error,
    /** For next to the buttons that need it. */
    connection: () =>
      ready() ? "Connected to SpacetimeDB" : error() ? "Not connected to SpacetimeDB" : "Connecting to SpacetimeDB…",
    /** Asks the server to change something. Rejects with its reason if it refuses. */
    run: async (ask: (reducers: WorkspaceSession["reducers"]) => Promise<void>) => {
      await ask(connected().reducers);
    },
    previewTeamRelease: async (teamId: bigint) => connected().previewTeamRelease(teamId),
    readReleased: async (conversationCopyIds: ReadonlyArray<bigint>) => connected().readReleased(conversationCopyIds),
    watchShared: (gameId: bigint, tell: (shared: SharedDefinitions) => void) => connected().watchShared(gameId, tell),
  };
}
