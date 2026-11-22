---
title: Vision
---

# Sakuban <!-- section:id="sakuban" status="done" -->

Sakuban (策盤, "planning board") is a living specification that agents build from. You write one flowing document. Models implement pieces of it in the background. You read their work side by side and keep what is good.

The specification is the only place context lives. It is plain markdown in a folder, so it outlasts any tool, any model and any conversation.

## The problem with threads <!-- section:id="problem" status="done" -->

Agentic coding today happens in chat threads. A thread starts clean and ends muddy: the decisions that matter are buried between retries, corrections and tool output. Start a second thread and the context forks. Ask a second model and you have to explain everything again, slightly differently.

The older answer is a directory of markdown files that every agent is told to read. That keeps context in one place, but a pile of files is hard to read as a whole, nothing connects a file to the work it produced, and comparing what two models did with the same instructions is manual.

Sakuban is the next step after that directory. The files stay. They gain a reading surface, stable addresses, and a record of every execution made against them.

## Alongside a chat <!-- section:id="alongside-chat" status="done" -->

Chat harnesses such as T3 Code and Cindy are good at what Sakuban deliberately is not: the back and forth of a thread, steering an agent while it works, reaching the machine from a phone. Sakuban does not try to be one. It keeps the specification, starts runs that can be compared, and takes back what a thread changed in the specification.

- Any agent can be handed exactly the slice it should read, with the same compiler a run uses: `sakuban context`, see [[02-context]].
- Specification edits made on any branch, a harness thread's included, come back as [[03-execution#branch-proposals|proposals]] the author accepts or declines one by one.
- Agents run from the [[06-desktop|desktop app]]. A copy of Sakuban opened in a browser shows the document and the record of runs, and starts nothing, see [[05-server#run-mode|Running agents or only reading]].

A thread outside Sakuban is not a run, and nothing typed into it becomes part of the specification by itself, see [[#author-owns]].

## Principles <!-- section:id="principles" status="done" -->

These decide every design question below. When two of them pull apart, the earlier one wins.

### The spec is the only input <!-- section:id="spec-only-input" status="done" -->

There is no prompt box. A run is a section of the specification handed to a model, nothing more. If a result is wrong because the instruction was unclear, the fix is to edit the specification. Every correction therefore improves the source of truth instead of disappearing into a transcript.

This holds for follow-ups too. A run that got most of the way can be [[03-execution#continuing|continued]] after the specification is edited, and what it receives is the change to the specification, not a message.

### The author owns the specification <!-- section:id="author-owns" status="done" -->

Agents read the specification and may suggest changes to it, but nothing an agent writes becomes part of it by itself. Edits an agent makes to specification files stay in its own worktree and are shown as [[03-execution#proposals|proposals]], apart from its code.

### The text stays in front <!-- section:id="text-in-front" status="done" -->

The document is the centre of the screen and reads like a document: one measure, generous type, no chrome between paragraphs. Everything about implementation sits beside it, never inside it. See [[04-interface#layout|Layout]].

### Nothing is hidden <!-- section:id="nothing-hidden" status="done" -->

Being in the background is not the same as being out of reach. Every run keeps its branch, its worktree, the exact context it was given, the command that started it, its log, its diff and its token counts. All of it is one click from the section it belongs to. See [[03-execution#ledger|The ledger]].

### Plain files, plain git <!-- section:id="plain-files" status="done" -->

The specification is markdown you can open in any editor. History is git history. Each run is an ordinary branch in an ordinary worktree. Someone who never opens Sakuban sees a normal repository with a `spec/` folder.

### Same slice, many models <!-- section:id="many-models" status="done" -->

Because a run has no input other than the specification, the same slice can be given to several models at once and the results are directly comparable. Comparison is a first-class view, not an afterthought. See [[04-interface#compare|Compare]].

## What we borrow <!-- section:id="influences" status="done" -->

- **Obsidian**: a vault of local markdown files, wikilinks between them, backlinks, a quick switcher. The files are the product; the app is a lens.
- **Gingko Writer**: structure you can see and walk. The specification can be laid out as Gingko's [[04-interface#columns-view|tree of cards in columns]], where the selection's lineage is lit and everything else recedes, and the arrow keys move through the tree. The flowing document keeps the same lit lineage and the same keys.
- **Delta**: every change is tied to what produced it, and each line of work gets its own worktree. Delta ties changes to a conversation; Sakuban ties them to a revision of a section.

## Vocabulary <!-- section:id="vocabulary" status="done" -->

| Term | Meaning |
| --- | --- |
| Workspace | A project folder. Its `spec/` directory holds the specification. |
| Chapter | One markdown file in the specification. |
| Section | A heading and the text under it, up to the next heading. |
| Slice | A section treated as a unit of work: the section, plus the context a model needs to implement it. |
| Chain | A section together with every section beneath it. |
| Revision | A short hash naming the exact specification text a slice or chain compiles to. |
| Run | One model implementing one slice or chain, in its own worktree. |
| Proposal | A change to the specification made by an agent in its worktree, waiting for the author. |
| Ledger | The record of all runs. |
