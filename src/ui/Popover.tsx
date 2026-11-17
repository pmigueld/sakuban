import type { JSX, ReactNode } from 'react';
import { Popover as PopoverRoot, PopoverContent, PopoverTrigger } from '@ui-sdk/react/popover';

export interface PopoverProps {
  label: string;
  trigger: ReactNode;
  triggerClassName?: string;
  align?: 'left' | 'right';
  className?: string;
  children: ReactNode;
}

// The popover sits inside clickable cards too, so its clicks must not reach them.
const keepClickHere = (event: { stopPropagation: () => void }) => event.stopPropagation();

/** A button that opens a panel of content beside the page. */
export function Popover({
  label,
  trigger,
  triggerClassName,
  align = 'right',
  className,
  children,
}: PopoverProps): JSX.Element {
  return (
    <PopoverRoot>
      <PopoverTrigger aria-label={label} className={triggerClassName} onClick={keepClickHere}>
        {trigger}
      </PopoverTrigger>
      <PopoverContent
        aria-label={label}
        className={['on-page', className].filter(Boolean).join(' ')}
        side="bottom"
        sideOffset={4}
        align={align === 'right' ? 'end' : 'start'}
        onClick={keepClickHere}
      >
        {children}
      </PopoverContent>
    </PopoverRoot>
  );
}
