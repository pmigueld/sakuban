import { DocumentState } from '../types';
import { markdownToTree } from './markdownEngine';
// Sakuban's own living spec doubles as the sample document, so the sample is always current.
import specMarkdown from '../../SPEC.md?raw';

export const SAMPLE_MARKDOWN: string = specMarkdown;

export function getSampleDocument(): DocumentState {
  return markdownToTree(SAMPLE_MARKDOWN);
}
