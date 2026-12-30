import { guard, report } from "../errors/errors";
import { DbConnection } from "../spacetime_bindings";
import type {
  MyConversation,
  MyGame,
  MyTeam,
  MyTeamInvite,
  MyTeamMember,
} from "../spacetime_bindings/types";
import { reportConnection } from "./connection";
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
  target: Server & { token: string; profile: Profile },
  on: { data: (workspace: Workspace) => void; error: (message: string) => void },
): WorkspaceSession {
  let closed = false;
  let emitting = false;
  let profile = target.profile;
  let connected = false;

  const connection = DbConnection.builder()
    .withUri(target.uri)
    .withDatabaseName(target.database)
    .withToken(target.token)
    .onConnect(guard((conn) => {
      connected = true;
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
          if (closed) return;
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
        .onApplied(guard(() => {
          for (const view of views) {
            view.onInsert(emit);
            view.onDelete(emit);
          }
          emit();
        }))
        .onError(guard((ctx) => {
          on.error(`SpacetimeDB subscription failed: ${ctx.event?.message ?? "unknown error"}`);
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
    .onDisconnect(guard((_ctx, error) => { if (!closed) reportConnection(error); }))
    .onConnectError(guard((_ctx, error) => {
      reportConnection(error);
      on.error(`SpacetimeDB connection failed: ${error.message}`);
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
