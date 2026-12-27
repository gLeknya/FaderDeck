import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const __dirname = fileURLToPath(new URL('.', import.meta.url));

export default defineConfig({
  root: 'ui',
  base: './',
  build: {
    outDir: resolve(__dirname, 'ui/dist'),
    emptyOutDir: true,
    target: 'es2022',
    minify: 'esbuild',
    rollupOptions: {
      input: {
        main: resolve(__dirname, 'ui/index.html'),
        volumeHud: resolve(__dirname, 'ui/overlay/volume-hud.html'),
        debugPanel: resolve(__dirname, 'ui/overlay/debug-panel.html')
      }
    }
  },
  server: {
    port: 5173,
    strictPort: true
  }
});
