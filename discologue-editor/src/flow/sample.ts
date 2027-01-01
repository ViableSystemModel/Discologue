import type { ConditionExpr, StateMutation } from "../domain/schema";
import { arrange } from "./layout";
import { linkToPortal } from "./portal";
import { stackRuns } from "./stack";
import { type EffectNode, type Flow, type FlowNode, type Option, type PassageNode, type Target, NEXT } from "./model";

const at = { x: 0, y: 0 };
const say = (id: string, voiceId: string, text: string, next: Target): PassageNode => ({ kind: "passage", id, position: at, voiceId, text, next });
const option = (id: string, text: string, next: Target, more: Partial<Option> = {}): Option => ({ id, text, next, ...more });
const effect = (id: string, name: string, next: Target, ...mutations: StateMutation[]): EffectNode =>
  ({ kind: "effect", id, name, position: at, mutations, signals: [], next });
const compare = (variableId: string, op: "eq" | "gte", value: boolean | number): ConditionExpr =>
  ({ kind: "group", logic: "and", negate: false, rules: [{ kind: "compare", variableId, op, value }] });

const nodes: FlowNode[] = [
  { kind: "branch", id: "met", name: "Been here before?", position: at, cases: [{ id: "met-yes", condition: compare("v-met", "eq", true), next: "again" }], otherwise: "intro" },
  say("intro", "ivo", "Shut the door, would you? The lamp dislikes a draught.", "meet"),
  effect("meet", "Now they’ve met", "first", { id: "m1", variableId: "v-met", op: "set", value: true }),
  say("first", "ivo", "Well. You didn’t climb two hundred steps for the view. Ask.", "desk"),
  say("again", "ivo", "Back up all those stairs. I’ll put the kettle on.", "desk"),

  {
    kind: "options", id: "desk", name: "At the keeper’s desk", position: at, options: [
      option("o-duty", "Who was on watch when the light went out?", "duty"),
      option("o-log", "Let me see the logbook.", "read"),
      option("o-page", "There’s a page missing from this book.", "trusts", { condition: compare("v-gap", "eq", true), hideWhenUnmet: true }),
      option("o-tea", "I’ll take that tea, actually.", "kind", { toneTag: "Warm" }),
      option("o-bye", "That’s all for tonight.", "bye"),
    ],
  },

  say("duty", "ivo", "I was. I’m always on watch. There’s nobody else left to be.", "duty2"),
  say("duty2", "echo", "He looks at the second chair when he says it.", "back"),

  { kind: "check", id: "read", code: "read_logbook", position: at, voiceId: "echo", difficulty: 11, success: "found", failure: "missed" },
  say("found", "echo", "The binding has a gap the width of one page. Cut, not torn.", "knows"),
  effect("knows", "Knows about the page", "back", { id: "m2", variableId: "v-gap", op: "set", value: true }),
  say("missed", "echo", "Wind, rain, wind. Somebody’s handwriting, and then more wind.", "back"),

  { kind: "branch", id: "trusts", name: "Does he trust you?", position: at, cases: [{ id: "trusts-yes", condition: compare("v-trust", "gte", 2), next: "truth" }], otherwise: "deny" },
  say("truth", "ivo", "…I put it out myself. There was a boat I didn’t want to come in.", null),
  say("deny", "ivo", "Old books lose pages. Old men too.", "back"),

  effect("kind", "He warms to you", "tea", { id: "m3", variableId: "v-trust", op: "increment", value: 1 }),
  say("tea", "ivo", "Two sugars. Don’t argue, it’s medicinal.", "back"),

  {
    kind: "sequence", id: "back", name: "Back at the desk", position: at, after: "stay",
    turns: [{ id: "t1", next: "back1" }, { id: "t2", next: "back2" }, { id: "t3", next: "back3" }],
  },
  say("back1", "ivo", "Anything else?", "desk"),
  say("back2", "ivo", "You ask a great many questions for someone who came in out of the rain.", "desk"),
  say("back3", "ivo", "Mm.", "desk"),

  say("bye", "ivo", "Mind the forty-third step. It isn’t there.", null),
];

const unstacked: Flow = {
  flowVersion: 1,
  title: "The keeper’s desk",
  identifier: "keepers_desk",
  start: "met",
  startPosition: at,
  nodes,
  voices: [
    { id: "ivo", name: "Ivo Rell", identifier: "ivo_rell", title: "Lamp keeper", color: "#5cb0d6", portraitUrl: "/portraits/ivo-rell.jpg" },
    { id: "echo", name: "Echo", identifier: "echo", title: "What you notice", color: "#b89bf0", portraitUrl: "/portraits/echo.jpg" },
  ],
  stateVariables: [
    { id: "v-met", name: "met_ivo", type: "boolean", scope: "conversation", defaultValue: false },
    { id: "v-gap", name: "knows_of_page", type: "boolean", scope: "conversation", defaultValue: false },
    { id: "v-trust", name: "trust", type: "number", scope: "character", voiceId: "ivo", defaultValue: 0 },
  ],
};
/** A list of options that the player keeps coming back to, with something else said each time. */
export const SAMPLE: Flow = arrange(["back1", "back2", "back3"].reduce(
  (flow, nodeId) => linkToPortal(flow, { nodeId, key: NEXT })?.flow ?? flow,
  stackRuns(unstacked, new Set(nodes.map(({ id }) => id))).flow,
));

export const EMPTY: Flow = {
  flowVersion: 1, title: "Untitled", start: null, startPosition: at, nodes: [], voices: [], stateVariables: [],
};
