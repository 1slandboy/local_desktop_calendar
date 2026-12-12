import { defineConfig } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';

// Tauri expects a fixed dev port and must not clear the terminal.
export default defineConfig({
  plugins: [svelte()],
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    // devtools-out/ holds gigabytes of scratch from the real-window checks: watching it made the first e2e pages
    // time out.
    watch: { ignored: ['**/src-tauri/**', '**/devtools-out/**'] },
  },
  build: { target: 'es2022', chunkSizeWarningLimit: 150 },
});
