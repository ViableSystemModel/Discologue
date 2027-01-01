import type { ConversationGraph, SignalField } from "./schema";

/** Pictures to pick from for a new Voice. */
export const PORTRAIT_PRESETS = [
  { label: "Mara Venn", url: "/portraits/mara-venn.jpg" },
  { label: "Ivo Rell", url: "/portraits/ivo-rell.jpg" },
  { label: "Echo", url: "/portraits/echo.jpg" },
  { label: "Sera Vale", url: "/portraits/sera-vale.jpg" },
] as const;

export type SignalPreset = { readonly name: string; readonly fields: ReadonlyArray<SignalField> };

/** Examples to start from, until a Game has its own catalog of Signal Hooks. */
export const SIGNAL_PRESETS: ReadonlyArray<SignalPreset> = [
  { name: "camera.focus_voice", fields: [{ name: "target", value: "ivo_rell" }, { name: "duration", value: 0.6 }] },
  { name: "audio.play_sting", fields: [{ name: "cue", value: "insight_unlocked" }, { name: "gain_db", value: -3 }] },
  { name: "fx.rain_intensity", fields: [{ name: "level", value: 0.85 }] },
  { name: "quest.advance", fields: [{ name: "id", value: "signal_house_testimony" }, { name: "stage", value: 2 }] },
  { name: "ui.skill_flash", fields: [{ name: "skill", value: "pattern_sense" }, { name: "result", value: "pass" }] },
  { name: "scene.end_conversation", fields: [{ name: "fade", value: 0.4 }] },
];

export const EMPTY_GRAPH: ConversationGraph = {
  schemaVersion: 8,
  id: "",
  title: "",
  identifier: "",
  subtitle: "",
  startNodeId: "",
  stateVariables: [],
  voices: [],
  nodes: [],
  deletedPassages: [],
  deletedChecks: [],
  damagedTexts: [],
};
