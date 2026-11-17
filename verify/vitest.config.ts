// The exhaustive checks under verify/ are slower than unit tests, so `bun run test` leaves them out.
// Run them with `bun run verify`.
import { defineConfig, mergeConfig } from 'vitest/config';
import base from '../vite.config.ts';

export default defineConfig((env) =>
  mergeConfig(typeof base === 'function' ? base(env) : base, {
    test: {
      include: ['verify/**/*.check.ts'],
      testTimeout: 600_000,
    },
  })
);
