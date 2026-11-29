import '@testing-library/jest-dom/vitest';
import { useState } from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, test, vi } from 'bun:test';
import { Collapsible } from '../../ui/Collapsible';
import { CommandPalette } from '../../ui/CommandPalette';
import { Meter } from '../../ui/Meter';
import { Tabs, TabsList, TabsPanel, TabsTab } from '../../ui/Tabs';
import { Tree, TreeGroup, TreeItem, TreeItemIndicator, TreeItemLabel } from '../../ui/Tree';
import { StructureGallery } from '../../ui/gallery/StructureGallery';

describe('Tabs', () => {
  test('pressing a tab selects it and shows its panel', async () => {
    const user = userEvent.setup();
    render(
      <Tabs defaultValue="one">
        <TabsList aria-label="Sections">
          <TabsTab value="one">One</TabsTab>
          <TabsTab value="two">Two</TabsTab>
        </TabsList>
        <TabsPanel value="one">First panel</TabsPanel>
        <TabsPanel value="two">Second panel</TabsPanel>
      </Tabs>
    );

    expect(screen.getByRole('tab', { name: 'One' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText('First panel')).toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: 'Two' }));

    expect(screen.getByRole('tab', { name: 'Two' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText('Second panel')).toBeInTheDocument();
    expect(screen.queryByText('First panel')).not.toBeInTheDocument();
  });

  test('arrow keys move between tabs', async () => {
    const user = userEvent.setup();
    render(
      <Tabs defaultValue="one">
        <TabsList aria-label="Sections">
          <TabsTab value="one">One</TabsTab>
          <TabsTab value="two">Two</TabsTab>
          <TabsTab value="three">Three</TabsTab>
        </TabsList>
        <TabsPanel value="one">First panel</TabsPanel>
        <TabsPanel value="two">Second panel</TabsPanel>
        <TabsPanel value="three">Third panel</TabsPanel>
      </Tabs>
    );

    screen.getByRole('tab', { name: 'One' }).focus();
    await user.keyboard('{ArrowRight}');
    expect(screen.getByRole('tab', { name: 'Two' })).toHaveFocus();
    expect(screen.getByText('Second panel')).toBeInTheDocument();

    await user.keyboard('{ArrowLeft}');
    expect(screen.getByRole('tab', { name: 'One' })).toHaveFocus();
  });
});

describe('Collapsible', () => {
  test('is open by default, closes and reopens from its trigger', async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    render(
      <Collapsible title="Notes" onOpenChange={onOpenChange}>
        <p>Body text</p>
      </Collapsible>
    );

    expect(screen.getByText('Body text')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Notes' }));
    expect(onOpenChange).toHaveBeenLastCalledWith(false, expect.anything());
    expect(screen.queryByText('Body text')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Notes' }));
    expect(onOpenChange).toHaveBeenLastCalledWith(true, expect.anything());
    expect(screen.getByText('Body text')).toBeInTheDocument();
  });

  test('renders actions beside the trigger, and pressing one does not toggle the section', async () => {
    const user = userEvent.setup();
    const onAdd = vi.fn();
    const onOpenChange = vi.fn();
    render(
      <Collapsible title="Notes" onOpenChange={onOpenChange} actions={<button onClick={onAdd}>Add note</button>}>
        <p>Body text</p>
      </Collapsible>
    );

    await user.click(screen.getByRole('button', { name: 'Add note' }));

    expect(onAdd).toHaveBeenCalledTimes(1);
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(screen.getByText('Body text')).toBeInTheDocument();
  });
});

describe('Meter', () => {
  test('is a meter named by its label, reporting its value and maximum', () => {
    render(<Meter label="Storage used" value={40} max={100} />);

    const meter = screen.getByRole('meter', { name: 'Storage used' });
    expect(meter).toHaveAttribute('aria-valuenow', '40');
    expect(meter).toHaveAttribute('aria-valuemax', '100');
  });
});

interface Chapter {
  id: string;
  title: string;
}

const chapters: Chapter[] = [
  { id: 'first', title: 'First chapter' },
  { id: 'second', title: 'Second chapter' },
  { id: 'third', title: 'Third chapter' },
];

function Palette({
  items = chapters,
  onSelect = () => {},
  onOpenChange = () => {},
  onQueryChange = () => {},
  query = '',
}: {
  items?: Chapter[];
  onSelect?: (item: Chapter) => void;
  onOpenChange?: (open: boolean) => void;
  onQueryChange?: (query: string) => void;
  query?: string;
}) {
  const [open, setOpen] = useState(true);
  return (
    <>
      <button onClick={() => setOpen(true)}>Open palette</button>
      <CommandPalette
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          onOpenChange(next);
        }}
        label="Go to a chapter"
        placeholder="Search chapters"
        query={query}
        onQueryChange={onQueryChange}
        items={items}
        itemKey={(item) => item.id}
        renderItem={(item) => item.title}
        onSelect={onSelect}
        empty="No chapters match."
      />
    </>
  );
}

describe('Tree', () => {
  test('a nested item is hidden until its parent is expanded, and selecting reports the value', async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    render(
      <Tree aria-label="Contents" onValueChange={onValueChange}>
        <TreeItem value="chapter-1">
          <TreeItemLabel>
            <TreeItemIndicator>›</TreeItemIndicator>
            Chapter 1
          </TreeItemLabel>
          <TreeGroup>
            <TreeItem value="section-1-1">
              <TreeItemLabel>Setup</TreeItemLabel>
            </TreeItem>
          </TreeGroup>
        </TreeItem>
      </Tree>
    );

    expect(screen.queryByRole('treeitem', { name: 'Setup' })).not.toBeInTheDocument();

    await user.click(screen.getByText('Chapter 1'));
    const setup = screen.getByRole('treeitem', { name: 'Setup' });
    expect(setup).toBeVisible();

    await user.click(setup);
    expect(onValueChange).toHaveBeenLastCalledWith('section-1-1', expect.anything());
  });
});

describe('CommandPalette', () => {
  test('is not in the document while closed', () => {
    render(
      <CommandPalette
        open={false}
        onOpenChange={() => {}}
        label="Go to a chapter"
        placeholder="Search chapters"
        query=""
        onQueryChange={() => {}}
        items={chapters}
        itemKey={(item) => item.id}
        renderItem={(item) => item.title}
        onSelect={() => {}}
        empty="No chapters match."
      />
    );

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  test('opens with the input focused and lists every item in the order given', async () => {
    render(<Palette />);

    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Search chapters' })).toHaveFocus());
    const options = screen.getAllByRole('option');
    expect(options.map((option) => option.textContent)).toEqual(['First chapter', 'Second chapter', 'Third chapter']);
  });

  test('shows the caller’s items unfiltered, even when a query is set', () => {
    render(<Palette query="zzz" />);

    expect(screen.getAllByRole('option')).toHaveLength(3);
  });

  test('typing reports the query to the caller', async () => {
    const user = userEvent.setup();
    const onQueryChange = vi.fn();
    render(<Palette onQueryChange={onQueryChange} />);

    await user.type(screen.getByRole('combobox', { name: 'Search chapters' }), 'x');

    expect(onQueryChange).toHaveBeenCalledWith('x', expect.anything());
  });

  test('down then Enter selects the second item', async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(<Palette onSelect={onSelect} />);

    await user.keyboard('{ArrowDown}{Enter}');

    expect(onSelect).toHaveBeenCalledWith(chapters[1]);
  });

  test('moving up from the first item wraps to the last', async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(<Palette onSelect={onSelect} />);

    await user.keyboard('{ArrowUp}{Enter}');

    expect(onSelect).toHaveBeenCalledWith(chapters[2]);
  });

  test('clicking an item selects it', async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(<Palette onSelect={onSelect} />);

    await user.click(screen.getByRole('option', { name: 'Third chapter' }));

    expect(onSelect).toHaveBeenCalledWith(chapters[2]);
  });

  test('highlights the first item again when the items change', async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    const { rerender } = render(<Palette onSelect={onSelect} />);
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('option', { name: 'Second chapter' })).toHaveAttribute('data-highlighted');

    rerender(<Palette onSelect={onSelect} items={[chapters[2], chapters[0]]} />);

    expect(screen.getByRole('option', { name: 'Third chapter' })).toHaveAttribute('data-highlighted');
  });

  test('Escape closes the palette', async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    render(<Palette onOpenChange={onOpenChange} />);

    await user.keyboard('{Escape}');

    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  test('Escape closes the palette even while a query is typed', async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    const onQueryChange = vi.fn();
    render(<Palette query="chap" onOpenChange={onOpenChange} onQueryChange={onQueryChange} />);

    await user.click(screen.getByRole('combobox', { name: 'Search chapters' }));
    await user.keyboard('{Escape}');

    expect(onOpenChange).toHaveBeenCalledTimes(1);
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(onQueryChange).not.toHaveBeenCalled();
  });

  test('a press outside the palette closes it', async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    render(<Palette onOpenChange={onOpenChange} />);

    const backdrop = document.querySelector('[data-slot="dialog-backdrop"]');
    if (!backdrop) throw new Error('No backdrop rendered');
    await user.click(backdrop);

    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  test('shows the empty message for an empty list', async () => {
    render(<Palette items={[]} />);

    expect(await screen.findByText('No chapters match.')).toBeInTheDocument();
    expect(screen.queryAllByRole('option')).toHaveLength(0);
  });
});

describe('StructureGallery', () => {
  test('renders every part, and its palette opens from a button', async () => {
    const user = userEvent.setup();
    render(<StructureGallery />);

    expect(screen.getByRole('tablist', { name: 'Gallery sections' })).toBeInTheDocument();
    expect(screen.getAllByRole('meter')).toHaveLength(4);
    expect(screen.getByRole('treeitem', { name: 'Scene 2' })).toHaveAttribute('aria-selected', 'true');

    await user.click(screen.getByRole('button', { name: 'Open command palette' }));
    expect(await screen.findByRole('dialog', { name: 'Go to a section' })).toBeInTheDocument();
    expect(screen.getAllByRole('option')).toHaveLength(4);
  });
});
