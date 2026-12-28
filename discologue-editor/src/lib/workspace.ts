import { createEffect, createSignal, onCleanup } from "solid-js";
import { useAuthToken } from "~/app";
import {
  connectWorkspace,
  type GameAccessLevel,
  type WorkspaceClient,
  type WorkspaceGame,
  type WorkspaceGameInvite,
  type WorkspaceGameMember,
  type WorkspaceTeam,
} from "~/backend";

export function useWorkspace() {
  const authToken = useAuthToken();
  const [games, setGames] = createSignal<WorkspaceGame[]>([]);
  const [teams, setTeams] = createSignal<WorkspaceTeam[]>([]);
  const [gameInvites, setGameInvites] = createSignal<WorkspaceGameInvite[]>([]);
  const [gameMembers, setGameMembers] = createSignal<WorkspaceGameMember[]>([]);
  const [ready, setReady] = createSignal(false);
  const [error, setError] = createSignal("");

  let client: WorkspaceClient | undefined;
  let previousToken: string | null | undefined;
  let hasConnected = false;

  createEffect(authToken, (token) => {
    if (token === undefined || (hasConnected && token === previousToken)) return;
    hasConnected = true;
    previousToken = token;
    client?.disconnect();
    client = undefined;
    setReady(false);
    setError("");
    if (token === null) {
      setGames([]);
      setTeams([]);
      setGameInvites([]);
      setGameMembers([]);
      return;
    }
    client = connectWorkspace(
      {
        onGames: setGames,
        onTeams: setTeams,
        onGameInvites: setGameInvites,
        onGameMembers: setGameMembers,
        onReady: setReady,
        onError: setError,
      },
      token,
    );
  });

  onCleanup(() => {
    client?.disconnect();
    client = undefined;
  });

  return {
    games,
    teams,
    gameInvites,
    gameMembers,
    ready,
    error,
    createGame: async (name: string) => {
      if (!client) throw new Error("Sign in and wait for SpacetimeDB to connect.");
      await client.createGame(name);
    },
    createTeam: async (name: string) => {
      if (!client) throw new Error("Sign in and wait for SpacetimeDB to connect.");
      await client.createTeam(name);
    },
    createConversation: async (gameId: bigint, name: string) => {
      if (!client) throw new Error("Sign in and wait for SpacetimeDB to connect.");
      await client.createConversation(gameId, name);
    },
    createGameInvite: async (gameId: bigint, accessType: "Read" | "Write", recipientLabel?: string) => {
      if (!client) throw new Error("Sign in and wait for SpacetimeDB to connect.");
      await client.createGameInvite(gameId, accessType, recipientLabel);
    },
    revokeGameInvite: async (inviteId: bigint) => {
      if (!client) throw new Error("Sign in and wait for SpacetimeDB to connect.");
      await client.revokeGameInvite(inviteId);
    },
    acceptGameInvite: async (token: string) => {
      if (!client) throw new Error("Sign in and wait for SpacetimeDB to connect.");
      await client.acceptGameInvite(token);
    },
    updateGameMemberAccess: async (gameId: bigint, memberUserId: bigint, accessType: GameAccessLevel) => {
      if (!client) throw new Error("Sign in and wait for SpacetimeDB to connect.");
      await client.updateGameMemberAccess(gameId, memberUserId, accessType);
    },
  };
}
