import type { JSX, ReactNode } from 'react';
import { Popover as PopoverRoot, PopoverContent, PopoverTrigger } from '@ui-sdk/react/popover';

const keepClickHere = (event: { stopPropagation: () => void }) => event.stopPropagation();

export function Popover({ label, trigger, children }: { label: string; trigger: ReactNode; children: ReactNode }): JSX.Element {
  return (
    <PopoverRoot>
      <PopoverTrigger aria-label={label} onClick={keepClickHere}>
        {trigger}
      </PopoverTrigger>
      <PopoverContent aria-label={label} className="on-page" side="bottom" sideOffset={4} align="end" onClick={keepClickHere}>
        {children}
      </PopoverContent>
    </PopoverRoot>
  );
}
