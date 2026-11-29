import '@testing-library/jest-dom/vitest';
import fc from 'fast-check';
import { afterEach, describe, expect, it, vi, type Mock } from 'bun:test';
import { cleanup, render, screen, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import userEvent from '@testing-library/user-event';
import {
  Menu,
  MenuContent,
  MenuGroupLabel,
  MenuItemIndicator,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from '@ui-sdk/react/menu';
import { Check, Palette } from 'lucide-react';
import { AppearanceMenu } from '../../features/shell/TopBar';
import { ACCENT_OPTIONS, MODE_OPTIONS, PALETTE_OPTIONS, type Palette as PaletteId } from '../../features/theme/appearance';
import type { Accent, Mode } from '../../features/theme/types';

type Spy = Mock<(value: string) => void>;

interface Appearance {
  mode: Mode;
  palette: PaletteId;
  accent: Accent;
  onMode: Spy;
  onPalette: Spy;
  onAccent: Spy;
}

function ReferenceAppearanceMenu({ mode, palette, accent, onMode, onPalette, onAccent }: Appearance) {
  return (
    <Menu>
      <MenuTrigger aria-label="Appearance" title="Appearance" data-variant="icon">
        <Palette size={15} />
      </MenuTrigger>
      <MenuContent className="on-page" align="end" sideOffset={4}>
        <MenuRadioGroup name="palette" value={palette} onValueChange={(value) => onPalette(value)}>
          <MenuGroupLabel>Colours</MenuGroupLabel>
          {PALETTE_OPTIONS.map((option) => (
            <MenuRadioItem key={option.id} value={option.id}>
              <MenuItemIndicator keepMounted>
                <Check size={14} />
              </MenuItemIndicator>
              {option.name}
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
        <MenuSeparator />
        <MenuRadioGroup name="mode" value={mode} onValueChange={(value) => onMode(value)}>
          <MenuGroupLabel>Mode</MenuGroupLabel>
          {MODE_OPTIONS.map((option) => (
            <MenuRadioItem key={option.id} value={option.id}>
              <MenuItemIndicator keepMounted>
                <Check size={14} />
              </MenuItemIndicator>
              {option.name}
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
        <MenuSeparator />
        <MenuRadioGroup name="accent" value={accent} onValueChange={(value) => onAccent(value)}>
          <MenuGroupLabel>Accent</MenuGroupLabel>
          {ACCENT_OPTIONS.map((option) => (
            <MenuRadioItem key={option.id} value={option.id}>
              <MenuItemIndicator keepMounted>
                <Check size={14} />
              </MenuItemIndicator>
              <span className="accent-swatch" data-accent={option.id} aria-hidden="true" />
              {option.name}
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
      </MenuContent>
    </Menu>
  );
}

const modes: Mode[] = ['system', 'light', 'dark'];
const palettes: PaletteId[] = ['neutral', 'catppuccin', 'solarized'];
const accents: Accent[] = ['blue', 'emerald', 'violet', 'amber'];

function appearance(mode: Mode, palette: PaletteId, accent: Accent): Appearance {
  return {
    mode,
    palette,
    accent,
    onMode: vi.fn<(value: string) => void>(),
    onPalette: vi.fn<(value: string) => void>(),
    onAccent: vi.fn<(value: string) => void>(),
  };
}

function stable(html: string): string {
  return html
    .replace(/\s+/g, ' ')
    .replace(/ id="[^"]*"/g, '')
    .replace(/ aria-(?:labelledby|controls|activedescendant|describedby)="[^"]*"/g, '')
    .replace(/ data-(?:starting|ending)-style="[^"]*"/g, '');
}

async function opened(menu: ReactNode, props: Appearance) {
  try {
    const user = userEvent.setup();
    render(menu);
    await user.click(screen.getByRole('button', { name: 'Appearance' }));
    const html = stable((await screen.findByRole('menu')).innerHTML);
    for (const group of screen.getAllByRole('group')) await user.click(within(group).getAllByRole('menuitemradio')[0]);
    const calls = [props.onPalette, props.onMode, props.onAccent].map((spy) => spy.mock.calls.map((args) => args[0]));
    return { html, calls };
  } finally {
    cleanup();
  }
}

afterEach(cleanup);

describe('the appearance menu, after the groups became one map', () => {
  it('shows the same menu whichever mode, palette and accent are held', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...modes),
        fc.constantFrom(...palettes),
        fc.constantFrom(...accents),
        async (mode, palette, accent) => {
          const oldProps = appearance(mode, palette, accent);
          const before = await opened(<ReferenceAppearanceMenu {...oldProps} />, oldProps);
          const newProps = appearance(mode, palette, accent);
          const after = await opened(<AppearanceMenu {...newProps} />, newProps);
          expect(after).toEqual(before);
        }
      ),
      { numRuns: 12 }
    );
  }, 30_000);
});
