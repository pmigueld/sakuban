import { Separator as SdkSeparator } from '@ui-sdk/react/separator';

export function Separator({ orientation = 'horizontal', className }: { orientation?: 'horizontal' | 'vertical'; className?: string }) {
  return <SdkSeparator orientation={orientation} className={className} />;
}
