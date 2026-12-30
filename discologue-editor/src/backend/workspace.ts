import { guard, report } from "../errors/errors";
import { DbConnection } from "../spacetime_bindings";
import type {
  MyConversation,
  MyGame,
  MyTeam,
  MyTeamInvite,
  MyTeamMember,
} from "../spacetime_bindings/types";
import { lostForGood, neverConnected, RECONNECT, reportConnection } from "./connection";
import { sendProfile, type Profile } from "./profile";
import type { Server } from "./server";

/** Everything the signed-in person can see outside of the editor. */
export type Workspace = {
  games: MyGame[];
  teams: MyTeam[];
  conversations: MyConversation[];
  members: MyTeamMember[];
  invites: MyTeamInvite[];
};

export const EMPTY_WORKSPACE: Workspace = { games: [], teams: [], conversations: [], members: [], invites: [] };

export type WorkspaceSession = {
  reducers: DbConnection["reducers"];
  setProfile: (profile: Profile) => void;
  close: () => void;
};

export function connectWorkspace(
  target: Server & {
    token: string;
    /** For reconnecting later, when that one has expired. */
    freshToken?: () => Promise<string>;
    profile: Profile;
  },
  on: {
    data: (workspace: Workspace) => void;
    /** Nothing can be changed, and what's shown may be outdated, until there's data again. */
    error: (message: string) => void;
  },
): WorkspaceSession {
  let closed = false;
  let emitting = false;
  let profile = target.profile;
  let connected = false;
  let wasConnected = false;
  let watching = false;
  /** Why the server won't show anything, which reconnecting doesn't change. */
  let refused = "";

  const connection = DbConnection.builder()
    .withUri(target.uri)
    .withDatabaseName(target.database)
    .withToken(target.token)
    .withAutomaticReconnect(RECONNECT)
    .withTokenProvider(target.freshToken ?? (async () => target.token))
    .onConnect(guard((conn) => {
      connected = wasConnected = true;
      sendProfile(conn, profile);
      const views = [
        conn.db.listMyGames,
        conn.db.listMyTeams,
        conn.db.listMyConversations,
        conn.db.listMyTeamMembers,
        conn.db.listMyTeamInvites,
      ];
      // One change can touch many rows, so tell the page once.
      const emit = () => {
        if (emitting) return;
        emitting = true;
        queueMicrotask(guard(() => {
          emitting = false;
          // It may have been lost since, and data would say that all is well.
          if (closed || !connected) return;
          on.data({
            games: [...conn.db.listMyGames.iter()],
            teams: [...conn.db.listMyTeams.iter()],
            conversations: [...conn.db.listMyConversations.iter()],
            members: [...conn.db.listMyTeamMembers.iter()],
            invites: [...conn.db.listMyTeamInvites.iter()],
          });
        }));
      };
      conn
        .subscriptionBuilder()
        // Again after each reconnect, once everything is up to date.
        .onApplied(guard(() => {
          for (const view of watching ? [] : views) {
            view.onInsert(emit);
            view.onDelete(emit);
          }
          watching = true;
          emit();
        }))
        .onError(guard((ctx) => {
          refused = `SpacetimeDB subscription failed: ${ctx.event?.message ?? "unknown error"}`;
          on.error(refused);
          report(ctx.event);
        }))
        .subscribe([
          "SELECT * FROM list_my_games",
          "SELECT * FROM list_my_teams",
          "SELECT * FROM list_my_conversations",
          "SELECT * FROM list_my_team_members",
          "SELECT * FROM list_my_team_invites",
        ]);
    }))
    .onAutomaticReconnect(guard((conn) => {
      connected = true;
      sendProfile(conn, profile);
      if (refused) on.error(refused);
    }))
    .onDisconnect(guard((_ctx, error, nextAttempt) => {
      if (closed) return;
      connected = false;
      reportConnection(error);
      on.error(nextAttempt === undefined ? lostForGood(error) : "The connection was lost. Reconnecting…");
    }))
    .onConnectError(guard((_ctx, error, nextAttempt) => {
      reportConnection(error);
      if (closed || nextAttempt !== undefined) return;
      on.error(wasConnected ? lostForGood(error) : neverConnected(error));
    }))
    .build();

  return {
    reducers: connection.reducers,
    setProfile: (next) => {
      profile = next;
      if (connected && !closed) sendProfile(connection, next);
    },
    close: () => {
      closed = true;
      connection.disconnect();
    },
  };
}
