# The context a model receives is compiled deterministically from the specification

The specification is the only input a run gets, so the compiler (`crates/sakuban-core/src/context.rs`) is the product's core contract. It is deterministic: the same specification always yields the same text and the same revision.

The parts, in this order:

1. **Pinned**: what the author marked to go with every run (`context="always"`, or `context: always` on a chapter). A pinned part already present elsewhere is not repeated.
2. **Lineage**: from the top down, each ancestor's own body only. Siblings are someone else's slice.
3. **References**: what the target itself links to, one step deep, in reading order.
4. **Target**, last, so it is the most recent thing the model has read.

An **outline** of where the target sits is included for orientation only and is not part of the revision, and neither is the fixed **brief** every run receives. Improving either's wording therefore does not make earlier runs look out of date. If anything the context carries (a quoted block, a title in the outline, or the specification folder the brief names) contains one of the compiler's tags, opening or closing, tag names are picked that none of it contains.

The revision is the guarantee that what the author saw is what runs. A request to start runs may carry the revision the author was shown; if the engine compiles a different one, the request is refused as `Outdated` and no run starts.

`sakuban context` (`crates/sakuban-engine/src/cli.rs`) runs the same compiler on the command line, so any agent session, not only a Sakuban run, can be handed exactly the slice of the specification it should read.
