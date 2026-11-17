import {createRoot} from 'react-dom/client';
import App from './App.tsx';
// The typefaces ship with the interface, so no page load reaches out to a font service.
import '@fontsource-variable/jetbrains-mono/wght.css';
import '@fontsource-variable/plus-jakarta-sans/wght.css';
import '@fontsource-variable/source-serif-4/opsz.css';
import '@fontsource-variable/source-serif-4/opsz-italic.css';
import './styles/index.css';

const root = createRoot(document.getElementById('root')!);

// The kit laid out on every material, for checking a theme by eye. Never part of a build.
if (import.meta.env.DEV && new URLSearchParams(location.search).has('kit')) {
  void import('./ui/gallery/Gallery.tsx').then(({ Gallery }) => root.render(<Gallery />));
} else {
  root.render(<App />);
}
