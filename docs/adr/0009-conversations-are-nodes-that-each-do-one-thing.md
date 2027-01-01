# Conversations are Nodes that each do one thing

A **Conversation** is a graph of **Nodes** of several kinds: **Passages**, **Options**, **Checks**, **Branches**, **Sequences** and **Effects**. Each does one thing and then leads on. This supersedes ADR-0008, and the part of ADR-0006 that says that there is no new kind of node.

Until now there were only Passages, and everything else belonged to one: its **Response Options**, its own **Passive** Check, those of its Response Options, its **Alternates**, and the **State Mutations** and **Signals** of each. That went wrong in two ways:

- **A hub needed copies.** To return to the same Response Options with another line each time, a writer had to make them again for each line. Alternates only helped while the **Voice** and everything else stayed the same.
- **Parts of a Passage could contradict each other.** One could have Response Options and also lead on by itself, so that nobody ever saw them. The editor could only warn about that, and its inspector had to show everything that a Passage might have.

Now any number of Passages can lead to the same Options, and what makes no sense can't be made. An **Opening** is a Branch that the start leads to, and an Alternate is a Branch or a Sequence before several Passages. Active and Passive Checks are the same: what leads to a Check makes the difference.

A Check can also be **Secret**, whatever leads to it, so that players only hear of it when it succeeds. That's no kind of its own, as it goes on just like any other. The rules keep it quiet, rather than leaving it to each game, because a greyed-out Response Option or an entry among the Checks that led somewhere would give it away. Only the game can keep its dice quiet.

**The fear was a visual programming language.** There are six kinds, and those are enough for now. Links don't carry values, and nothing can repeat without a pause. Anything more belongs in the game, which gets a Signal and can change **State Variables** before the Conversation goes on.

**Options that follow a Passage come along with it.** Otherwise nearly every interface would have to ask twice before it can show what nearly every scene has: a line with something to say to it. That includes those behind Nodes that say nothing, such as Effects, as the player would have to go on for nothing otherwise. It's also what keeps a Secret Check secret: the game is asked before the line arrives, and when the Check fails, the line is like any other. So what such Effects do comes with the line, and not after the player has read it. Effects before another line, or at the end, still wait.

**A Conversation that comes round without a pause ends.** That's when it gets back to a Node that it already went through since the player last had something to read or choose. A game could hang otherwise. The editor points it out.

**Stacks, portals and exits are only for writing.** More Nodes take more room, so a **Stack** holds several in a row, and a **Portal** replaces a long link. They're stored, and kept in releases, as writers need them back. But a **Pull** and an export turn them into plain links, so neither the rules nor games know of them. Anything else that only makes a graph easier to read should be done like that.

The costs are that a scene has more Nodes than it had Passages, and that a writer has to learn what each kind is for. Saved games, files and stored Conversations from before don't work any more. At the time, nobody had any worth keeping.
