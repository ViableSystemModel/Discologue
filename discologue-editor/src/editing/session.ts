import { Effect, type Fiber, Layer } from "effect";
import type { Scene } from "../domain/schema";
import { isNumbered } from "../domain/checks";
import { ExpectedError, guard, report, startRuntime } from "../errors/errors";
import {
  type AlternateRecord, type Cell, type CheckRecord, type Content, type Edit, type OptionRecord, type Part, type PassageRecord, applyEdits, createSceneReader,
  editsBetween, findChecks, partsOf, readCell, recordsOf, same, sameCell,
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
/** One thing the person did. */
type Step =
  | { kind: "changes"; changes: Change[]; at: number }
  /** New Passages, and what's new in them, as they were made. */
  | { kind: "created"; created: { of: Part; id: string; as: unknown }[] }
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
    const isAbout = (part: { of: string; id?: string }) => part.of === edit.of && part.id === id;
    const now = readCell(contentNow(), edit);
    /** `end` is how a cell is when the last of these steps is the next to take. */
    const without = (steps: Step[], end: "before" | "after") => {
      let isReached = false;
      return steps.toReversed().flatMap((step): Step[] => {
        if (step.kind === "text") return edit.field === "created" && isAbout(step) ? [] : [step];
        if (step.kind === "created") {
          const isLost = edit.field === "created" || (edit.field === "deleted" && now === (end === "after"));
          const created = step.created.filter((part) => !isLost || !isAbout(part));
          return created.length > 0 ? [{ ...step, created }] : [];
        }
        const changes = step.changes.filter((change) => {
          if (edit.field === "created") return !isAbout(change);
          if (isReached || !sameCell(change, edit)) return true;
          isReached = same(change[end], now);
          return isReached;
        });
        return changes.length > 0 ? [{ ...step, changes }] : [];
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
      const orderMatters = edit.field === "created" || edit.field === "deleted" || edit.field === "entryPoint";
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

  const rememberChanges = (changes: Change[], typing: boolean) => {
    const last = past.at(-1);
    const now = Date.now();
    if (typing && last?.kind === "changes" && now - last.at < BURST_MS && last.changes.length === 1 && sameCell(last.changes[0], changes[0])) {
      last.changes = [{ ...last.changes[0], after: changes[0].after }];
      last.at = now;
      if (same(last.changes[0].before, last.changes[0].after)) past = past.slice(0, -1);
      future = [];
      texts.forgetRedo();
    } else {
      // Something later than now, so that a click is never taken for more of the same typing.
      remember({ kind: "changes", changes, at: typing ? now : -Infinity });
    }
  };

  /** The server puts a number after a name that's taken. It's still the one the person gave. */
  const askedName = (id: string, name: string) => {
    const known = numbered.get(id);
    return known?.got === name ? known.asked : name;
  };

  /** What came of the names in what's being saved. */
  const noticeNumbers = (content: Content) => {
    if (!sending) return;
    const edits = sending.filter(isEdit);
    const expected = applyEdits(server, edits).checks;
    for (const [id, { name, changedBy }] of content.checks) {
      const asked = expected.get(id)?.name;
      // Someone else may have changed or replaced it before this arrived.
      const isOwn = (changedBy !== undefined && on.nameOf(changedBy) === undefined) ||
        edits.some((edit) => edit.of === "check" && edit.id === id && edit.field === "name");
      if (asked !== undefined && isOwn && isNumbered(name, asked)) numbered.set(id, { asked: askedName(id, asked), got: name });
    }
  };

  const isIn = (id: string) => (step: Step) =>
    step.kind === "changes" ? step.changes.some((change) => change.of === "check" && change.id === id)
    : step.kind === "created" && step.created.some((created) => created.of === "check" && created.id === id);

  /** Says so when someone else's Check took the place of one that the person worked on. */
  const noticeReplaced = (content: Content) => {
    for (const [id, { replacedBy, changedBy, owner }] of content.checks) {
      if (!replacedBy || replacedBy === server.checks.get(id)?.replacedBy || !past.concat(future).some(isIn(id))) continue;
      const who = changedBy === undefined ? undefined : on.nameOf(changedBy);
      if (who === undefined) continue;
      const name = (owner.of === "option" ? texts.read("option", owner.id) : content.passages.get(owner.id)?.title ?? "").trim();
      const what = name ? `“${name}”` : `the same ${owner.of === "option" ? "Response Option" : "Passage"}`;
      on.note(`${who} added a Check to ${what} at the same time, which replaced yours. It comes back if they undo that.`);
    }
  };

  /** Everything in a part that someone could have changed. */
  const snapshot = (content: Content, of: Part, id: string): unknown => {
    const strip = ({ changedBy: _, createdAt: __, ...rest }: Partial<PassageRecord & OptionRecord & CheckRecord>) => rest;
    const checkAs = (checkId: string, check: CheckRecord) => ({ ...strip(check), name: askedName(checkId, check.name) });
    if (of === "check") {
      const check = content.checks.get(id);
      return check && checkAs(id, check);
    }
    const alternateAs = (alternate: AlternateRecord & { id: string }) => ({ ...strip(alternate), text: texts.read("alternate", alternate.id) });
    if (of === "alternate") {
      const alternate = content.alternates.get(id);
      return alternate && alternateAs({ id, ...alternate });
    }
    const checkOn = findChecks(content);
    const has = (of: "passage" | "option", id: string) => {
      const check = checkOn(of, id);
      return { text: texts.read(of, id), check: check && checkAs(...check) };
    };
    const optionAs = (option: OptionRecord & { id: string }) => ({ ...strip(option), ...has("option", option.id) });
    if (of === "option") {
      const option = content.options.get(id);
      return option && optionAs({ id, ...option });
    }
    const passage = content.passages.get(id);
    return passage && {
      ...strip(passage),
      ...has("passage", id),
      options: partsOf(content.options, id).map(optionAs),
      alternates: partsOf(content.alternates, id).map(alternateAs),
    };
  };

  const whoChanged = (content: Content, of: Edit["of"], id: string | undefined) => {
    const by = of === "conversation" ? undefined : recordsOf(content, of).get(id!)?.changedBy;
    return by === undefined ? undefined : on.nameOf(by);
  };

  const isGone = (content: Content, of: Part, id: string): boolean => {
    const record = recordsOf(content, of).get(id);
    if (!record || record.deleted) return true;
    if ("owner" in record) return isGone(content, record.owner.of, record.owner.id);
    return "passageId" in record && isGone(content, "passage", record.passageId);
  };

  /** Why a Check can't come back, if it can't. */
  const whyNotBack = (content: Content, id: string): string | undefined => {
    const { of, id: ownerId } = content.checks.get(id)!.owner;
    if (isGone(content, of, ownerId)) return `The ${of === "option" ? "Response Option" : "Passage"} it's in was deleted.`;
    return findChecks(content)(of, ownerId) ? "There's another Check now." : undefined;
  };

  /** Why each part of a step stays as it is. */
  type Skipped = string[];

  const stepChanges = (step: Extract<Step, { kind: "changes" }>, back: boolean, skipped: Skipped): Step | undefined => {
    const done: Change[] = [];
    // Backwards when undoing, as the later ones may build on the earlier ones.
    for (const change of back ? step.changes.toReversed() : step.changes) {
      const [from, to] = back ? [change.after, change.before] : [change.before, change.after];
      const { of, id, field } = change;
      const content = contentNow();
      const what = FIELD_NAMES[field];
      const stored = readCell(content, change);
      const now = of === "check" && field === "name" && !same(stored, from) ? askedName(id!, stored as string) : stored;
      if (field === "deleted") {
        if (now === to) continue;
        if ((of === "option" || of === "alternate") && isGone(content, "passage", (of === "option" ? content.options : content.alternates).get(id!)!.passageId)) {
          skipped.push("The Passage it's in was deleted.");
          continue;
        }
        const reason = of === "check" && !to ? whyNotBack(content, id!) : undefined;
        if (reason) {
          skipped.push(reason);
          continue;
        }
        if (to === true && content.entryPoint === id) {
          skipped.push("That Passage is the Entry Point now.");
          continue;
        }
      } else if (of !== "conversation" && isGone(content, of, id!)) {
        skipped.push(`What had this ${what} was deleted.`);
        continue;
      } else if (!same(now, from)) {
        if (!same(now, to)) skipped.push(`${whoChanged(content, of, id) ?? "Someone"} has changed this ${what} since.`);
        continue;
      } else if (field === "entryPoint" && isGone(content, "passage", to as string)) {
        skipped.push(back ? "The previous Entry Point was deleted." : "That Passage was deleted.");
        continue;
      }
      queue([{ of, id, field, value: to } as Edit]);
      done.push(change);
    }
    if (done.length === 0) return undefined;
    return { kind: "changes", changes: back ? done.reverse() : done, at: -Infinity };
  };

  const stepCreated = (step: Extract<Step, { kind: "created" }>, back: boolean, skipped: Skipped): Step | undefined => {
    const { content } = current();
    const done = step.created.filter(({ of, id, as }) => {
      if (!back) {
        const reason = of === "check" ? whyNotBack(content, id) : undefined;
        if (reason) skipped.push(reason);
        return !reason && !!recordsOf(content, of).get(id)?.deleted;
      }
      const taker = of === "check" ? content.checks.get(id)?.replacedBy : undefined;
      if (taker) skipped.push(`${whoChanged(content, of, id) ?? "Someone"} has replaced that Check.`);
      if (isGone(content, of, id)) return false;
      const what = { passage: "Passage", option: "Response Option", alternate: "Alternate", check: "Check" }[of];
      if (content.entryPoint === id) skipped.push("That Passage is the Entry Point now.");
      else if (!same(snapshot(content, of, id), as)) skipped.push(`Someone else has worked on that new ${what}. You can still delete it.`);
      else return true;
      return false;
    });
    for (const { of, id } of done) {
      queue([{ of, id, field: "deleted", value: back }]);
      if (of !== "check" || !back) continue;
      // Someone else added one at the same time, which only made way for this.
      const [replaced] = [...content.checks].find(([, check]) => check.replacedBy === id) ?? [];
      if (replaced) queue([{ of, id: replaced, field: "deleted", value: false }]);
    }
    return done.length > 0 ? { kind: "created", created: done } : undefined;
  };

  const stepText = (step: Extract<Step, { kind: "text" }>, back: boolean, skipped: Skipped): Step | undefined => {
    if (isGone(current().content, step.of, step.id)) {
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
    const done =
      step.kind === "changes" ? stepChanges(step, back, skipped)
      : step.kind === "created" ? stepCreated(step, back, skipped)
      : stepText(step, back, skipped);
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
      for (const edit of created) if (edit.of !== "check") texts.open(edit.of, edit.id);
      const after = contentNow();

      let typing = true;
      for (const { of, id, text } of difference.texts) {
        if (isNew(of, id)) {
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
          .map((edit): Change => ({
            of: edit.of, id: "id" in edit ? edit.id : undefined, field: edit.field,
            before: readCell(before.content, edit), after: edit.value,
          }));
        typing = created.length === 0 && changes.length === 1 && isTyping(changes[0]);
        if (changes.length > 0) rememberChanges(changes, typing);
        // What's in something new goes away with it.
        const tops = created.filter((edit) =>
          edit.of === "passage" || !(edit.of === "check" ? isNew(edit.value.of, edit.value.id) : isNew("passage", edit.value)));
        if (tops.length > 0) {
          remember({ kind: "created", created: tops.map(({ of, id }) => ({ of, id, as: snapshot(after, of, id) })) });
        }
      }
      changed();
      sendSoon(typing);
    },
    restorePassage: (id: string) => {
      if (!canEdit() || !current().content.passages.get(id)?.deleted) return;
      queue([{ of: "passage", id, field: "deleted", value: false }]);
      rememberChanges([{ of: "passage", id, field: "deleted", before: true, after: false }], false);
      changed();
      sendSoon(false);
    },
    undo: () => move(true),
    redo: () => move(false),

    // ---- What the connection tells it ----

    /** Everything the server has now, apart from texts. */
    receive: (content: Content) => {
      noticeNumbers(content);
      noticeReplaced(content);
      server = content;
      changed();
    },
    receiveText: texts.receive,
    /** Whether the person wrote or received any of this Passage's text. */
    knowsPassage: (id: string) => texts.has("passage", id),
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

const FIELD_NAMES: Record<string, string> = {
  name: "name",
  entryPoint: "Entry Point",
  openings: "list of Openings",
  startPosition: "position",
  title: "title",
  voiceId: "Voice",
  position: "position",
  place: "order",
  targetId: "link",
  toneTag: "Tone Tag",
  condition: "Condition",
  hideWhenUnmet: "choice between hidden and locked",
  mutations: "list of State Mutations",
  signals: "list of Signals",
  passive: "choice between Active and Passive",
  onceOnly: "choice of Once Only",
  difficulty: "difficulty",
  failureTargetId: "link for failure",
  successTargetId: "link for success",
  successMutations: "list of State Mutations",
  successSignals: "list of Signals",
  failureMutations: "list of State Mutations",
  failureSignals: "list of Signals",
};

/** Whether a change looks like someone typing, who may go on, and not like a click. */
function isTyping({ field, before, after }: Change): boolean {
  switch (field) {
    case "name": case "title": case "toneTag": case "difficulty": return true;
    case "condition": case "openings": case "mutations": case "signals":
    case "successMutations": case "successSignals": case "failureMutations": case "failureSignals": return differsInOneValue(before, after);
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
