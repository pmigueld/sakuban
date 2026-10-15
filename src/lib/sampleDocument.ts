import { DocumentState } from '../types';

export const SAMPLE_MARKDOWN = `---
title: "Sakuban Keikaku Specification"
mode: "agentic"
---

# 1. Architecture Core <!-- card:id="arch-core" status="done" role="context" -->
System-wide architectural principles and structural foundations. Sakuban enforces deterministic horizontal outliner navigation based on the Gingko Miller-column model.
Key dependency: [[#storage-adapter|Storage Engine & Multi-Runtime]].

## 1.1 State Machine Orchestration <!-- card:id="state-orchestration" status="ready" role="spec" -->
Deterministic UI flows modeled using XState v5 parallel actors. The machine manages keyboard navigation, draft editing, [[#fuzzy-search|Fuzzy Link Search]], and background autosave.

### 1.1.1 Navigation Actor <!-- card:id="nav-actor" status="in-progress" role="task" -->
Handles spatial Arrow key navigation across sibling cards and parent-child column hierarchies.
Requires clean active lineage tracking and SVG bezier connectors.

### 1.1.2 Editor Machine <!-- card:id="editor-machine" status="ready" role="task" -->
Supports inline typing, auto-growing textareas, and modal popup for internal card links.
Refers to [[#markdown-engine|Bi-Directional Markdown Engine]].

## 1.2 Storage Engine & Multi-Runtime <!-- card:id="storage-adapter" status="done" role="spec" -->
Unified interface isolating file system operations. Runs in Google AI Studio web runtime while providing clean hooks for Tauri v2 and Bun native file systems.

# 2. Context Engine <!-- card:id="context-engine" status="in-progress" role="context" -->
Deterministic context compiler providing execution slices for autonomous coding agents and prompt pipelines.
Isolates relevant ancestor cards and [[#storage-adapter|Storage Engine & Multi-Runtime]] cross-references.

## 2.1 Deterministic Context Slicer <!-- card:id="context-slicer" status="ready" role="spec" -->
Extracts exact ancestor chains (excluding siblings), resolves explicit links, and formats clean Markdown and Agent XML slices.

### 2.1.1 Token Estimation <!-- card:id="token-estimator" status="done" role="task" -->
Real-time character-to-token heuristic (4 chars = 1 token) displayed on cards and breadcrumbs.
Prevents context window exhaustion in downstream agents.

### 2.1.2 XML Slice Serializer <!-- card:id="xml-serializer" status="ready" role="task" -->
Outputs machine-readable execution containers with CDATA blocks for unambiguous agent ingestion.

## 2.2 Bi-Directional Markdown Engine <!-- card:id="markdown-engine" status="done" role="spec" -->
Lossless ATX heading-to-column mapper with invisible HTML comment persistence.
Also powers [[#nav-actor|Navigation Actor]].

### 2.2.1 Link Renaming Synchronizer <!-- card:id="link-sync" status="ready" role="task" -->
When a card title is edited, all referencing link occurrences across the entire tree are updated automatically.

# 3. Agentic Scaffolding <!-- card:id="agentic-scaffold" status="ready" role="context" -->
Phase 2 agent decomposition protocols and Vercel AI SDK compatible provider adapters.
Extends [[#context-slicer|Deterministic Context Slicer]].

## 3.1 Card Decomposition Protocol <!-- card:id="card-decomp" status="ready" role="spec" -->
Enables selecting any card to break it down into atomic child tasks (task, constraint, spec) using structured outputs.

## 3.2 Fuzzy Link Search <!-- card:id="fuzzy-search" status="ready" role="spec" -->
Floating popover triggered by typing double brackets in edit mode. Computes fuzzy scores across card IDs and titles to insert clean cross-references.
`;

export function getSampleDocument(): DocumentState {
  return {
    title: 'Sakuban Keikaku Specification',
    mode: 'agentic',
    cards: {
      'arch-core': {
        id: 'arch-core',
        title: '1. Architecture Core',
        body: 'System-wide architectural principles and structural foundations. Sakuban enforces deterministic horizontal outliner navigation based on the Gingko Miller-column model.\nKey dependency: [[#storage-adapter|Storage Engine & Multi-Runtime]].',
        status: 'done',
        role: 'context',
        parentId: null,
        order: 0,
        links: ['storage-adapter'],
      },
      'state-orchestration': {
        id: 'state-orchestration',
        title: '1.1 State Machine Orchestration',
        body: 'Deterministic UI flows modeled using XState v5 parallel actors. The machine manages keyboard navigation, draft editing, [[#fuzzy-search|Fuzzy Link Search]], and background autosave.',
        status: 'ready',
        role: 'spec',
        parentId: 'arch-core',
        order: 0,
        links: ['fuzzy-search'],
      },
      'nav-actor': {
        id: 'nav-actor',
        title: '1.1.1 Navigation Actor',
        body: 'Handles spatial Arrow key navigation across sibling cards and parent-child column hierarchies.\nRequires clean active lineage tracking and SVG bezier connectors.',
        status: 'in-progress',
        role: 'task',
        parentId: 'state-orchestration',
        order: 0,
        links: [],
      },
      'editor-machine': {
        id: 'editor-machine',
        title: '1.1.2 Editor Machine',
        body: 'Supports inline typing, auto-growing textareas, and modal popup for internal card links.\nRefers to [[#markdown-engine|Bi-Directional Markdown Engine]].',
        status: 'ready',
        role: 'task',
        parentId: 'state-orchestration',
        order: 1,
        links: ['markdown-engine'],
      },
      'storage-adapter': {
        id: 'storage-adapter',
        title: '1.2 Storage Engine & Multi-Runtime',
        body: 'Unified interface isolating file system operations. Runs in Google AI Studio web runtime while providing clean hooks for Tauri v2 and Bun native file systems.',
        status: 'done',
        role: 'spec',
        parentId: 'arch-core',
        order: 1,
        links: [],
      },
      'context-engine': {
        id: 'context-engine',
        title: '2. Context Engine',
        body: 'Deterministic context compiler providing execution slices for autonomous coding agents and prompt pipelines.\nIsolates relevant ancestor cards and [[#storage-adapter|Storage Engine & Multi-Runtime]] cross-references.',
        status: 'in-progress',
        role: 'context',
        parentId: null,
        order: 1,
        links: ['storage-adapter'],
      },
      'context-slicer': {
        id: 'context-slicer',
        title: '2.1 Deterministic Context Slicer',
        body: 'Extracts exact ancestor chains (excluding siblings), resolves explicit links, and formats clean Markdown and Agent XML slices.',
        status: 'ready',
        role: 'spec',
        parentId: 'context-engine',
        order: 0,
        links: [],
      },
      'token-estimator': {
        id: 'token-estimator',
        title: '2.1.1 Token Estimation',
        body: 'Real-time character-to-token heuristic (4 chars = 1 token) displayed on cards and breadcrumbs.\nPrevents context window exhaustion in downstream agents.',
        status: 'done',
        role: 'task',
        parentId: 'context-slicer',
        order: 0,
        links: [],
      },
      'xml-serializer': {
        id: 'xml-serializer',
        title: '2.1.2 XML Slice Serializer',
        body: 'Outputs machine-readable execution containers with CDATA blocks for unambiguous agent ingestion.',
        status: 'ready',
        role: 'task',
        parentId: 'context-slicer',
        order: 1,
        links: [],
      },
      'markdown-engine': {
        id: 'markdown-engine',
        title: '2.2 Bi-Directional Markdown Engine',
        body: 'Lossless ATX heading-to-column mapper with invisible HTML comment persistence.\nAlso powers [[#nav-actor|Navigation Actor]].',
        status: 'done',
        role: 'spec',
        parentId: 'context-engine',
        order: 1,
        links: ['nav-actor'],
      },
      'link-sync': {
        id: 'link-sync',
        title: '2.2.1 Link Renaming Synchronizer',
        body: 'When a card title is edited, all referencing link occurrences across the entire tree are updated automatically.',
        status: 'ready',
        role: 'task',
        parentId: 'markdown-engine',
        order: 0,
        links: [],
      },
      'agentic-scaffold': {
        id: 'agentic-scaffold',
        title: '3. Agentic Scaffolding',
        body: 'Phase 2 agent decomposition protocols and Vercel AI SDK compatible provider adapters.\nExtends [[#context-slicer|Deterministic Context Slicer]].',
        status: 'ready',
        role: 'context',
        parentId: null,
        order: 2,
        links: ['context-slicer'],
      },
      'card-decomp': {
        id: 'card-decomp',
        title: '3.1 Card Decomposition Protocol',
        body: 'Enables selecting any card to break it down into atomic child tasks (task, constraint, spec) using structured outputs.',
        status: 'ready',
        role: 'spec',
        parentId: 'agentic-scaffold',
        order: 0,
        links: [],
      },
      'fuzzy-search': {
        id: 'fuzzy-search',
        title: '3.2 Fuzzy Link Search',
        body: 'Floating popover triggered by typing double brackets in edit mode. Computes fuzzy scores across card IDs and titles to insert clean cross-references.',
        status: 'ready',
        role: 'spec',
        parentId: 'agentic-scaffold',
        order: 1,
        links: [],
      },
    },
  };
}
