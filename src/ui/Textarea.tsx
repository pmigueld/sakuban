import type * as React from 'react';
import { Textarea as SdkTextarea } from '@ui-sdk/react/textarea';

export interface TextareaProps extends React.ComponentProps<typeof SdkTextarea> {
  mono?: boolean;
}

export function Textarea({ mono, ...props }: TextareaProps) {
  return <SdkTextarea data-variant={mono ? 'mono' : undefined} {...props} />;
}
