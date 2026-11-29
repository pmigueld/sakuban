import type * as React from 'react';
import { Switch as SdkSwitch, SwitchThumb } from '@ui-sdk/react/switch';

export function Switch({ checked, onCheckedChange, disabled, children }: { checked: boolean; onCheckedChange: (checked: boolean) => void; disabled?: boolean; children: React.ReactNode }) {
  return (
    <label data-slot="switch-row">
      <SdkSwitch checked={checked} onCheckedChange={(next) => onCheckedChange(next)} disabled={disabled}>
        <SwitchThumb />
      </SdkSwitch>
      {children}
    </label>
  );
}
