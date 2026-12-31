# Access comes only from Teams

A **Developer** has **Access** to a **Conversation** only by being on a **Team** that owns it or that it is **Shared** with. There is no per-Game or per-Conversation list of people, which replaces the per-Game list we had first. One Game can be split across Teams that each keep their own work and cadence, so a Game-wide list gave everyone in the Game everything. With a single route in, a person's Access can be explained, and ended, in one place.

**Owning a Game gives no Access by itself, on purpose.** The owner can put themselves on any Team in their Game, so a Team can't be stranded, but doing so is visible to its members. A silent exception for owners would be a second route in, and every check would have to remember it.

When a Conversation is Shared, the lower of the member's own level and the level it was Shared at applies; through several Teams, the highest result applies. Only the owning Team shares, and only within the same Game, so a Conversation can't be passed on beyond the people who own it.

**A release shows dialogue to people without Access, and that's the Team's own decision.** Everyone on the Game's Teams, and the Game's owner, can Pull what a **Team Release** has (ADR-0007). They get a copy of the moment it was made, not Access: they can't open the Conversation in the editor, follow it live or change it. Only the Team's owners, and members they allow, can make one, so the Game's owner can't publish a Team's work without joining that Team.

Changing this later would mean moving everyone's existing Access to a new model, and reconsidering what they were promised could be seen.
