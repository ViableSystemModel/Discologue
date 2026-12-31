import type { SharedDefinitions } from "../domain/releases";
import type { ConversationGraph } from "../domain/schema";
import { ExpectedError, guard, report } from "../errors/errors";
import { DbConnection } from "../spacetime_bindings";
import type {
  MyConversation,
  MyGame,
  MyGameRelease,
  MyGameReleaser,
  MyTeam,
  MyTeamInvite,
  MyTeamMember,
  MyTeamRelease,
  SinceLastRelease,
} from "../spacetime_bindings/types";
import { lostForGood, neverConnected, RECONNECT, reportConnection } from "./connection";
import { readContent, readShared } from "./dialogue";
import { sendProfile, type Profile } from "./profile";
import type { Server } from "./server";

/** Everything the signed-in person can see outside of the editor. */
export type Workspace = {
  games: MyGame[];
  teams: MyTeam[];
  conversations: MyConversation[];
  members: MyTeamMember[];
  invites: MyTeamInvite[];
  /** Of every Team in their Games. */
  releases: MyTeamRelease[];
  gameReleases: MyGameRelease[];
  /** Whom they allowed to make releases of Games they own, and themselves where someone else did. */
  gameReleasers: MyGameReleaser[];
};

export const EMPTY_WORKSPACE: Workspace = {
  games: [], teams: [], conversations: [], members: [], invites: [], releases: [], gameReleases: [], gameReleasers: [],
};

/** A Conversation as a Team Release made now would have it, without what its Game shares. */
export type Unreleased = { graph: ConversationGraph; sinceLastRelease: SinceLastRelease["tag"] };

export type WorkspaceSession = {
  reducers: DbConnection["reducers"];
  /** What a Team Release made now would have. Rejects for those who can't make one. */
  previewTeamRelease: (teamId: bigint) => Promise<Unreleased[]>;
  /**
   * Conversations as they were released, by `conversationCopyId`, without what their Game shares.
   * They never change. Any that the person may not read are missing.
   */
  readReleased: (conversationCopyIds: ReadonlyArray<bigint>) => Promise<Map<bigint, ConversationGraph>>;
  /** Tells what a Game's Conversations share, now and whenever it changes, until it's stopped. One Game at a time. */
  watchShared: (gameId: bigint, tell: (shared: SharedDefinitions) => void) => () => void;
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
        conn.db.listTeamReleases,
        conn.db.listGameReleases,
        conn.db.listGameReleasers,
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
            releases: [...conn.db.listTeamReleases.iter()],
            gameReleases: [...conn.db.listGameReleases.iter()],
            gameReleasers: [...conn.db.listGameReleasers.iter()],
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
          "SELECT * FROM list_team_releases",
          "SELECT * FROM list_game_releases",
          "SELECT * FROM list_game_releasers",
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

  const previewTeamRelease = async (teamId: bigint) => {
    const answer = await connection.procedures.previewTeamRelease({ teamId });
    if ("err" in answer) throw new ExpectedError(answer.err);
    return answer.ok.map(({ content, sinceLastRelease }): Unreleased =>
      ({ graph: readContent(content), sinceLastRelease: sinceLastRelease.tag }));
  };

  const readReleased = (conversationCopyIds: ReadonlyArray<bigint>) => new Promise<Map<bigint, ConversationGraph>>((resolve, reject) => {
    if (conversationCopyIds.length === 0) return resolve(new Map());
    const wanted = new Set(conversationCopyIds);
    let read = false;
    const subscription = connection
      .subscriptionBuilder()
      .onApplied(guard(() => {
        if (read) return; // After a reconnect.
        read = true;
        const rows = [...connection.db.releasedConversation.iter()];
        // They never change, so there's nothing to stay for.
        subscription.unsubscribe();
        resolve(new Map(rows
          .filter(({ conversation }) => wanted.has(conversation.conversationCopyId))
          .map((row) => [row.conversation.conversationCopyId, readContent(row)])));
      }))
      .onError(guard((ctx) => reject(ctx.event ?? new Error("The released Conversations couldn't be loaded."))))
      .subscribe([...wanted].map((id) => `SELECT * FROM released_conversation(${id})`));
  });

  const watchShared: WorkspaceSession["watchShared"] = (gameId, tell) => {
    const { gameVoices, gameStateVariables } = connection.db;
    let stopped = false;
    let applied = false;
    let telling = false;
    const tellSoon = () => {
      if (telling) return;
      telling = true;
      queueMicrotask(guard(() => {
        telling = false;
        if (!stopped && applied) tell(readShared(gameVoices.iter(), gameStateVariables.iter(), target.uri));
      }));
    };
    const subscription = connection
      .subscriptionBuilder()
      .onApplied(guard(() => { applied = true; tellSoon(); }))
      .onError(guard((ctx) => report(ctx.event)))
      .subscribe([`SELECT * FROM game_voices(${gameId})`, `SELECT * FROM game_state_variables(${gameId})`]);
    for (const view of [gameVoices, gameStateVariables]) {
      view.onInsert(tellSoon);
      view.onDelete(tellSoon);
    }
    return () => {
      stopped = true;
      for (const view of [gameVoices, gameStateVariables]) {
        view.removeOnInsert(tellSoon);
        view.removeOnDelete(tellSoon);
      }
      if (!closed && !subscription.isEnded()) subscription.unsubscribe();
    };
  };

  return {
    reducers: connection.reducers,
    previewTeamRelease,
    readReleased,
    watchShared,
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
