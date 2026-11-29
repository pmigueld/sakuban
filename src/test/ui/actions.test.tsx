import '@testing-library/jest-dom/vitest';
import { useState } from 'react';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, test, vi } from 'bun:test';
import { ToolbarButton } from '@ui-sdk/react/toolbar';
import { Button, IconButton } from '../../ui/Button';
import { Segmented } from '../../ui/Segmented';
import { Separator } from '../../ui/Separator';
import { Toolbar } from '../../ui/Toolbar';
import { ToggleChip } from '../../ui/Toggle';
import { Tooltip } from '../../ui/Tooltip';

describe('Button', () => {
  test('calls onClick when pressed and names itself by its text', async () => {
    const onClick = vi.fn();
    const user = userEvent.setup();
    render(<Button onClick={onClick}>Save</Button>);

    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  test('is a plain button of type button by default', () => {
    render(<Button>Save</Button>);
    expect(screen.getByRole('button', { name: 'Save' })).toHaveAttribute('type', 'button');
  });

  test('does nothing when disabled, even with the keyboard', async () => {
    const onClick = vi.fn();
    const user = userEvent.setup();
    render(
      <Button disabled onClick={onClick}>
        Save
      </Button>
    );

    await user.click(screen.getByRole('button', { name: 'Save' }));
    await user.keyboard('{Enter} ');
    expect(onClick).not.toHaveBeenCalled();
  });

  test('sets data-variant and data-size, and leaves them off for the defaults', () => {
    const { rerender } = render(<Button>Plain</Button>);
    const button = screen.getByRole('button', { name: 'Plain' });
    expect(button).not.toHaveAttribute('data-variant');
    expect(button).not.toHaveAttribute('data-size');

    rerender(
      <Button variant="primary" size="sm">
        Plain
      </Button>
    );
    expect(button).toHaveAttribute('data-variant', 'primary');
    expect(button).toHaveAttribute('data-size', 'sm');
  });
});

describe('IconButton', () => {
  test('is named by its label, not by its icon', () => {
    render(<IconButton label="Bold">B</IconButton>);
    const button = screen.getByRole('button', { name: 'Bold' });
    expect(button).toHaveAttribute('data-icon');
    expect(button).toHaveAttribute('data-variant', 'quiet');
  });

  test('sets aria-pressed only when pressed is given', () => {
    const { rerender } = render(<IconButton label="Bold">B</IconButton>);
    const button = screen.getByRole('button', { name: 'Bold' });
    expect(button).not.toHaveAttribute('aria-pressed');

    rerender(
      <IconButton label="Bold" pressed={false}>
        B
      </IconButton>
    );
    expect(button).toHaveAttribute('aria-pressed', 'false');

    rerender(
      <IconButton label="Bold" pressed>
        B
      </IconButton>
    );
    expect(button).toHaveAttribute('aria-pressed', 'true');
  });

  test('a disabled icon button ignores presses but still shows its tooltip', async () => {
    const onClick = vi.fn();
    const user = userEvent.setup();
    render(
      <IconButton label="Bold" disabled onClick={onClick}>
        B
      </IconButton>
    );

    await user.tab();
    expect(screen.getByRole('button', { name: 'Bold' })).toHaveFocus();
    await user.keyboard('{Enter} ');
    expect(onClick).not.toHaveBeenCalled();
    expect(screen.getByRole('tooltip', { hidden: true })).toHaveTextContent('Bold');
  });

  test('shows its tooltip, or its label when there is none', async () => {
    const user = userEvent.setup();
    render(<IconButton label="Bold">B</IconButton>);

    await user.tab();
    expect(screen.getByRole('tooltip', { hidden: true })).toHaveTextContent('Bold');
  });
});

describe('Segmented', () => {
  function Views({ onChange = () => {} }: { onChange?: (value: string) => void }) {
    const [value, setValue] = useState('list');
    return (
      <Segmented
        label="View"
        value={value}
        onValueChange={(next) => {
          setValue(next);
          onChange(next);
        }}
        options={[
          { value: 'list', label: 'List' },
          { value: 'grid', label: 'Grid', title: 'Show a grid' },
        ]}
      />
    );
  }

  test('names the group and marks the chosen option', () => {
    render(<Views />);
    const group = screen.getByRole('radiogroup', { name: 'View' });
    expect(group).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'List' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('radio', { name: 'List' })).toHaveAttribute('data-checked');
    expect(screen.getByRole('radio', { name: 'Grid' })).toHaveAttribute('aria-checked', 'false');
  });

  test('reports the option pressed and marks it', async () => {
    const onChange = vi.fn();
    const user = userEvent.setup();
    render(<Views onChange={onChange} />);

    await user.click(screen.getByRole('radio', { name: 'Grid' }));
    expect(onChange).toHaveBeenLastCalledWith('grid');
    expect(screen.getByRole('radio', { name: 'Grid' })).toHaveAttribute('aria-checked', 'true');
  });
});

describe('ToggleChip', () => {
  test('toggles with Space and reports its pressed state', async () => {
    const onPressedChange = vi.fn();
    const user = userEvent.setup();
    render(<ToggleChip onPressedChange={onPressedChange}>Live</ToggleChip>);

    const chip = screen.getByRole('button', { name: 'Live' });
    expect(chip).toHaveAttribute('aria-pressed', 'false');
    expect(chip).toHaveAttribute('data-variant', 'chip');

    await user.tab();
    await user.keyboard(' ');
    expect(chip).toHaveAttribute('aria-pressed', 'true');
    expect(onPressedChange).toHaveBeenLastCalledWith(true, expect.anything());

    await user.keyboard(' ');
    expect(chip).toHaveAttribute('aria-pressed', 'false');
  });
});

describe('Toolbar', () => {
  test('is a toolbar with its label and one tab stop', async () => {
    const user = userEvent.setup();
    render(
      <Toolbar label="Formatting">
        <ToolbarButton render={<Button variant="quiet">Undo</Button>} />
        <ToolbarButton render={<Button variant="quiet">Redo</Button>} />
      </Toolbar>
    );

    const toolbar = screen.getByRole('toolbar', { name: 'Formatting' });
    expect(toolbar).toBeInTheDocument();

    await user.tab();
    expect(screen.getByRole('button', { name: 'Undo' })).toHaveFocus();
    await user.keyboard('{ArrowRight}');
    expect(screen.getByRole('button', { name: 'Redo' })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole('button', { name: 'Redo' })).not.toHaveFocus();
  });

  test('draws a separator between groups of controls', () => {
    render(
      <Toolbar label="Formatting">
        <Separator />
      </Toolbar>
    );
    expect(screen.getByRole('separator')).toBeInTheDocument();
  });
});

describe('Tooltip', () => {
  test('shows its content when the trigger takes focus', async () => {
    const user = userEvent.setup();
    render(
      <Tooltip content="Save the document">
        <Button>Save</Button>
      </Tooltip>
    );

    await user.tab();
    expect(screen.getByRole('button', { name: 'Save' })).toHaveFocus();
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(screen.getByRole('tooltip')).toBeVisible();
    expect(screen.getByRole('tooltip')).toHaveTextContent('Save the document');
  });
});
