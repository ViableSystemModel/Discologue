import * as Y from "yjs";
import type { DamagedText } from "../domain/schema";
import { report } from "../errors/errors";

export type TextOwner = DamagedText["of"];
export type TextUpdate = { of: TextOwner; id: string; update: Uint8Array };

type Text = {
  of: TextOwner; id: string; doc: Y.Doc; text: Y.Text; mine: Y.UndoManager; unsent: Uint8Array[]; shown: string;
  /** Whether part of it can't be read, and nobody has edited it since. */
  damaged: boolean;
};

/** Typing within this time of the last key is undone together with it. */
const BURST_MS = 1000;

/** Marks what the person typed, as opposed to what arrived or what a new Passage started with. */
const TYPED = Symbol("typed");
const ARRIVED = Symbol("arrived");
const STARTED = Symbol("started");

/** Whether this place is in the middle of a character that takes two. */
const isSplit = (text: string, at: number) => /^[\uD800-\uDBFF][\uDC00-\uDFFF]$/.test(text.slice(Math.max(at - 1, 0), at + 1));

/** Says why not all of this update could be added. What an error says could have some of the text in it. */
function apply(doc: Y.Doc, update: Uint8Array): string | undefined {
  try {
    const { structs, ds } = Y.decodeUpdate(update);
    Y.applyUpdate(doc, update, ARRIVED);
    const isHere = (client: number, end: number) => Y.getState(doc.store, client) >= end;
    const isWhole = structs.every(({ id, length }) => isHere(id.client, id.clock + length)) &&
      [...ds.clients].every(([client, deleted]) => deleted.every(({ clock, len }) => isHere(client, clock + len)));
    return isWhole ? undefined : "an update builds on one that's missing.";
  } catch {
    return "an update can't be read.";
  }
}

/** The texts of a Conversation. Several people can type in the same one, and all of it is kept. */
export function createTexts(changed: () => void) {
  const texts = new Map<string, Text>();
  const key = (of: TextOwner, id: string) => `${of}:${id}`;

  const open = (of: TextOwner, id: string): Text => {
    const known = texts.get(key(of, id));
    if (known) return known;
    const doc = new Y.Doc();
    const text = doc.getText("text");
    const mine = new Y.UndoManager(text, { captureTimeout: BURST_MS, trackedOrigins: new Set([TYPED]) });
    const opened: Text = { of, id, doc, text, mine, unsent: [], shown: "", damaged: false };
    doc.on("update", (update: Uint8Array, origin: unknown) => {
      if (origin !== ARRIVED) opened.unsent.push(update);
      opened.shown = text.toString();
      changed();
    });
    texts.set(key(of, id), opened);
    return opened;
  };

  /** What can't be read is left out, so that the rest of the Conversation is still there. */
  const receive = (of: TextOwner, id: string, update: Uint8Array) => {
    const text = open(of, id);
    const problem = apply(text.doc, update);
    if (problem && !text.damaged) report(new Error(`The text of ${of} ${id} is damaged: ${problem}`));
    if (text.damaged === !!problem) return;
    text.damaged = !!problem;
    changed();
  };

  const forget = (of: TextOwner, id: string) => {
    const text = texts.get(key(of, id));
    text?.mine.destroy();
    text?.doc.destroy();
    texts.delete(key(of, id));
  };

  /** Changes only the part that differs, so that others' edits around it survive. */
  const replace = ({ doc, text }: Text, next: string, origin: symbol) => {
    const current = text.toString();
    let prefix = 0;
    while (prefix < current.length && prefix < next.length && current[prefix] === next[prefix]) prefix++;
    let suffix = 0;
    while (
      suffix < current.length - prefix &&
      suffix < next.length - prefix &&
      current[current.length - 1 - suffix] === next[next.length - 1 - suffix]
    ) suffix++;
    // Half an emoji can't be kept, and two of them can begin or end alike.
    if (isSplit(current, prefix) || isSplit(next, prefix)) prefix--;
    if (isSplit(current, current.length - suffix) || isSplit(next, next.length - suffix)) suffix--;
    doc.transact(() => {
      const removed = current.length - prefix - suffix;
      if (removed) text.delete(prefix, removed);
      const inserted = next.slice(prefix, next.length - suffix);
      if (inserted) text.insert(prefix, inserted);
    }, origin);
  };

  return {
    /** Whether anything of it has arrived or been written yet. */
    has: (of: TextOwner, id: string) => texts.has(key(of, id)),
    read: (of: TextOwner, id: string) => texts.get(key(of, id))?.shown ?? "",
    open: (of: TextOwner, id: string) => void open(of, id),
    receive,
    damaged: () => [...texts.values()].filter(({ damaged }) => damaged).map(({ of, id }): DamagedText => ({ of, id })),
    /** For something new. Undoing takes away the whole of it, so its first text isn't a step. */
    start: (of: TextOwner, id: string, text: string) => replace(open(of, id), text, STARTED),
    /** Says whether this began something new to undo, and wasn't more of the same burst. */
    type: (of: TextOwner, id: string, next: string, sameBurst: boolean): boolean => {
      const text = open(of, id);
      if (!sameBurst) text.mine.stopCapturing();
      const before = text.mine.undoStack.length;
      replace(text, next, TYPED);
      return text.mine.undoStack.length > before;
    },
    /** How many bursts it took to find one whose words are still there, or 0 when none are. */
    undo: (of: TextOwner, id: string): number => step(texts.get(key(of, id)), "undo"),
    redo: (of: TextOwner, id: string): number => step(texts.get(key(of, id)), "redo"),
    forgetRedo: () => { for (const { mine } of texts.values()) mine.clear(false, true); },
    hasUnsent: () => [...texts.values()].some((text) => text.unsent.length > 0),
    takeUnsent: (): TextUpdate[] =>
      [...texts.values()].filter((text) => text.unsent.length > 0).map((text) => {
        const update = text.unsent.length === 1 ? text.unsent[0] : Y.mergeUpdates(text.unsent);
        text.unsent = [];
        return { of: text.of, id: text.id, update };
      }),
    putBack: (updates: ReadonlyArray<TextUpdate>) => {
      for (const { of, id, update } of updates) open(of, id).unsent.unshift(update);
    },
    /** Also what wasn't sent. */
    forget,
    clear: () => { for (const { of, id } of [...texts.values()]) forget(of, id); },
  };

  function step(text: Text | undefined, direction: "undo" | "redo"): number {
    if (!text) return 0;
    const stack = () => (direction === "undo" ? text.mine.undoStack : text.mine.redoStack).length;
    const before = stack();
    return text.mine[direction]() ? before - stack() : 0;
  }
}
