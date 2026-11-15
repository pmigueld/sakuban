import { useEffect } from 'react';
import { api } from '../../api/client';
import { parseThemesSnapshot, type ThemesSnapshot } from '../../core/theme';

/**
 * Asks the server which themes are published and which one was chosen outside the page: once the
 * server can be reached, again after every reconnect, and whenever the window comes back to the
 * front, which is when someone returns from the program they asked for a theme in. Nothing is
 * pushed to the page and nothing watches the folder.
 */
export function usePublishedThemes(connected: boolean, onThemes: (snapshot: ThemesSnapshot) => void): void {
  useEffect(() => {
    if (!connected) return;
    let latest = 0;
    let gone = false;
    const refresh = () => {
      const mine = ++latest;
      api
        .themes()
        .then((answer) => {
          // An answer that a newer request has overtaken says nothing about the present.
          if (!gone && mine === latest) onThemes(parseThemesSnapshot(answer));
        })
        .catch(() => {
          // Themes are a nicety: the page keeps what it has.
        });
    };
    refresh();
    window.addEventListener('focus', refresh);
    return () => {
      gone = true;
      window.removeEventListener('focus', refresh);
    };
  }, [connected, onThemes]);
}
