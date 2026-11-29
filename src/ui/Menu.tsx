import { Fragment, type JSX, type MouseEvent, type ReactNode } from 'react';
import {
  Menu as MenuRoot,
  MenuContent,
  MenuItem as MenuEntry,
  MenuItemIcon,
  MenuSeparator,
  MenuTrigger,
} from '@ui-sdk/react/menu';
import type { MenuController } from '@ui-sdk/core/menu';

export interface MenuItem {
  label: string;
  icon?: ReactNode;
  onSelect: () => void;
  danger?: boolean;
  disabled?: boolean;
  separated?: boolean;
  hint?: string;
}

const keepClickHere = (event: MouseEvent) => event.stopPropagation();

export function Menu({
  label,
  trigger,
  items,
  align = 'right',
  triggerVariant = 'icon',
  triggerClassName,
  controller,
  triggerKeyShortcuts,
}: {
  label: string;
  trigger: ReactNode;
  items: MenuItem[];
  align?: 'left' | 'right';
  triggerVariant?: 'icon' | 'button' | 'chip';
  triggerClassName?: string;
  controller?: MenuController;
  triggerKeyShortcuts?: string;
}): JSX.Element {
  return (
    <MenuRoot controller={controller}>
      <MenuTrigger
        aria-label={label}
        title={label}
        aria-keyshortcuts={triggerKeyShortcuts}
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
