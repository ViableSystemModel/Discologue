import * as Y from "yjs";
import { computeAutoLayout } from "../domain/layout";
import type { CompareOp, ConversationGraph, KvPrimitive, PassageNode, StateMutation } from "../domain/schema";
import { EMPTY_GRAPH } from "../domain/seed";
import { DbConnection } from "../spacetime_bindings";
import type { MyConversation, Passage, PassageOption } from "../spacetime_bindings/types";
import { sendProfile, type Profile } from "./profile";
import type { Server } from "./server";

/** What the server says about a Conversation, to someone with Access to it. */
export type ConversationInfo = MyConversation;

export type RemoteCursor = {
  sessionId: string;
  label: string;
  imageUrl?: string;
  color: string;
  anchor: number;
  head: number;
};

export type ConversationHandlers = {
  /** The whole Conversation, once all of its text is here. */
  opened: (graph: ConversationGraph, info: ConversationInfo) => void;
  /** Its name, sharing, or the person's own Access changed. */
  changed: (info: ConversationInfo) => void;
  /** It doesn't exist, or the person has no Access to it, or has just lost it. */
  shut: () => void;
  passageDeleted: (passageId: string) => void;
  passageRestored: (passage: PassageNode) => void;
  text: (passageId: string, text: string) => void;
  /** Everyone else's cursors, by Passage. */
  cursors: (cursors: Record<string, RemoteCursor[]>) => void;
  error: (message: string) => void;
};

export type ConversationSession = {
  setText: (passageId: string, text: string) => void;
  setCursor: (passageId: string, anchor: number, head: number) => void;
  deletePassage: (passageId: string) => void;
  restorePassage: (passageId: string) => void;
  setProfile: (profile: Profile) => void;
  close: () => void;
};

const CURSOR_COLORS = ["#e6bb62", "#73c7e8", "#c29bf2", "#ed8973"];

/** Passages made in the editor have made-up ids until the server can store them. */
const isStored = (passageId: string) => /^\d+$/.test(passageId);

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Opens one Conversation and keeps it live until closed. */
export function openConversation(
  target: Server & { token: string; conversationId: bigint; profile: Profile },
  on: ConversationHandlers,
): ConversationSession {
  const { conversationId } = target;
  const docs = new Map<string, Y.Doc>();
  /** Passages whose text we've subscribed to, and whether it has arrived. */
  const texts = new Map<string, boolean>();
  /** What the page was last told. */
  let state: "loading" | "open" | "shut" = "loading";
  let info: ConversationInfo | undefined;
  let livePassages = new Set<string>();

  let profile = target.profile;
  let connected = false;
  let closed = false;
  let syncing = false;
  let lastCursor = "";

  const passages = () => [...connection.db.conversationPassages.iter()];
  const options = () => [...connection.db.conversationPassageOptions.iter()];

  const loadText = (passageId: string) => {
    docs.get(passageId)?.destroy();
    const doc = new Y.Doc();
    for (const row of connection.db.passageText.iter()) {
      if (String(row.passageId) === passageId) Y.applyUpdate(doc, row.update, "remote");
    }
    const text = doc.getText("text");
    text.observe(() => on.text(passageId, text.toString()));
    doc.on("update", (update: Uint8Array, origin: unknown) => {
      if (origin === "remote") return;
      connection.reducers.appendPassageTextUpdate({ passageId: BigInt(passageId), update }).catch((error: unknown) => {
        if (closed || state !== "open") return;
        // The server doesn't have this edit, so don't go on showing it.
        loadText(passageId);
        on.text(passageId, docs.get(passageId)!.getText("text").toString());
        on.error(`Could not save passage text: ${messageOf(error)}`);
      });
    });
    docs.set(passageId, doc);
  };

  const dropTexts = () => {
    for (const doc of docs.values()) doc.destroy();
    docs.clear();
  };

  const toNode = (passage: Passage, live: Set<string>): PassageNode =>
    passageNode(passage, docs.get(String(passage.passageId))?.getText("text").toString() ?? "", options(), live);

  /** Compares what the server has with what the page was last told, and tells it the difference. */
  const sync = () => {
    const current = [...connection.db.openConversation.iter()].find((row) => row.conversationId === conversationId);
    if (!current) {
      if (state === "shut") return;
      state = "shut";
      info = undefined;
      lastCursor = "";
      dropTexts();
      on.shut();
      return;
    }

    // Deleted Passages too, so that restoring one brings its whole text back.
    const unread = passages().map((passage) => String(passage.passageId)).filter((id) => !texts.has(id));
    if (unread.length > 0) {
      for (const id of unread) texts.set(id, false);
      connection
        .subscriptionBuilder()
        .onApplied(() => {
          for (const id of unread) texts.set(id, true);
          scheduleSync();
        })
        .onError((ctx) => on.error(`Could not load passage text: ${ctx.event?.message ?? "unknown error"}`))
        .subscribe(unread.map((id) => `SELECT * FROM passage_text(${id})`));
    }
    // Showing a Passage before its text would let someone type over what they can't see.
    const ready = passages().filter((passage) => texts.get(String(passage.passageId)));
    if (state !== "open" && ready.length < passages().length) return;
    for (const passage of ready) {
      if (!docs.has(String(passage.passageId))) loadText(String(passage.passageId));
    }

    const live = ready.filter((passage) => passage.deleted === undefined);
    const liveIds = new Set(live.map((passage) => String(passage.passageId)));
    if (current.access.tag !== info?.access.tag) lastCursor = "";
    const changed = info !== undefined && fingerprint(info) !== fingerprint(current);
    info = current;

    if (state !== "open") {
      state = "open";
      livePassages = liveIds;
      on.opened(conversationGraph(current, live.map((passage) => toNode(passage, liveIds))), current);
      return;
    }
    const before = livePassages;
    livePassages = liveIds;
    if (changed) on.changed(current);
    for (const id of before) if (!liveIds.has(id)) on.passageDeleted(id);
    for (const passage of live) {
      if (!before.has(String(passage.passageId))) on.passageRestored(toNode(passage, liveIds));
    }
  };

  // One change can touch several views, so look once they've all been updated.
  const scheduleSync = () => {
    if (syncing) return;
    syncing = true;
    queueMicrotask(() => {
      syncing = false;
      if (!closed) sync();
    });
  };

  const emitCursors = () => {
    if (closed) return;
    const mine = connection.connectionId.toHexString();
    const byPassage: Record<string, RemoteCursor[]> = {};
    for (const row of connection.db.conversationCursors.iter()) {
      const sessionId = row.connectionId.toHexString();
      if (sessionId === mine) continue;
      (byPassage[String(row.passageId)] ??= []).push({
        sessionId,
        label: row.label,
        imageUrl: row.imageUrl,
        color: CURSOR_COLORS[parseInt(sessionId.slice(-2), 16) % CURSOR_COLORS.length],
        anchor: row.anchor,
        head: row.head,
      });
    }
    on.cursors(byPassage);
  };

  const connection: DbConnection = DbConnection.builder()
    .withUri(target.uri)
    .withDatabaseName(target.database)
    .withToken(target.token)
    .onConnect((conn) => {
      connected = true;
      sendProfile(conn, profile);
      conn
        .subscriptionBuilder()
        .onApplied(() => {
          for (const view of [conn.db.openConversation, conn.db.conversationPassages]) {
            view.onInsert(scheduleSync);
            view.onDelete(scheduleSync);
          }
          conn.db.conversationCursors.onInsert(emitCursors);
          conn.db.conversationCursors.onDelete(emitCursors);
          conn.db.passageText.onInsert((_ctx, row) => {
            const doc = docs.get(String(row.passageId));
            if (doc) Y.applyUpdate(doc, row.update, "remote");
          });
          scheduleSync();
          emitCursors();
        })
        .onError((ctx) => on.error(`SpacetimeDB subscription failed: ${ctx.event?.message ?? "unknown error"}`))
        .subscribe([
          `SELECT * FROM open_conversation(${conversationId})`,
          `SELECT * FROM conversation_passages(${conversationId})`,
          `SELECT * FROM conversation_passage_options(${conversationId})`,
          `SELECT * FROM conversation_cursors(${conversationId})`,
        ]);
    })
    .onConnectError((_ctx, error) => on.error(`SpacetimeDB connection failed: ${error.message}`))
    .build();

  const canWrite = () => !closed && state === "open" && info?.access.tag === "Write";

  return {
    setText: (passageId, text) => {
      const doc = docs.get(passageId);
      if (doc && canWrite()) replaceText(doc, text);
    },
    setCursor: (passageId, anchor, head) => {
      const cursor = `${passageId}:${anchor}:${head}`;
      if (!canWrite() || !isStored(passageId) || cursor === lastCursor) return;
      lastCursor = cursor;
      connection.reducers.publishPassageCursor({ passageId: BigInt(passageId), anchor, head }).catch(() => {
        // Only decoration for others. Try again the next time it moves.
        lastCursor = "";
      });
    },
    deletePassage: (passageId) => {
      if (!canWrite() || !isStored(passageId)) return;
      connection.reducers.deletePassage({ passageId: BigInt(passageId) }).catch((error: unknown) => {
        if (closed || state !== "open") return;
        const passage = passages().find((row) => String(row.passageId) === passageId);
        if (passage && passage.deleted === undefined) on.passageRestored(toNode(passage, livePassages));
        on.error(`Could not delete the Passage: ${messageOf(error)}`);
      });
    },
    restorePassage: (passageId) => {
      if (!canWrite() || !isStored(passageId)) return;
      connection.reducers.restorePassage({ passageId: BigInt(passageId) }).catch((error: unknown) => {
        if (closed || state !== "open") return;
        if (!livePassages.has(passageId)) on.passageDeleted(passageId);
        on.error(`Could not restore the Passage: ${messageOf(error)}`);
      });
    },
    setProfile: (next) => {
      profile = next;
      if (connected && !closed) sendProfile(connection, next);
    },
    close: () => {
      closed = true;
      dropTexts();
      connection.disconnect();
    },
  };
}

const fingerprint = (info: ConversationInfo) =>
  JSON.stringify(info, (_key, value: unknown) => (typeof value === "bigint" ? String(value) : value));

/** Changes only the part that differs, so that others' edits around it survive. */
function replaceText(doc: Y.Doc, next: string) {
  const text = doc.getText("text");
  const current = text.toString();
  if (current === next) return;
  let prefix = 0;
  while (prefix < current.length && prefix < next.length && current[prefix] === next[prefix]) prefix++;
  let suffix = 0;
  while (
    suffix < current.length - prefix &&
    suffix < next.length - prefix &&
    current[current.length - 1 - suffix] === next[next.length - 1 - suffix]
  ) suffix++;
  doc.transact(() => {
    const removed = current.length - prefix - suffix;
    if (removed) text.delete(prefix, removed);
    const inserted = next.slice(prefix, next.length - suffix);
    if (inserted) text.insert(prefix, inserted);
  }, "editor");
}

function conversationGraph(info: ConversationInfo, nodes: PassageNode[]): ConversationGraph {
  const entryPoint = info.entryPoint === undefined ? undefined : String(info.entryPoint);
  const graph: ConversationGraph = {
    ...EMPTY_GRAPH,
    title: info.name,
    subtitle: `Conversation ${info.conversationId}`,
    startNodeId: nodes.find((node) => node.id === entryPoint)?.id ?? nodes[0]?.id ?? "",
    nodes,
  };
  return nodes.every((node) => node.position.x === 0 && node.position.y === 0) ? computeAutoLayout(graph) : graph;
}

function passageNode(passage: Passage, text: string, options: PassageOption[], live: Set<string>): PassageNode {
  return {
    id: String(passage.passageId),
    title: passage.title,
    voiceId: passage.voiceId,
    text,
    skillCheck: passage.skillCheck,
    position: { x: passage.positionX, y: passage.positionY },
    options: options.filter((option) => option.passageId === passage.passageId).map((option) => ({
      id: String(option.passageOptionId),
      text: option.text,
      targetId: option.targetPassageId !== undefined && live.has(String(option.targetPassageId))
        ? String(option.targetPassageId)
        : null,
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
      toneTag: option.toneTag,
    })),
  };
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
