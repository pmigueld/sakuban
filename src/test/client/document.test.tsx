import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { cleanup, render, screen, fireEvent } from '@testing-library/react';
import { SpecFileData, hashText } from '../../core';
import { DocumentView } from '../../features/document/DocumentView';
import { getState, resetState, setFiles, setState } from '../../store/store';

const file = (path: string, content: string): SpecFileData => ({ path, content, hash: hashText(content), mtimeMs: 0 });

const ENGINE = [
  '---',
  'title: Engine',
  '---',
  '',
  'Opening words.',
  '',
  '# Engine <!-- section:id="engine" status="ready" -->',
  '',
  'See [[#usage]] and [[02-interface#margin|the margin]], and a broken [[#nowhere]].',
  '',
  '## Runs <!-- section:id="runs" -->',
  '',
  'A run. <img src=x onerror="window.__pwned = true"> <script>window.__pwned = true</script>',
  '',
  '[click](javascript:window.__pwned=true)',
  '',
  '### Detail',
  '',
  'Deep.',
  '',
  '## Usage',
  '',
  '- [x] counted',
].join('\n');

const INTERFACE = ['# Interface', '', '## Margin', '', 'Beside the text.'].join('\n');

function load() {
  resetState({ phase: 'ready', info: { name: 'ws', root: '/ws', specDir: 'spec' } });
  setFiles([file('02-interface.md', INTERFACE), file('01-engine.md', ENGINE)]);
}

describe('DocumentView', () => {
  beforeEach(load);
  afterEach(cleanup);

  it('renders every chapter in order as one page, without markers', () => {
    const { container } = render(<DocumentView readOnly={false} />);
    expect([...container.querySelectorAll('article.chapter')].map((a) => a.getAttribute('data-chapter'))).toEqual(['01-engine', '02-interface']);
    expect([...container.querySelectorAll('section[data-ref]')].map((s) => s.getAttribute('data-ref'))).toEqual([
      '01-engine#engine',
      '01-engine#runs',
      '01-engine#detail',
      '01-engine#usage',
      '02-interface#interface',
      '02-interface#margin',
    ]);
    expect(screen.getByText('Opening words.')).toBeTruthy();
    expect(container.textContent).not.toContain('section:id');
    expect(container.querySelector('h1.sec-title')?.textContent).toBe('Engine');
    expect(container.querySelector('h3.sec-title')?.textContent).toBe('Detail');
  });

  it('shows status beside the heading and nothing else about implementation', () => {
    const { container } = render(<DocumentView readOnly={false} />);
    const engine = container.querySelector('[data-ref="01-engine#engine"]')!;
    expect(engine.querySelector('.status-word')?.textContent).toBe('ready');
    expect(container.querySelector('[data-ref="01-engine#runs"] .status-word')).toBeNull();
    expect(container.querySelector('.sec-runs')).toBeNull();
  });

  it('never turns HTML or script URLs in the specification into markup', () => {
    const { container } = render(<DocumentView readOnly={false} />);
    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('[onerror]')).toBeNull();
    expect((window as unknown as { __pwned?: boolean }).__pwned).toBeUndefined();
    const link = screen.getByText('click').closest('a');
    expect(link?.getAttribute('href') ?? '').not.toContain('javascript');
  });

  it('draws wikilinks with the target title, a custom label, or as broken', () => {
    const { container } = render(<DocumentView readOnly={false} />);
    const links = [...container.querySelectorAll('[data-ref="01-engine#engine"] .wikilink')];
    expect(links.map((l) => [l.textContent, l.classList.contains('is-broken')])).toEqual([
      ['Usage', false],
      ['the margin', false],
      ['#nowhere', true],
    ]);
  });

  it('selects a section on click and follows a link to its target', () => {
    const { container } = render(<DocumentView readOnly={false} />);
    fireEvent.click(container.querySelector('[data-ref="01-engine#detail"] .sec-title')!);
    expect(getState().selectedRef).toBe('01-engine#detail');
    const marks = (ref: string) => container.querySelector(`[data-ref="${ref}"]`)!.className;
    expect(marks('01-engine#detail')).toContain('is-selected');
    expect(marks('01-engine#runs')).toContain('is-lineage');
    expect(marks('01-engine#engine')).toContain('is-lineage');
    expect(marks('01-engine#usage')).not.toContain('is-');

    fireEvent.click(screen.getByText('the margin'));
    expect(getState().selectedRef).toBe('02-interface#margin');
  });

  it('marks what lies beneath the selection', () => {
    const { container } = render(<DocumentView readOnly={false} />);
    fireEvent.click(container.querySelector('[data-ref="01-engine#runs"] .sec-title')!);
    expect(container.querySelector('[data-ref="01-engine#detail"]')!.className).toContain('is-within');
  });

  it('dims everything outside the compiled context when highlighting is on', () => {
    setState({ selectedRef: '01-engine#detail', contextHighlight: true });
    const { container } = render(<DocumentView readOnly={false} />);
    const dimmed = [...container.querySelectorAll('.sec.is-dim')].map((s) => s.getAttribute('data-ref'));
    expect(dimmed).toEqual(['01-engine#usage', '02-interface#interface', '02-interface#margin']);
  });

  it('opens the editor on double click, with the marker hidden, and not in reading mode', () => {
    const { container, rerender } = render(<DocumentView readOnly={false} />);
    fireEvent.doubleClick(container.querySelector('[data-ref="01-engine#runs"] .sec-title')!);
    const editor = container.querySelector('textarea.editor') as HTMLTextAreaElement;
    expect(editor.value.split('\n')[0]).toBe('## Runs');
    expect(getState().editingRef).toBe('01-engine#runs');

    setState({ editingRef: null });
    rerender(<DocumentView readOnly />);
    fireEvent.doubleClick(container.querySelector('[data-ref="01-engine#usage"] .sec-title')!);
    expect(container.querySelector('textarea.editor')).toBeNull();
    expect(container.querySelector('.sec-actions')).toBeNull();
  });

  it('invites the first chapter when the specification is empty', () => {
    resetState({ phase: 'ready', info: { name: 'ws', root: '/ws', specDir: 'docs/spec' } });
    render(<DocumentView readOnly={false} />);
    expect(screen.getByText('Start the specification')).toBeTruthy();
    expect(screen.getByText('docs/spec/')).toBeTruthy();
  });
});
