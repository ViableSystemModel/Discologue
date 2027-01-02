import { Effect, type Fiber, Layer } from "effect";
import type { Scene } from "../domain/schema";
import { isNumbered } from "../domain/checks";
import { KINDS } from "../domain/nodes";
import { ExpectedError, guard, report, startRuntime } from "../errors/errors";
import {
  type Cell, type Content, type Edit, type NodeRecord, type OptionRecord, type Part, applyEdits, createSceneReader, editsBetween, isLive, itemsIn, optionsIn, readCell,
  recordsOf, same, sameCell, sameIn,
} from "./content";
import { type TextOwner, type TextUpdate, createTexts } from "./texts";

/** The connection broke during a save, so it isn't known whether the edits arrived. */
export class Interrupted extends ExpectedError {
  readonly _tag = "Interrupted";
}

/** The server didn't allow a save. The message says why. */
export class Refused extends ExpectedError {
  readonly _tag = "Refused";
}

/** What the session needs from the server. */
export type Store = {
  /**
   * Saves all of it or none. Once it succeeds, the session has received the result. Saving the same
   * twice does no harm. Anything else that goes wrong is a defect, which the session reports.
   */
  save: (edits: ReadonlyArray<Edit>, texts: ReadonlyArray<TextUpdate>) => Effect.Effect<void, Interrupted | Refused>;
  /** Every update the server has to the texts, for going back to them. */
  texts: () => Iterable<TextUpdate>;
};

export type EditingHandlers = {
  /** Something about the scene or status may be different. Comes once for changes made together. */
  changed: () => void;
  /** Something the person should know about what they just did. */
  note: (message: string) => void;
  /** Who someone else is. Undefined for the person themselves. */
  nameOf: (userId: string) => string | undefined;
};

export type EditingStatus = {
  /** Paused is when it has taken so long to reconnect that nothing more can be changed. */
  saving: "saved" | "saving" | "reconnecting" | "paused";
  /** Whether anything the person did would be lost if they left now. */
  unsaved: boolean;
  canEdit: boolean;
  canUndo: boolean;
  canRedo: boolean;
};

/** While typing, waits this long for more before saving. */
const TYPING_PAUSE_MS = 300;
/** Typing in the same field within this time of the last key is undone together with it. */
const BURST_MS = 1000;
/** Working on for longer without a connection could put old changes on top of others' newer ones. */
const OFFLINE_GRACE_MS = 10_000;
const MAX_STEPS = 100;

/** After this many, the rest is refused too. By then something is wrong that no smaller part would avoid. */
const MAX_REFUSALS = 50;

type Item = Edit | TextUpdate;
const isText = (item: Item): item is TextUpdate => "update" in item;
const isEdit = (item: Item): item is Edit => !isText(item);

type Change = Cell & { before: unknown; after: unknown };
/** Something new, as it was made. What's new inside of it goes away with it, and isn't a part of its own. */
type Created = { of: Part; id: string; as: unknown };
/** One thing the person did. */
type Step =
  | { kind: "edit"; changes: Change[]; created: Created[]; at: number }
  /** A burst of typing. What it changed is kept with the text. */
  | { kind: "text"; of: TextOwner; id: string };

/**
 * Someone editing a Conversation that others may be editing too. Shows what the server has plus
 * what the person changed since, saves that by itself, and undoes only what they did.
 */
export function createEditingSession(initial: Content, store: Store, on: EditingHandlers) {
  let server = initial;
  let unsent: Edit[] = [];
  let sending: Item[] | undefined;
  /** Whether a bug got in the way of what's being sent. */
  let hasBroken = false;
  let past: Step[] = [];
  let future: Step[] = [];
  /** By Check: the name the person gave it, where the server put a number after it. */
  const numbered = new Map<string, { asked: string; got: string }>();

  let mayWrite = false;
  let connected = true;
  let paused = false;
  let closed = false;
  /** Waiting for more typing before saving. */
  let typingPause: Fiber.Fiber<void> | undefined;
  /** Waiting for the connection to come back. */
  let offlineGrace: Fiber.Fiber<void> | undefined;
  let waiting: { done: (isKept: boolean) => void; isKept: boolean }[] = [];

  /** Everything that takes time runs in here, and stops when the session closes. */
  const runtime = startRuntime(Layer.empty);
  const later = (ms: number, work: () => void) =>
    runtime.runFork(Effect.sleep(ms).pipe(Effect.andThen(Effect.sync(work))));

  let telling = false;
  const changed = () => {
    shown = undefined;
    if (telling || closed) return;
    telling = true;
    queueMicrotask(guard(() => {
      telling = false;
      if (!closed) on.changed();
    }));
  };

  const texts = createTexts(changed);
  const readScene = createSceneReader();
  let shown: { content: Content; scene: Scene } | undefined;
  const contentNow = () => applyEdits(server, [...(sending ?? []).filter(isEdit), ...unsent]);
  const current = () => {
    if (!shown) {
      const content = contentNow();
      shown = { content, scene: { ...readScene(content, texts.read, on.nameOf), damagedTexts: texts.damaged() } };
    }
    return shown;
  };

  const canEdit = () => mayWrite && !paused && !closed;
  const allSaved = () => !sending && unsent.length === 0 && !texts.hasUnsent();

  // ---- Saving ----

  const send = () => {
    stopTypingPause();
    if (sending || !connected || closed) return;
    if (allSaved()) return tellSettled();
    sending = [...unsent, ...texts.takeUnsent()];
    unsent = [];
    hasBroken = false;
    const refusals: Refused[] = [];
    runtime.runFork(Effect.match(saveAllowed(sending, refusals), {
      onSuccess: () => {
        sending = undefined;
        if (refusals.length > 0) noteRefused(refusals);
        changed();
        // What was typed meanwhile waits for its own pause.
        if (!typingPause) send();
      },
      onFailure: () => {
        const left = sending ?? [];
        sending = undefined;
        unsent = [...left.filter(isEdit), ...unsent];
        texts.putBack(left.filter(isText));
        if (refusals.length > 0) noteRefused(refusals);
        changed();
        // The connection may be back already. If the session hasn't heard that it broke, this
        // tries again until it has.
        sendSoon(true);
      },
    }));
  };

  const saveItems = (items: Item[]) =>
    Effect.suspend(() => store.save(items.filter(isEdit), items.filter(isText))).pipe(
      // To the person, a bug looks the same as a refusal.
      Effect.catchDefect((defect) => {
        // The smaller parts of a save most likely break the same way.
        if (!hasBroken) report(defect);
        hasBroken = true;
        return Effect.fail(new Refused(defect instanceof Error ? defect.message : String(defect), { cause: defect }));
      }),
      // A save can't be taken back, so closing the session only stops what comes after it. If it
      // breaks, that's still reported.
      Effect.uninterruptible,
    );

  /**
   * Saves what the server allows. It refuses all of a save when it refuses a part, so what's
   * refused is then saved in halves. What builds on something refused is refused as well.
   */
  const saveAllowed: (items: Item[], refusals: Refused[]) => Effect.Effect<void, Interrupted> = Effect.fnUntraced(
    function* (items, refusals) {
      const refused = yield* saveItems(items).pipe(
        Effect.as(undefined),
        Effect.catchTag("Refused", (error) => Effect.succeed(error)),
      );
      if (refused && items.length > 1 && mayWrite && refusals.length < MAX_REFUSALS) {
        const half = Math.ceil(items.length / 2);
        yield* saveAllowed(items.slice(0, half), refusals);
        yield* saveAllowed(items.slice(half), refusals);
        return;
      }
      sending = sending?.filter((item) => !items.includes(item));
      if (refused) {
        // Without Write, there's no use in asking for what still waits.
        const lost = mayWrite ? items : [...items, ...unsent, ...texts.takeUnsent()];
        if (!mayWrite) unsent = [];
        for (const item of lost) {
          refusals.push(refused);
          if (isText(item)) dropText(item);
          else dropEdit(item);
        }
      }
      changed();
    },
  );

  const noteRefused = (refusals: Refused[]) => {
    for (const each of waiting) each.isKept = false;
    const others = refusals.length > 1 ? " Some of your other changes couldn't be saved either." : "";
    on.note(`This couldn't be saved: ${refusals[0].message}${others}`);
  };

  const tellSettled = () => {
    for (const { done, isKept } of waiting.splice(0)) done(isKept);
  };

  const stopTypingPause = () => {
    typingPause?.interruptUnsafe();
    typingPause = undefined;
  };

  /** Takes a refused edit out of what can be undone, along with the steps that led up to it. */
  const dropEdit = (edit: Edit) => {
    const id = edit.of === "conversation" ? undefined : edit.id;
    /** A Passage's text goes by its Node. */
    const isAbout = (part: { of: string; id?: string }) => (part.of === "passage" ? "node" : part.of) === edit.of && part.id === id;
    const now = readCell(contentNow(), edit);
    /** `end` is how a cell is when the last of these steps is the next to take. */
    const without = (steps: Step[], end: "before" | "after") => {
      let isReached = false;
      return steps.toReversed().flatMap((step): Step[] => {
        if (step.kind === "text") return edit.field === "created" && isAbout(step) ? [] : [step];
        const isLost = edit.field === "created" || (edit.field === "deleted" && now === (end === "after"));
        const created = step.created.filter((part) => !isLost || !isAbout(part));
        const changes = step.changes.filter((change) => {
          if (edit.field === "created") return !isAbout(change);
          if (isReached || !sameCell(change, edit)) return true;
          isReached = sameIn(edit.field, change[end], now);
          return isReached;
        });
        return changes.length + created.length > 0 ? [{ ...step, changes, created }] : [];
      }).reverse();
    };
    past = without(past, "after");
    future = without(future, "before");
  };

  /** Back to what the server has of it. All that was typed after what's refused builds on it. */
  const dropText = ({ of, id }: TextUpdate) => {
    texts.forget(of, id);
    for (const row of store.texts()) if (row.of === of && row.id === id) texts.receive(of, id, row.update);
    const isElsewhere = (step: Step) => step.kind !== "text" || step.of !== of || step.id !== id;
    past = past.filter(isElsewhere);
    future = future.filter(isElsewhere);
  };

  const sendSoon = (typing: boolean) => {
    stopTypingPause();
    if (!typing) return send();
    typingPause = later(TYPING_PAUSE_MS, () => {
      // Otherwise `send` would stop the very work it runs in, and nobody would hear of an error in it.
      typingPause = undefined;
      send();
    });
  };

  const queue = (edits: ReadonlyArray<Edit>) => {
    for (const edit of edits) {
      // A value replaces the one that was still waiting. What decides whether later edits are
      // allowed keeps its order.
      const orderMatters = edit.field === "created" || edit.field === "deleted";
      if (!orderMatters) unsent = unsent.filter((waiting) => !sameCell(waiting, edit));
      unsent.push(edit);
    }
  };

  // ---- Undo ----

  const remember = (step: Step) => {
    past = [...past.slice(1 - MAX_STEPS), step];
    future = [];
    texts.forgetRedo();
  };

  const rememberEdit = (changes: Change[], created: Created[], typing: boolean) => {
    const last = past.at(-1);
    const now = Date.now();
    if (typing && last?.kind === "edit" && now - last.at < BURST_MS && last.changes.length === 1 && sameCell(last.changes[0], changes[0])) {
      last.changes = [{ ...last.changes[0], after: changes[0].after }];
      last.at = now;
      if (sameIn(last.changes[0].field, last.changes[0].before, last.changes[0].after)) past = past.slice(0, -1);
      future = [];
      texts.forgetRedo();
    } else {
      // Something later than now, so that a click is never taken for more of the same typing.
      remember({ kind: "edit", changes, created, at: typing ? now : -Infinity });
    }
  };

  /** The server puts a number after a name that's taken. It's still the one the person gave. */
  const askedCode = (id: string, code: string) => {
    const known = numbered.get(id);
    return known?.got === code ? known.asked : code;
  };

  /** What came of the names in what's being saved. */
  const noticeNumbers = (content: Content) => {
    if (!sending) return;
    const edits = sending.filter(isEdit);
    const expected = applyEdits(server, edits).nodes;
    for (const [id, check] of content.nodes) {
      const wanted = expected.get(id);
      if (check.kind !== "check" || wanted?.kind !== "check") continue;
      // Someone else may have changed it before this arrived.
      const isOwn = (check.changedBy !== undefined && on.nameOf(check.changedBy) === undefined) ||
        edits.some((edit) => edit.of === "node" && edit.id === id && (edit.field === "code" || edit.field === "created"));
      if (isOwn && isNumbered(check.code, wanted.code)) numbered.set(id, { asked: askedCode(id, wanted.code), got: check.code });
    }
  };

  /** What was put into a Stack rather than made there. Nobody has worked on a new Stack by changing those. */
  const putIn = (changes: ReadonlyArray<Change>) => new Set(changes.flatMap(({ field, id }) => (field === "within" ? [id!] : [])));
  /** Everything in a part that someone could have changed. */
  const snapshot = (content: Content, { of, id }: { of: Part; id: string }, already: ReadonlySet<string>): unknown => {
    const strip = ({ changedBy: _, createdAt: __, ...rest }: Partial<NodeRecord & OptionRecord>) => rest;
    const optionAs = (optionId: string, option: OptionRecord) => ({ ...strip(option), text: texts.read("option", optionId) });
    const nodeAs = (nodeId: string, node: NodeRecord): object => ({
      ...strip(node),
      ...(node.kind === "check" && { code: askedCode(nodeId, node.code) }),
      text: node.kind === "passage" ? texts.read("passage", nodeId) : undefined,
      options: node.kind === "options" ? optionsIn(content, nodeId).map(([each, option]) => [each, optionAs(each, option)]) : undefined,
      items: node.kind === "stack" ? itemsIn(content, nodeId).map(([each, item]) => (already.has(each) ? [each] : [each, nodeAs(each, item)])) : undefined,
    });
    if (of === "option") {
      const option = content.options.get(id);
      return option && optionAs(id, option);
    }
    const node = content.nodes.get(id);
    return node && nodeAs(id, node);
  };

  const whoChanged = (content: Content, of: Edit["of"], id: string | undefined) => {
    const by = of === "conversation" ? undefined : recordsOf(content, of).get(id!)?.changedBy;
    return by === undefined ? undefined : on.nameOf(by);
  };

  const isGone = (content: Content, of: Part, id: string): boolean => {
    if (of === "node") return !isLive(content, id);
    const option = content.options.get(id);
    return !option || option.deleted || !isLive(content, option.nodeId);
  };

  /** What it's in, if that's gone. Bringing it back would then show nothing. */
  const goneAround = (content: Content, of: Part, id: string): string | undefined => {
    if (of === "option") return isLive(content, content.options.get(id)!.nodeId) ? undefined : "Options";
    const { within } = content.nodes.get(id)!;
    return !within || isLive(content, within.stackId) ? undefined : "Stack";
  };

  const kindOf = (content: Content, of: Part, id: string) => (of === "option" ? "Response Option" : KINDS[content.nodes.get(id)!.kind].label);

  /** Why each part of a step stays as it is. */
  type Skipped = string[];

  /** Gives the changes it made, in the order of the step. */
  const stepChanges = (changes: ReadonlyArray<Change>, back: boolean, skipped: Skipped): Change[] => {
    const done: Change[] = [];
    // Backwards when undoing, as the later ones may build on the earlier ones.
    for (const change of back ? changes.toReversed() : changes) {
      const [from, to] = back ? [change.after, change.before] : [change.before, change.after];
      const { of, id, field } = change;
      const content = contentNow();
      const what = FIELD_NAMES[field];
      const stored = readCell(content, change);
      const now = field === "code" && !same(stored, from) ? askedCode(id!, stored as string) : stored;
      if (field === "deleted") {
        if (now === to) continue;
        const around = goneAround(content, of as Part, id!);
        if (around) {
          skipped.push(`The ${around} it's in was deleted.`);
          continue;
        }
      } else if (of !== "conversation" && isGone(content, of, id!)) {
        skipped.push(`What had this ${what} was deleted.`);
        continue;
      } else if (!sameIn(field, now, from)) {
        if (!sameIn(field, now, to)) skipped.push(`${whoChanged(content, of, id) ?? "Someone"} has changed this ${what} since.`);
        continue;
      }
      const { before: _, after: __, ...cell } = change;
      queue([{ ...cell, value: to } as Edit]);
      done.push(change);
    }
    return back ? done.reverse() : done;
  };

  const stepEdit = (step: Extract<Step, { kind: "edit" }>, back: boolean, skipped: Skipped): Step | undefined => {
    const { content } = current();
    if (!back) {
      const created = step.created.filter(({ of, id }) => recordsOf(content, of).get(id)?.deleted);
      queue(created.map(({ of, id }) => ({ of, id, field: "deleted", value: false })));
      const changes = stepChanges(step.changes, back, skipped);
      return created.length + changes.length > 0 ? { ...step, created, changes, at: -Infinity } : undefined;
    }
    const worked: Created[] = [];
    const already = putIn(step.changes);
    const created = step.created.filter((part) => {
      const { of, id, as } = part;
      if (isGone(content, of, id)) return false;
      if (same(snapshot(content, part, already), as)) return true;
      worked.push(part);
      return false;
    });
    for (const { of, id } of worked) skipped.push(`Someone else has worked on that new ${kindOf(content, of, id)}. You can still delete it.`);
    // What changed together with something new is about that, such as the link to it, and stays for as long as that does.
    const changes = worked.length > 0 ? [] : stepChanges(step.changes, back, skipped);
    queue(created.map(({ of, id }) => ({ of, id, field: "deleted", value: true })));
    return created.length + changes.length > 0 ? { ...step, created, changes, at: -Infinity } : undefined;
  };

  const stepText = (step: Extract<Step, { kind: "text" }>, back: boolean, skipped: Skipped): Step | undefined => {
    if (isGone(current().content, step.of === "passage" ? "node" : "option", step.id)) {
      skipped.push("What you typed that in was deleted.");
      return undefined;
    }
    const bursts = back ? texts.undo(step.of, step.id) : texts.redo(step.of, step.id);
    if (bursts === 0) {
      skipped.push("Someone has replaced what you typed there.");
      return undefined;
    }
    // Bursts with nothing left of them were passed over, so they're no longer steps of their own.
    const from = back ? past : future;
    for (let extra = bursts - 1; extra > 0; extra--) {
      const at = from.findLastIndex((other) => other.kind === "text" && other.of === step.of && other.id === step.id);
      if (at >= 0) from.splice(at, 1);
    }
    return step;
  };

  const move = (back: boolean) => {
    const from = back ? past : future;
    if (!canEdit() || from.length === 0) return;
    const step = from.pop()!;
    const skipped: Skipped = [];
    const done = step.kind === "edit" ? stepEdit(step, back, skipped) : stepText(step, back, skipped);
    if (done) (back ? future : past).push(done);
    changed();
    sendSoon(false);
    const [reason] = skipped;
    if (skipped.length === 1) on.note(done ? `Part of this wasn't ${back ? "undone" : "redone"}. ${reason}` : `Nothing was ${back ? "undone" : "redone"}. ${reason}`);
    else if (reason) on.note(`${skipped.length} things weren't ${back ? "undone" : "redone"}, because they have changed since.`);
  };

  // ---- What the page can do ----

  return {
    scene: () => current().scene,
    status: (): EditingStatus => ({
      saving: paused ? "paused" : !connected ? "reconnecting" : allSaved() ? "saved" : "saving",
      unsaved: !allSaved(),
      canEdit: canEdit(),
      canUndo: canEdit() && past.length > 0,
      canRedo: canEdit() && future.length > 0,
    }),

    /** Makes the scene what `update` returns. All of it is one step to undo, except that each text is its own. */
    change: (update: (scene: Scene) => Scene) => {
      if (!canEdit()) return;
      const before = current();
      const difference = editsBetween(before.content, before.scene, update(before.scene));
      const { edits } = difference;
      if (edits.length === 0 && difference.texts.length === 0) return;

      const created = edits.filter((edit) => edit.field === "created");
      /** What's in something new is new itself. */
      const isNew = (of: string, id: string | undefined) => created.some((edit) => edit.id === id && edit.of === of);
      queue(edits);
      shown = undefined;
      for (const edit of created) {
        if (edit.of === "option") texts.open("option", edit.id);
        else if (edit.value.kind === "passage") texts.open("passage", edit.id);
      }
      const after = contentNow();

      let typing = true;
      for (const { of, id, text } of difference.texts) {
        if (isNew(of === "passage" ? "node" : of, id)) {
          texts.start(of, id, text);
          continue;
        }
        const last = past.at(-1);
        const sameBurst = last?.kind === "text" && last.of === of && last.id === id;
        if (texts.type(of, id, text, sameBurst)) remember({ kind: "text", of, id });
        else if (future.length > 0) {
          future = [];
          texts.forgetRedo();
        }
      }
      if (edits.length > 0) {
        const changes = edits
          .filter((edit) => edit.field !== "created" && !isNew(edit.of, "id" in edit ? edit.id : undefined))
          .map((edit): Change => {
            const { value, ...cell } = edit;
            return { ...cell, before: readCell(before.content, cell), after: value };
          });
        typing = created.length === 0 && changes.length === 1 && isTyping(changes[0]);
        // What's in something new goes away with it.
        const tops = created.filter((edit) =>
          (edit.of === "node" ? !isNew("node", after.nodes.get(edit.id)!.within?.stackId) : !isNew("node", edit.value)));
        rememberEdit(changes, tops.map(({ of, id }) => ({ of, id, as: snapshot(after, { of, id }, putIn(changes)) })), typing);
      }
      changed();
      sendSoon(typing);
    },
    /** A portal brings back its exit. */
    restoreNode: (id: string) => {
      const { content } = current();
      const node = content.nodes.get(id);
      if (!canEdit() || !node?.deleted) return;
      const back = [id, ...(node.kind === "portal" && content.nodes.get(node.exit)?.deleted ? [node.exit] : [])];
      queue(back.map((each) => ({ of: "node", id: each, field: "deleted", value: false })));
      rememberEdit(back.map((each) => ({ of: "node", id: each, field: "deleted", before: true, after: false })), [], false);
      changed();
      sendSoon(false);
    },
    undo: () => move(true),
    redo: () => move(false),

    // ---- What the connection tells it ----

    /** Everything the server has now, apart from texts. */
    receive: (content: Content) => {
      noticeNumbers(content);
      server = content;
      changed();
    },
    receiveText: texts.receive,
    /** Whether the person made this Passage or these Options, or received any of the text. */
    knowsTextOf: (id: string) =>
      texts.has("passage", id) || [...contentNow().options].some(([optionId, { nodeId }]) => nodeId === id && texts.has("option", optionId)),
    setMayWrite: (may: boolean) => {
      if (may === mayWrite) return;
      mayWrite = may;
      changed();
    },
    setConnected: (now: boolean) => {
      if (now === connected) return;
      connected = now;
      offlineGrace?.interruptUnsafe();
      if (now) {
        paused = false;
        send();
      } else {
        offlineGrace = later(OFFLINE_GRACE_MS, () => {
          paused = true;
          changed();
        });
      }
      changed();
    },
    /** Resolves once nothing waits anymore, with whether the server took all of it. */
    flush: () =>
      new Promise<boolean>((done) => {
        waiting.push({ done, isKept: true });
        send();
      }),
    close: () => {
      closed = true;
      void runtime.dispose();
      texts.clear();
    },
  };
}

export type EditingSession = ReturnType<typeof createEditingSession>;

const FIELD_NAMES: Partial<Record<Edit["field"], string>> = {
  name: "name",
  start: "link from the start",
  startPosition: "position",
  position: "position",
  within: "place in a Stack",
  link: "link",
  next: "link",
  exit: "exit",
  voiceId: "Voice",
  code: "name in code",
  difficulty: "difficulty",
  onceOnly: "choice of Once Only",
  secret: "choice of Secret",
  cases: "list of cases",
  turns: "list of turns",
  after: "choice of what comes after the last turn",
  mutations: "list of State Mutations",
  signals: "list of Signals",
  place: "order",
  toneTag: "Tone Tag",
  condition: "Condition",
  hideWhenUnmet: "choice between hidden and locked",
};

/** Whether a change looks like someone typing, who may go on, and not like a click. */
function isTyping({ field, before, after }: Change): boolean {
  switch (field) {
    case "name": case "toneTag": case "difficulty": return true;
    case "condition": case "cases": case "mutations": case "signals": return differsInOneValue(before, after);
    default: return false;
  }
}

function differsInOneValue(a: unknown, b: unknown): boolean {
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) {
    return typeof a === typeof b && (typeof a === "string" || typeof a === "number");
  }
  const [left, right] = [a as Record<string, unknown>, b as Record<string, unknown>];
  const different = [...new Set([...Object.keys(left), ...Object.keys(right)])].filter((key) => !same(left[key], right[key]));
  return different.length === 1 && differsInOneValue(left[different[0]], right[different[0]]);
}
