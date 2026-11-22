import type { JSX, ReactNode } from 'react';
import {
  Dialog as DialogRoot,
  DialogBackdrop,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@ui-sdk/react/dialog';

export interface DialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  hideTitle?: boolean;
  description?: ReactNode;
  className?: string;
  children: ReactNode;
}

export function Dialog({
  open,
  onOpenChange,
  title,
  hideTitle = false,
  description,
  className,
  children,
}: DialogProps): JSX.Element {
  return (
    <DialogRoot open={open} onOpenChange={(next) => onOpenChange(next)}>
      <DialogBackdrop />
      <DialogContent className={['on-page', className].filter(Boolean).join(' ')}>
        <DialogTitle className={hideTitle ? 'sr-only' : undefined}>{title}</DialogTitle>
        {description && <DialogDescription>{description}</DialogDescription>}
        {children}
      </DialogContent>
    </DialogRoot>
  );
}
