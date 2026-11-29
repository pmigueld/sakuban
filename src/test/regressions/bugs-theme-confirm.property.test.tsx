import '@testing-library/jest-dom/vitest';
import fc from 'fast-check';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, test } from 'bun:test';

import { hashText, type SpecFileData } from '../../core';
import { askAboutChapter } from '../../store/actions';
import { getState, resetState, setFiles } from '../../store/store';
import { ConfirmHost, confirm } from '../../ui/confirm';
import { Menu, type MenuItem } from '../../ui/Menu';

const file = (path: string, content: string): SpecFileData => ({ path, content, hash: hashText(content), mtimeMs: 0 });

const changes = (before: string) => `${before}\n\n## Written while the question was open\n\nNot seen.`;

describe('close six findings from review of the rebuilt interface (a1e6c45)', () => {
  test('a yes removes only the text the reader was shown', async () => {
    await fc.assert(
      fc.asyncProperty(fc.string({ maxLength: 200 }), fc.boolean(), fc.boolean(), fc.boolean(), async (before, chapterChanged, otherChanged, answer) => {
        resetState({ phase: 'ready', info: { name: 'ws', root: '/ws', specDir: 'spec' } });
        const shown = file('01-engine.md', before);
        const otherShown = file('02-other.md', 'Other.');
        setFiles([shown, otherShown]);

        const result = await askAboutChapter('01-engine', async () => {
          setFiles([
            file('01-engine.md', chapterChanged ? changes(before) : before),
            file('02-other.md', otherChanged ? 'Other, changed.' : 'Other.'),
          ]);
          return answer;
        });

        expect(result, `answer ${answer}, chapter changed ${chapterChanged}, other changed ${otherChanged}`).toBe(answer && !chapterChanged);
        const notice = getState().notices.some((entry) => entry.text.includes('changed while the question was open'));
        expect(notice).toBe(chapterChanged && answer);
      }),
      { numRuns: 40 }
    );
  });

  test('the focus comes back to whatever asked the question, after any answer', async () => {
    const answerPaths = ['Cancel', 'Delete', 'Escape'] as const;
    await fc.assert(
      fc.asyncProperty(fc.string({ minLength: 1, maxLength: 16 }), fc.constantFrom(...answerPaths), fc.boolean(), async (label, answer, fromMenu) => {
        const user = userEvent.setup();
        const asker = `Ask ${label.replace(/\s+/g, ' ').trim() || 'a question'}`;
        const question = () => void confirm({ title: 'Delete this chapter?', confirmLabel: 'Delete' });
        const items: MenuItem[] = [{ label: 'Delete chapter', onSelect: question }];
        render(
          <>
            {fromMenu ? <Menu label={asker} trigger="…" items={items} /> : <button type="button" onClick={question}>{asker}</button>}
            <ConfirmHost />
          </>
        );
        try {
          if (fromMenu) {
            await user.click(screen.getByRole('button', { name: asker }));
            await user.click(await screen.findByRole('menuitem', { name: 'Delete chapter' }, { timeout: 10_000 }));
          } else {
            await user.click(screen.getByRole('button', { name: asker }));
          }
          await screen.findByRole('alertdialog', undefined, { timeout: 10_000 });
          if (answer === 'Escape') await user.keyboard('{Escape}');
          else await user.click(await screen.findByRole('button', { name: answer }, { timeout: 10_000 }));
          await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull(), { timeout: 10_000 });
          await waitFor(() => expect(screen.getByRole('button', { name: asker })).toHaveFocus(), { timeout: 10_000 });
        } finally {
          cleanup();
        }
      }),
      { numRuns: 8 }
    );
  });
});
