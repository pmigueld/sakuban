import { act, render, renderHook, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createActor } from 'xstate';

vi.mock('../../api/client', async (original) => {
  const actual = await original<typeof import('../../api/client')>();
  return { ...actual, api: { ...actual.api, themes: vi.fn() } };
});

import { api } from '../../api/client';
import { THEME_ROLES, THEME_TEMPLATES, textOnAccent, type PublishedTheme, type ThemesSnapshot } from '../../core/theme';
import { TopBar } from '../../features/shell/TopBar';
import { applyThemeToDOM, computeEffectiveTheme, preferencesMachine, takeUpThemes } from '../../features/theme/preferencesMachine';
import { usePublishedThemes } from '../../features/theme/usePublishedThemes';

const NIGHTFALL: PublishedTheme = { id: 'nightfall', ...THEME_TEMPLATES.dark, name: 'Nightfall', colors: { ...THEME_TEMPLATES.dark.colors, accent: '#ffb86c', 'accent-ink': '#ffc98f', chrome: '#1a1b26', 'chrome-ink-3': '#8a877f' } };
const DAYBREAK: PublishedTheme = { id: 'daybreak', ...THEME_TEMPLATES.light, name: 'Daybreak' };

const snapshot = (themes: PublishedTheme[], selection: ThemesSnapshot['selection'] = null): ThemesSnapshot => ({ themes, selection });
const root = () => document.documentElement;
const start = () => createActor(preferencesMachine).start();

beforeEach(() => {
  localStorage.clear();
  root().className = '';
  root().removeAttribute('style');
  root().removeAttribute('data-accent');
});

afterEach(() => {
  vi.restoreAllMocks();
  document.querySelector('meta[name="theme-color"]')?.remove();
});

describe('taking up a theme chosen outside the page', () => {
  it('takes it up the first time its mark is seen, and says so', () => {
    const actor = start();
    actor.send({ type: 'THEMES_LOADED', snapshot: snapshot([NIGHTFALL], { theme: 'nightfall', generation: 'g1' }) });
    const { context } = actor.getSnapshot();
    expect(context.canvasTheme).toBe('nightfall');
    expect(context.takenUp).toEqual({ name: 'Nightfall', reason: 'chosen' });
    expect(localStorage.getItem('sakuban_canvas_theme')).toBe('nightfall');
    expect(localStorage.getItem('sakuban_theme_generation')).toBe('g1');
    expect(JSON.parse(localStorage.getItem('sakuban_theme_cache')!)).toEqual(NIGHTFALL);
    actor.stop();
  });

  it('leaves the reader\'s own later choice alone until something outside chooses again', () => {
    const actor = start();
    const chosen = snapshot([NIGHTFALL], { theme: 'nightfall', generation: 'g1' });
    actor.send({ type: 'THEMES_LOADED', snapshot: chosen });
    actor.send({ type: 'SET_THEME', theme: 'ocean' });
    actor.send({ type: 'THEMES_LOADED', snapshot: chosen });
    expect(actor.getSnapshot().context.canvasTheme).toBe('ocean');

    // The same theme chosen again outside carries a new mark, and is taken up again.
    actor.send({ type: 'THEMES_LOADED', snapshot: snapshot([NIGHTFALL], { theme: 'nightfall', generation: 'g2' }) });
    expect(actor.getSnapshot().context.canvasTheme).toBe('nightfall');
    actor.stop();
  });

  it('writes nothing when a fresh list changes nothing', () => {
    const actor = start();
    const chosen = snapshot([NIGHTFALL, DAYBREAK], { theme: 'nightfall', generation: 'g1' });
    actor.send({ type: 'THEMES_LOADED', snapshot: chosen });
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    const removeItem = vi.spyOn(Storage.prototype, 'removeItem');
    actor.send({ type: 'THEMES_LOADED', snapshot: chosen });
    actor.send({ type: 'THEMES_LOADED', snapshot: snapshot([NIGHTFALL], { theme: 'nightfall', generation: 'g1' }) });
    expect(setItem).not.toHaveBeenCalled();
    expect(removeItem).not.toHaveBeenCalled();
    expect(actor.getSnapshot().context.published).toEqual([NIGHTFALL]);
    actor.stop();
  });

  it('waits for a chosen theme that is not published yet, and takes it up when it is', () => {
    const actor = start();
    actor.send({ type: 'THEMES_LOADED', snapshot: snapshot([], { theme: 'nightfall', generation: 'g1' }) });
    expect(actor.getSnapshot().context.canvasTheme).toBe('system');
    expect(actor.getSnapshot().context.appliedGeneration).toBeNull();
    actor.send({ type: 'THEMES_LOADED', snapshot: snapshot([NIGHTFALL], { theme: 'nightfall', generation: 'g1' }) });
    expect(actor.getSnapshot().context.canvasTheme).toBe('nightfall');
    actor.stop();
  });

  it('takes up a built-in theme or the system choice the same way', () => {
    const actor = start();
    actor.send({ type: 'THEMES_LOADED', snapshot: snapshot([], { theme: 'ocean', generation: 'g1' }) });
    expect(actor.getSnapshot().context.canvasTheme).toBe('ocean');
    expect(actor.getSnapshot().context.takenUp?.name).toBe('Gingko Ocean');
    actor.send({ type: 'THEMES_LOADED', snapshot: snapshot([], { theme: 'system', generation: 'g2' }) });
    expect(actor.getSnapshot().context.canvasTheme).toBe('system');
    actor.stop();
  });

  it('says nothing when the outside choice is what the reader already wears', () => {
    localStorage.setItem('sakuban_canvas_theme', 'ocean');
    const actor = start();
    actor.send({ type: 'THEMES_LOADED', snapshot: snapshot([], { theme: 'ocean', generation: 'g1' }) });
    expect(actor.getSnapshot().context.takenUp).toBeNull();
    expect(actor.getSnapshot().context.appliedGeneration).toBe('g1');
    actor.stop();
  });

  it('does not take the same choice up again after a restart', () => {
    const first = start();
    first.send({ type: 'THEMES_LOADED', snapshot: snapshot([NIGHTFALL], { theme: 'nightfall', generation: 'g1' }) });
    first.send({ type: 'SET_THEME', theme: 'paper' });
    first.stop();

    const second = start();
    second.send({ type: 'THEMES_LOADED', snapshot: snapshot([NIGHTFALL], { theme: 'nightfall', generation: 'g1' }) });
    expect(second.getSnapshot().context.canvasTheme).toBe('paper');
    second.stop();
  });

  it('remembers what it took up in memory when storage refuses to', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota exceeded');
    });
    const actor = start();
    const chosen = snapshot([NIGHTFALL], { theme: 'nightfall', generation: 'g1' });
    actor.send({ type: 'THEMES_LOADED', snapshot: chosen });
    actor.send({ type: 'SET_THEME', theme: 'paper' });
    actor.send({ type: 'THEMES_LOADED', snapshot: chosen });
    expect(actor.getSnapshot().context.canvasTheme).toBe('paper');
    actor.stop();
  });

  it('drops a theme the reader wears once the server no longer lists it', () => {
    const actor = start();
    actor.send({ type: 'THEMES_LOADED', snapshot: snapshot([NIGHTFALL]) });
    actor.send({ type: 'SET_THEME', theme: 'nightfall' });
    expect(root().classList.contains('theme-custom')).toBe(true);

    actor.send({ type: 'THEMES_LOADED', snapshot: snapshot([]) });
    expect(actor.getSnapshot().context.canvasTheme).toBe('system');
    expect(localStorage.getItem('sakuban_canvas_theme')).toBe('system');
    expect(localStorage.getItem('sakuban_theme_cache')).toBeNull();
    expect(root().classList.contains('theme-custom')).toBe(false);
    expect(root().style.getPropertyValue('--page')).toBe('');
    actor.stop();
  });

  it('repaints and remembers a worn theme whose colours changed', () => {
    const actor = start();
    actor.send({ type: 'THEMES_LOADED', snapshot: snapshot([NIGHTFALL]) });
    actor.send({ type: 'SET_THEME', theme: 'nightfall' });
    const changed = { ...NIGHTFALL, colors: { ...NIGHTFALL.colors, page: '#1e1e2e' } };
    actor.send({ type: 'THEMES_LOADED', snapshot: snapshot([changed]) });
    expect(root().style.getPropertyValue('--page')).toBe('#1e1e2e');
    expect(JSON.parse(localStorage.getItem('sakuban_theme_cache')!).colors.page).toBe('#1e1e2e');
    actor.stop();
  });

  it('is a pure decision that can be checked on its own', () => {
    const next = takeUpThemes({ canvasTheme: 'paper', appliedGeneration: 'g0', published: [] }, snapshot([DAYBREAK], { theme: 'daybreak', generation: 'g1' }));
    expect(next).toEqual({ canvasTheme: 'daybreak', published: [DAYBREAK], appliedGeneration: 'g1', takenUp: { name: 'Daybreak', reason: 'chosen' } });
    expect(takeUpThemes({ canvasTheme: 'paper', appliedGeneration: 'g1', published: [] }, snapshot([DAYBREAK], { theme: 'daybreak', generation: 'g1' })).canvasTheme).toBe('paper');
  });
});

describe('a look that changes without anything being chosen', () => {
  const REPAINTED: PublishedTheme = { ...NIGHTFALL, colors: { ...NIGHTFALL.colors, page: '#1e1e2e' } };

  it('says so when the colours of the theme in use are replaced under its name', () => {
    // Found in review: the page repainted without a word, since no new choice had been made.
    const actor = start();
    actor.send({ type: 'THEMES_LOADED', snapshot: snapshot([NIGHTFALL]) });
    actor.send({ type: 'SET_THEME', theme: 'nightfall' });
    expect(actor.getSnapshot().context.takenUp).toBeNull();

    actor.send({ type: 'THEMES_LOADED', snapshot: snapshot([REPAINTED]) });
    expect(root().style.getPropertyValue('--page')).toBe('#1e1e2e');
    expect(actor.getSnapshot().context.takenUp).toEqual({ name: 'Nightfall', reason: 'changed' });
    actor.stop();
  });

  it('says so once: the same list again is not news', () => {
    const actor = start();
    actor.send({ type: 'THEMES_LOADED', snapshot: snapshot([NIGHTFALL]) });
    actor.send({ type: 'SET_THEME', theme: 'nightfall' });
    actor.send({ type: 'THEMES_LOADED', snapshot: snapshot([REPAINTED]) });
    const said = actor.getSnapshot().context.takenUp;
    actor.send({ type: 'THEMES_LOADED', snapshot: snapshot([REPAINTED]) });
    actor.send({ type: 'THEMES_LOADED', snapshot: snapshot([REPAINTED, DAYBREAK]) });
    // The very same notice, so nothing is announced twice.
    expect(actor.getSnapshot().context.takenUp).toBe(said);
    actor.stop();
  });

  it('says nothing when a theme the reader is not wearing changes', () => {
    const actor = start();
    actor.send({ type: 'THEMES_LOADED', snapshot: snapshot([NIGHTFALL, DAYBREAK]) });
    actor.send({ type: 'SET_THEME', theme: 'daybreak' });
    actor.send({ type: 'THEMES_LOADED', snapshot: snapshot([REPAINTED, DAYBREAK]) });
    expect(actor.getSnapshot().context.takenUp).toBeNull();
    actor.stop();
  });

  it('says so when the colours changed while Sakuban was closed', () => {
    localStorage.setItem('sakuban_canvas_theme', 'nightfall');
    localStorage.setItem('sakuban_theme_cache', JSON.stringify(NIGHTFALL));
    const actor = start();
    actor.send({ type: 'THEMES_LOADED', snapshot: snapshot([REPAINTED]) });
    expect(actor.getSnapshot().context.takenUp).toEqual({ name: 'Nightfall', reason: 'changed' });
    actor.stop();

    // And nothing when they did not.
    const again = start();
    again.send({ type: 'THEMES_LOADED', snapshot: snapshot([REPAINTED]) });
    expect(again.getSnapshot().context.takenUp).toBeNull();
    again.stop();
  });

  it('says so when the theme in use is no longer published', () => {
    const actor = start();
    actor.send({ type: 'THEMES_LOADED', snapshot: snapshot([NIGHTFALL]) });
    actor.send({ type: 'SET_THEME', theme: 'nightfall' });
    actor.send({ type: 'THEMES_LOADED', snapshot: snapshot([]) });
    expect(actor.getSnapshot().context.canvasTheme).toBe('system');
    expect(actor.getSnapshot().context.takenUp).toEqual({ name: 'Nightfall', reason: 'removed' });
    actor.stop();
  });

  it('a new outside choice is the news, not what it replaced', () => {
    const actor = start();
    actor.send({ type: 'THEMES_LOADED', snapshot: snapshot([NIGHTFALL]) });
    actor.send({ type: 'SET_THEME', theme: 'nightfall' });
    actor.send({ type: 'THEMES_LOADED', snapshot: snapshot([DAYBREAK], { theme: 'daybreak', generation: 'g1' }) });
    expect(actor.getSnapshot().context.takenUp).toEqual({ name: 'Daybreak', reason: 'chosen' });
    actor.stop();
  });
});

describe('starting with a published theme', () => {
  it('paints the remembered colours before the server has answered', () => {
    localStorage.setItem('sakuban_canvas_theme', 'nightfall');
    localStorage.setItem('sakuban_theme_cache', JSON.stringify(NIGHTFALL));
    const actor = start();
    expect(actor.getSnapshot().context.canvasTheme).toBe('nightfall');
    expect(root().style.getPropertyValue('--page')).toBe(NIGHTFALL.colors.page);
    expect(root().classList.contains('dark')).toBe(true);
    actor.stop();
  });

  it.each([
    ['is missing', null],
    ['is not JSON', '{'],
    ['is for another theme', JSON.stringify({ ...NIGHTFALL, id: 'other' })],
    ['carries CSS', JSON.stringify({ ...NIGHTFALL, css: 'body{display:none}' })],
    ['has a colour that is not a colour', JSON.stringify({ ...NIGHTFALL, colors: { ...NIGHTFALL.colors, page: 'url(https://example.com)' } })],
    ['has text nobody could read', JSON.stringify({ ...NIGHTFALL, colors: { ...NIGHTFALL.colors, ink: NIGHTFALL.colors.page } })],
  ])('follows the system instead when what it remembers %s', (_label, cache) => {
    localStorage.setItem('sakuban_canvas_theme', 'nightfall');
    if (cache !== null) localStorage.setItem('sakuban_theme_cache', cache);
    const actor = start();
    expect(actor.getSnapshot().context.canvasTheme).toBe('system');
    expect(root().classList.contains('theme-custom')).toBe(false);
    expect(root().style.getPropertyValue('--page')).toBe('');
    actor.stop();
  });
});

describe('painting', () => {
  it('a published theme is the built-in theme of its appearance with its colours set over it', () => {
    const meta = document.createElement('meta');
    meta.name = 'theme-color';
    document.head.append(meta);

    applyThemeToDOM(NIGHTFALL);
    expect([...root().classList].sort()).toEqual(['dark', 'theme-custom', 'theme-dark']);
    expect(root().style.colorScheme).toBe('dark');
    for (const role of THEME_ROLES) expect(root().style.getPropertyValue(`--${role}`)).toBe(NIGHTFALL.colors[role]);
    expect(root().style.getPropertyValue('--accent-on')).toBe(textOnAccent(NIGHTFALL.colors.accent));
    expect(meta.content).toBe(NIGHTFALL.colors.chrome);

    applyThemeToDOM(DAYBREAK);
    expect([...root().classList].sort()).toEqual(['theme-custom', 'theme-paper']);
    expect(root().style.colorScheme).toBe('light');
  });

  it('sets nothing but the roles and the text on the accent', () => {
    applyThemeToDOM(NIGHTFALL);
    const set = Array.from({ length: root().style.length }, (_unused, index) => root().style.item(index)).filter((name) => name.startsWith('--'));
    expect(set.sort()).toEqual([...THEME_ROLES.map((role) => `--${role}`), '--accent-on'].sort());
  });

  it('a built-in theme clears everything a published one set', () => {
    applyThemeToDOM(NIGHTFALL);
    applyThemeToDOM('solarized-light');
    expect([...root().classList]).toEqual(['theme-solarized-light']);
    for (const role of THEME_ROLES) expect(root().style.getPropertyValue(`--${role}`)).toBe('');
    expect(root().style.getPropertyValue('--accent-on')).toBe('');
  });

  it('the reader\'s own accent wins over the theme\'s', () => {
    applyThemeToDOM(NIGHTFALL, 'emerald');
    expect(root().dataset.accent).toBe('emerald');
    expect(root().style.getPropertyValue('--accent')).toBe('');
    expect(root().style.getPropertyValue('--accent-ink')).toBe('');
    expect(root().style.getPropertyValue('--accent-on')).toBe('');
    expect(root().style.getPropertyValue('--page')).toBe(NIGHTFALL.colors.page);

    applyThemeToDOM(NIGHTFALL, 'blue');
    expect(root().style.getPropertyValue('--accent')).toBe(NIGHTFALL.colors.accent);
  });

  it('follows the accent as the reader changes it', () => {
    const actor = start();
    actor.send({ type: 'THEMES_LOADED', snapshot: snapshot([NIGHTFALL]) });
    actor.send({ type: 'SET_THEME', theme: 'nightfall' });
    expect(root().style.getPropertyValue('--accent')).toBe(NIGHTFALL.colors.accent);
    actor.send({ type: 'SET_HIGHLIGHT_STYLE', style: 'violet' });
    expect(root().dataset.accent).toBe('violet');
    expect(root().style.getPropertyValue('--accent')).toBe('');
    actor.stop();
  });

  it('never sets a value that is not a plain colour, even if one got this far', () => {
    const tampered = { ...NIGHTFALL, colors: { ...NIGHTFALL.colors, page: 'red; background: url(https://example.com)', chrome: 'var(--x)' } } as PublishedTheme;
    applyThemeToDOM(tampered);
    expect(root().style.getPropertyValue('--page')).toBe('');
    expect(root().style.getPropertyValue('--chrome')).toBe('');
    expect(root().getAttribute('style')).not.toContain('url');
  });

  it('a choice that names nothing known follows the system', () => {
    expect(computeEffectiveTheme('nightfall', false, [])).toBe('paper');
    expect(computeEffectiveTheme('nightfall', true, [])).toBe('dark');
    expect(computeEffectiveTheme('nightfall', false, [NIGHTFALL])).toBe(NIGHTFALL);
    // A published theme cannot stand in for a built-in one, whatever it is called.
    expect(computeEffectiveTheme('paper', false, [{ ...NIGHTFALL, id: 'paper' }])).toBe('paper');
  });
});

describe('asking the server for themes', () => {
  const themes = vi.mocked(api.themes);
  const answer = (themesList: unknown[], selection: unknown = null) => ({ themes: themesList, selection });

  beforeEach(() => {
    themes.mockReset();
  });

  it('asks once the server is reachable, and again when the window comes to the front', async () => {
    themes.mockResolvedValue(answer([NIGHTFALL]));
    const onThemes = vi.fn();
    const { rerender } = renderHook(({ connected }) => usePublishedThemes(connected, onThemes), { initialProps: { connected: false } });
    window.dispatchEvent(new Event('focus'));
    expect(themes).not.toHaveBeenCalled();

    rerender({ connected: true });
    await waitFor(() => expect(onThemes).toHaveBeenCalledTimes(1));
    expect(onThemes).toHaveBeenLastCalledWith({ themes: [NIGHTFALL], selection: null });

    act(() => void window.dispatchEvent(new Event('focus')));
    await waitFor(() => expect(onThemes).toHaveBeenCalledTimes(2));

    // Offline again: the window coming forward asks nothing.
    rerender({ connected: false });
    window.dispatchEvent(new Event('focus'));
    expect(themes).toHaveBeenCalledTimes(2);
  });

  it('hands on only what checks out', async () => {
    themes.mockResolvedValue(answer([NIGHTFALL, { ...DAYBREAK, css: 'x' }, { ...DAYBREAK, id: 'paper' }], { theme: '../x', generation: 'g' }));
    const onThemes = vi.fn();
    renderHook(() => usePublishedThemes(true, onThemes));
    await waitFor(() => expect(onThemes).toHaveBeenCalled());
    expect(onThemes).toHaveBeenCalledWith({ themes: [NIGHTFALL], selection: null });
  });

  it('ignores an answer that a newer request has overtaken', async () => {
    const pending: Array<(value: unknown) => void> = [];
    themes.mockImplementation(() => new Promise((resolve) => pending.push(resolve)));
    const onThemes = vi.fn();
    renderHook(() => usePublishedThemes(true, onThemes));
    window.dispatchEvent(new Event('focus'));
    expect(pending).toHaveLength(2);

    await act(async () => {
      pending[1](answer([NIGHTFALL]));
      pending[0](answer([]));
    });
    expect(onThemes).toHaveBeenCalledTimes(1);
    expect(onThemes).toHaveBeenCalledWith({ themes: [NIGHTFALL], selection: null });
  });

  it('keeps what it has when the server cannot be asked', async () => {
    themes.mockRejectedValue(new Error('offline'));
    const onThemes = vi.fn();
    renderHook(() => usePublishedThemes(true, onThemes));
    await act(async () => {});
    expect(onThemes).not.toHaveBeenCalled();
  });
});

describe('the Appearance menu', () => {
  const bar = (overrides: Partial<Parameters<typeof TopBar>[0]> = {}) => {
    const props = {
      readOnly: false,
      onToggleReadOnly: vi.fn(),
      theme: 'system',
      accent: 'blue' as const,
      published: [NIGHTFALL, DAYBREAK],
      themeAccent: null,
      onTheme: vi.fn(),
      onAccent: vi.fn(),
      ...overrides,
    };
    render(<TopBar {...props} />);
    return props;
  };

  it('lists published themes after the built-in ones and picks one', async () => {
    const props = bar();
    await userEvent.click(screen.getByRole('button', { name: 'Appearance' }));
    expect(screen.getByText('Published')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Nightfall' }));
    expect(props.onTheme).toHaveBeenCalledWith('nightfall');
  });

  it('has no Published heading when nothing is published', async () => {
    bar({ published: [] });
    await userEvent.click(screen.getByRole('button', { name: 'Appearance' }));
    expect(screen.queryByText('Published')).toBeNull();
    expect(screen.getByRole('button', { name: 'Blue accent' })).toBeTruthy();
  });

  it('shows a name as text, whatever is in it', async () => {
    bar({ published: [{ ...NIGHTFALL, name: '<img src=x onerror=alert(1)>' }] });
    await userEvent.click(screen.getByRole('button', { name: 'Appearance' }));
    expect(screen.getByText('<img src=x onerror=alert(1)>')).toBeTruthy();
    expect(document.querySelector('img[src="x"]')).toBeNull();
  });

  it('offers the theme\'s own accent in place of blue while a published theme is worn', async () => {
    const props = bar({ theme: 'nightfall', themeAccent: NIGHTFALL.colors.accent });
    await userEvent.click(screen.getByRole('button', { name: 'Appearance' }));
    expect(screen.queryByRole('button', { name: 'Blue accent' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: /own accent/ }));
    expect(props.onAccent).toHaveBeenCalledWith('blue');
  });
});
