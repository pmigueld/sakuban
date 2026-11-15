import type * as React from 'react';
import { Switch as SdkSwitch, SwitchThumb } from '@ui-sdk/react/switch';

export interface SwitchProps {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  disabled?: boolean;
  className?: string;
  children: React.ReactNode;
}

export function Switch({ checked, onCheckedChange, disabled, className, children }: SwitchProps) {
  return (
    <label data-slot="switch-row" className={className}>
      <SdkSwitch checked={checked} onCheckedChange={(next) => onCheckedChange(next)} disabled={disabled}>
        <SwitchThumb />
      </SdkSwitch>
      {children}
    </label>
  );
}
