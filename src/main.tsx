import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import '@fontsource-variable/jetbrains-mono/wght.css';
import '@fontsource-variable/plus-jakarta-sans/wght.css';
import '@fontsource-variable/source-serif-4/opsz.css';
import '@fontsource-variable/source-serif-4/opsz-italic.css';
import './styles/index.css';

const root = createRoot(document.getElementById('root')!);

if (import.meta.env.DEV && new URLSearchParams(location.search).has('kit')) {
  void import('./ui/gallery/Gallery.tsx').then(({ Gallery }) => root.render(<Gallery />));
} else {
  root.render(<App />);
}
