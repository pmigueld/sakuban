import type { ReactNode } from 'react';
import { Toolbar as SdkToolbar } from '@ui-sdk/react/toolbar';

export function Toolbar({ label, className, children }: { label: string; className?: string; children: ReactNode }) {
  return (
    <SdkToolbar aria-label={label} className={className}>
      {children}
    </SdkToolbar>
  );
}
