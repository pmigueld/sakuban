import type * as React from 'react';
import { Input as SdkInput } from '@ui-sdk/react/input';

export interface InputProps extends Omit<React.ComponentProps<typeof SdkInput>, 'size'> {
  size?: 'md' | 'sm';
  mono?: boolean;
}

export function Input({ size = 'md', mono, ...props }: InputProps) {
  return (
    <SdkInput
      data-size={size === 'sm' ? 'sm' : undefined}
      data-variant={mono ? 'mono' : undefined}
      {...props}
    />
  );
}
