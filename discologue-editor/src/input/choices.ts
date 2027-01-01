import { ExpectedError, report } from "~/errors/errors";
import { keepStored, readStored } from "~/lib/storage";
import { ACTIONS, type Action, type Takes, infoOf } from "./actions";
import {
  type Bindings, type Input, DEFAULT_BINDINGS, GESTURES, PLACES, describeInput, isInput, isTouch, parseInput,
} from "./bindings";

/** The inputs someone chose, for only the actions they changed. */
export type Choices = Partial<Bindings>;

export type Device = "mouse" | "touch";

/** An action, and one of its inputs. */
export type Use = { action: Action; input: Input };

const actionsIn = (choices: Choices) => Object.keys(choices) as Action[];
export const labelled = (action: Action) => `“${infoOf(action).label}”`;
export const onDevice = (inputs: readonly Input[], device: Device) => inputs.filter((input) => isTouch(input) === (device === "touch"));
const sameInputs = (a: readonly Input[], b: readonly Input[]) => a.length === b.length && a.every((input) => b.includes(input));

/** Whether two inputs can't both do something, because they'd happen at the same time and place. */
export function clash(a: Input, b: Input): boolean {
  const [one, other] = [parseInput(a), parseInput(b)];
  if (one.held !== other.held) return false;
  if (one.where && other.where && one.where !== other.where) return false;
  // A long press that does something can't go on to be dragged.
  return one.what === other.what || (one.what.startsWith("LongPress") && other.what.startsWith("LongPress"));
}

/** What every input does: what someone chose, and the defaults of the rest, except where those would get in the way. */
export function combine(choices: Choices, defaults: Bindings = DEFAULT_BINDINGS): Bindings {
  const chosen = Object.values(choices).flat();
  const rest = Object.entries(defaults).map(([action, inputs]) =>
    [action, inputs.filter((input) => !chosen.some((each) => clash(each, input)))]);
  return { ...Object.fromEntries(rest), ...choices };
}

/** What else an input would do. */
export function clashesWith(bindings: Bindings, action: Action, input: Input): Use[] {
  return (Object.keys(bindings) as Action[]).filter((other) => other !== action).flatMap((other) =>
    bindings[other].filter((each) => clash(each, input)).map((each) => ({ action: other, input: each })));
}

/** Whether an action has an input already, next to the one that's being replaced. */
export function hasAlready(bindings: Bindings, action: Action, input: Input, instead?: Input): boolean {
  const [combo] = input.split("@");
  return input === instead || bindings[action].some((each) => each !== instead && (each === input || each === combo));
}

const forget = (choices: Choices, action: Action): Choices => {
  const { [action]: _, ...others } = choices;
  return others;
};

/** Puts what an action has on one device back to the defaults, except for those that another action was given. */
export function resetAction(choices: Choices, action: Action, device: Device, defaults: Bindings = DEFAULT_BINDINGS): Choices {
  const others = forget(choices, action);
  const back = combine(others, defaults)[action];
  const rest = combine(choices, defaults)[action].filter((input) => isTouch(input) !== (device === "touch"));
  const inputs = [...rest, ...onDevice(back, device)];
  return sameInputs(inputs, back) ? others : { ...choices, [action]: inputs };
}

/** Sets the inputs of an action. It only counts as changed when they aren't the defaults. */
const choose = (choices: Choices, action: Action, inputs: readonly Input[], defaults: Bindings): Choices =>
  sameInputs(inputs, defaults[action]) ? forget(choices, action) : { ...choices, [action]: inputs };

/** Gives an action an input, instead of one it has if that's given. No other action keeps it. */
export function addInput(
  choices: Choices, action: Action, input: Input, instead?: Input, defaults: Bindings = DEFAULT_BINDINGS,
): Choices {
  const others = actionsIn(choices).filter((other) => other !== action).reduce(
    (rest, other) => choose(rest, other, rest[other]!.filter((each) => !clash(each, input)), defaults), choices);
  const own = combine(choices, defaults)[action];
  const kept = own.filter((each) => each === instead || !clash(each, input));
  const inputs = instead && own.includes(instead) ? kept.map((each) => (each === instead ? input : each)) : [...kept, input];
  return choose(others, action, inputs, defaults);
}

/**
 * Gives an action an input that another one has, which gets the one that's replaced in return. Not
 * when several have it, or when the other one can't use what it would get.
 */
export function swapInput(choices: Choices, action: Action, input: Input, instead: Input): { choices: Choices; other: Action } | undefined {
  const [other, ...more] = new Set(clashesWith(combine(choices), action, input).map((use) => use.action));
  if (!other || more.length > 0 || clash(input, instead) || refusal(other, instead)) return undefined;
  return { choices: addInput(addInput(choices, action, input, instead), other, instead), other };
}

export function removeInput(choices: Choices, action: Action, input: Input, defaults: Bindings = DEFAULT_BINDINGS): Choices {
  return choose(choices, action, combine(choices, defaults)[action].filter((each) => each !== input), defaults);
}

/** What does the same as an action that has no way of its own to do it on a device. */
export const COVERS: Record<Device, Partial<Record<Action, Action>>> = {
  // Pinching moves and zooms, a second finger cancels, and long presses select several.
  touch: { scrollView: "pinchView", scrollZoom: "pinchView", cancel: "pinchView", toggleCard: "pickCards", addSelectBox: "pickCards" },
  mouse: { pinchView: "scrollZoom", pickCards: "toggleCard" },
};

/** Whether someone with only a touch screen, or only a mouse and keyboard, can do something. */
function canReach(bindings: Bindings, action: Action, device: Device): boolean {
  if (infoOf(action).button) return true;
  // Nothing can be held on a touch screen.
  const own = bindings[action].some((input) => (device === "touch" ? isTouch(input) && !parseInput(input).held : !isTouch(input)));
  const cover = COVERS[device][action];
  return own || (cover !== undefined && canReach(bindings, cover, device));
}

/** What could be done before a change, and can't be after it. */
export function lostBy(before: Bindings, after: Bindings): { action: Action; device: Device }[] {
  return (Object.keys(ACTIONS) as Action[]).flatMap((action) => (["mouse", "touch"] as const)
    .filter((device) => canReach(before, action, device) && !canReach(after, action, device))
    .map((device) => ({ action, device })));
}

/** Why a change can't be made, if it would leave something that can't be done anymore. */
export function whyKept(before: Bindings, after: Bindings): string | undefined {
  const all = lostBy(before, after);
  // Rather than the ones it covers for.
  const lost = all.find(({ action, device }) => !COVERS[device][action]) ?? all[0];
  return lost && `${labelled(lost.action)} has no button, so it needs a way to do it ${
    lost.device === "touch" ? "on a touch screen" : "with a mouse or keyboard"}.`;
}

const TAKES: Record<Takes, string> = { press: "a key, click or tap", drag: "a drag", scroll: "scrolling", pinch: "a pinch" };

/** These never get to the page, or do something else as well. Some only on a Mac, or only in one browser. */
const KEPT_BY_BROWSER = new Set([
  "Mod+W", "Mod+T", "Mod+N", "Mod+Q", "Mod+Shift+W", "Mod+Shift+T", "Mod+Shift+N", "Mod+Shift+Q", "Mod+Shift+P",
  "Mod+H", "Mod+M", "Mod+Space", "Alt+Space", "Mod+Tab", "Mod+Shift+Tab", "Alt+Tab", "Shift+Alt+Tab",
  "Mod+Escape", "Mod+Shift+Escape", "Mod+Alt+Escape", "Alt+Escape", "Mod+Alt+Delete", "Shift+RightClick",
]);
/** With Ctrl, keys also reach the editor from a text field, where these are needed. */
const FOR_TEXT = /^Mod\+([ACVX]|Shift\+V|(Shift\+)?(Backspace|Delete|Arrow\w+))$/;
/** The keys for Passages that do what they do to text, and so may be used with a text field in focus. */
const PASSAGE_KEYS: Partial<Record<Action, string>> = { copyPassages: "Mod+C", cutPassages: "Mod+X", pastePassages: "Mod+V" };

/** Whether an action can be given keys. Those that need a place to be pointed at can't. */
export function takesKeys(action: Action): boolean {
  const { takes, on } = infoOf(action);
  return takes === "press" && (on === undefined || on === "card");
}

/** Whether there's anything to choose from. Fingers can't scroll, and there's only one way to pinch. */
export function canChange(action: Action, device: Device): boolean {
  const { takes, keysOnly } = infoOf(action);
  if (device === "mouse") return takes !== "pinch";
  return takes === "drag" || (takes === "press" && !keysOnly);
}

/** Why an action can't have an input, whatever else the input does. */
export function refusal(action: Action, text: string, mac = false): string | undefined {
  const { takes: wanted, on, keysOnly } = infoOf(action);
  const { what, where, takes } = parseInput(text);
  const combo = text.split("@")[0];
  const name = describeInput(combo as Input, mac);
  const isGesture = Object.hasOwn(GESTURES, what);
  if (!isGesture && !isInput(what)) return "That key can’t be used. Letters, arrows, Enter, Space, Escape, Tab, Delete and Backspace can.";
  if (takes !== wanted) return `This takes ${TAKES[wanted]}, and that was “${name}”.`;
  if (isGesture && keysOnly) return "This takes a key, as the mouse or your finger is busy then.";
  if (!isGesture && !takesKeys(action)) return "This needs a mouse or a finger, to point out where.";
  if (KEPT_BY_BROWSER.has(combo)) return `The browser or the computer keeps “${name}” for itself.`;
  // Copying, cutting and pasting Passages leave text fields alone, so they can have the keys that do the same to text.
  if (FOR_TEXT.test(combo) && PASSAGE_KEYS[action] !== combo) return `“${name}” is needed for editing text.`;
  if (!isInput(text)) return `“${name}” is more than can be held at once.`;
  if (on && where !== on) return `This only works ${PLACES[on]}.`;
}

/** What to warn someone about before they choose an input. */
export function caution(input: Input): string | undefined {
  if (/(^|\+)Tab(@|$)/.test(input)) return "In the editor, it then no longer moves to the next button or field.";
}

// ---- Keeping them ----

/** Picks out what's still valid, as actions, inputs and defaults may have changed since. */
export function validChoices(stored: unknown, defaults: Bindings = DEFAULT_BINDINGS): Choices {
  if (typeof stored !== "object" || stored === null) return {};
  let choices: Choices = {};
  const used: Input[] = [];
  for (const [action, inputs] of Object.entries(stored) as [Action, unknown][]) {
    if (!Object.hasOwn(ACTIONS, action) || !Array.isArray(inputs)) continue;
    const valid = inputs.filter((input): input is Input => {
      const fits = isInput(input) && !refusal(action, input) && !used.some((each) => clash(each, input));
      if (fits) used.push(input);
      return fits;
    });
    // Without any on purpose is something else than with none that are left.
    if (valid.length > 0 || inputs.length === 0) choices = choose(choices, action, valid, defaults);
  }
  // Whatever would leave something that can't be done is no use: having too little, or having what another action needs.
  for (;;) {
    const lost = lostBy(defaults, combine(choices, defaults));
    if (lost.length === 0) return choices;
    const own = lost.find(({ action }) => action in choices);
    if (own) {
      choices = forget(choices, own.action);
      continue;
    }
    const needed = lost.flatMap(({ action, device }) => onDevice(defaults[action], device));
    for (const action of actionsIn(choices)) {
      const inputs = choices[action]!.filter((input) => !needed.some((each) => clash(each, input)));
      if (inputs.length === choices[action]!.length) continue;
      choices = inputs.length > 0 ? choose(choices, action, inputs, defaults) : forget(choices, action);
    }
  }
}

export const STORAGE_KEY = "discologue-input";

export function readChoices(): Choices {
  try {
    return validChoices(JSON.parse(readStored(STORAGE_KEY) ?? "{}"));
  } catch (error) {
    // The defaults will do.
    report(new ExpectedError("The stored inputs can't be read.", { cause: error }));
    return {};
  }
}

/** Says whether the browser keeps them. If not, they last until the page is closed. */
export const keepChoices = (choices: Choices): boolean =>
  keepStored(STORAGE_KEY, Object.keys(choices).length === 0 ? null : JSON.stringify(choices));
