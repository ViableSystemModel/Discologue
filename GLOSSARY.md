# Discologue

Discologue is a dialogue scene editor for developing Disco-like games in Godot. It supports developers collaborating on dialogue and connecting written dialogue to game behavior.

## Language

**Developer**:
Anyone who uses Discologue to create or work on a game, including solo developers and members of a **Team**.

**Team**:
A group of **Developers** working on exactly one **Game**. A Game may be developed by multiple Teams, each organizing its own work and release cadence. A Team owns **Conversations**, and joining a Team is the only way a Developer gains **Access** to them. Each member has either Read or Write; a Team's owners also manage its members, and always have Write and may make **Team Releases**. Account limits are planned product behavior.

**Game**:
A video game project developed with Godot. A Game has one or more **Teams** in Discologue and one owner, who creates its Teams. Owning a Game doesn't by itself give **Access** to its **Conversations**, but the owner may join any of its Teams.

**Access**:
What a **Developer** may do in a **Conversation**, gained by belonging to a **Team** that owns it or that it is **Shared** with: Read or Write. Write includes Read. A Developer who can reach a Conversation through several Teams has the highest Access any of them gives. Read allows following others' work live; anything other Developers would see, including one's own cursor, requires Write. Without Access, a Developer on another of the Game's Teams still gets what a **Team Release** has of a Conversation, but can't open it in the editor.
_Avoid_: permission

**Shared**:
Said of a **Conversation** that its owning **Team** has opened to another Team in the same **Game**, as Read or Write. A member of that other Team gets the lower of their own level on the Team and the level it was Shared at. Only the owning Team can share a Conversation.

**Conversation**:
A dialogue scene made up of connected **Nodes**. A Conversation is owned by exactly one **Team** and may be **Shared** with others in the same **Game**. It begins at its **Start**, and goes from one Node to the next until there's something to read, to choose or to answer.

**Node**:
One step of a **Conversation**: a **Passage**, **Options**, a **Check**, a **Branch**, a **Sequence** or an **Effect**. Each does one thing, and its **Outlets** say what comes next. **Stacks** and **Portals** with their **Exits** are Nodes too, but only for writing: a game never gets them. A Node may have a name, which only **Developers** see. A deleted one can be restored, with everything in it. Until then, what leads to it ends the Conversation.
_Avoid_: block, step

**Outlet**:
Where a **Node** leads on from, to one other Node or to the end of the **Conversation**. A **Passage** and an **Effect** have one, **Options** have one for each **Response Option**, a **Check** has one for success and one for failure, a **Branch** has one for each case and one for otherwise, and a **Sequence** has one for each turn.
_Avoid_: port, edge, target

**Start**:
What a **Conversation** begins with: a card in the editor that leads to the first **Node**. There's exactly one, and nothing leads to it. To begin differently, such as on a later visit, it leads to a **Branch** or a **Sequence**.
_Avoid_: Entry Point, Opening

**Voice**:
The source or identity associated with a **Passage** line, such as a character, narrator, or skill. A Voice belongs to a **Game**, so every **Team** working on that Game writes with the same Voices. It has a name, which needn't be unique, and an **Identifier**. It may have a title, a color, and a portrait; game-specific skill mechanics are defined by each game.
_Avoid_: Speaker

**Identifier**:
What game code calls a **Voice** or **Conversation**. It is unique within the **Game**, without regard to upper and lower case, and made from the name unless a **Developer** chooses another. Renaming a Voice or Conversation doesn't change it, so three Voices called "Guard" can be `guard`, `guard2` and `guard3`. A deleted Voice gives up its Identifier.
_Avoid_: slug, key, code name

**Passage**:
A **Node** with one line from a **Voice**. When the **Conversation** gets to it, it arrives in the game, together with the **Options** that follow it, if any, also when only Nodes that say nothing are in between. Without those, the game goes on to what comes next when it's ready, such as when the player presses a key.

**Options**:
A **Node** with a list of **Response Options** for the player to choose from. Any number of **Nodes** can lead to the same Options, so that the player can return to them after a different line each time. When they don't follow a **Passage**, the line that was said last stays.
_Avoid_: choices, menu, hub

**Branch**:
A **Node** that goes one of several ways by **Condition**, without a pause. Its cases are tried in order, and the first whose Condition is met decides, or else "otherwise". A case without a Condition is unfinished and never taken.
_Avoid_: switch, if

**Sequence**:
A **Node** that goes another way each time the **Conversation** gets to it, in order, without a pause. Each way is called a turn. After the last, it takes that one again every time, or begins from the first. It's counted for the whole playthrough, also when the Conversation ends in between.
_Avoid_: counter, cycle

**Effect**:
A **Node** with **State Mutations** and **Signals**, without a pause. The State Mutations apply first. The **Conversation** goes on after the game got the Signals, so what it changes then counts for what comes next.
_Avoid_: action, event

**Stack**:
Several **Passages** and **Effects** that follow each other, in the room of one **Node**. Nothing leads to one in the middle. It's only for writing, and plays like the same Nodes linked one after the other.
_Avoid_: group, block

**Portal**:
A **Node** that goes on at its **Exit**, so that no long link has to run there. Any number of Portals can share an Exit. They're only for writing, and play like a link to what comes after the Exit.
_Avoid_: jump, goto

**Exit**:
Where one or more **Portals** go on. Nothing else leads to it.

**Condition**:
A rule evaluated against **State Variables**, and the latest results of **Checks** in the same **Conversation**, to determine whether a **Response Option** is available, or which way a **Branch** goes. It is made of comparisons joined by "all of" or "any of" into groups; a group may contain other groups, and may be negated. A Condition that can't be worked out, because a comparison is unfinished or its State Variable or Check was deleted, isn't met, even when negated. Text is compared without regard to upper and lower case.

**State Variable**:
A named value that **Conditions** check and **State Mutations** change. **Developers** define State Variables in Discologue; the running game holds their current values. A State Variable is global (belonging to the **Game**), character-scoped (belonging to one **Voice**), or conversation-scoped (belonging to one **Conversation**). Its name is unique only within what it belongs to, so two Voices may each have a "trust". Renaming one doesn't affect the Conditions and State Mutations that use it. Values last for the whole playthrough, except that a conversation-scoped State Variable may be set to **Auto-reset**.

**Auto-reset**:
Said of a conversation-scoped **State Variable** that returns to its default each time its **Conversation** starts. Off unless chosen.

**State Mutation**:
A change to a **State Variable**, or to the **Check Lock** of a **Check** in the same **Conversation**, made by an **Effect**. One that can't be applied, because what it changes was deleted or can no longer have the value, changes nothing and is flagged for attention. The others still apply.

**Conversation Pause**:
The wait at a **Passage**, **Options** or a **Check**, until the game engine goes on: by proceeding from a line, selecting a **Response Option**, answering the Check, or ending the **Conversation**. Pacing and continuation behavior belong to the game. When there are Response Options but none is available, the Conversation stays paused until the game changes that or ends it. A Conversation that comes back to a **Node** without a pause in between ends, as it would otherwise go round forever.

**Response Option**:
Something the player can say or do, in the list of an **Options** **Node**. It leads to another Node or ends the **Conversation**. A player may select one, or the game engine may after the Conversation pauses.
_Avoid_: Player Choice

**Unavailable**:
Said of a **Response Option** whose **Condition** isn't met, or that leads to a **Check** that can't be attempted because of a **Check Lock**. Nobody can select it, not even the game. The writer decides what the player sees: **Locked**, which shows it as something that can't be chosen, or **Hidden**, which doesn't show it at all. It is Locked unless the writer chooses Hidden.

**Check**:
A **Node** that succeeds or fails, and leads somewhere for each. It has a difficulty, a number whose meaning each game decides, and may have a **Voice**, such as the skill it takes. The **Conversation** waits while the game decides the result. Its code, unique within its Conversation, is what game code calls it. A **Response Option** that leads to one, also through **Effects**, shows the player what they're in for. Any other is attempted without the player choosing it.
_Avoid_: Skill Check, roll, Active, Passive

**Secret**:
Said of a **Check** that players only hear of when it succeeds. Nothing shows that it was attempted or failed, so a **Response Option** that leads to one doesn't say so, and isn't **Unavailable** because of it. The **Conversation** still goes the way of failure, and the game and **Conditions** still know the result.
_Avoid_: Passive, Hidden

**Check Lock**:
What keeps a **Check** from being attempted until it is unlocked. A **Response Option** that leads to it is **Unavailable** meanwhile, and anything else that leads to it goes the way of failure. The game can lock and unlock a single Check, or all of those in the **Game**, in a **Conversation**, or of one **Voice**; a **State Mutation** can do it to a single one. Not to be confused with a **Locked** Response Option, which is about what the player sees.

**Once Only**:
Said of a **Check** that can only be attempted once in a playthrough, whether it succeeds or fails. After that it is as if it had a **Check Lock** that nothing can unlock. Off unless chosen.

**Tone Tag**:
A short label on a **Response Option** hinting at its skill or tone. It is only shown, and has no effect on whether the Response Option is available.

**Team Release**:
An unchanging copy of every **Conversation** a **Team** owns, as they were when it was made. Making one lets everyone on the **Game's** Teams, and the Game's owner, read those Conversations as they were then. The Team's owners may make them, and so may members they allow, whatever their **Access**. It has a number, counted per Team, may have a name and notes, and says who made it and when. It has no **Voices**, global or character-scoped **State Variables**, or **Identifiers** of its own: the Game has a single version of those, and a Team Release that no longer fits them is flagged for attention.
_Avoid_: version, build, publish

**Game Release**:
An unchanging copy of a whole **Game** that a developer can **Pull**: one **Team Release** from each **Team** it includes, with the Game's **Voices**, **State Variables** and **Identifiers** as they were when it was made. Later changes to those don't reach it. Everyone on the Game's Teams, and its owner, gets the same from it, whatever their **Access**. The Game's owner may make them, and so may others on its Teams whom the owner allows. It has a number, counted per Game, may have a name and notes, and says who made it and when.
_Avoid_: version, build, publish

**Latest**:
What a **Pull** gets when no **Game Release** is chosen: the **Conversations** the **Developer** has **Access** to as they are at that moment, and any others from the newest **Team Release** of the Team that owns them. It always exists, nobody makes it, and it can differ between Developers.

**Pull**:
Copying a **Game** from Discologue into its Godot project as files, either a **Game Release** or **Latest**. A **Developer** does it from the Godot editor. The game plays from these files, and never connects to Discologue itself.
_Avoid_: sync, import

**CRDT-based real-time collaboration**:
Concurrent edits to the text of a **Passage** or **Response Option** are represented by conflict-free replicated data types and merged as updates synchronize. The editor currently uses Yjs for this collaboration. Everything else in a **Conversation** keeps the last change made to it.
_Avoid_: Google Docs-style merging

**Signal Hook**:
A programmer-defined integration point exposed to Discologue for a game engine to handle. Signal Hooks are defined for a **Game** and shared across its **Teams**. The Game keeps a working catalog that writers can assign to **Effects** in the inspector; syncing that catalog from source is a discrete event. If a sync changes or removes an assigned hook, Discologue flags the assignment for attention and lets the developer remove it immediately or review it manually.

**Signal**:
An engine-neutral event that a **Signal Hook** makes available. An **Effect** sends it when the **Conversation** gets there. A Signal may carry named fields, each a boolean, a number, or text.
