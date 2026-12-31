# Teams release their own Conversations, and a Game Release combines them

Decided on 2026-12-31, and not built yet.

A **Team** makes a **Team Release** of all the **Conversations** it owns, when it wants to. A **Game Release** is made of one Team Release from each Team it includes, and is what a finished game is meant to be built from. This gives each Team its own cadence (ADR-0001), and leaves it to the Team when others get to read its work (ADR-0002). A single release of everything at once would be simpler, but would publish other Teams' half-written dialogue.

**Releases never stand between writers and their own work.** Without a Game Release, a project **Pulls** **Latest**: the Conversations the **Developer** has **Access** to as they are right now, and those of other Teams from their newest Team Release. Someone working alone, or on the Game's only Team, never has to make a release to see what they just wrote in Godot. The cost is that Latest differs between people on different Teams. Where they share a project, Latest therefore leaves a file alone when it's newer than the Team Release that would replace it, and says so.

**A Game has a single version of each Voice, State Variable and Identifier.** They belong to the Game and not to a Team, so a Team Release has no copy of the Game's **Voices** or of global and character-scoped **State Variables**, and always goes by the current **Identifiers**. Otherwise two Team Releases could disagree about the same Voice, or have two Conversations with the same Identifier. The cost is that a later change can break a Team Release, for example by deleting a State Variable. That's flagged where releases are listed and when a Game Release is made, along with when the change was made. A Game Release keeps its own copy, portraits included, so what a game shipped with can't break afterwards.

**What's in a release never changes, and releases can't be deleted,** so a project that points at one can rely on it. Only the name and notes can be edited. Problems are listed but don't prevent a release, as the plugin copes with unfinished dialogue.

**A release holds the dialogue, not the files that Godot gets.** Its texts are already merged, since the edits behind them matter only to the editor (ADR-0004). A Pull makes the files, so old releases still work after the format of those changes. Comparing releases and going back to one can be built on the same copies.

**The project's files say what was chosen,** in `game.json`. Whether that's shared is up to what the project commits. A new Game Release is mentioned, never switched to. Files of Conversations that aren't in the chosen Game Release are listed with a way to remove them, and not deleted by the Pull, as scenes may refer to them.

Left out for now: choosing which Conversations go into a Team Release, comparing and restoring in the editor, and fixing an old release without the work done since. Choosing Conversations would be the first to add, as it also covers most of the last.
