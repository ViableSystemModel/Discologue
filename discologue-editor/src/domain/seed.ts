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

export const INITIAL_GRAPH: ConversationGraph = {
  schemaVersion: 2,
  title: "North Quay Signal House",
  subtitle: "Scene 04 · Static Over Greywater",
  branch: "main",
  revision: "draft · r12",
  startNodeId: "p_k4m9x2q7",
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
  nodes: [
    {
      id: "p_k4m9x2q7",
      title: "The Signal Dish",
      voiceId: "spk_mara",
      skillCheck: "OBSERVATION [Passive · Easy]",
      text: "She steadies a dented tea tin against the rail and watches the bay lights blur across the tarp. \"You're standing where the old receiver used to be, Analyst. Doesn't bother you?\"",
      position: { x: 60, y: 310 },
      options: [
        {
          id: "opt_a6m2q8r5",
          text: "\"Pour me a cup. It helps me think.\"",
          targetId: "p_b8r3n6v1",
          toneTag: "FORCE",
          mutations: [
            { id: "m_cig", key: "offered_tea", op: "set", value: true },
            { id: "m_trust_down", key: "ivo_trust", op: "increment", value: -1 },
          ],
          signals: [
            {
              id: "s_cig",
              name: "camera.focus_voice",
              payload: '{"target": "ivo_rell", "duration": 0.5}',
            },
          ],
        },
        {
          id: "opt_c9v3k1t7",
          text: "[Quietly] Listen to the relay dish humming in the wind.",
          targetId: "p_t5c2w9j4",
          toneTag: "INSTINCT",
          mutations: [{ id: "m_hum", key: "heard_humming", op: "set", value: true }],
          signals: [
            {
              id: "s_hum",
              name: "audio.play_sting",
              payload: '{"cue": "inland_shiver", "gain_db": -2}',
            },
          ],
        },
        {
          id: "opt_f4n8b2w6",
          text: "\"We're not here to reminisce. Where were you at midnight?\"",
          targetId: "p_h7q1m8d3",
          toneTag: "REASON",
          mutations: [
            { id: "m_mood", key: "mara_mood", op: "set", value: "defensive" },
            { id: "m_lead_1", key: "signal_clues", op: "increment", value: 1 },
          ],
          signals: [
            {
              id: "s_rain",
              name: "fx.rain_intensity",
              payload: '{"level": 0.9}',
            },
          ],
        },
      ],
    },
    {
      id: "p_b8r3n6v1",
      title: "Ivo’s Raised Brow",
      voiceId: "spk_ivo",
      skillCheck: "TEAMWORK [Easy]",
      text: "Ivo nudges his cracked headset into place. \"I am not your supervisor, Analyst. Still—if you're borrowing my tea, ask a useful question before it goes cold.\"",
      position: { x: 640, y: -120 },
      options: [
        {
          id: "opt_j1r7d5x3",
          text: "\"Fair point, Ivo. Watch the stairwell while I press her.\"",
          targetId: "p_h7q1m8d3",
          mutations: [{ id: "m_trust_up", key: "ivo_trust", op: "increment", value: 2 }],
          signals: [
            {
              id: "s_ivo_nod",
              name: "animation.play",
              payload: '{"actor": "ivo_rell", "clip": "nod_notebook"}',
            },
          ],
        },
        {
          id: "opt_m8t2p6q9",
          text: "Let the steam drift toward the sea and stare at the rusted skylight.",
          targetId: "p_t5c2w9j4",
          condition: {
            kind: "group",
            id: "grp_cig",
            logic: "and",
            rules: [
              {
                kind: "compare",
                id: "cmp_tea_taken",
                key: "offered_tea",
                op: "eq",
                value: true,
              },
            ],
          },
          mutations: [],
          signals: [],
        },
      ],
    },
    {
      id: "p_t5c2w9j4",
      title: "Static Between the Chimneys",
      voiceId: "spk_echo",
      skillCheck: "PATTERN SENSE [Medium · Success]",
      text: "The tarred service deck remembers heavier footsteps than hers. A low brass note vibrates inside your ribcage: someone else watched the harbor from behind that relay mast, long after the music stopped.",
      position: { x: 640, y: 460 },
      options: [
        {
          id: "opt_q5w9c3v1",
          text: "\"Wait. Did someone else have a key to the relay mast?\"",
          targetId: "p_z3v6a2k9",
          toneTag: "SIGNAL SENSE",
          condition: {
            kind: "group",
            id: "grp_tank_unlock",
            logic: "or",
            rules: [
              {
                kind: "compare",
                id: "cmp_heard",
                key: "heard_humming",
                op: "eq",
                value: true,
              },
              {
                kind: "compare",
                id: "cmp_trust_low",
                key: "ivo_trust",
                op: "gte",
                value: 1,
              },
            ],
          },
          mutations: [
            { id: "m_lead_2", key: "signal_clues", op: "increment", value: 2 },
            { id: "m_mood_shaken", key: "mara_mood", op: "set", value: "shaken" },
          ],
          signals: [
            {
              id: "s_flash",
              name: "ui.skill_flash",
              payload: '{"skill": "pattern_sense", "result": "pass"}',
            },
            {
              id: "s_quest",
              name: "quest.advance",
              payload: '{"id": "signal_house_testimony", "stage": 2}',
            },
          ],
        },
        {
          id: "opt_s2k6h4n8",
          text: "Shake it off. Stick to the timeline.",
          targetId: "p_h7q1m8d3",
          mutations: [],
          signals: [],
        },
      ],
    },
    {
      id: "p_h7q1m8d3",
      title: "The Relay Room",
      voiceId: "spk_mara",
      text: "\"I was downstairs, then I wasn't. You know how nights get in this building—everyone hears the radio, nobody remembers the song.\" Her eyes flicker toward the brick housing of the relay mast.",
      position: { x: 640, y: 1080 },
      options: [
        {
          id: "opt_u7x1a9d3",
          text: "\"You just looked at the relay mast.\"",
          targetId: "p_z3v6a2k9",
          toneTag: "READ THE ROOM",
          condition: {
            kind: "group",
            id: "grp_catch",
            logic: "and",
            rules: [
              {
                kind: "compare",
                id: "cmp_leads",
                key: "signal_clues",
                op: "gte",
                value: 1,
              },
              {
                kind: "compare",
                id: "cmp_not_closed",
                key: "mara_mood",
                op: "neq",
                value: "closed",
              },
            ],
          },
          mutations: [{ id: "m_lead_3", key: "signal_clues", op: "increment", value: 1 }],
          signals: [
            {
              id: "s_sting_drama",
              name: "audio.play_sting",
              payload: '{"cue": "caught_lie", "gain_db": -1}',
            },
          ],
        },
        {
          id: "opt_v3p8f2m6",
          text: "\"That's enough for tonight. Keep the door locked.\"",
          targetId: "p_n9d4x7f2",
          mutations: [{ id: "m_mood_closed", key: "mara_mood", op: "set", value: "closed" }],
          signals: [
            {
              id: "s_end_cold",
              name: "scene.end_conversation",
              payload: '{"outcome": "withdrew", "fade": 0.5}',
            },
          ],
        },
      ],
    },
    {
      id: "p_z3v6a2k9",
      title: "A Second Signal",
      voiceId: "spk_sera",
      text: "Rain beads along your collar as the whole service deck snaps into sharp geometry. Two lines of sight. One missing bolt on the service latch. You turn to Ivo—he's already writing.",
      position: { x: 1220, y: 340 },
      options: [
        {
          id: "opt_w4d9n2c6",
          text: "\"Inspect the latch before the squall washes it clean.\"",
          targetId: "p_j1r7d5x3",
          mutations: [{ id: "m_trust_final", key: "ivo_trust", op: "increment", value: 1 }],
          signals: [
            {
              id: "s_quest_unlock",
              name: "quest.advance",
              payload: '{"id": "inspect_relay_mast", "stage": 1}',
            },
            {
              id: "s_scene_done",
              name: "scene.end_conversation",
              payload: '{"outcome": "breakthrough", "fade": 0.4}',
            },
          ],
        },
      ],
    },
    {
      id: "p_j1r7d5x3",
      title: "End · Signal Traced",
      voiceId: "spk_ivo",
      text: "Ivo snaps his blue notebook shut. \"Good eye, Analyst. Let's bring the flashlight—and maybe leave the tea behind this time.\"",
      position: { x: 1800, y: 340 },
      options: [],
    },
    {
      id: "p_n9d4x7f2",
      title: "End · Rain Keeps Falling",
      voiceId: "spk_mara",
      text: "She nods once, already turning back toward the dark parapet. The conversation dissolves into the hiss of wet slate and distant dock horns.",
      position: { x: 1220, y: 1060 },
      options: [],
    },
  ],
};
