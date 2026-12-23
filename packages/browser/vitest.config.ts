import { defineConfig } from 'vitest/config';

// The tests open a real browser, so they get more time than a unit test.
export default defineConfig({ test: { include: ['src/**/*.test.ts'], testTimeout: 30_000, hookTimeout: 30_000 } });
