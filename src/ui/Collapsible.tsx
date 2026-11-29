import type { ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import { Collapsible as CollapsibleRoot, CollapsiblePanel, CollapsibleTrigger } from '@ui-sdk/react/collapsible';

interface CollapsibleProps {
  title: ReactNode;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  actions?: ReactNode;
  children: ReactNode;
}

export function Collapsible({ title, defaultOpen = true, onOpenChange, actions, children }: CollapsibleProps) {
  return (
    <CollapsibleRoot defaultOpen={defaultOpen} onOpenChange={onOpenChange}>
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
