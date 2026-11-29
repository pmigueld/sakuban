import '@testing-library/jest-dom/vitest';
import { useState } from 'react';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, test, vi } from 'bun:test';
import { Checkbox } from '../../ui/Checkbox';
import { Field } from '../../ui/Field';
import { Input } from '../../ui/Input';
import { Select } from '../../ui/Select';
import { Switch } from '../../ui/Switch';
import { Textarea } from '../../ui/Textarea';

const roles = [
  { value: 'viewer', label: 'Viewer' },
  { value: 'editor', label: 'Editor' },
  { value: 'owner', label: 'Owner' },
] as const;

function RoleSelect({ onChange, disabled }: { onChange?: (value: string) => void; disabled?: boolean }) {
  const [role, setRole] = useState<'viewer' | 'editor' | 'owner'>('viewer');
  return (
    <Select
      label="Role"
      value={role}
      disabled={disabled}
      options={[...roles]}
      onValueChange={(next) => {
        setRole(next);
        onChange?.(next);
      }}
    />
  );
}

function CheckboxHarness({ onChange, disabled }: { onChange: (checked: boolean) => void; disabled?: boolean }) {
  const [checked, setChecked] = useState(false);
  return (
    <Checkbox
      checked={checked}
      disabled={disabled}
      onCheckedChange={(next) => {
        setChecked(next);
        onChange(next);
      }}
    >
      Accept terms
    </Checkbox>
  );
}

function SwitchHarness({ onChange, disabled }: { onChange: (checked: boolean) => void; disabled?: boolean }) {
  const [checked, setChecked] = useState(false);
  return (
    <Switch
      checked={checked}
      disabled={disabled}
      onCheckedChange={(next) => {
        setChecked(next);
        onChange(next);
      }}
    >
      Weekly digest
    </Switch>
  );
}

describe('Input and Textarea', () => {
  test('pass the value and changes through, with their size and variant', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Input aria-label="Name" size="sm" mono defaultValue="" onChange={onChange} />);
    const input = screen.getByRole('textbox', { name: 'Name' });
    await user.type(input, 'ada');
    expect(input).toHaveValue('ada');
    expect(onChange).toHaveBeenCalledTimes(3);
    expect(input).toHaveAttribute('data-size', 'sm');
    expect(input).toHaveAttribute('data-variant', 'mono');
  });

  test('leave data-size off for the default size and data-variant off unless mono', () => {
    render(<Input aria-label="Name" />);
    const input = screen.getByRole('textbox', { name: 'Name' });
    expect(input).not.toHaveAttribute('data-size');
    expect(input).not.toHaveAttribute('data-variant');
  });

  test('Textarea takes multi-line text and carries mono', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Textarea aria-label="Notes" mono onChange={onChange} />);
    const area = screen.getByRole('textbox', { name: 'Notes' });
    await user.type(area, 'one{Enter}two');
    expect(area).toHaveValue('one\ntwo');
    expect(onChange).toHaveBeenCalled();
    expect(area).toHaveAttribute('data-variant', 'mono');
  });
});

describe('Field', () => {
  test('its label names the input inside it', () => {
    render(
      <Field label="Email">
        <Input />
      </Field>
    );
    expect(screen.getByRole('textbox', { name: 'Email' })).toBeInTheDocument();
  });

  test('an error marks the input invalid and is shown', () => {
    render(
      <Field label="Email" error="Enter an email address.">
        <Input />
      </Field>
    );
    const input = screen.getByRole('textbox', { name: 'Email' });
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText('Enter an email address.')).toBeInTheDocument();
  });

  test('a description is shown and describes the input', () => {
    render(
      <Field label="Handle" description="Shown on your profile.">
        <Input />
      </Field>
    );
    const input = screen.getByRole('textbox', { name: 'Handle' });
    expect(input).toHaveAccessibleDescription('Shown on your profile.');
    expect(input).not.toHaveAttribute('aria-invalid');
  });
});

describe('Select', () => {
  test('shows the chosen label, lists options by name, and reports a click', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<RoleSelect onChange={onChange} />);
    const trigger = screen.getByRole('combobox', { name: 'Role' });
    expect(trigger).toHaveTextContent('Viewer');

    await user.click(trigger);
    const list = await screen.findByRole('listbox');
    const names = within(list)
      .getAllByRole('option')
      .map((option) => option.textContent);
    expect(names).toEqual(['Viewer', 'Editor', 'Owner']);

    await user.click(within(list).getByRole('option', { name: 'Editor' }));
    expect(onChange).toHaveBeenCalledWith('editor');
    expect(trigger).toHaveTextContent('Editor');
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });

  test('reports a choice made with the keyboard', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<RoleSelect onChange={onChange} />);
    const trigger = screen.getByRole('combobox', { name: 'Role' });
    trigger.focus();
    await user.keyboard('{Enter}');
    await screen.findByRole('listbox');
    await user.keyboard('{ArrowDown}{ArrowDown}{Enter}');
    expect(onChange).toHaveBeenCalledWith('owner');
    expect(trigger).toHaveTextContent('Owner');
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });

  test('does not open when disabled', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<RoleSelect onChange={onChange} disabled />);
    const trigger = screen.getByRole('combobox', { name: 'Role' });
    await user.click(trigger);
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe('Checkbox', () => {
  test('is found by its label, toggles on click and reports the new value', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<CheckboxHarness onChange={onChange} />);
    const box = screen.getByRole('checkbox', { name: 'Accept terms' });
    expect(box).not.toBeChecked();
    await user.click(screen.getByText('Accept terms'));
    expect(box).toBeChecked();
    expect(onChange).toHaveBeenLastCalledWith(true);
  });

  test('toggles on Space', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<CheckboxHarness onChange={onChange} />);
    const box = screen.getByRole('checkbox', { name: 'Accept terms' });
    box.focus();
    await user.keyboard(' ');
    expect(onChange).toHaveBeenLastCalledWith(true);
    await user.keyboard(' ');
    expect(onChange).toHaveBeenLastCalledWith(false);
  });

  test('does nothing when disabled', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<CheckboxHarness onChange={onChange} disabled />);
    await user.click(screen.getByText('Accept terms'));
    expect(screen.getByRole('checkbox', { name: 'Accept terms' })).not.toBeChecked();
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe('Switch', () => {
  test('is found by its label, toggles on click and reports the new value', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<SwitchHarness onChange={onChange} />);
    const toggle = screen.getByRole('switch', { name: 'Weekly digest' });
    expect(toggle).not.toBeChecked();
    await user.click(screen.getByText('Weekly digest'));
    expect(toggle).toBeChecked();
    expect(onChange).toHaveBeenLastCalledWith(true);
  });

  test('toggles on Space', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<SwitchHarness onChange={onChange} />);
    screen.getByRole('switch', { name: 'Weekly digest' }).focus();
    await user.keyboard(' ');
    expect(onChange).toHaveBeenLastCalledWith(true);
  });

  test('does nothing when disabled', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<SwitchHarness onChange={onChange} disabled />);
    await user.click(screen.getByText('Weekly digest'));
    expect(screen.getByRole('switch', { name: 'Weekly digest' })).not.toBeChecked();
    expect(onChange).not.toHaveBeenCalled();
  });
});
