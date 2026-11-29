---
title: Context
---

# Context <!-- section:id="context" status="done" -->

A model implementing a section needs more than that section, and much less than the whole specification. The context engine decides exactly what it is handed. The rule is deterministic: the same specification always compiles to the same context, so two models given the same slice were handed the same words.

What a model does beyond that is its own business. An agent works in a copy of the repository and can open any chapter; its harness adds instructions of its own. The context is the starting point Sakuban controls, not a fence.

## Scope <!-- section:id="scope" status="done" -->

A run targets one section with one of two scopes.

- **Slice**: the section's own body. Its subsections are named so the model knows how the work is divided, but their text is left out.
- **Chain**: the section and every section beneath it, in document order.

Running a chain on a chapter's top section implements the whole chapter.

## What is included <!-- section:id="included" status="done" -->

Compiled context has four parts of specification text, always in this order, followed by an outline.

### Pinned <!-- section:id="pinned" status="done" -->

Text the author has marked to go with every run: conventions, constraints, the things that would otherwise be typed into every prompt. A chapter is pinned with `context: always` in its [[01-document#frontmatter|frontmatter]]; a section is pinned, together with everything beneath it, with `context="always"` in its [[01-document#markers|marker]].

Pinned text that is already present as lineage or as the target is not repeated. Editing pinned text changes the revision of every slice.

### Lineage <!-- section:id="lineage" status="done" -->

The chapter's preamble, then every ancestor of the target from the top of the chapter down to its parent. Each ancestor contributes its own body only. Siblings of the target and siblings of its ancestors are never included: they are someone else's slice.

When the chapter declares a `parent`, lineage continues upward through that section and its own lineage, so a section keeps its ancestors when it moves into a chapter of its own. A parent that does not resolve, or that loops, is ignored.

### References <!-- section:id="references" status="done" -->

Every section the target links to, with its own body and the titles of its subsections. For a chain, links from every section in the chain count. A referenced section that is already pinned, lineage or target is not repeated. References appear in document order.

Links are followed one step only, and only from the target: a reference's own links are not expanded, and links written in the target's ancestors are not followed. To put something in front of the model, link to it from the section itself.

A link to a chapter contributes that chapter's preamble and the titles of its top sections.

### Target <!-- section:id="target" status="done" -->

The section itself, last, so it is the most recent thing the model has read. For a chain, the target is the section followed by everything beneath it.

### Outline <!-- section:id="outline" status="done" -->

A short map of where the target sits: its parent, its siblings and its subsections, by title and ref. It tells the model what the neighbouring pieces of work are without giving it their text. The outline is orientation, not specification, so it is not part of the [[#revision|revision]].

## Format <!-- section:id="format" status="done" -->

The context is one text document: a short fixed brief followed by the parts in tagged blocks. Section text inside the blocks is the original markdown, untouched and without markers. A block with nothing in it is left out.

```text
<sakuban_run target="03-execution#lifecycle" scope="slice" revision="9f2c41d07a3e5b10">
<brief> … </brief>
<pinned>
<chapter key="00-conventions" title="Conventions"> … </chapter>
</pinned>
<lineage>
<preamble chapter="03-execution" title="Execution"> … </preamble>
<section ref="03-execution#execution" title="Execution"> … </section>
</lineage>
<references>
<section ref="02-context#format" title="Format"> … </section>
</references>
<outline> … </outline>
<target ref="03-execution#lifecycle" title="Run lifecycle" scope="slice">
…
</target>
</sakuban_run>
```

If specification text that the context carries — a quoted block or an outline title — or the specification folder named in the brief contains one of the tags, as this section does, every tag is given a numeric suffix that none of them contains, and the brief names the tags actually used. The quoted text is never altered.

### The brief <!-- section:id="brief" status="done" -->

The brief is the same for every run. It tells the model that:

- the specification is the source of truth, the target is what to build, and the other blocks are context rather than additional work;
- the whole specification is in the specification folder of its working directory, and what a ref means;
- it is working in a git worktree created for this run, should commit its work there, and should not push;
- it should not widen the task beyond the target;
- when the specification is ambiguous or wrong it should take the most reasonable reading and say so, and it may propose changes by editing files under the specification folder, which are shown to the author as [[03-execution#proposals|proposals]];
- its final message should be a short summary: what was built, how it was checked, and open questions.

The brief can be improved without affecting earlier runs: it is not part of the revision.

## Revision <!-- section:id="revision" status="done" -->

The revision is a hash of the specification text in the context: the scope and every pinned, lineage, reference and target part. It names exactly what a model was handed. A copy of a file with different line endings compiles to the same revision.

A run records its revision and a hash of each part. When the current revision of a slice differs from the one a run recorded, the run is marked as out of date, and Sakuban says what moved: the section itself, or pieces of its context.

## Size <!-- section:id="size" status="done" -->

The engine reports the context size in characters and an approximate token count (four characters per token). The estimate is shown before a run starts. It is a planning aid, not accounting; real usage is reported by the run, see [[03-execution#usage|Usage]].

## Outside Sakuban <!-- section:id="cli" status="done" -->

The same compiler is available on the command line, so any agent session can be handed exactly the slice it should read.

```text
sakuban context                         list every section ref
sakuban context 03-execution#lifecycle  print the context for a slice
sakuban context 03-execution#runs --chain   … or for a chain
```
