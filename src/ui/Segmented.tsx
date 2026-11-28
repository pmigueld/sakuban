import type { ReactNode } from 'react';
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from '@ui-sdk/react/segmented-control';
import type { ButtonSize } from './Button';

export interface SegmentedOption<T extends string> {
  value: T;
  label: ReactNode;
  title?: string;
}

export interface SegmentedProps<T extends string> {
  label: string;
  value: T | null;
  onValueChange: (value: T) => void;
  options: SegmentedOption<T>[];
  size?: ButtonSize;
  className?: string;
}

export function Segmented<T extends string>({ label, value, onValueChange, options, size = 'md', className }: SegmentedProps<T>) {
  return (
    <SegmentedControl
      aria-label={label}
      className={className}
      value={value}
      onValueChange={(next: T | null) => {
        if (next !== null) onValueChange(next);
      }}
      data-size={size === 'md' ? undefined : size}
    >
      {value !== null && <SegmentedControlIndicator />}
      {options.map((option) => (
        <SegmentedControlItem key={option.value} value={option.value} title={option.title}>
          {option.label}
        </SegmentedControlItem>
      ))}
    </SegmentedControl>
  );
}
