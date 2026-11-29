import type { JSX, ReactNode } from 'react';
import {
  Dialog as DialogRoot,
  DialogBackdrop,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@ui-sdk/react/dialog';

interface DialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  hideTitle?: boolean;
  description?: ReactNode;
  children: ReactNode;
}

export function Dialog({ open, onOpenChange, title, hideTitle = false, description, children }: DialogProps): JSX.Element {
  return (
    <DialogRoot open={open} onOpenChange={(next) => onOpenChange(next)}>
      <DialogBackdrop />
      <DialogContent className="on-page">
        <DialogTitle className={hideTitle ? 'sr-only' : undefined}>{title}</DialogTitle>
        {description && <DialogDescription>{description}</DialogDescription>}
        {children}
      </DialogContent>
    </DialogRoot>
  );
}
