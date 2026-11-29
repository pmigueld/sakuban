import type { ComponentProps } from 'react';
import { Toggle as SdkToggle } from '@ui-sdk/react/toggle';

export function ToggleChip(props: ComponentProps<typeof SdkToggle>) {
  return <SdkToggle {...props} data-variant="chip" />;
}
