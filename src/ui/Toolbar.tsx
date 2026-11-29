import type { ReactNode } from 'react';
import { Toolbar as SdkToolbar } from '@ui-sdk/react/toolbar';

export function Toolbar({ label, children }: { label: string; children: ReactNode }) {
  return (
    <SdkToolbar aria-label={label}>
      {children}
    </SdkToolbar>
  );
}
