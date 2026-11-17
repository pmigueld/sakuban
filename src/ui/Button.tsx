import type { ComponentProps } from 'react';
import { Button as SdkButton } from '@ui-sdk/react/button';
import { Tooltip } from './Tooltip';

export type ButtonVariant = 'default' | 'primary' | 'quiet' | 'danger' | 'chip';
export type ButtonSize = 'md' | 'sm';

export interface ButtonProps extends ComponentProps<typeof SdkButton> {
  variant?: ButtonVariant;
  size?: ButtonSize;
}

export function Button({ variant = 'default', size = 'md', ...props }: ButtonProps) {
  return (
    <SdkButton
      {...props}
      data-variant={variant === 'default' ? undefined : variant}
      data-size={size === 'md' ? undefined : size}
    />
  );
}

export interface IconButtonProps extends Omit<ButtonProps, 'aria-label' | 'variant'> {
  label: string;
  tooltip?: string;
  pressed?: boolean;
}

export function IconButton({ label, tooltip, pressed, size = 'md', children, ...props }: IconButtonProps) {
  return (
    <Tooltip content={tooltip ?? label} side="bottom">
      <Button
        {...props}
        variant="quiet"
        size={size}
        focusableWhenDisabled={props.disabled}
        aria-label={label}
        aria-pressed={pressed}
        data-icon=""
      >
        {children}
      </Button>
    </Tooltip>
  );
}
