import '@testing-library/jest-dom/vitest';
import { describe, it, expect, beforeEach, afterEach, vi } from 'bun:test';
import { cleanup, render, screen, fireEvent, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SpecFileData, hashText, type Run } from '../../core';
import { DocumentView } from '../../features/document/DocumentView';
import { SectionBlock, isInteractive, sectionMenu } from '../../features/document/SectionBlock';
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
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('disables Add subsection on the deepest heading', () => {
    setFiles([file('deep.md', '##### Parent\n###### Child')]);
    const [parent, child] = getState().spec.sections;
    const addChild = (section: typeof parent) => sectionMenu(section).find(item => item.label === 'Add subsection');
    expect(addChild(parent)?.disabled).toBeFalsy();
    expect(addChild(child)?.disabled).toBe(true);
  });

  it.each(['running', 'queued', 'succeeded', 'failed', 'cancelled'] as const)('pairs the %s run dot with its status word', (status) => {
    const chapter = getState().spec.chapters[0];
    const count = status === 'succeeded' || status === 'failed' ? 2 : 1;
    const label = count === 2 ? '2 runs' : '1 run';
    render(<SectionBlock chapter={chapter} section={chapter.sections[0]} mark={null} dim={false}
      editor={null} readOnly runCount={count} runStatus={status} />);
    const button = screen.getByRole('button', { name: `${label} · ${status}` });
    expect(button).toHaveAttribute('title', `${label}, ${status}. Show this section's runs.`);
    expect(button.querySelector('.ui-dot')).toHaveAttribute('data-run', status);
  });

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

  it('opens the editor on double click, as a title and a text in the page’s own type, and not in reading mode', () => {
    const { container, rerender } = render(<DocumentView readOnly={false} />);
    fireEvent.doubleClick(container.querySelector('[data-ref="01-engine#runs"] .sec-title')!);
    const section = container.querySelector('[data-ref="01-engine#runs"]') as HTMLElement;
    const title = within(section).getByLabelText('Title') as HTMLTextAreaElement;
    expect(title.value).toBe('Runs');
    expect(title.className).toContain('sec-title h2');
    expect(within(section).getByLabelText('Text')).toBeInTheDocument();
    expect(section.textContent).not.toContain('section:id');
    expect(section).toHaveAttribute('data-editing', 'true');
    expect(getState().editingRef).toBe('01-engine#runs');

    getState().editSession?.actor.send({ type: 'CLOSE' });
    expect(getState().editingRef).toBeNull();
    rerender(<DocumentView readOnly />);
    fireEvent.doubleClick(container.querySelector('[data-ref="01-engine#usage"] .sec-title')!);
    expect(container.querySelector('.draft')).toBeNull();
    expect(container.querySelector('.sec-actions')).toBeNull();
  });
});

describe('DocumentView controls', () => {
  beforeEach(load);
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('offers run, edit and more on the selected section, and none of them when reading', () => {
    const { container, rerender } = render(<DocumentView readOnly={false} />);
    fireEvent.click(container.querySelector('[data-ref="01-engine#usage"] .sec-title')!);
    const section = container.querySelector('[data-ref="01-engine#usage"]') as HTMLElement;
    expect(within(section).getByRole('button', { name: 'Run this section' })).toBeInTheDocument();
    expect(within(section).getByRole('button', { name: 'Edit this section' })).toBeInTheDocument();
    expect(within(section).getByRole('button', { name: 'More actions' })).toBeInTheDocument();

    rerender(<DocumentView readOnly />);
    expect(screen.queryByRole('button', { name: 'Edit this section' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'More actions' })).toBeNull();
  });

  it('asks before deleting a section, and keeps it when the answer is no', async () => {
    const user = userEvent.setup();
    const asked = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const { container } = render(<DocumentView readOnly={false} />);
    fireEvent.click(container.querySelector('[data-ref="01-engine#usage"] .sec-title')!);
    const section = container.querySelector('[data-ref="01-engine#usage"]') as HTMLElement;

    await user.click(within(section).getByRole('button', { name: 'More actions' }));
    await user.click(screen.getByRole('menuitem', { name: /Delete section/ }));

    expect(asked).toHaveBeenCalledTimes(1);
    const question = String(asked.mock.calls[0][0]);
    expect(question).toContain('Delete this section?');
    expect(question).toContain('"Usage"');
    expect(question).toContain('01-engine.md');
    expect(question).toContain('Undo brings it back.');
    expect(getState().spec.sectionByRef.has('01-engine#usage')).toBe(true);
  });

  it('says a deleted section’s runs stay in the record and are listed under it again when Undo brings it back', async () => {
    const user = userEvent.setup();
    const asked = vi.spyOn(window, 'confirm').mockReturnValue(false);
    setState({ runs: [{ id: 'r1', sectionRef: '01-engine#usage', status: 'succeeded', createdAt: '2026-11-29T00:00:00.000Z' } as Run] });
    const { container } = render(<DocumentView readOnly={false} />);
    fireEvent.click(container.querySelector('[data-ref="01-engine#usage"] .sec-title')!);
    const section = container.querySelector('[data-ref="01-engine#usage"]') as HTMLElement;

    await user.click(within(section).getByRole('button', { name: 'More actions' }));
    await user.click(screen.getByRole('menuitem', { name: /Delete section/ }));

    const question = String(asked.mock.calls[0][0]);
    expect(question).toContain('Its 1 run stays in the record and is listed under the section again when Undo brings it back.');
    expect(question).not.toContain('ledger');
  });

  it('does not delete a section whose chapter changed while the question was open', async () => {
    const user = userEvent.setup();
    const grown = file('01-engine.md', `${ENGINE}\n\n### Added beneath Usage\n\nNot seen yet.\n`);
    const asked = vi.spyOn(window, 'confirm').mockImplementation(() => {
      setFiles([grown, ...getState().files.filter((f) => f.path !== '01-engine.md')]);
      return true;
    });
    const { container } = render(<DocumentView readOnly={false} />);
    fireEvent.click(container.querySelector('[data-ref="01-engine#usage"] .sec-title')!);
    const section = container.querySelector('[data-ref="01-engine#usage"]') as HTMLElement;

    await user.click(within(section).getByRole('button', { name: 'More actions' }));
    await user.click(screen.getByRole('menuitem', { name: /Delete section/ }));

    expect(asked).toHaveBeenCalledTimes(1);
    expect(getState().files.find((f) => f.path === '01-engine.md')!.content).toBe(grown.content);
    expect(getState().spec.sectionByRef.has('01-engine#usage')).toBe(true);
    expect(getState().notices.map((notice) => notice.text).join(' ')).toMatch(/01-engine\.md changed while the question was open/);
  });

  it('shows the raw-text toggle as pressed while its chapter is open as raw text', () => {
    const { container } = render(<DocumentView readOnly={false} />);
    const chapter = container.querySelector('article[data-chapter="01-engine"]') as HTMLElement;
    const toggle = within(chapter).getByRole('button', { name: 'Edit this chapter as raw text' });
    expect(toggle).toHaveAttribute('aria-pressed', 'false');

    fireEvent.click(toggle);
    expect(getState().rawChapterKey).toBe('01-engine');
    expect(within(chapter).getByRole('button', { name: 'Edit this chapter as raw text' })).toHaveAttribute('aria-pressed', 'true');
  });
});

describe('isInteractive', () => {
  function place(html: string): HTMLElement {
    const host = document.createElement('div');
    host.innerHTML = html;
    document.body.appendChild(host);
    return host;
  }

  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('counts the kit controls and popups, so a press on them never selects a section', () => {
    const host = place(`
      <div role="menuitem"><span id="item">Move up</span></div>
      <span role="checkbox" id="check"></span>
      <div data-slot="tooltip-content"><b id="tip">Edit</b></div>
      <div role="tab" id="tab"></div>
      <p id="plain">Plain words in the section.</p>
    `);
    const at = (id: string) => host.querySelector(`#${id}`);
    expect(isInteractive(at('item'))).toBe(true);
    expect(isInteractive(at('check'))).toBe(true);
    expect(isInteractive(at('tip'))).toBe(true);
    expect(isInteractive(at('tab'))).toBe(true);
    expect(isInteractive(at('plain'))).toBe(false);
    expect(isInteractive(null)).toBe(false);
  });
});
