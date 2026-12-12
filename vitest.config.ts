import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  test: {
    globals: true,
    environment: 'node',
    include: ['tests/**/*.test.{ts,tsx}'],
    // UI test files opt into jsdom with a `// @vitest-environment jsdom` docblock.
    setupFiles: ['tests/setup.ts'],
  },
});
