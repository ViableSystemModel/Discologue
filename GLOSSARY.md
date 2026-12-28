# Discologue

Discologue is a dialogue scene editor for developing Disco-like games in Godot. It supports developers collaborating on dialogue and connecting written dialogue to game behavior.

## Language

**Developer**:
Anyone who uses Discologue to create or work on a game, including solo developers and members of a **Team**.

**Team**:
A collaboration and access-control unit in Discologue. A single video game may be developed by multiple teams, each organizing its own work and release cadence. Account limits and access control are planned product behavior.

**Game**:
A video game project developed with Godot. A game may have multiple **Teams** in Discologue.

**Conversation**:
A dialogue scene made up of connected **Passages**. Each time the engine receives a Passage, the Conversation pauses until the engine resumes it, leaving pacing and continuation behavior to the game.

**Voice**:
The source or identity associated with a **Passage** line, such as a character, narrator, or skill. A Voice may have a color used to identify it in the editor; game-specific skill mechanics are defined by each game.
_Avoid_: Speaker

**Passage**:
A unit of dialogue within a **Conversation** containing one line from a **Voice** and optional **Response Options**. A Response Option either leads to another **Passage** or ends the **Conversation**.

**Condition**:
A rule evaluated against game state to determine whether a **Response Option** is available.

**State Variable**:
A named value maintained by a game and used by Discologue conditions and mutations. State variables may be global, character-scoped, or conversation-scoped.

**State Mutation**:
A change to a **State Variable** caused by selecting a **Response Option**.

**Conversation Pause**:
The wait after the game engine receives a **Passage** and before it resumes the **Conversation** by selecting a **Response Option** or ending the Conversation. Every received Passage pauses; pacing and continuation behavior belong to the game.

**Response Option**:
A possible continuation from a **Passage**, represented in the graph with a target **Passage** or a conversation-ending outcome. A player may select one, or the game engine may select one after the **Conversation** pauses.
_Avoid_: Player Choice

**Entry Point**:
The **Passage** where a **Conversation** begins.
_Avoid_: start node

**CRDT-based real-time collaboration**:
Concurrent edits to shared passage text are represented by conflict-free replicated data types and merged as updates synchronize. The editor currently uses Yjs for this collaboration.
_Avoid_: Google Docs-style merging

**Signal Hook**:
A programmer-defined integration point exposed to Discologue for a game engine to handle. Signal Hooks are defined for a **Game** and shared across its **Teams**. The Game keeps a working catalog that writers can assign to dialogue lifecycle points in the inspector; syncing that catalog from source is a discrete event. If a sync changes or removes an assigned hook, Discologue flags the assignment for attention and lets the developer remove it immediately or review it manually.

**Signal**:
An engine-neutral event that a **Signal Hook** makes available for assignment to dialogue lifecycle points. Hooks are available when a **Passage** is reached and when a **Response Option** is selected.
