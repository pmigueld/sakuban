import type * as React from 'react';
import {
  Field as SdkField,
  FieldDescription,
  FieldError,
  FieldLabel,
} from '@ui-sdk/react/field';

export function Field({ label, description, error, className, children }: { label: React.ReactNode; description?: React.ReactNode; error?: React.ReactNode; className?: string; children: React.ReactNode }) {
  return (
    <SdkField className={className} invalid={error ? true : undefined}>
      <FieldLabel>{label}</FieldLabel>
      {children}
      {description ? <FieldDescription>{description}</FieldDescription> : null}
      {error ? <FieldError match>{error}</FieldError> : null}
    </SdkField>
  );
}
