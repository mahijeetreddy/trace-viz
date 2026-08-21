import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  base: './',
  plugins: [react(), tailwindcss()],
  worker: { format: 'es' },
  build: {
    target: 'es2022',
    // Pyodide is loaded from the CDN at runtime, never bundled. The budget in
    // PLAN §10 (≤300KB gzipped) is for this bundle only.
    rollupOptions: { external: [/^https:\/\/cdn\.jsdelivr\.net\//] },
  },
  optimizeDeps: { exclude: ['pyodide'] },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
  },
});
