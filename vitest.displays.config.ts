import { defineConfig } from 'vitest/config';
import base from './vitest.config.js';

// These browsers have a separate install step. Keep them out of test:unit.
export default defineConfig({
  ...base,
  test: {
    ...base.test,
    include: ['test/presentDisplays.spec.ts'],
    hookTimeout: 90_000,
    testTimeout: 45_000,
  },
});
