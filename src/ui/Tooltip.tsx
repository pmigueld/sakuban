import type { ReactElement, ReactNode } from 'react';
import { Tooltip as SdkTooltip, TooltipContent, TooltipTrigger } from '@ui-sdk/react/tooltip';

export interface TooltipProps {
  content: ReactNode;
  side?: 'top' | 'bottom' | 'left' | 'right';
  children: ReactElement<any>;
}

export function Tooltip({ content, side = 'top', children }: TooltipProps) {
  return (
    <SdkTooltip>
      <TooltipTrigger render={children} />
      <TooltipContent side={side} className="on-page">
        {content}
      </TooltipContent>
    </SdkTooltip>
  );
}
