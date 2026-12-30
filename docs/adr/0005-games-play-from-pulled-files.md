# Games play from pulled files, not from the server

The Godot plugin connects to Discologue only in the Godot editor. A **Developer** signs in there as themselves, through the browser, and **Pulls** the whole **Game** into the project as readable text files that are committed with it. A finished game plays from those files, and its release build leaves out the code that connects. Players then need neither our server nor an account, a fresh copy of the project plays without signing in, and git shows what writers changed. The plugin only reads: writing stays in the editor (ADR-0001).

Later, a game started from the Godot editor may also follow writers' changes live. That is only for development.

A Pull takes the Game as it is at that moment, finished or not. Releases of a whole Game are planned, and choosing one will replace that. Until then, a Pull covers the **Conversations** the Developer has **Access** to, and leaves files for any others alone, because the server doesn't say whether one is missing or off limits. A release that holds every Conversation would show people ones they have no Access to, so ADR-0002 has to be looked at again by then.

**The rules for playing a Conversation are a Rust library of their own**, which knows nothing of Godot or the network, and is tested against `playthroughs/`. The plugin uses it directly, and the editor's playtest runs it as WebAssembly. What that's built to is kept in the repository, as the site is built where there's no Rust.

**The running game's values live in the plugin**, in one `Discologue` object that hands them over as plain data for the game's own save file. That includes where each running Conversation is. Several Conversations can run at once and share the values, but one Conversation can't run twice at once. When a **Response Option** is selected, its **State Mutations** apply, then its **Signals** reach the game, and only then does the next **Passage** arrive. A game can therefore do a check when it gets a Signal, and set a **State Variable** that the next Passage's **Conditions** use.

**Game code refers to a State Variable through a generated constant**, grouped by what it belongs to:

```gdscript
DiscoState.Game.DAYS_LEFT
DiscoState.Voices.guard1.TRUST
DiscoState.Conversations.warehouse_intro.DOOR_OPEN
```

Each holds the State Variable's id. After a rename, code that uses the old constant fails as soon as it's loaded, instead of quietly reading nothing while someone plays. Saved games hold ids too, so a rename never breaks them. The groups are the **Identifiers** of Voices and Conversations, as their names can be shared and are written for players.

The cost is that writers' changes reach the game only when someone Pulls, and that a rename in Discologue can leave a programmer with code to change.
