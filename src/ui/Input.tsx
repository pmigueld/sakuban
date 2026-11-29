import type * as React from 'react';
import { Input as SdkInput } from '@ui-sdk/react/input';

export function Input({ size = 'md', mono, ...props }: Omit<React.ComponentProps<typeof SdkInput>, 'size'> & { size?: 'md' | 'sm'; mono?: boolean }) {
  return (
    <SdkInput
      data-size={size === 'sm' ? 'sm' : undefined}
      data-variant={mono ? 'mono' : undefined}
      {...props}
    />
  );
}
