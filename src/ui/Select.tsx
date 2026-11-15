import {
  Select as SdkSelect,
  SelectContent,
  SelectItem,
  SelectItemIndicator,
  SelectTrigger,
  SelectValue,
} from '@ui-sdk/react/select';
import { Check, ChevronDown } from 'lucide-react';

export interface SelectOption<T extends string> {
  value: T;
  label: string;
}

export interface SelectProps<T extends string> {
  label: string;
  value: T;
  onValueChange: (value: T) => void;
  options: SelectOption<T>[];
  size?: 'md' | 'sm';
  disabled?: boolean;
  className?: string;
}

export function Select<T extends string>({
  label,
  value,
  onValueChange,
  options,
  size = 'md',
  disabled,
  className,
}: SelectProps<T>) {
  return (
    <SdkSelect
      items={options}
      value={value}
      disabled={disabled}
      onValueChange={(next) => {
        if (next !== null) onValueChange(next as T);
      }}
    >
      <SelectTrigger
        aria-label={label}
        className={className}
        data-size={size === 'sm' ? 'sm' : undefined}
      >
        <SelectValue />
        <ChevronDown size={14} aria-hidden="true" />
      </SelectTrigger>
      <SelectContent className="on-page">
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value} label={option.label}>
            {option.label}
            <SelectItemIndicator>
              <Check size={14} aria-hidden="true" />
            </SelectItemIndicator>
          </SelectItem>
        ))}
      </SelectContent>
    </SdkSelect>
  );
}
