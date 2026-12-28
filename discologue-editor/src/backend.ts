import { DbConnection } from "./spacetime_bindings";
import { INITIAL_GRAPH } from "./domain/seed";
import type { ConversationGraph, PassageNode, KvPrimitive, CompareOp, StateMutation } from "./domain/schema";
import { computeAutoLayout } from "./domain/layout";
import * as Y from "yjs";
import { env } from "./env";

const database = env.VITE_SPACETIME_DATABASE;
const uri = env.VITE_SPACETIME_URI;
const defaultConversationId = BigInt(env.VITE_CONVERSATION_ID);
let activeConnection: DbConnection | undefined;

export type WorkspaceConversation = {
  conversationId: bigint;
  gameId: bigint;
  name: string;
  entryPoint: bigint | undefined;
};

export type WorkspaceGame = {
  gameId: bigint;
  name: string;
  owned: boolean;
  canRead: boolean;
  canWrite: boolean;
  conversations: WorkspaceConversation[];
};

export type WorkspaceTeam = {
  teamId: bigint;
  name: string;
  owned: boolean;
  role: "Owner" | "Member";
};

export type GameAccessLevel = "Read" | "Write" | "Revoked";

export type WorkspaceGameInvite = {
  inviteId: bigint;
  gameId: bigint;
  gameName: string;
  token: string;
  accessType: GameAccessLevel;
  recipientLabel: string | undefined;
  status: "Pending" | "Accepted" | "Revoked";
  createdByUserId: bigint;
  acceptedByUserId: bigint | undefined;
};

export type WorkspaceGameMember = {
  gameId: bigint;
  userId: bigint;
  authSubject: string;
  accessType: GameAccessLevel;
  owned: boolean;
};

export type WorkspaceClient = {
  disconnect: () => void;
  createGame: (name: string) => Promise<void>;
  createTeam: (name: string) => Promise<void>;
  createConversation: (gameId: bigint, name: string) => Promise<void>;
  createGameInvite: (gameId: bigint, accessType: "Read" | "Write", recipientLabel?: string) => Promise<void>;
  revokeGameInvite: (inviteId: bigint) => Promise<void>;
  acceptGameInvite: (token: string) => Promise<void>;
  updateGameMemberAccess: (gameId: bigint, memberUserId: bigint, accessType: GameAccessLevel) => Promise<void>;
};

export function connectWorkspace(
  callbacks: {
    onGames: (games: WorkspaceGame[]) => void;
    onTeams: (teams: WorkspaceTeam[]) => void;
    onGameInvites?: (invites: WorkspaceGameInvite[]) => void;
    onGameMembers?: (members: WorkspaceGameMember[]) => void;
    onReady: (ready: boolean) => void;
    onError: (message: string) => void;
  },
  token?: string | null,
): WorkspaceClient {
  let connRef: DbConnection | undefined;
  const emit = (conn: DbConnection) => {
    const games: WorkspaceGame[] = [...conn.db.listMyGames.iter()].map((row) => ({
      gameId: row.gameId,
      name: row.name,
      owned: row.owned,
      canRead: row.canRead,
      canWrite: row.canWrite,
      conversations: row.conversations.map((c) => ({
        conversationId: c.conversationId,
        gameId: c.gameId,
        name: c.name,
        entryPoint: c.entryPoint,
      })),
    }));
    const teams: WorkspaceTeam[] = [...conn.db.listMyTeams.iter()].map((row) => ({
      teamId: row.teamId,
      name: row.name,
      owned: row.owned,
      role: row.role.tag,
    }));
    const invites: WorkspaceGameInvite[] = [...conn.db.listMyGameInvites.iter()].map((row) => ({
      inviteId: row.inviteId,
      gameId: row.gameId,
      gameName: row.gameName,
      token: row.token,
      accessType: row.accessType.tag,
      recipientLabel: row.recipientLabel,
      status: row.status.tag,
      createdByUserId: row.createdByUserId,
      acceptedByUserId: row.acceptedByUserId,
    }));
    const members: WorkspaceGameMember[] = [...conn.db.listMyGameMembers.iter()].map((row) => ({
      gameId: row.gameId,
      userId: row.userId,
      authSubject: row.authSubject,
      accessType: row.accessType.tag,
      owned: row.owned,
    }));
    callbacks.onGames(games);
    callbacks.onTeams(teams);
    callbacks.onGameInvites?.(invites);
    callbacks.onGameMembers?.(members);
  };

  callbacks.onReady(false);
  const connection = DbConnection.builder()
    .withUri(uri)
    .withDatabaseName(database)
    .withToken(token ?? undefined)
    .onConnect((conn) => {
      connRef = conn;
      conn.db.listMyGames.onInsert(() => emit(conn));
      conn.db.listMyGames.onDelete(() => emit(conn));
      conn.db.listMyTeams.onInsert(() => emit(conn));
      conn.db.listMyTeams.onDelete(() => emit(conn));
      conn.db.listMyGameInvites.onInsert(() => emit(conn));
      conn.db.listMyGameInvites.onDelete(() => emit(conn));
      conn.db.listMyGameMembers.onInsert(() => emit(conn));
      conn.db.listMyGameMembers.onDelete(() => emit(conn));
      conn.subscriptionBuilder()
        .onApplied(() => {
          emit(conn);
          callbacks.onReady(true);
          callbacks.onError("");
        })
        .onError((ctx) => {
          callbacks.onReady(false);
          callbacks.onError(`SpacetimeDB subscription failed: ${ctx.event?.message ?? "unknown error"}`);
        })
        .subscribe([
          "SELECT * FROM list_my_games",
          "SELECT * FROM list_my_teams",
          "SELECT * FROM list_my_game_invites",
          "SELECT * FROM list_my_game_members",
        ]);
    })
    .onConnectError((_ctx, error) => {
      callbacks.onReady(false);
      callbacks.onError(`SpacetimeDB connection failed: ${error.message}`);
    })
    .onDisconnect(() => {
      callbacks.onReady(false);
    })
    .build();

  const requireConn = () => {
    if (!connRef) throw new Error("Not connected to SpacetimeDB yet.");
    return connRef;
  };

  return {
    disconnect: () => {
      connRef = undefined;
      connection.disconnect();
    },
    createGame: async (name: string) => {
      await requireConn().reducers.createGame({ name });
    },
    createTeam: async (name: string) => {
      await requireConn().reducers.createTeam({ name });
    },
    createConversation: async (gameId: bigint, name: string) => {
      await requireConn().reducers.createConversation({ gameId, name });
    },
    createGameInvite: async (gameId: bigint, accessType: "Read" | "Write", recipientLabel?: string) => {
      const trimmed = recipientLabel?.trim();
      await requireConn().reducers.createGameInvite({
        gameId,
        accessType: { tag: accessType },
        recipientLabel: trimmed ? trimmed : undefined,
      });
    },
    revokeGameInvite: async (inviteId: bigint) => {
      await requireConn().reducers.revokeGameInvite({ inviteId });
    },
    acceptGameInvite: async (token: string) => {
      await requireConn().reducers.acceptGameInvite({ token });
    },
    updateGameMemberAccess: async (gameId: bigint, memberUserId: bigint, accessType: GameAccessLevel) => {
      await requireConn().reducers.updateGameMemberAccess({
        gameId,
        memberUserId,
        accessType: { tag: accessType },
      });
    },
  };
}
const textDocs = new Map<string, Y.Doc>();
const sessionId = crypto.randomUUID();
const cursorState = new Map<string, Map<string, { label: string; imageUrl?: string; color: string; anchor: number; head: number }>>();
export type RemoteCursor = { sessionId: string; label: string; imageUrl?: string; color: string; anchor: number; head: number };
let cursorsChanged: ((passageId: string, cursors: RemoteCursor[]) => void) | undefined;
const defaultCursorLabel = `Editor ${sessionId.slice(0, 4)}`;
let cursorLabel = defaultCursorLabel;
let cursorImageUrl: string | undefined;
const cursorColor = ["#e6bb62", "#73c7e8", "#c29bf2", "#ed8973"][parseInt(sessionId.slice(0, 2), 16) % 4];
const pendingText = new Map<string, string>();

export function setCursorIdentity(label?: string | null, imageUrl?: string | null) {
  const trimmedLabel = label?.trim();
  cursorLabel = trimmedLabel ? trimmedLabel : defaultCursorLabel;
  const trimmedImage = imageUrl?.trim();
  cursorImageUrl = trimmedImage ? trimmedImage : undefined;
}

export function updatePassageText(passageId: string, nextText: string) {
  const doc = textDocs.get(passageId);
  if (!doc) {
    pendingText.set(passageId, nextText);
    return;
  }
  const text = doc.getText("text");
  const current = text.toString();
  if (current === nextText) return;
  let prefix = 0;
  while (prefix < current.length && prefix < nextText.length && current[prefix] === nextText[prefix]) prefix++;
  let suffix = 0;
  while (suffix < current.length - prefix && suffix < nextText.length - prefix && current[current.length - 1 - suffix] === nextText[nextText.length - 1 - suffix]) suffix++;
  doc.transact(() => {
    const removed = current.length - prefix - suffix;
    if (removed) text.delete(prefix, removed);
    const inserted = nextText.slice(prefix, nextText.length - suffix);
    if (inserted) text.insert(prefix, inserted);
  }, "editor");
}

export function publishPassageCursor(passageId: string, anchor: number, head: number, active = true) {
  if (!/^\d+$/.test(passageId)) return;
  void activeConnection?.reducers.publishPassageCursor({
    passageId: BigInt(passageId), sessionId, label: cursorLabel, imageUrl: cursorImageUrl, color: cursorColor,
    anchor: Math.max(0, anchor), head: Math.max(0, head), active,
  });
}

export function deletePassage(id: string) {
  if (/^\d+$/.test(id)) activeConnection?.reducers.deletePassage({ passageId: BigInt(id) });
}

export function restorePassage(id: string) {
  if (/^\d+$/.test(id)) activeConnection?.reducers.restorePassage({ passageId: BigInt(id) });
}

function primitiveValue(value: { tag: string; value: unknown }): KvPrimitive {
  return value.value as KvPrimitive;
}
function compareOp(tag: string): CompareOp {
  switch (tag) {
    case "Eq": return "eq";
    case "Neq": return "neq";
    case "Gte": return "gte";
    case "Gt": return "gt";
    case "Lte": return "lte";
    default: return "lt";
  }
}
function mutationOp(tag: string): StateMutation["op"] {
  switch (tag) {
    case "Increment": return "increment";
    case "Toggle": return "toggle";
    default: return "set";
  }
}

export function connectConversation(
  onGraph: (graph: ConversationGraph) => void,
  onError: (message: string) => void,
  onText: (id: string, text: string) => void,
  onCursors: (id: string, cursors: RemoteCursor[]) => void,
  token?: string | null,
  targetConversationId?: bigint,
  onConversationMeta?: (meta: { conversationId: string; gameId: string; name: string }) => void,
) {
  const conversationId = targetConversationId ?? defaultConversationId;
  cursorsChanged = onCursors;
  const connection = DbConnection.builder()
    .withUri(uri)
    .withDatabaseName(database)
    .withToken(token ?? undefined)
    .onConnect((conn) => {
      activeConnection = conn;
      conn.db.passageTextUpdate.onInsert((_ctx, row) => {
        const doc = textDocs.get(String(row.passageId));
        if (doc) Y.applyUpdate(doc, new Uint8Array(row.update), "remote");
      });
      conn.db.passageCursorEvent.onInsert((_ctx, row) => {
        if (row.sessionId === sessionId) return;
        let passageCursors = cursorState.get(String(row.passageId));
        if (!passageCursors) {
          passageCursors = new Map();
          cursorState.set(String(row.passageId), passageCursors);
        }
        if (row.active) passageCursors.set(row.sessionId, {
          label: row.label, imageUrl: row.imageUrl, color: row.color, anchor: row.anchor, head: row.head,
        });
        else passageCursors.delete(row.sessionId);
        cursorsChanged?.(String(row.passageId), [...passageCursors].map(([id, cursor]) => ({ sessionId: id, ...cursor })));
      });
      conn.subscriptionBuilder()
        .onApplied(() => {
          const conversation = [...conn.db.conversation.iter()].find((row) => row.conversationId === conversationId);
          if (!conversation) {
            onError(`Conversation ${conversationId} was not found in ${database}.`);
            return;
          }
          const passages = [...conn.db.passage.iter()].filter((row) => row.conversationId === conversationId && row.deleted === undefined);
          const passageIds = new Set(passages.map((row) => row.passageId));
          const options = [...conn.db.passageOption.iter()].filter((row) => passageIds.has(row.passageId) && row.deleted === undefined);
          const nodes: PassageNode[] = passages.map((passage) => ({
            id: String(passage.passageId),
            title: passage.title,
            voiceId: passage.voiceId,
            text: passage.text,
            skillCheck: passage.skillCheck ?? undefined,
            position: { x: passage.positionX, y: passage.positionY },
            options: options.filter((option) => option.passageId === passage.passageId).map((option) => ({
              id: String(option.passageOptionId),
              text: option.text,
              targetId: option.targetPassageId == null || !passages.some((node) => node.passageId === option.targetPassageId)
                ? null
                : String(option.targetPassageId),
              condition: option.condition ? {
                kind: "group",
                id: option.condition.id,
                logic: option.condition.logic.tag === "Or" ? "or" as const : "and" as const,
                rules: option.condition.rules.map((rule) => ({
                  kind: "compare",
                  id: rule.id,
                  key: rule.key,
                  op: compareOp(rule.operator.tag),
                  value: primitiveValue(rule.value),
                })),
              } : undefined,
              mutations: option.mutations.map((mutation) => ({
                id: mutation.id,
                key: mutation.key,
                op: mutationOp(mutation.operation.tag),
                value: mutation.value ? primitiveValue(mutation.value) : false,
              })),
              signals: option.signals.map((signal) => ({
                id: signal.id,
                name: signal.name,
                payload: JSON.stringify(Object.fromEntries(signal.payload.fields.map((field) => [field.key, primitiveValue(field.value)]))),
              })),
              toneTag: option.toneTag ?? undefined,
            })),
          }));
          const entryPoint = conversation.entryPoint == null ? undefined : String(conversation.entryPoint);
          const graph = {
            ...INITIAL_GRAPH,
            title: conversation.name,
            subtitle: `Conversation ${conversation.conversationId}`,
            startNodeId: entryPoint && passages.some((passage) => String(passage.passageId) === entryPoint) ? entryPoint : nodes[0]?.id ?? "",
            nodes,
          } satisfies ConversationGraph;
          onGraph(nodes.every((node) => node.position.x === 0 && node.position.y === 0)
            ? computeAutoLayout(graph)
            : graph);
          onConversationMeta?.({
            conversationId: String(conversation.conversationId),
            gameId: String(conversation.gameId),
            name: conversation.name,
          });
          onError("");
          void Promise.all(passages.map(async (passage) => {
            const passageId = String(passage.passageId);
            if (textDocs.has(passageId)) return;
            const doc = new Y.Doc();
            let rows = [...conn.db.passageTextUpdate.iter()].filter((row) => row.passageId === passage.passageId);
            if (rows.length === 0) {
              const bootstrap = new Y.Doc();
              bootstrap.getText("text").insert(0, passage.text);
              await conn.reducers.initializePassageText({ passageId: passage.passageId, update: Y.encodeStateAsUpdate(bootstrap) });
              bootstrap.destroy();
              rows = [...conn.db.passageTextUpdate.iter()].filter((row) => row.passageId === passage.passageId);
            }
            for (const row of rows) Y.applyUpdate(doc, new Uint8Array(row.update), "remote");
            const sharedText = doc.getText("text");
            textDocs.set(passageId, doc);
            sharedText.observe(() => onText(passageId, sharedText.toString()));
            onText(passageId, sharedText.toString());
            doc.on("update", (update, origin) => {
              if (origin === "remote") return;
              void conn.reducers.appendPassageTextUpdate({ passageId: passage.passageId, update })
                .catch((error: unknown) => onError(`Could not save passage text: ${String(error)}`));
            });
            const pending = pendingText.get(passageId);
            if (pending !== undefined) {
              pendingText.delete(passageId);
              updatePassageText(passageId, pending);
            }
          }));
        })
        .subscribe([
          `SELECT * FROM conversation WHERE conversation_id = ${conversationId}`,
          `SELECT * FROM passage WHERE conversation_id = ${conversationId}`,
          `SELECT * FROM passage_option`,
          `SELECT * FROM passage_text_update`,
          `SELECT * FROM passage_cursor_event`,
        ]);
    })
    .onConnectError((_ctx, error) => onError(`SpacetimeDB connection failed: ${error.message}`))
    .build();
  return () => {
    if (activeConnection === connection) activeConnection = undefined;
    for (const doc of textDocs.values()) doc.destroy();
    textDocs.clear();
    pendingText.clear();
    cursorState.clear();
    cursorsChanged = undefined;
    connection.disconnect();
  };
}
