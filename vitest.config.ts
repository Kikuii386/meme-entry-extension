import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    include: ['tests/**/*.test.ts'],
    // the extension's own console.warn lines (errors it records on purpose in tests)
    onConsoleLog: (log) => !log.includes('[meme-entry]'),
  },
});
