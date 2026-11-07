import { DocumentState } from '../types';
import { treeToMarkdown } from './markdownEngine';

/**
 * Starting point for a new living spec. The skeleton mirrors the sections every
 * self-documenting spec needs so humans and agents fill in the same shape.
 */
export function newSpecDocument(title: string, brief?: string): DocumentState {
  const card = (id: string, cardTitle: string, body: string, role: 'context' | 'spec' | 'task' | 'constraint', order: number) => ({
    id,
    title: cardTitle,
    body,
    status: 'draft' as const,
    role,
    parentId: null,
    order,
    links: [],
  });
  return {
    title,
    mode: 'agentic',
    preamble:
      brief ??
      'What this project is, who it is for, and the conventions every contributor (human or agent) follows. This brief is included at the top of every context slice.',
    cards: {
      overview: card('overview', 'Overview', 'Goals, scope and explicit non-goals.', 'context', 0),
      architecture: card('architecture', 'Architecture', 'Main components, data flow and the reasons behind key decisions.', 'spec', 1),
      constraints: card('constraints', 'Constraints', 'Rules every slice must respect (security, performance, style).', 'constraint', 2),
      roadmap: card('roadmap', 'Roadmap', 'Break work into child cards. Mark a card `ready` when an agent can pick it up.', 'task', 3),
    },
  };
}

export function newSpecMarkdown(title: string, brief?: string): string {
  return treeToMarkdown(newSpecDocument(title, brief));
}
