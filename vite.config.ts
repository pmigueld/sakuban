import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import {defineConfig} from 'vite';
import {workerCount, workerShare} from './scripts/test-run.ts';

export default defineConfig(() => {
  const workers = process.env.VITEST ? workerCount(process.env.SAKUBAN_TEST_WORKERS, workerShare()) : undefined;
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
      watch: {ignored: ['.sakuban', '.cindy-worktrees'].map((dir) => `${path.resolve(import.meta.dirname, dir)}/**`)},
    },
    test: {
      globals: true,
      maxWorkers: workers,
      testTimeout: 30_000,
      hookTimeout: 30_000,
      vmMemoryLimit: '300MB',
      globalSetup: ['./scripts/test-run.ts'],
      exclude: ['**/node_modules/**', '**/dist/**', '**/.sakuban/**', '**/.cindy-worktrees/**'],
      projects: [
        {
          extends: true,
          test: {
            name: 'server',
            include: ['server/test/**/*.test.ts'],
            benchmark: { include: ['bench/server/**/*.bench.ts'] },
            environment: 'node',
            pool: 'threads',
          },
        },
        {
          extends: true,
          test: {
            name: 'client',
            include: ['src/test/**/*.test.ts', 'src/test/**/*.test.tsx'],
            benchmark: { include: ['bench/ui/**/*.bench.tsx'] },
            exclude: ['src/test/regressions/bugs-theme-build.property.test.ts'],
            environment: 'jsdom',
            setupFiles: './src/test/setup.ts',
            pool: 'vmThreads',
          },
        },
        {
          extends: true,
          test: {
            name: 'build',
            include: ['src/test/regressions/bugs-theme-build.property.test.ts'],
            benchmark: { include: [] },
            environment: 'node',
            setupFiles: [],
            pool: 'threads',
          },
        },
      ],
    },
  };
});
