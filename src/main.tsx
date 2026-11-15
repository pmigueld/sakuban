import {createRoot} from 'react-dom/client';
import App from './App.tsx';
// The typefaces ship with the interface, so no page load reaches out to a font service.
import '@fontsource-variable/jetbrains-mono/wght.css';
import '@fontsource-variable/plus-jakarta-sans/wght.css';
import '@fontsource-variable/source-serif-4/opsz.css';
import '@fontsource-variable/source-serif-4/opsz-italic.css';
import './styles/index.css';

createRoot(document.getElementById('root')!).render(<App />);
