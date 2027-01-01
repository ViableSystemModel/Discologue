# Conditions choose Openings and Alternates, not branch nodes

> Superseded by ADR-0009, which replaces Openings and Alternates with Branches and Sequences.

A **Conversation** often has to go differently depending on what happened before: a first visit and a later one begin in different places, and a hub that the player keeps returning to says something else each time. Two things choose by **Condition**:

- **Openings** choose where a Conversation begins. They're on a card of their own called Start, with the **Entry Point** as the last line.
- **Alternates** choose what a **Passage** says. They're part of the Passage.

Both are lists that are tried in order. The first whose Condition is met is used, and there's always something for when none is.

**There is no branch node.** That was the first idea, next to a Start node. At the start, it would only have repeated what Start does already. At a hub, each version of the line would have needed its own Passage with a copy of every **Response Option**, and each link back to the hub would have had to go to the branch instead. Alternates keep one Passage with one set of Response Options.

**Start is the one exception to having no other kind of node** (ADR-0006). A list of beginnings belongs to the Conversation and not to any Passage, and writers need to see where each leads. There is exactly one, nothing leads to it, and it can't be deleted.

**Each choice is made once.** An Opening is chosen when the Conversation starts, and an Alternate when its Passage arrives. What changes after that doesn't move the player or change what they're reading. Saved games remember the Alternate.

**An unfinished one is passed over**, as is one whose **State Variable** or **Check** was deleted. The editor flags it, and the Conversation still plays.

The cost is that a hub can't send the player somewhere else by itself, for example because someone interrupts. Only Openings and **Passive** Checks choose between Passages without the player. A **Next Passage** is always the same one. If writers turn out to need it, that's the moment to think about branches again. Alternates also can't have another **Voice** yet.
