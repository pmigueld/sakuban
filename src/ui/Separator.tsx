import { Separator as SdkSeparator } from '@ui-sdk/react/separator';

export interface SeparatorProps {
  orientation?: 'horizontal' | 'vertical';
  className?: string;
}

export function Separator({ orientation = 'horizontal', className }: SeparatorProps) {
  return <SdkSeparator orientation={orientation} className={className} />;
}
