import { useState, type ReactNode } from 'react';
import { Search } from 'lucide-react';
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from '@ui-sdk/react/command';
import { Dialog, DialogBackdrop, DialogContent } from '@ui-sdk/react/dialog';

export interface CommandPaletteProps<T> {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  label: string;
  placeholder: string;
  query: string;
  onQueryChange: (query: string) => void;
  items: T[];
  itemKey: (item: T) => string;
  renderItem: (item: T) => ReactNode;
  onSelect: (item: T) => void;
  empty: ReactNode;
}

export function CommandPalette<T>({
  open,
  onOpenChange,
  label,
  placeholder,
  query,
  onQueryChange,
  items,
  itemKey,
  renderItem,
  onSelect,
  empty,
}: CommandPaletteProps<T>) {
  const keys = items.map(itemKey);
  const first = keys[0] ?? null;
  // The first item is highlighted again whenever the palette opens or the list of items changes.
  const signature = JSON.stringify([open, keys]);
  const [highlight, setHighlight] = useState<string | null>(first);
  const [seen, setSeen] = useState(signature);
  if (seen !== signature) {
    setSeen(signature);
    setHighlight(first);
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogBackdrop data-variant="palette" />
      <DialogContent
        aria-label={label}
        className="on-page"
        data-variant="palette"
        onKeyDownCapture={(event) => {
          // Escape closes even while a query is typed, rather than only clearing it.
          if (event.key !== 'Escape') return;
          event.preventDefault();
          event.stopPropagation();
          onOpenChange(false);
        }}
      >
        <Command
          data-variant="palette"
          filter={false}
          query={query}
          onQueryChange={onQueryChange}
          value={highlight}
          onValueChange={setHighlight}
        >
          <div data-slot="palette-search">
            <Search aria-hidden="true" />
            <CommandInput aria-label={placeholder} placeholder={placeholder} />
          </div>
          <CommandEmpty>{empty}</CommandEmpty>
          <CommandList>
            {items.map((item, index) => {
              const key = keys[index];
              return (
                <CommandItem key={key} value={key} onSelect={() => onSelect(item)}>
                  {renderItem(item)}
                </CommandItem>
              );
            })}
          </CommandList>
        </Command>
      </DialogContent>
    </Dialog>
  );
}
