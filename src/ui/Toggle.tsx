import type { ComponentProps } from 'react';
import { Toggle as SdkToggle } from '@ui-sdk/react/toggle';

export type SdkToggleProps = ComponentProps<typeof SdkToggle>;

export function ToggleChip(props: SdkToggleProps) {
  return <SdkToggle {...props} data-variant="chip" />;
}
