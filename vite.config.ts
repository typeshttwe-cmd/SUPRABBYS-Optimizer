import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  root: 'src/renderer',
  base: './',
  plugins: [react()],
  build: {
    outDir: '../../dist/renderer',
    emptyOutDir: true,
    target: 'chrome130',
    // The tweak database + engine ship in the main chunk; loaded from local disk in Electron.
    chunkSizeWarningLimit: 700,
    sourcemap: false,
  },
  server: { port: 5199, strictPort: true },
});
