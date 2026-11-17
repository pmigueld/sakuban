import type * as React from 'react';
import { Checkbox as SdkCheckbox, CheckboxIndicator } from '@ui-sdk/react/checkbox';
import { Check } from 'lucide-react';

export interface CheckboxProps {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  disabled?: boolean;
  className?: string;
  children: React.ReactNode;
}

export function Checkbox({ checked, onCheckedChange, disabled, className, children }: CheckboxProps) {
  return (
    <label data-slot="check-row" className={className}>
      <SdkCheckbox
        checked={checked}
        onCheckedChange={(next) => onCheckedChange(next === true)}
        disabled={disabled}
      >
        <CheckboxIndicator>
          <Check size={12} aria-hidden="true" />
        </CheckboxIndicator>
      </SdkCheckbox>
      {children}
    </label>
  );
}
