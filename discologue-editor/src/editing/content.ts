import {
  type Alternate, type ConditionExpr, type DamagedText, type Opening, type PassageNode, type Position, type ResponseOption, type Scene, type Signal, type Check, type StateMutation,
  checksOf,
} from "../domain/schema";

/**
 * A Conversation as the server keeps it, one record per Passage, Response Option,
 * Alternate and Check, without texts.
 */
export type Content = {
  readonly name: string;
  readonly entryPoint: string;
  readonly openings: ReadonlyArray<Opening>;
  readonly startPosition?: Position;
  readonly passages: ReadonlyMap<string, PassageRecord>;
  readonly options: ReadonlyMap<string, OptionRecord>;
  readonly alternates: ReadonlyMap<string, AlternateRecord>;
  readonly checks: ReadonlyMap<string, CheckRecord>;
};

export type PassageFields = {
  readonly title: string;
  readonly voiceId: string | null;
  readonly position: Position;
  /** What comes next without Response Options. */
  readonly targetId?: string | null;
};

export type OptionFields = {
  /** Where it comes among the Passage's others, lowest first. */
  readonly place: number;
  readonly targetId: string | null;
  readonly toneTag?: string;
  readonly condition?: ConditionExpr;
  readonly hideWhenUnmet?: boolean;
  readonly mutations: ReadonlyArray<StateMutation>;
  readonly signals: ReadonlyArray<Signal>;
};

/** The place is as with Response Options. */
export type AlternateFields = Pick<OptionFields, "place" | "condition">;

/** Success leads where the Response Option does, or shows the Passage. */
export type CheckFields = Pick<Check, "name" | "passive" | "onceOnly" | "voiceId" | "difficulty" | "failureTargetId" | "successTargetId"> & {
  readonly successMutations: ReadonlyArray<StateMutation>;
  readonly successSignals: ReadonlyArray<Signal>;
  readonly failureMutations: ReadonlyArray<StateMutation>;
  readonly failureSignals: ReadonlyArray<Signal>;
};

type Kept = {
  readonly deleted: boolean;
  /** Who last changed it, by user id. Missing until the server has it. */
  readonly changedBy?: string;
};

export type PassageRecord = PassageFields & Kept & {
  /** Orders Passages in lists. */
  readonly createdAt: number;
};

export type OptionRecord = OptionFields & Kept & { readonly passageId: string };

export type AlternateRecord = AlternateFields & Kept & { readonly passageId: string };

/** What a Check is on. It has one that isn't deleted at most. */
export type CheckOwner = { readonly of: "passage" | "option"; readonly id: string };

export type CheckRecord = CheckFields & Kept & {
  readonly owner: CheckOwner;
  /** The one that took its place, when that's why it's deleted. */
  readonly replacedBy?: string;
};

type Setting<Of extends string, Fields> = {
  [Field in keyof Fields]-?: { of: Of; id: string; field: Field; value: Fields[Field] };
}[keyof Fields];

/** One change. Sets something to a value whatever it was before, as on the server. */
export type Edit =
  | { of: "conversation"; field: "name" | "entryPoint"; value: string }
  | { of: "conversation"; field: "openings"; value: ReadonlyArray<Opening> }
  | { of: "conversation"; field: "startPosition"; value: Position | undefined }
  | { of: "passage"; id: string; field: "created"; value: true }
  /** In this Passage. */
  | { of: "option"; id: string; field: "created"; value: string }
  | { of: "alternate"; id: string; field: "created"; value: string }
  | { of: "check"; id: string; field: "created"; value: CheckOwner }
  | { of: "passage"; id: string; field: "deleted"; value: boolean }
  | { of: "option"; id: string; field: "deleted"; value: boolean }
  | { of: "alternate"; id: string; field: "deleted"; value: boolean }
  /** Creating or restoring one deletes any other on the same thing. */
  | { of: "check"; id: string; field: "deleted"; value: boolean }
  | Setting<"passage", PassageFields>
  | Setting<"option", OptionFields>
  | Setting<"alternate", AlternateFields>
  | Setting<"check", CheckFields>;

/** What someone can make, and delete again. */
export type Part = "passage" | "option" | "alternate" | "check";

/** What an Edit is about, whatever it sets it to. */
export type Cell = { of: Edit["of"]; id?: string; field: Edit["field"] };

const PASSAGE_FIELDS = ["title", "voiceId", "position", "targetId"] as const;
const OPTION_FIELDS = ["place", "targetId", "toneTag", "condition", "hideWhenUnmet", "mutations", "signals"] as const;
const CHECK_FIELDS = [
  "name", "passive", "onceOnly", "voiceId", "difficulty", "failureTargetId", "successTargetId",
  "successMutations", "successSignals", "failureMutations", "failureSignals",
] as const;

/** What can lead to Passages or refer to Checks. */
const OPTION_LINKS: ReadonlySet<string> = new Set<keyof OptionFields>(["targetId", "condition", "mutations"]);
const CHECK_LINKS: ReadonlySet<string> = new Set<keyof CheckFields>(["failureTargetId", "successTargetId", "successMutations", "failureMutations"]);

export const EMPTY_PASSAGE: PassageFields = {
  title: "", voiceId: null, position: { x: 0, y: 0 }, targetId: undefined,
};
export const EMPTY_OPTION: OptionFields = {
  place: 0, targetId: null, toneTag: undefined, condition: undefined, hideWhenUnmet: undefined,
  mutations: [], signals: [],
};
/** Where failure leads is still to be chosen on a Passage. */
const emptyCheck = (on: CheckOwner["of"]): CheckFields => ({
  name: "", voiceId: null, difficulty: 0,
  ...(on === "passage" ? { passive: true } : { failureTargetId: null }),
  successMutations: [], successSignals: [], failureMutations: [], failureSignals: [],
});

/** Whether two values say the same. Something undefined is the same as something missing. */
export function same(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const [left, right] = [a as Record<string, unknown>, b as Record<string, unknown>];
  return [...new Set([...Object.keys(left), ...Object.keys(right)])].every((key) => same(left[key], right[key]));
}

export function applyEdits(content: Content, edits: ReadonlyArray<Edit>): Content {
  if (edits.length === 0) return content;
  let conversation = content;
  const passages = new Map(content.passages);
  const options = new Map(content.options);
  const alternates = new Map(content.alternates);
  const checks = new Map(content.checks);
  /** One Check at most stays on a Passage or Response Option, as on the server. */
  const makeWay = (id: string, owner: CheckOwner) => {
    for (const [other, check] of checks) {
      if (other !== id && same(check.owner, owner) && !check.deleted) checks.set(other, { ...check, deleted: true, replacedBy: id });
    }
  };
  for (const edit of edits) {
    if (edit.of === "conversation") {
      conversation = { ...conversation, [edit.field]: edit.value };
    } else if (edit.field === "created") {
      if (edit.of === "passage") {
        if (!passages.has(edit.id)) {
          passages.set(edit.id, { ...EMPTY_PASSAGE, deleted: false, createdAt: Number.MAX_SAFE_INTEGER });
        }
      } else if (edit.of === "option") {
        if (!options.has(edit.id)) options.set(edit.id, { ...EMPTY_OPTION, deleted: false, passageId: edit.value });
      } else if (edit.of === "alternate") {
        if (!alternates.has(edit.id)) alternates.set(edit.id, { place: 0, deleted: false, passageId: edit.value });
      } else if (!checks.has(edit.id)) {
        makeWay(edit.id, edit.value);
        checks.set(edit.id, { ...emptyCheck(edit.value.of), deleted: false, owner: edit.value });
      }
    } else {
      if (edit.of === "check" && edit.field === "deleted" && !edit.value) {
        const check = checks.get(edit.id);
        if (!check) continue;
        makeWay(edit.id, check.owner);
        checks.set(edit.id, { ...check, deleted: false, replacedBy: undefined });
        continue;
      }
      const records: Map<string, Partial<Kept>> = { passage: passages, option: options, alternate: alternates, check: checks }[edit.of];
      const record = records.get(edit.id);
      if (!record) continue;
      records.set(edit.id, { ...record, [edit.field]: edit.value });
    }
  }
  return { ...conversation, passages, options, alternates, checks };
}

export const recordsOf = (content: Content, of: Part): ReadonlyMap<string, PassageRecord | OptionRecord | AlternateRecord | CheckRecord> =>
  ({ passage: content.passages, option: content.options, alternate: content.alternates, check: content.checks })[of];

/** What a cell holds, or undefined when what it's in isn't there. */
export function readCell(content: Content, cell: Cell): unknown {
  if (cell.of === "conversation") return content[cell.field as "name" | "entryPoint" | "openings" | "startPosition"];
  const record = recordsOf(content, cell.of).get(cell.id!);
  return record?.[cell.field as keyof typeof record];
}

export const sameCell = (a: Cell, b: Cell) => a.of === b.of && a.id === b.id && a.field === b.field;

/** Those of a Passage's Response Options or Alternates, in order. */
export function partsOf<Of extends OptionRecord | AlternateRecord>(records: ReadonlyMap<string, Of>, passageId: string): (Of & { id: string })[] {
  return [...records]
    .filter(([, record]) => record.passageId === passageId && !record.deleted)
    .map(([id, record]) => ({ id, ...record }))
    .sort((a, b) => a.place - b.place || compareIds(a.id, b.id));
}

/** All of them by their Passage, in order. */
function byPassage<Of extends OptionRecord | AlternateRecord>(records: ReadonlyMap<string, Of>): (passageId: string) => [id: string, record: Of][] {
  const found = new Map<string, [string, Of][]>();
  for (const entry of records) {
    const [, record] = entry;
    if (record.deleted) continue;
    const siblings = found.get(record.passageId);
    if (siblings) siblings.push(entry);
    else found.set(record.passageId, [entry]);
  }
  for (const siblings of found.values()) siblings.sort(([a, one], [b, other]) => one.place - other.place || compareIds(a, b));
  return (passageId) => found.get(passageId) ?? [];
}

const ownerKey = ({ of, id }: CheckOwner) => `${of} ${id}`;

/** Gives the Check of a Passage or Response Option, if it has one that isn't deleted. */
export function findChecks(content: Content): (of: CheckOwner["of"], id: string) => [id: string, check: CheckRecord] | undefined {
  const checks = new Map([...content.checks].filter(([, check]) => !check.deleted).map((entry) => [ownerKey(entry[1].owner), entry]));
  return (of, id) => checks.get(ownerKey({ of, id }));
}

const fieldsOf = ({ success, failure, ...check }: Check): CheckFields => ({
  name: check.name,
  passive: check.passive || undefined,
  onceOnly: check.onceOnly || undefined,
  voiceId: check.voiceId,
  difficulty: check.difficulty,
  failureTargetId: check.failureTargetId,
  successTargetId: check.successTargetId,
  successMutations: success.mutations.map(tidyMutation),
  successSignals: success.signals,
  failureMutations: failure.mutations.map(tidyMutation),
  failureSignals: failure.signals,
});

const readCheck = (id: string, check: CheckRecord): Check => ({
  id,
  name: check.name,
  passive: check.passive,
  onceOnly: check.onceOnly,
  voiceId: check.voiceId,
  difficulty: check.difficulty,
  success: { mutations: check.successMutations, signals: check.successSignals },
  failure: { mutations: check.failureMutations, signals: check.failureSignals },
  failureTargetId: check.failureTargetId,
  successTargetId: check.successTargetId,
});

const compareIds = (a: string, b: string) => a.length - b.length || (a < b ? -1 : a > b ? 1 : 0);

/**
 * Shows a Conversation as Passages with their Response Options in them. Passages that haven't
 * changed since last time come out as the very same objects.
 */
export function createSceneReader() {
  let last = new Map<string, { from: unknown[]; node: PassageNode }>();

  return (content: Content, textOf: (of: DamagedText["of"], id: string) => string, nameOf: (userId: string) => string | undefined): Omit<Scene, "damagedTexts"> => {
    const [optionsIn, alternatesIn] = [byPassage(content.options), byPassage(content.alternates)];
    const checkOn = findChecks(content);
    const next: typeof last = new Map();
    const byAge = [...content.passages].sort(([a, one], [b, other]) => one.createdAt - other.createdAt || compareIds(a, b));
    const nodes = byAge.filter(([, passage]) => !passage.deleted).map(([id, passage]) => {
      const [own, alternates] = [optionsIn(id), alternatesIn(id)];
      const text = textOf("passage", id);
      const ownCheck = checkOn("passage", id);
      const from: unknown[] = [passage, text, ownCheck?.[1]];
      for (const [optionId, option] of own) from.push(option, textOf("option", optionId), checkOn("option", optionId)?.[1]);
      // So that the two lists can't be taken for each other.
      from.push(own.length);
      for (const [alternateId, alternate] of alternates) from.push(alternate, textOf("alternate", alternateId));
      const known = last.get(id);
      const unchanged = known?.from.length === from.length && known.from.every((each, i) => each === from[i]);
      const node: PassageNode = unchanged ? known.node : {
        id,
        title: passage.title,
        voiceId: passage.voiceId,
        text,
        alternates: alternates.length === 0 ? undefined : alternates.map(([alternateId, { condition }]): Alternate =>
          ({ id: alternateId, text: textOf("alternate", alternateId), condition })),
        position: passage.position,
        check: ownCheck && readCheck(...ownCheck),
        targetId: passage.targetId ?? undefined,
        options: own.map(([optionId, option]): ResponseOption => {
          const check = checkOn("option", optionId);
          return {
            id: optionId,
            text: textOf("option", optionId),
            targetId: option.targetId,
            condition: option.condition,
            hideWhenUnmet: option.hideWhenUnmet,
            mutations: option.mutations,
            signals: option.signals,
            toneTag: option.toneTag,
            check: check && readCheck(...check),
          };
        }),
      };
      next.set(id, { from, node });
      return node;
    });
    last = next;
    const shown = new Set(checksOf(nodes).map(({ id }) => id));
    return {
      title: content.name,
      startNodeId: content.entryPoint,
      openings: content.openings,
      startPosition: content.startPosition,
      nodes,
      deletedPassages: byAge.filter(([, passage]) => passage.deleted).map(([id, passage]) => ({
        id, title: passage.title, deletedBy: passage.changedBy === undefined ? undefined : nameOf(passage.changedBy),
      })),
      deletedChecks: [...content.checks].filter(([id]) => !shown.has(id)).map(([id, { name }]) => ({ id, name })),
    };
  };
}

export type TextEdit = { of: DamagedText["of"]; id: string; passageId: string; text: string };

/** What turns one Scene into the other. The texts of what's new come along. */
export function editsBetween(content: Content, before: Scene, after: Scene): { edits: Edit[]; texts: TextEdit[] } {
  if (before === after) return { edits: [], texts: [] };
  const edits: Edit[] = [];
  /** What leads to a Passage or refers to a Check, for once every new one exists. */
  const links: Edit[] = [];
  const texts: TextEdit[] = [];
  const known = new Map(before.nodes.map((node) => [node.id, node]));
  const kept = new Set(after.nodes.map((node) => node.id));
  const compareChecks = (owner: CheckOwner, old: Check | undefined, check: Check | undefined) => {
    if (old && check?.id !== old.id) edits.push({ of: "check", id: old.id, field: "deleted", value: true });
    if (!check || check === old) return;
    const isNew = check.id !== old?.id;
    if (isNew) edits.push({ of: "check", id: check.id, field: "created", value: owner });
    const [next, previous] = [fieldsOf(check), isNew ? emptyCheck(owner.of) : fieldsOf(old!)];
    for (const field of CHECK_FIELDS) {
      if (same(next[field], previous[field])) continue;
      (CHECK_LINKS.has(field) ? links : edits).push({ of: "check", id: check.id, field, value: next[field] } as Edit);
    }
  };

  for (const node of after.nodes) {
    const was = known.get(node.id);
    if (was === node) continue;
    if (!was) edits.push({ of: "passage", id: node.id, field: "created", value: true });
    const old: PassageFields = was ?? EMPTY_PASSAGE;
    for (const field of PASSAGE_FIELDS) {
      if (same(node[field], old[field])) continue;
      (field === "targetId" ? links : edits).push({ of: "passage", id: node.id, field, value: node[field] } as Edit);
    }
    if (node.text !== (was?.text ?? "")) texts.push({ of: "passage", id: node.id, passageId: node.id, text: node.text });
    compareChecks({ of: "passage", id: node.id }, was?.check, node.check);

    const oldOptions = new Map(was?.options.map((option) => [option.id, option]));
    const places = placesFor(
      node.options.map((option) => option.id),
      (id) => (oldOptions.has(id) ? content.options.get(id)?.place : undefined),
    );
    for (const option of node.options) {
      const oldOption = oldOptions.get(option.id);
      oldOptions.delete(option.id);
      if (!oldOption) edits.push({ of: "option", id: option.id, field: "created", value: node.id });
      const place = places.get(option.id);
      if (place !== undefined) edits.push({ of: "option", id: option.id, field: "place", value: place });
      if (option === oldOption) continue;
      const next = { ...option, mutations: option.mutations.map(tidyMutation) };
      const previous = oldOption ?? EMPTY_OPTION;
      for (const field of OPTION_FIELDS) {
        if (field === "place" || same(next[field], previous[field])) continue;
        (OPTION_LINKS.has(field) ? links : edits).push({ of: "option", id: option.id, field, value: next[field] } as Edit);
      }
      compareChecks({ of: "option", id: option.id }, oldOption?.check, option.check);
      if (option.text !== (oldOption?.text ?? "")) {
        texts.push({ of: "option", id: option.id, passageId: node.id, text: option.text });
      }
    }
    for (const id of oldOptions.keys()) edits.push({ of: "option", id, field: "deleted", value: true });

    if (node.alternates === was?.alternates) continue;
    const oldAlternates = new Map(was?.alternates?.map((alternate) => [alternate.id, alternate]));
    const alternates = node.alternates ?? [];
    const order = placesFor(
      alternates.map(({ id }) => id),
      (id) => (oldAlternates.has(id) ? content.alternates.get(id)?.place : undefined),
    );
    for (const { id, text, condition } of alternates) {
      const old = oldAlternates.get(id);
      oldAlternates.delete(id);
      if (!old) edits.push({ of: "alternate", id, field: "created", value: node.id });
      const place = order.get(id);
      if (place !== undefined) edits.push({ of: "alternate", id, field: "place", value: place });
      if (!same(condition, old?.condition)) links.push({ of: "alternate", id, field: "condition", value: condition });
      if (text !== (old?.text ?? "")) texts.push({ of: "alternate", id, passageId: node.id, text });
    }
    for (const id of oldAlternates.keys()) edits.push({ of: "alternate", id, field: "deleted", value: true });
  }
  edits.push(...links);
  if (!same(after.openings ?? [], before.openings ?? [])) {
    edits.push({ of: "conversation", field: "openings", value: after.openings ?? [] });
  }
  if (!same(after.startPosition, before.startPosition)) {
    edits.push({ of: "conversation", field: "startPosition", value: after.startPosition });
  }

  if (after.title !== before.title) edits.push({ of: "conversation", field: "name", value: after.title });
  // Before anything is deleted, as the Entry Point can't be.
  if (after.startNodeId !== before.startNodeId) {
    edits.push({ of: "conversation", field: "entryPoint", value: after.startNodeId });
  }
  for (const { id } of before.nodes) if (!kept.has(id)) edits.push({ of: "passage", id, field: "deleted", value: true });
  return { edits, texts };
}

/** As it comes back from the server, so that it can be compared with that. */
function tidyMutation(mutation: StateMutation): StateMutation {
  switch (mutation.op) {
    case "set": case "lock": case "unlock": return mutation;
    case "increment": return { ...mutation, value: Number(mutation.value) || 0 };
    case "toggle": return { ...mutation, value: true };
  }
}

/**
 * New places that put these ids in this order, for as few of them as possible. What someone else
 * moves or adds at the same time then mostly stays where they put it.
 */
export function placesFor(ids: ReadonlyArray<string>, placeOf: (id: string) => number | undefined): Map<string, number> {
  const old = ids.map(placeOf);
  // The longest run that's in order already stays.
  const best: { length: number; previous: number }[] = [];
  let end = -1;
  for (const [i, place] of old.entries()) {
    if (place === undefined) {
      best.push({ length: 0, previous: -1 });
      continue;
    }
    let [length, previous] = [1, -1];
    for (let j = 0; j < i; j++) {
      if (old[j] !== undefined && old[j]! < place && best[j].length + 1 > length) [length, previous] = [best[j].length + 1, j];
    }
    best.push({ length, previous });
    if (end < 0 || length > best[end].length) end = i;
  }
  const staying = new Set<number>();
  for (let i = end; i >= 0; i = best[i].previous) staying.add(i);

  const places = new Map<string, number>();
  let low: number | undefined;
  for (let i = 0; i < ids.length; ) {
    if (staying.has(i)) {
      low = old[i++];
      continue;
    }
    let next = i;
    while (next < ids.length && !staying.has(next)) next++;
    const high = next < ids.length ? old[next] : undefined;
    const count = next - i;
    const [from, step] = low === undefined
      ? high === undefined ? [0, 1] : [high - count - 1, 1]
      : [low, high === undefined ? 1 : (high - low) / (count + 1)];
    for (let k = 1; i < next; i++, k++) places.set(ids[i], from + step * k);
    // Halved too often to fit anything between.
    if (step < 1e-6) return new Map(ids.map((id, position) => [id, position + 1]));
  }
  return places;
}
