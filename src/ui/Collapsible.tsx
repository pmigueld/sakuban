import type { ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import { Collapsible as CollapsibleRoot, CollapsiblePanel, CollapsibleTrigger } from '@ui-sdk/react/collapsible';

export interface CollapsibleProps {
  title: ReactNode;
  defaultOpen?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  actions?: ReactNode;
  className?: string;
  children: ReactNode;
}

export function Collapsible({ title, defaultOpen = true, open, onOpenChange, actions, className, children }: CollapsibleProps) {
  return (
    <CollapsibleRoot className={className} defaultOpen={defaultOpen} open={open} onOpenChange={onOpenChange}>
      <div data-slot="collapsible-header">
        <CollapsibleTrigger>
          <ChevronRight aria-hidden="true" />
          {title}
        </CollapsibleTrigger>
        {actions ? <div data-slot="collapsible-actions">{actions}</div> : null}
      </div>
      <CollapsiblePanel>{children}</CollapsiblePanel>
    </CollapsibleRoot>
  );
}
