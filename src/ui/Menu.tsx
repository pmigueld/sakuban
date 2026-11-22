import { Fragment, type JSX, type MouseEvent, type ReactNode } from 'react';
import {
  Menu as MenuRoot,
  MenuContent,
  MenuItem as MenuEntry,
  MenuItemIcon,
  MenuSeparator,
  MenuTrigger,
} from '@ui-sdk/react/menu';

export interface MenuItem {
  label: string;
  icon?: ReactNode;
  onSelect: () => void;
  danger?: boolean;
  disabled?: boolean;
  separated?: boolean;
  hint?: string;
}

export interface MenuProps {
  label: string;
  trigger: ReactNode;
  items: MenuItem[];
  align?: 'left' | 'right';
  triggerVariant?: 'icon' | 'button';
  triggerClassName?: string;
}

const keepClickHere = (event: MouseEvent) => event.stopPropagation();

export function Menu({
  label,
  trigger,
  items,
  align = 'right',
  triggerVariant = 'icon',
  triggerClassName,
}: MenuProps): JSX.Element {
  return (
    <MenuRoot>
      <MenuTrigger
        aria-label={label}
        title={label}
        data-variant={triggerVariant}
        className={triggerClassName}
        onClick={keepClickHere}
      >
        {trigger}
      </MenuTrigger>
      <MenuContent
        className="on-page"
        side="bottom"
        sideOffset={4}
        align={align === 'right' ? 'end' : 'start'}
        onClick={keepClickHere}
      >
        {items.map((item) => (
          <Fragment key={item.label}>
            {item.separated && <MenuSeparator />}
            <MenuEntry
              label={item.label}
              disabled={item.disabled}
              data-variant={item.danger ? 'danger' : undefined}
              onSelect={() => item.onSelect()}
            >
              {item.icon && <MenuItemIcon>{item.icon}</MenuItemIcon>}
              <span data-slot="menu-label">{item.label}</span>
              {item.hint && <span data-slot="menu-hint">{item.hint}</span>}
            </MenuEntry>
          </Fragment>
        ))}
      </MenuContent>
    </MenuRoot>
  );
}
