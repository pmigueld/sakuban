import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import { openInitialSession } from './lib/session';
import './index.css';

async function start() {
  // Dev-only: `?mock-tauri` simulates the desktop shell in a normal browser.
  if (import.meta.env.DEV && new URLSearchParams(location.search).has('mock-tauri')) {
    (await import('./dev/tauriMock')).installTauriMock();
  }
  const root = createRoot(document.getElementById('root')!);
  // Load the document before the first render so the UI never flashes the sample spec.
  const session = await openInitialSession();
  root.render(<App initialSession={session} />);
}

start();
