import type { ConversationGraph } from "./schema";

export const PORTRAIT_PRESETS = [
  { id: "mara", label: "Mara Venn", url: "/portraits/mara-venn.jpg" },
  { id: "ivo", label: "Ivo Rell", url: "/portraits/ivo-rell.jpg" },
  { id: "echo", label: "Echo", url: "/portraits/echo.jpg" },
  { id: "sera", label: "Sera Vale", url: "/portraits/sera-vale.jpg" },
] as const;

export const GODOT_SIGNAL_PRESETS = [
  { name: "camera.focus_voice", payload: '{"target": "ivo_rell", "duration": 0.6}' },
  { name: "audio.play_sting", payload: '{"cue": "insight_unlocked", "gain_db": -3}' },
  { name: "fx.rain_intensity", payload: '{"level": 0.85}' },
  { name: "quest.advance", payload: '{"id": "signal_house_testimony", "stage": 2}' },
  { name: "ui.skill_flash", payload: '{"skill": "pattern_sense", "result": "pass"}' },
  { name: "scene.end_conversation", payload: '{"fade": 0.4}' },
] as const;

/**
 * What a Conversation starts from. Voices and State Variables aren't stored on the server yet, so
 * every Conversation has these ones.
 */
export const EMPTY_GRAPH: ConversationGraph = {
  schemaVersion: 2,
  title: "",
  subtitle: "",
  branch: "main",
  revision: "draft · r12",
  startNodeId: "",
  stateSchema: [
    {
      key: "ivo_trust",
      type: "number",
      scope: "character",
      voiceId: "spk_ivo",
      defaultValue: 1,
      description: "Ivo Rell's professional confidence in you.",
    },
    {
      key: "heard_humming",
      type: "boolean",
      scope: "conversation",
      defaultValue: false,
      description: "Noticed the dish panels humming in the squall.",
    },
    {
      key: "offered_tea",
      type: "boolean",
      scope: "character",
      voiceId: "spk_sera",
      defaultValue: false,
      description: "Accepted a tea from Mara Venn.",
    },
    {
      key: "mara_mood",
      type: "enum",
      scope: "character",
      voiceId: "spk_mara",
      defaultValue: "guarded",
      enumValues: ["guarded", "defensive", "shaken", "closed"],
      description: "Emotional atmosphere on the service deck.",
    },
    {
      key: "signal_clues",
      type: "number",
      scope: "global",
      defaultValue: 0,
      description: "Accumulated leads uncovered in this case.",
    },
    {
      key: "field_note",
      type: "string",
      scope: "conversation",
      defaultValue: "",
      description: "Freeform field note scribbled in the margin.",
    },
  ],
  voices: [
    {
      id: "spk_mara",
      name: "Mara Venn",
      title: "Night Operator · Bay 2",
      category: "neutral",
      accent: "#d4b054",
      portraitUrl: "/portraits/mara-venn.jpg",
    },
    {
      id: "spk_ivo",
      name: "Ivo Rell",
      title: "Quay Authority · Shift B",
      category: "intellect",
      accent: "#5cb0d6",
      portraitUrl: "/portraits/ivo-rell.jpg",
    },
    {
      id: "spk_echo",
      name: "Echo",
      title: "Pattern Reader · Signal Division",
      category: "psyche",
      accent: "#a584de",
      portraitUrl: "/portraits/echo.jpg",
    },
    {
      id: "spk_sera",
      name: "Sera Vale",
      title: "Field Analyst · Greywater Office",
      category: "physique",
      accent: "#d96b57",
      portraitUrl: "/portraits/sera-vale.jpg",
    },
  ],
  nodes: [],
};
