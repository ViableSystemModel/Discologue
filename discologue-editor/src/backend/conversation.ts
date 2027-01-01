import { Effect, Layer, Option } from "effect";
import type { ConversationGraph, Definitions, Scene, StateValue, StateVariableScope, StateVariableType } from "../domain/schema";
import { EMPTY_GRAPH } from "../domain/seed";
import type { Content } from "../editing/content";
import { type EditingSession, type EditingStatus, Interrupted, Refused, createEditingSession } from "../editing/session";
import { ExpectedError, guard, report, startRuntime } from "../errors/errors";
import { DbConnection } from "../spacetime_bindings";
import type { MyConversation, Node as StoredNode, NodeText, Place as StoredPlace, StateVariableOwner } from "../spacetime_bindings/types";
import {
  readNode, readOption, readStateVariable, readTextUpdates, readVoice, storeEdit, storeTextUpdate, storeValue, storeVariableType,
} from "./dialogue";
import { lostForGood, neverConnected, RECONNECT, reportConnection } from "./connection";
import { sendProfile, type Profile } from "./profile";
import type { Server } from "./server";

/** What the server says about a Conversation, to someone with Access to it. */
export type ConversationInfo = MyConversation;

/** A field someone can be in, and what they have selected there if it's text. */
export type Place = {
  /** The Conversation itself is for where it starts. */
  subject: "node" | "voice" | "stateVariable" | "conversation";
  id: string;
  field: string;
  anchor?: number;
  head?: number;
};

/** Someone else editing this Conversation, or something it uses. */
export type Presence = Required<Place> & {
  sessionId: string;
  label: string;
  imageUrl?: string;
  color: string;
};

/** Without an identifier, the server makes one from the name. */
export type NewVoice = { name: string; identifier?: string; title?: string; color: string; portrait?: Uint8Array };

/** Only what changed. A portrait of null is taken away. */
export type VoiceChange = { name?: string; identifier?: string; title?: string; color?: string; portrait?: Uint8Array | null };

export type NewStateVariable = {
  name: string;
  type: StateVariableType;
  scope: StateVariableScope;
  /** Which Voice it belongs to, when character-scoped. */
  voiceId?: string;
  enumValues?: ReadonlyArray<string>;
  defaultValue: StateValue;
  autoReset?: boolean;
  description?: string;
};

/** Only what changed. */
export type StateVariableChange = Partial<
  Pick<NewStateVariable, "name" | "enumValues" | "defaultValue" | "autoReset" | "description">
>;

/** What the person sees of a Conversation. */
export type ConversationState =
  | { phase: "loading" }
  /** It doesn't exist, or the person has no Access to it, or has just lost it. */
  | { phase: "shut" }
  | ({ phase: "open"; info: ConversationInfo; graph: ConversationGraph } & EditingStatus);

export type ConversationHandlers = {
  changed: (state: ConversationState) => void;
  /** Where everyone else is. */
  presence: (presence: Presence[]) => void;
  /** Something the person should know about what they just did. */
  note: (message: string) => void;
  /** Something is wrong with the connection itself. Empty once it's fine again. */
  error: (message: string) => void;
};

export type ConversationSession = Pick<EditingSession, "change" | "restoreNode" | "undo" | "redo"> & {
  /** Shows others where the person is. Without a place, they're hidden. */
  setPlace: (place: Place | undefined) => void;
  // These fail with a message for the person when the server refuses.
  setIdentifier: (identifier: string) => Promise<void>;
  /** Gives the new Voice's id. */
  createVoice: (voice: NewVoice) => Promise<string | undefined>;
  updateVoice: (voiceId: string, change: VoiceChange) => Promise<void>;
  deleteVoice: (voiceId: string) => Promise<void>;
  restoreVoice: (voiceId: string) => Promise<void>;
  createStateVariable: (variable: NewStateVariable) => Promise<void>;
  updateStateVariable: (variableId: string, change: StateVariableChange) => Promise<void>;
  deleteStateVariable: (variableId: string) => Promise<void>;
  restoreStateVariable: (variableId: string) => Promise<void>;
  setProfile: (profile: Profile) => void;
  /** Saves what's still waiting now, and not after the person stops typing. */
  flush: () => void;
  /** What came of the last changes, after waiting a moment for them unless the connection is gone. */
  settle: () => Promise<"saved" | "refused" | "unsaved">;
  /** Lets go of the Conversation, once what's still waiting is saved. */
  close: () => void;
};

const PRESENCE_COLORS = ["#e6bb62", "#73c7e8", "#c29bf2", "#ed8973"];

/** How long leaving may take to save the last changes. */
const LAST_SAVE_MS = 3000;

/** What the SDK says when a call's connection broke, before or after the server got it. */
const LOST_CALLS = ["DisconnectedError", "UnknownCallResultError"];

/** Tells what can happen in normal use from bugs, such as a crash in the server. */
function whySaveFailed(error: unknown): Effect.Effect<never, Interrupted | Refused> {
  if (error instanceof Error && LOST_CALLS.includes(error.name)) {
    return Effect.fail(new Interrupted("The connection was lost while saving.", { cause: error }));
  }
  if (error instanceof Error && error.name === "SenderError") {
    report(error);
    return Effect.fail(new Refused(error.message, { cause: error }));
  }
  return Effect.die(error);
}

/** Opens one Conversation and keeps it live until closed. */
export function openConversation(
  target: Server & {
    token: string;
    /** For reconnecting later, when the first one has expired. */
    freshToken?: () => Promise<string>;
    conversationId: bigint;
    profile: Profile;
  },
  on: ConversationHandlers,
): ConversationSession {
  const { conversationId } = target;
  /** Nodes whose texts we've subscribed to, and whether they have arrived. */
  const loadedTexts = new Map<string, boolean>();
  let editing: EditingSession | undefined;
  let phase: ConversationState["phase"] = "loading";
  let info: ConversationInfo | undefined;
  let definitions: Definitions = { voices: [], stateVariables: [] };

  let profile = target.profile;
  let connected = false;
  let watching = false;
  let closed = false;
  let syncing = false;
  let place: Place | undefined;
  let lastPlace = "";

  const readDefinitions = (): Definitions => {
    const voices = [...connection.db.conversationVoices.iter()].map((row) => readVoice(row, target.uri));
    const deletedVoices = new Set(voices.filter((voice) => voice.deleted).map((voice) => voice.id));
    const stateVariables = [...connection.db.conversationStateVariables.iter()]
      .map((row) => readStateVariable(row, deletedVoices));
    // In the order they were made. The server doesn't promise one.
    const byAge = (a: { id: string }, b: { id: string }) => Number(a.id) - Number(b.id);
    return { voices: voices.sort(byAge), stateVariables: stateVariables.sort(byAge) };
  };

  const tell = () => {
    if (closed) return;
    if (phase !== "open" || !editing || !info) return on.changed({ phase: phase === "shut" ? "shut" : "loading" });
    on.changed({ phase, info, graph: conversationGraph(info, definitions, editing.scene()), ...editing.status() });
  };

  /** Rows by the object the SDK keeps them as, which stays the same for as long as they do. */
  const readRow = remembering();

  /** Passes on what the server has now. */
  const sync = () => {
    const current = [...connection.db.openConversation.iter()].find((row) => row.conversationId === conversationId);
    if (!current) {
      if (phase === "shut") return;
      phase = "shut";
      info = undefined;
      lastPlace = "";
      editing?.close();
      editing = undefined;
      tell();
      return;
    }

    // Deleted Nodes too, so that restoring one brings its whole text back.
    const nodes = [...connection.db.conversationNodes.iter()];
    const hasText = ({ content }: StoredNode) => content.tag === "Passage" || content.tag === "Options";
    const unread = nodes.filter(hasText).map(({ nodeId }) => String(nodeId)).filter((id) => !loadedTexts.has(id));
    if (unread.length > 0) {
      for (const id of unread) loadedTexts.set(id, false);
      connection
        .subscriptionBuilder()
        .onApplied(guard(() => {
          for (const id of unread) loadedTexts.set(id, true);
          scheduleSync();
        }))
        .onError(guard((ctx) => {
          on.error(`Could not load the text: ${ctx.event?.message ?? "unknown error"}`);
          report(ctx.event);
        }))
        .subscribe(unread.map((id) => `SELECT * FROM node_text(${id})`));
    }
    // Showing a Node before its text would let someone type over what they can't see. One that
    // the person made themselves is theirs to type in right away.
    const ready = nodes.filter((node) =>
      !hasText(node) || loadedTexts.get(String(node.nodeId)) || editing?.knowsTextOf(String(node.nodeId)));
    if (phase !== "open" && ready.length < nodes.length) return;

    if (current.access.tag !== info?.access.tag || current.gameAccess.tag !== info.gameAccess.tag) lastPlace = "";
    info = current;
    const nextDefinitions = readDefinitions();
    if (JSON.stringify(nextDefinitions) !== JSON.stringify(definitions)) definitions = nextDefinitions;
    const content: Content = {
      name: current.name,
      start: current.start === undefined ? null : String(current.start),
      startPosition: current.startPosition,
      nodes: new Map(ready.map((row) => [String(row.nodeId), readRow(row, readNode)])),
      options: new Map([...connection.db.conversationResponseOptions.iter()]
        .map((row) => [String(row.responseOptionId), readRow(row, readOption)])),
    };
    if (editing) {
      editing.receive(content);
    } else {
      editing = startEditing(content);
      receiveTexts(connection.db.nodeText.iter());
    }
    editing.setMayWrite(current.access.tag === "Write");
    if (phase === "open") return; // The editing session says when to look again.
    phase = "open";
    tell();
  };

  const receiveTexts = (rows: Iterable<NodeText>) => {
    for (const { of, id, update } of readTextUpdates(rows)) editing?.receiveText(of, id, update);
  };

  const startEditing = (content: Content) => createEditingSession(content, {
    save: (edits, texts) => Effect.tryPromise({
      try: async () => connection.reducers.editConversation({
        conversationId, edits: [...edits.map(storeEdit), ...texts.map(storeTextUpdate)],
      }),
      catch: (error) => error,
    }).pipe(
      Effect.catch(whySaveFailed),
      // The rows are here by now, but may not have been passed on yet. It's saved, even if this fails.
      Effect.tap(() => Effect.sync(() => { if (syncing && !closed) guard(sync)(); })),
    ),
    texts: () => readTextUpdates(connection.db.nodeText.iter()),
  }, {
    changed: tell,
    note: (message) => { if (!closed) on.note(message); },
    nameOf: (userId) => userId === String(info?.userId)
      ? undefined
      : [...connection.db.conversationEditors.iter()].find((each) => String(each.userId) === userId)?.label ?? "Someone",
  });

  // One change can touch several views, so look once they've all been updated.
  const scheduleSync = () => {
    if (syncing) return;
    syncing = true;
    queueMicrotask(guard(() => {
      syncing = false;
      if (!closed) sync();
    }));
  };

  const emitPresence = guard(() => {
    if (closed) return;
    const mine = connection.connectionId.toHexString();
    on.presence([...connection.db.conversationPresence.iter()].flatMap((row) => {
      const sessionId = row.connectionId.toHexString();
      if (sessionId === mine) return [];
      return [{
        ...readPlace(row.place),
        sessionId,
        label: row.label,
        imageUrl: row.imageUrl,
        color: PRESENCE_COLORS[parseInt(sessionId.slice(-2), 16) % PRESENCE_COLORS.length],
      }];
    }));
  });

  const connection: DbConnection = DbConnection.builder()
    .withUri(target.uri)
    .withDatabaseName(target.database)
    .withToken(target.token)
    .withAutomaticReconnect(RECONNECT)
    .withTokenProvider(target.freshToken ?? (async () => target.token))
    .onConnect(guard((conn) => {
      connected = true;
      sendProfile(conn, profile);
      conn
        .subscriptionBuilder()
        // Again after each reconnect, once everything is up to date.
        .onApplied(guard(() => {
          if (!watching) watch(conn);
          watching = true;
          sync();
          editing?.setConnected(true);
          lastPlace = "";
          publishPlace();
          emitPresence();
          on.error("");
        }))
        .onError(guard((ctx) => {
          on.error(`SpacetimeDB subscription failed: ${ctx.event?.message ?? "unknown error"}`);
          report(ctx.event);
        }))
        .subscribe([
          `SELECT * FROM open_conversation(${conversationId})`,
          `SELECT * FROM conversation_nodes(${conversationId})`,
          `SELECT * FROM conversation_response_options(${conversationId})`,
          `SELECT * FROM conversation_editors(${conversationId})`,
          `SELECT * FROM conversation_voices(${conversationId})`,
          `SELECT * FROM conversation_state_variables(${conversationId})`,
          `SELECT * FROM conversation_presence(${conversationId})`,
        ]);
    }))
    .onDisconnect(guard((_ctx, error, nextAttempt) => {
      if (error) reportConnection(error);
      if (closed) return;
      editing?.setConnected(false);
      on.presence([]);
      if (nextAttempt === undefined) on.error(lostForGood(error));
    }))
    .onConnectError(guard((_ctx, error, nextAttempt) => {
      reportConnection(error);
      if (!closed && nextAttempt === undefined) on.error(watching ? lostForGood(error) : neverConnected(error));
    }))
    .build();

  const runtime = startRuntime(Layer.empty);

  const watch = (conn: DbConnection) => {
    for (const view of [
      conn.db.openConversation,
      conn.db.conversationNodes,
      conn.db.conversationResponseOptions,
      conn.db.conversationEditors,
      conn.db.conversationVoices,
      conn.db.conversationStateVariables,
    ]) {
      view.onInsert(scheduleSync);
      view.onDelete(scheduleSync);
    }
    conn.db.conversationPresence.onInsert(emitPresence);
    conn.db.conversationPresence.onDelete(emitPresence);
    // One message can bring many, which the SDK announces one at a time.
    let arrived: NodeText[] = [];
    conn.db.nodeText.onInsert(guard((_ctx, row: NodeText) => {
      // Without a session yet, it reads them all when it starts.
      if (!editing || arrived.push(row) > 1) return;
      queueMicrotask(guard(() => {
        const rows = arrived;
        // First, so that one that can't be read doesn't hold up those after it.
        arrived = [];
        receiveTexts(rows);
      }));
    }));
  };

  const lastSave = Effect.promise(async () => editing?.flush() ?? true);

  const canWrite = () => info?.access.tag === "Write";

  /** The server decides. This only avoids asking for what it would refuse. */
  const mayShow = (to: Place) =>
    canWrite() || ((to.subject === "voice" || to.subject === "stateVariable") && info?.gameAccess.tag === "Write");

  const publishPlace = () => {
    const next = place ? JSON.stringify(place) : "";
    if (closed || phase !== "open" || next === lastPlace) return;
    if (place && !mayShow(place)) return;
    lastPlace = next;
    connection.reducers.publishPresence({ conversationId, place: place && storePlace(place) }).catch((error: unknown) => {
      // Only decoration for others. Try again the next time they move.
      lastPlace = "";
      report(error);
    });
  };

  /** Changes to what the whole Game shares, or to the Conversation's own State Variables. */
  const define = async (change: (gameId: bigint) => Promise<void>) => {
    if (closed || phase !== "open" || !info) throw new ExpectedError("The Conversation isn't open.");
    await change(info.gameId);
  };

  return {
    change: (update) => editing?.change(update),
    restoreNode: (nodeId) => editing?.restoreNode(nodeId),
    undo: () => editing?.undo(),
    redo: () => editing?.redo(),
    setPlace: (next) => {
      place = next;
      publishPlace();
    },
    setIdentifier: (identifier) =>
      define(() => connection.reducers.setConversationIdentifier({ conversationId, identifier })),
    createVoice: async (voice) => {
      const before = new Set([...connection.db.conversationVoices.iter()].map((row) => row.voiceId));
      await define((gameId) => connection.reducers.createVoice({
        gameId, name: voice.name, identifier: voice.identifier, title: voice.title, color: voice.color, portrait: voice.portrait,
      }));
      // A reducer can't answer with the id, but the Voice is here by the time it's done.
      const created = [...connection.db.conversationVoices.iter()]
        .find((row) => !before.has(row.voiceId) && row.name === voice.name.trim());
      return created && String(created.voiceId);
    },
    updateVoice: (voiceId, { portrait, ...change }) =>
      define(() => connection.reducers.updateVoice({
        voiceId: BigInt(voiceId),
        change: {
          name: change.name,
          identifier: change.identifier,
          title: change.title,
          color: change.color,
          portrait: portrait ? { tag: "Replace", value: portrait } : { tag: portrait === null ? "Remove" : "Keep" },
        },
      })),
    deleteVoice: (voiceId) => define(() => connection.reducers.deleteVoice({ voiceId: BigInt(voiceId) })),
    restoreVoice: (voiceId) => define(() => connection.reducers.restoreVoice({ voiceId: BigInt(voiceId) })),
    createStateVariable: (variable) =>
      define((gameId) => connection.reducers.createStateVariable({
        gameId,
        belongsTo: storeOwner(variable, conversationId),
        name: variable.name,
        valueType: storeVariableType(variable.type),
        enumValues: [...variable.enumValues ?? []],
        defaultValue: storeValue(variable.defaultValue),
        autoReset: variable.autoReset ?? false,
        description: variable.description,
      })),
    updateStateVariable: (variableId, change) =>
      define(() => connection.reducers.updateStateVariable({
        stateVariableId: BigInt(variableId),
        change: {
          name: change.name,
          enumValues: change.enumValues && [...change.enumValues],
          defaultValue: change.defaultValue === undefined ? undefined : storeValue(change.defaultValue),
          autoReset: change.autoReset,
          description: change.description,
        },
      })),
    deleteStateVariable: (variableId) =>
      define(() => connection.reducers.deleteStateVariable({ stateVariableId: BigInt(variableId) })),
    restoreStateVariable: (variableId) =>
      define(() => connection.reducers.restoreStateVariable({ stateVariableId: BigInt(variableId) })),
    setProfile: (next) => {
      profile = next;
      if (connected && !closed) sendProfile(connection, next);
    },
    flush: () => void editing?.flush(),
    settle: async () => {
      const { unsaved, saving } = editing?.status() ?? {};
      if (!unsaved) return "saved";
      if (saving !== "saving") return "unsaved";
      const isKept = await runtime.runPromise(lastSave.pipe(Effect.timeoutOption(LAST_SAVE_MS)));
      return Option.match(isKept, { onNone: () => "unsaved", onSome: (isKept) => (isKept ? "saved" : "refused") });
    },
    close: () => {
      if (closed) return;
      closed = true;
      runtime.runFork(lastSave.pipe(
        Effect.timeoutOption(LAST_SAVE_MS),
        Effect.ensuring(Effect.sync(() => editing?.close())),
        Effect.ensuring(Effect.sync(() => connection.disconnect())),
      ));
    },
  };
}

/** Reads each object once. */
function remembering() {
  const known = new WeakMap<object, unknown>();
  return <Row extends object, Result>(row: Row, read: (row: Row) => Result): Result => {
    if (!known.has(row)) known.set(row, read(row));
    return known.get(row) as Result;
  };
}

const conversationGraph = (info: ConversationInfo, definitions: Definitions, scene: Scene): ConversationGraph =>
  ({ ...EMPTY_GRAPH, ...definitions, ...scene, id: String(info.conversationId), identifier: info.identifier });

function storeOwner(variable: NewStateVariable, conversationId: bigint): StateVariableOwner {
  switch (variable.scope) {
    case "global": return { tag: "Game" };
    case "conversation": return { tag: "Conversation", value: conversationId };
    case "character":
      if (!variable.voiceId) throw new ExpectedError("Pick the Voice it belongs to.");
      return { tag: "Voice", value: BigInt(variable.voiceId) };
  }
}

const SUBJECTS = { node: "Node", voice: "Voice", stateVariable: "StateVariable", conversation: "Conversation" } as const;
const SUBJECTS_READ = { Node: "node", Voice: "voice", StateVariable: "stateVariable", Conversation: "conversation" } as const;

const storePlace = (place: Place): StoredPlace => ({
  subject: { tag: SUBJECTS[place.subject], value: BigInt(place.id) },
  field: place.field,
  anchor: place.anchor ?? 0,
  head: place.head ?? 0,
});

const readPlace = ({ subject, field, anchor, head }: StoredPlace): Required<Place> => ({
  subject: SUBJECTS_READ[subject.tag],
  id: String(subject.value),
  field,
  anchor,
  head,
});
