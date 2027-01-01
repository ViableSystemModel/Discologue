# Visual DSL (experiment)

A Conversation as a flow of small nodes that each do one thing, instead of Passages that do everything. Try it at
`/flow` in the editor. It needs no server or sign-in, and keeps one Conversation in the browser.

This goes against ADR-0006 and ADR-0008, on purpose. If it's kept, they need to be superseded.

## Nodes

Every outlet leads to one node, or ends the Conversation.

| Node | What it does | Outlets |
| --- | --- | --- |
| Start | Where it begins | one |
| Passage | One line from a Voice | next |
| Options | What the player can choose from | one for each option |
| Check | The game decides | success, failure |
| Branch | The first Condition that's met decides | one for each case, and otherwise |
| Sequence | Another way each time it's reached, then stays on the last or starts over | one for each time |
| Effect | State Mutations and Signals | next |
| Stack | Passages and Effects in a row, in the room of one node | next |
| Portal | Goes on at its exit, so that no long link has to run there | the exit's next |

## Rules

- A Passage that leads straight to Options arrives together with them. Reached any other way, Options keep the last
  line on the screen.
- An option that leads to a Check, also past Effects, shows that Check. It can't be chosen while the Check can't be
  attempted.
- A Check that can't be attempted, and wasn't chosen, goes the way of failure.
- Going round without reaching anything to read, choose or attempt ends the Conversation.
- Deleting a node clears the links to it.
- A Stack plays exactly like the same nodes linked one after another (`unfolded` in `model.ts`). It's only for writing,
  so the server could store it, but the rules and games would never need to know about it.
- Only nodes with a single way out go into a Stack, and nothing can lead to one in the middle. To lead there, cut the
  Stack in two.

Ways to make a Stack: drop a Passage, Effect or Stack onto another, add a Passage or Effect under one in the inspector,
or select nodes and press S. That stacks every run among them in which each only leads to the next. On a Stack, S takes it
apart.

The problem that started this is the sample: the player keeps returning to one list of options, through a Sequence that
says something else each time.

## Portals

Adding one makes a pair: the portal, and the exit that leads on. Both go by the name of what the exit leads to, in the same
color, and selecting either shows the way between them. Any number of portals can share an exit.

P turns a link, or what selected nodes lead to, into portals. They use the exit that's there when something else already
goes to the same node. On a portal, P puts the link back. Deleting an exit takes its portals with it, and deleting the last
portal takes its exit.

They're only for writing too. `unfolded` links whatever leads into a portal to what comes after its exit.

## What it replaces

| Before | Now |
| --- | --- |
| Openings | Start leads to a Branch |
| Alternates | A Branch or Sequence that leads to different Passages |
| Active and passive Checks | One kind. What leads to it makes the difference |
| A passive Check on a Passage that also has options | Can't be made |
| Mutations and Signals on options and on results of Checks | Effects |

## Not done

Only the editor and playtest exist, in `discologue-editor/src/flow`. If it's kept, still to do:

- The server: tables, saving, working on it together, releases. The database can be wiped, so there's nothing to migrate.
- The rules in Rust. The ones here are in TypeScript (`play.ts`), only for the experiment.
- The export format, Pull and the Godot client.
- The names of actions in the input settings, which still say “Passage” for every node.
- Removing the old model.
