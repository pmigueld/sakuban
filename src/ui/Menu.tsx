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
  /** Draws a rule above this item. */
  separated?: boolean;
  /** Short note shown at the right edge, such as the current value or a shortcut. */
  hint?: string;
}

export interface MenuProps {
  /** Accessible name of the trigger button. */
  label: string;
  trigger: ReactNode;
  items: MenuItem[];
  align?: 'left' | 'right';
  triggerVariant?: 'icon' | 'button';
  triggerClassName?: string;
}

// The menu sits inside clickable cards, so its clicks must not reach them.
const keepClickHere = (event: MouseEvent) => event.stopPropagation();

/** A button that opens a short list of actions. Choosing an item runs it and closes the menu. */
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
