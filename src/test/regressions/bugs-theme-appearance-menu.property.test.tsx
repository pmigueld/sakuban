import '@testing-library/jest-dom/vitest';
import fc from 'fast-check';
import { afterEach, describe, expect, it, vi, type Mock } from 'vitest';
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
import { ACCENT_OPTIONS, MODE_OPTIONS, PALETTE_OPTIONS, THEME_OPTIONS } from '../../features/theme/themeConstants';
import type { Accent, Mode, Palette as PaletteId, Theme } from '../../features/theme/types';

type Spy = Mock<(value: string) => void>;

interface Appearance {
  theme: Theme;
  mode: Mode;
  palette: PaletteId;
  accent: Accent;
  onTheme: Spy;
  onMode: Spy;
  onPalette: Spy;
  onAccent: Spy;
}

function ReferenceAppearanceMenu({ theme, mode, palette, accent, onTheme, onMode, onPalette, onAccent }: Appearance) {
  return (
    <Menu>
      <MenuTrigger aria-label="Appearance" title="Appearance" data-variant="icon">
        <Palette size={15} />
      </MenuTrigger>
      <MenuContent className="on-page" align="end" sideOffset={4}>
        <MenuRadioGroup name="theme" value={theme} onValueChange={(value) => onTheme(value)}>
          <MenuGroupLabel>Theme</MenuGroupLabel>
          {THEME_OPTIONS.map((option) => (
            <MenuRadioItem key={option.id} value={option.id}>
              <MenuItemIndicator keepMounted>
                <Check size={14} />
              </MenuItemIndicator>
              {option.name}
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
        {theme === 'modern' && (
          <>
            <MenuSeparator />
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
          </>
        )}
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

const themes: Theme[] = ['modern', 'retro'];
const modes: Mode[] = ['system', 'light', 'dark'];
const palettes: PaletteId[] = ['neutral', 'catppuccin', 'solarized'];
const accents: Accent[] = ['blue', 'emerald', 'violet', 'amber'];

function appearance(theme: Theme, mode: Mode, palette: PaletteId, accent: Accent): Appearance {
  return {
    theme,
    mode,
    palette,
    accent,
    onTheme: vi.fn<(value: string) => void>(),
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
    const calls = [props.onTheme, props.onMode, props.onPalette, props.onAccent].map((spy) => spy.mock.calls.map((args) => args[0]));
    return { html, calls };
  } finally {
    cleanup();
  }
}

afterEach(cleanup);

describe('the appearance menu, after the groups became one map', () => {
  it('shows the same menu whichever theme, mode, palette and accent are held', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...themes),
        fc.constantFrom(...modes),
        fc.constantFrom(...palettes),
        fc.constantFrom(...accents),
        async (theme, mode, palette, accent) => {
          const oldProps = appearance(theme, mode, palette, accent);
          const before = await opened(<ReferenceAppearanceMenu {...oldProps} />, oldProps);
          const newProps = appearance(theme, mode, palette, accent);
          const after = await opened(<AppearanceMenu {...newProps} />, newProps);
          expect(after).toEqual(before);
        }
      ),
      { numRuns: 12 }
    );
  }, 30_000);
});
