import '@testing-library/jest-dom/vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, test, vi } from 'bun:test';
import { Dialog } from '../../ui/Dialog';
import { confirm, ConfirmHost } from '../../ui/confirm';
import { Menu, type MenuItem } from '../../ui/Menu';
import { Popover } from '../../ui/Popover';
import { OverlaysGallery } from '../../ui/gallery/OverlaysGallery';
import { Toasts, type ToastNotice } from '../../ui/Toasts';

afterEach(() => {
  vi.restoreAllMocks();
});

function items(overrides: Partial<Record<string, MenuItem>> = {}): MenuItem[] {
  const base: MenuItem[] = [
    { label: 'Rename', hint: 'F2', onSelect: vi.fn() },
    { label: 'Duplicate', onSelect: vi.fn() },
    { label: 'Share', disabled: true, onSelect: vi.fn() },
    { label: 'Delete', danger: true, separated: true, onSelect: vi.fn() },
  ];
  return base.map((item) => ({ ...item, ...overrides[item.label] }));
}

function renderMenu(list: MenuItem[] = items()) {
  return render(<Menu label="More actions" trigger="…" items={list} />);
}

describe('Menu', () => {
  test('opens from its trigger and lists the items by name', async () => {
    const user = userEvent.setup();
    renderMenu();
    await user.click(screen.getByRole('button', { name: 'More actions' }));
    expect(screen.getByRole('menu')).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: /Rename/ })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: /Duplicate/ })).toBeInTheDocument();
  });

  test('choosing an item calls its onSelect and closes the menu', async () => {
    const user = userEvent.setup();
    const list = items();
    renderMenu(list);
    await user.click(screen.getByRole('button', { name: 'More actions' }));
    await user.click(screen.getByRole('menuitem', { name: /Duplicate/ }));
    expect(list[1].onSelect).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
  });

  test('a disabled item does nothing when chosen', async () => {
    const user = userEvent.setup();
    const list = items();
    renderMenu(list);
    await user.click(screen.getByRole('button', { name: 'More actions' }));
    const share = screen.getByRole('menuitem', { name: /Share/ });
    expect(share).toHaveAttribute('aria-disabled', 'true');
    await user.click(share);
    expect(list[2].onSelect).not.toHaveBeenCalled();
  });

  test('a danger item carries its variant', async () => {
    const user = userEvent.setup();
    renderMenu();
    await user.click(screen.getByRole('button', { name: 'More actions' }));
    expect(screen.getByRole('menuitem', { name: /Delete/ })).toHaveAttribute('data-variant', 'danger');
    expect(screen.getByRole('menuitem', { name: /Rename/ })).not.toHaveAttribute('data-variant');
  });

  test('an item marked separated gets a separator before it', async () => {
    const user = userEvent.setup();
    renderMenu();
    await user.click(screen.getByRole('button', { name: 'More actions' }));
    expect(screen.getAllByRole('separator')).toHaveLength(1);
  });

  test('clicks on the trigger and on items never reach a parent onClick', async () => {
    const user = userEvent.setup();
    const parentClick = vi.fn();
    render(
      <div onClick={parentClick}>
        <span>Card</span>
        <Menu label="More actions" trigger="…" items={items()} />
      </div>
    );
    await user.click(screen.getByText('Card'));
    expect(parentClick).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: 'More actions' }));
    expect(screen.getByRole('menu')).toBeInTheDocument();
    await user.click(screen.getByRole('menuitem', { name: /Duplicate/ }));
    expect(parentClick).toHaveBeenCalledTimes(1);
  });

  test('focus returns to the trigger after Escape', async () => {
    const user = userEvent.setup();
    renderMenu();
    const trigger = screen.getByRole('button', { name: 'More actions' });
    await user.click(trigger);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(trigger).toHaveFocus());
  });
});

describe('Dialog', () => {
  test('names itself by its title', () => {
    render(
      <Dialog open title="Rename project" onOpenChange={vi.fn()}>
        <p>Body</p>
      </Dialog>
    );
    expect(screen.getByRole('dialog', { name: 'Rename project' })).toBeInTheDocument();
  });

  test('a hidden title still names the dialog', () => {
    render(
      <Dialog open hideTitle title="Rename project" onOpenChange={vi.fn()}>
        <p>Body</p>
      </Dialog>
    );
    expect(screen.getByRole('dialog', { name: 'Rename project' })).toBeInTheDocument();
  });

  test('Escape asks to close through onOpenChange', async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    render(
      <Dialog open title="Rename project" onOpenChange={onOpenChange}>
        <p>Body</p>
      </Dialog>
    );
    await user.keyboard('{Escape}');
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});

describe('confirm', () => {
  test('resolves true when the confirming button is pressed', async () => {
    const user = userEvent.setup();
    render(<ConfirmHost />);
    const answer = confirm({ title: 'Delete this project?', body: 'Files go too.', confirmLabel: 'Delete', danger: true });
    await user.click(await screen.findByRole('button', { name: 'Delete' }));
    await expect(answer).resolves.toBe(true);
  });

  test('resolves false on Cancel', async () => {
    const user = userEvent.setup();
    render(<ConfirmHost />);
    const answer = confirm({ title: 'Delete this project?', confirmLabel: 'Delete' });
    await user.click(await screen.findByRole('button', { name: 'Cancel' }));
    await expect(answer).resolves.toBe(false);
  });

  test('resolves false on Escape', async () => {
    const user = userEvent.setup();
    render(<ConfirmHost />);
    const answer = confirm({ title: 'Delete this project?', confirmLabel: 'Delete' });
    await screen.findByRole('alertdialog', { name: 'Delete this project?' });
    await user.keyboard('{Escape}');
    await expect(answer).resolves.toBe(false);
  });

  test('a second question waits until the first is answered', async () => {
    const user = userEvent.setup();
    render(<ConfirmHost />);
    const first = confirm({ title: 'First?', confirmLabel: 'Yes' });
    const second = confirm({ title: 'Second?', confirmLabel: 'Yes' });
    await screen.findByRole('alertdialog', { name: 'First?' });
    expect(screen.queryByText('Second?')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Yes' }));
    await expect(first).resolves.toBe(true);
    await screen.findByRole('alertdialog', { name: 'Second?' });
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await expect(second).resolves.toBe(false);
  });

  test.each(['Cancel', 'Delete'])('gives the focus back to the button that asked, after %s', async (answer) => {
    const user = userEvent.setup();
    render(
      <>
        <button type="button" onClick={() => void confirm({ title: 'Delete this project?', confirmLabel: 'Delete' })}>
          Ask
        </button>
        <ConfirmHost />
      </>
    );
    await user.click(screen.getByRole('button', { name: 'Ask' }));
    await user.click(await screen.findByRole('button', { name: answer }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    await waitFor(() => expect(screen.getByRole('button', { name: 'Ask' })).toHaveFocus());
  });

  test('gives the focus back after Escape', async () => {
    const user = userEvent.setup();
    render(
      <>
        <button type="button" onClick={() => void confirm({ title: 'Delete this project?', confirmLabel: 'Delete' })}>
          Ask
        </button>
        <ConfirmHost />
      </>
    );
    await user.click(screen.getByRole('button', { name: 'Ask' }));
    await screen.findByRole('alertdialog');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Ask' })).toHaveFocus());
  });

  test('asked from a menu item, gives the focus back to the button that opened the menu', async () => {
    const user = userEvent.setup();
    const menu: MenuItem[] = [{ label: 'Delete chapter', onSelect: () => void confirm({ title: 'Delete this chapter?', confirmLabel: 'Delete' }) }];
    render(
      <>
        <Menu label="Actions" trigger="…" items={menu} />
        <ConfirmHost />
      </>
    );
    await user.click(screen.getByRole('button', { name: 'Actions' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Delete chapter' }));
    await user.click(await screen.findByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    await waitFor(() => expect(screen.getByRole('button', { name: 'Actions' })).toHaveFocus());
  });

  test('falls back to window.confirm without a host', async () => {
    const ask = vi.spyOn(window, 'confirm').mockReturnValue(true);
    await expect(confirm({ title: 'Discard?', body: 'Unsaved work', confirmLabel: 'Discard' })).resolves.toBe(true);
    expect(ask).toHaveBeenCalledWith('Discard?\n\nUnsaved work');
  });
});

describe('Toasts', () => {
  const info: ToastNotice = { id: 7, kind: 'info', text: 'Saved' };
  const failed: ToastNotice = { id: 8, kind: 'error', text: "Couldn't save" };
  const titled = { selector: '[data-slot="toast-title"]' };

  function toastFor(text: string): HTMLElement {
    const toast = screen.getByText(text, titled).closest<HTMLElement>('[data-slot="toast"]');
    if (!toast) throw new Error(`No toast reads "${text}"`);
    return toast;
  }

  test('the region is mounted with no notices, and shows no toast', () => {
    const { container } = render(<Toasts notices={[]} onDismiss={vi.fn()} />);
    expect(container.querySelector('[data-slot="toast-region"]')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Dismiss' })).not.toBeInTheDocument();
  });

  test('a notice added to the list appears with its text', async () => {
    const { rerender } = render(<Toasts notices={[]} onDismiss={vi.fn()} />);
    rerender(<Toasts notices={[info]} onDismiss={vi.fn()} />);
    expect(await screen.findByText('Saved', titled)).toBeInTheDocument();
  });

  test('a second notice appears beside the first', async () => {
    const { rerender } = render(<Toasts notices={[info]} onDismiss={vi.fn()} />);
    await screen.findByText('Saved', titled);
    rerender(<Toasts notices={[info, failed]} onDismiss={vi.fn()} />);
    expect(await screen.findByText("Couldn't save", titled)).toBeInTheDocument();
    expect(screen.getByText('Saved', titled)).toBeInTheDocument();
  });

  test('an error notice carries its type', async () => {
    render(<Toasts notices={[failed]} onDismiss={vi.fn()} />);
    await screen.findByText("Couldn't save", titled);
    expect(toastFor("Couldn't save")).toHaveAttribute('data-type', 'error');
  });

  test('Dismiss calls back once with the notice id', async () => {
    const user = userEvent.setup();
    const onDismiss = vi.fn();
    render(<Toasts notices={[info]} onDismiss={onDismiss} />);
    await user.click(await screen.findByRole('button', { name: 'Dismiss' }));
    await waitFor(() => expect(onDismiss).toHaveBeenCalledTimes(1));
    expect(onDismiss).toHaveBeenCalledWith(7);
  });

  test('Escape on a focused toast calls back with the notice id', async () => {
    const user = userEvent.setup();
    const onDismiss = vi.fn();
    render(<Toasts notices={[info]} onDismiss={onDismiss} />);
    await screen.findByText('Saved', titled);
    toastFor('Saved').focus();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(onDismiss).toHaveBeenCalledWith(7));
  });

  test('a notice that leaves the list takes its toast away without calling back', async () => {
    const onDismiss = vi.fn();
    const { rerender } = render(<Toasts notices={[info, failed]} onDismiss={onDismiss} />);
    await screen.findByText('Saved', titled);
    rerender(<Toasts notices={[failed]} onDismiss={onDismiss} />);
    await waitFor(() => expect(screen.queryByText('Saved', titled)).not.toBeInTheDocument(), { timeout: 3000 });
    expect(screen.getByText("Couldn't save", titled)).toBeInTheDocument();
    expect(onDismiss).not.toHaveBeenCalled();
  });

  test('rerendering with the same list adds nothing twice', async () => {
    const { rerender } = render(<Toasts notices={[info]} onDismiss={vi.fn()} />);
    await screen.findByText('Saved', titled);
    rerender(<Toasts notices={[{ ...info }]} onDismiss={vi.fn()} />);
    await act(async () => {});
    expect(screen.getAllByRole('button', { name: 'Dismiss' })).toHaveLength(1);
  });

  test('no timer of the library removes a toast: a minute later it is still shown', async () => {
    vi.useFakeTimers();
    try {
      render(<Toasts notices={[info]} onDismiss={vi.fn()} />);
      for (let second = 0; second < 60; second += 1) {
        await act(async () => {
          vi.advanceTimersByTime(1_000);
        });
      }
      expect(screen.getByText('Saved', titled)).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  test('unmounting clears the toasts without calling back', async () => {
    const onDismiss = vi.fn();
    const { unmount } = render(<Toasts notices={[info]} onDismiss={onDismiss} />);
    await screen.findByText('Saved', titled);
    unmount();
    expect(onDismiss).not.toHaveBeenCalled();
  });
});

describe('Popover', () => {
  test('opens its content from the labelled trigger', async () => {
    const user = userEvent.setup();
    render(
      <Popover label="About this view" trigger="i">
        <p>Last updated today.</p>
      </Popover>
    );
    await user.click(screen.getByRole('button', { name: 'About this view' }));
    const panel = await screen.findByRole('dialog', { name: 'About this view' });
    expect(within(panel).getByText('Last updated today.')).toBeInTheDocument();
  });
});

describe('gallery', () => {
  test('renders every overlay and opens the dialog from its button', async () => {
    const user = userEvent.setup();
    render(<OverlaysGallery />);
    expect(screen.getByRole('button', { name: 'More actions' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sort' })).toBeInTheDocument();
    expect(screen.getByText("Couldn't reach the server")).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Open dialog' }));
    expect(await screen.findByRole('dialog', { name: 'Rename project' })).toBeInTheDocument();
  });
});
