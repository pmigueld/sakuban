import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import {defineConfig} from 'vite';

const normalise = (file: string) => path.resolve(file).replaceAll('\\', '/');
const ignoredRoots = ['.sakuban', '.cindy-worktrees', 'src-tauri'].map((dir) =>
  normalise(path.resolve(import.meta.dirname, dir)),
);
const ignored = (file: string) => {
  const target = normalise(file);
  return ignoredRoots.some((root) => target === root || target.startsWith(`${root}/`));
};

export default defineConfig(() => {
  return {
    plugins: [react(), tailwindcss()],
    resolve: {
      alias: {
        '@': path.resolve(import.meta.dirname, '.'),
      },
    },
    build: {
      assetsInlineLimit: 0,
    },
    server: {
      port: 3000,
      host: '127.0.0.1',
      watch: {ignored, disableGlobbing: true},
    },
  };
});
