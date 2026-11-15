import type { ReactNode } from 'react';
import { Toolbar as SdkToolbar } from '@ui-sdk/react/toolbar';

export interface ToolbarProps {
  label: string;
  className?: string;
  children: ReactNode;
}

export function Toolbar({ label, className, children }: ToolbarProps) {
  return (
    <SdkToolbar aria-label={label} className={className}>
      {children}
    </SdkToolbar>
  );
}
