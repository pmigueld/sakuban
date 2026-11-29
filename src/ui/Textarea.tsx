import type * as React from 'react';
import { Textarea as SdkTextarea } from '@ui-sdk/react/textarea';

export function Textarea({ mono, ...props }: React.ComponentProps<typeof SdkTextarea> & { mono?: boolean }) {
  return <SdkTextarea data-variant={mono ? 'mono' : undefined} {...props} />;
}
