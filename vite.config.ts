import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import {defineConfig} from 'vite';

export default defineConfig(() => {
  return {
    plugins: [react(), tailwindcss()],
    resolve: {
      alias: {
        '@': path.resolve(import.meta.dirname, '.'),
      },
    },
    build: {
      // A small file would otherwise be written into the stylesheet as a `data:` address, and the
      // page's policy loads fonts from its own origin only: two subsets of the faces were blocked.
      assetsInlineLimit: 0,
    },
    server: {
      port: 3000,
      host: '127.0.0.1',
      // Run records and other tools' worktrees inside this folder must never trigger a reload. The
      // patterns are anchored to the project root: the project may itself live inside such a folder.
      watch: {ignored: ['.sakuban', '.cindy-worktrees'].map((dir) => `${path.resolve(import.meta.dirname, dir)}/**`)},
    },
    test: {
      globals: true,
      environment: 'jsdom',
      setupFiles: './src/test/setup.ts',
      exclude: ['**/node_modules/**', '**/dist/**', '**/.sakuban/**', '**/.cindy-worktrees/**'],
    },
  };
});
