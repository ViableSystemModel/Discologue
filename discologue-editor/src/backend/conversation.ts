import * as Y from "yjs";
import { computeAutoLayout } from "../domain/layout";
import type { ConversationGraph, Definitions, PassageNode, StateValue, StateVariableScope, StateVariableType } from "../domain/schema";
import { EMPTY_GRAPH } from "../domain/seed";
import { DbConnection } from "../spacetime_bindings";
import type { MyConversation, Passage, Place as StoredPlace, StateVariableOwner } from "../spacetime_bindings/types";
import { readPassage, readStateVariable, readVoice, storeValue, storeVariableType } from "./dialogue";
import { sendProfile, type Profile } from "./profile";
import type { Server } from "./server";

/** What the server says about a Conversation, to someone with Access to it. */
export type ConversationInfo = MyConversation;

/** A field someone can be in, and what they have selected there if it's text. */
export type Place = {
  subject: "passage" | "voice" | "stateVariable";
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

export type NewVoice = { name: string; title?: string; color: string; portrait?: Uint8Array };

/** Only what changed. A portrait of null is taken away. */
export type VoiceChange = { name?: string; title?: string; color?: string; portrait?: Uint8Array | null };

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
  /** The Voices or State Variables changed. */
  definitions: (definitions: Definitions) => void;
  /** Where everyone else is. */
  presence: (presence: Presence[]) => void;
  error: (message: string) => void;
};

export type ConversationSession = {
  setText: (passageId: string, text: string) => void;
  /** Shows others where the person is. Without a place, they're hidden. */
  setPlace: (place: Place | undefined) => void;
  deletePassage: (passageId: string) => void;
  restorePassage: (passageId: string) => void;
  // These fail with a message for the person when the server refuses.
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
  close: () => void;
};

const PRESENCE_COLORS = ["#e6bb62", "#73c7e8", "#c29bf2", "#ed8973"];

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
  let definitions = "";

  let profile = target.profile;
  let connected = false;
  let closed = false;
  let syncing = false;
  let lastPlace = "";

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
    readPassage(passage, docs.get(String(passage.passageId))?.getText("text").toString() ?? "", options(), live);

  const readDefinitions = (): Definitions => {
    const voices = [...connection.db.conversationVoices.iter()].map((row) => readVoice(row, target.uri));
    const deletedVoices = new Set(voices.filter((voice) => voice.deleted).map((voice) => voice.id));
    const stateVariables = [...connection.db.conversationStateVariables.iter()]
      .map((row) => readStateVariable(row, deletedVoices));
    // In the order they were made. The server doesn't promise one.
    const byAge = (a: { id: string }, b: { id: string }) => Number(a.id) - Number(b.id);
    return { voices: voices.sort(byAge), stateVariables: stateVariables.sort(byAge) };
  };

  /** Compares what the server has with what the page was last told, and tells it the difference. */
  const sync = () => {
    const current = [...connection.db.openConversation.iter()].find((row) => row.conversationId === conversationId);
    if (!current) {
      if (state === "shut") return;
      state = "shut";
      info = undefined;
      lastPlace = "";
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
    if (current.access.tag !== info?.access.tag || current.gameAccess.tag !== info.gameAccess.tag) lastPlace = "";
    const changed = info !== undefined && fingerprint(info) !== fingerprint(current);
    info = current;
    const nextDefinitions = readDefinitions();
    const definitionsChanged = JSON.stringify(nextDefinitions) !== definitions;
    definitions = JSON.stringify(nextDefinitions);

    if (state !== "open") {
      state = "open";
      livePassages = liveIds;
      on.opened(conversationGraph(current, nextDefinitions, live.map((passage) => toNode(passage, liveIds))), current);
      return;
    }
    const before = livePassages;
    livePassages = liveIds;
    if (changed) on.changed(current);
    if (definitionsChanged) on.definitions(nextDefinitions);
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

  const emitPresence = () => {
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
          for (const view of [
            conn.db.openConversation,
            conn.db.conversationPassages,
            conn.db.conversationVoices,
            conn.db.conversationStateVariables,
          ]) {
            view.onInsert(scheduleSync);
            view.onDelete(scheduleSync);
          }
          conn.db.conversationPresence.onInsert(emitPresence);
          conn.db.conversationPresence.onDelete(emitPresence);
          conn.db.passageText.onInsert((_ctx, row) => {
            const doc = docs.get(String(row.passageId));
            if (doc) Y.applyUpdate(doc, row.update, "remote");
          });
          scheduleSync();
          emitPresence();
        })
        .onError((ctx) => on.error(`SpacetimeDB subscription failed: ${ctx.event?.message ?? "unknown error"}`))
        .subscribe([
          `SELECT * FROM open_conversation(${conversationId})`,
          `SELECT * FROM conversation_passages(${conversationId})`,
          `SELECT * FROM conversation_passage_options(${conversationId})`,
          `SELECT * FROM conversation_voices(${conversationId})`,
          `SELECT * FROM conversation_state_variables(${conversationId})`,
          `SELECT * FROM conversation_presence(${conversationId})`,
        ]);
    })
    .onConnectError((_ctx, error) => on.error(`SpacetimeDB connection failed: ${error.message}`))
    .build();

  /** The server decides. This only avoids asking for what it would refuse. */
  const mayShow = (place: Place) =>
    place.subject === "passage" ? canWrite() && isStored(place.id) : info?.gameAccess.tag === "Write" || canWrite();

  /** Changes to what the whole Game shares, or to the Conversation's own State Variables. */
  const define = async (change: (gameId: bigint) => Promise<void>) => {
    if (closed || state !== "open" || !info) throw new Error("The Conversation isn't open.");
    await change(info.gameId);
  };

  const canWrite = () => !closed && state === "open" && info?.access.tag === "Write";

  return {
    setText: (passageId, text) => {
      const doc = docs.get(passageId);
      if (doc && canWrite()) replaceText(doc, text);
    },
    setPlace: (place) => {
      const next = place ? JSON.stringify(place) : "";
      if (closed || state !== "open" || next === lastPlace) return;
      if (place && !mayShow(place)) return;
      lastPlace = next;
      connection.reducers.publishPresence({ conversationId, place: place && storePlace(place) }).catch(() => {
        // Only decoration for others. Try again the next time they move.
        lastPlace = "";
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
    createVoice: async (voice) => {
      const before = new Set([...connection.db.conversationVoices.iter()].map((row) => row.voiceId));
      await define((gameId) => connection.reducers.createVoice({
        gameId, name: voice.name, title: voice.title, color: voice.color, portrait: voice.portrait,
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

function conversationGraph(info: ConversationInfo, definitions: Definitions, nodes: PassageNode[]): ConversationGraph {
  const entryPoint = info.entryPoint === undefined ? undefined : String(info.entryPoint);
  const graph: ConversationGraph = {
    ...EMPTY_GRAPH,
    ...definitions,
    title: info.name,
    subtitle: `Conversation ${info.conversationId}`,
    startNodeId: nodes.find((node) => node.id === entryPoint)?.id ?? nodes[0]?.id ?? "",
    nodes,
  };
  return nodes.every((node) => node.position.x === 0 && node.position.y === 0) ? computeAutoLayout(graph) : graph;
}

function storeOwner(variable: NewStateVariable, conversationId: bigint): StateVariableOwner {
  switch (variable.scope) {
    case "global": return { tag: "Game" };
    case "conversation": return { tag: "Conversation", value: conversationId };
    case "character":
      if (!variable.voiceId) throw new Error("Pick the Voice it belongs to.");
      return { tag: "Voice", value: BigInt(variable.voiceId) };
  }
}

const SUBJECTS = { passage: "Passage", voice: "Voice", stateVariable: "StateVariable" } as const;

const storePlace = (place: Place): StoredPlace => ({
  subject: { tag: SUBJECTS[place.subject], value: BigInt(place.id) },
  field: place.field,
  anchor: place.anchor ?? 0,
  head: place.head ?? 0,
});

const readPlace = ({ subject, field, anchor, head }: StoredPlace): Required<Place> => ({
  subject: subject.tag === "Passage" ? "passage" : subject.tag === "Voice" ? "voice" : "stateVariable",
  id: String(subject.value),
  field,
  anchor,
  head,
});
