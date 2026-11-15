import type * as React from 'react';
import {
  Field as SdkField,
  FieldDescription,
  FieldError,
  FieldLabel,
} from '@ui-sdk/react/field';

export interface FieldProps {
  label: React.ReactNode;
  description?: React.ReactNode;
  error?: React.ReactNode;
  className?: string;
  children: React.ReactNode;
}

export function Field({ label, description, error, className, children }: FieldProps) {
  return (
    <SdkField className={className} invalid={error ? true : undefined}>
      <FieldLabel>{label}</FieldLabel>
      {children}
      {description ? <FieldDescription>{description}</FieldDescription> : null}
      {error ? <FieldError match>{error}</FieldError> : null}
    </SdkField>
  );
}
