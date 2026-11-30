import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import {defineConfig} from 'vite';

const ignored = ['.sakuban', '.cindy-worktrees', 'src-tauri'].map(
  (dir) => `${path.resolve(import.meta.dirname, dir).replaceAll('\\', '/')}/**`,
);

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
      watch: {ignored},
    },
  };
});
