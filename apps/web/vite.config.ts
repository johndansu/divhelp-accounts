import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      // src/offline-worker.ts registers sw.js on office PCs and sw-phone.js elsewhere.
      injectRegister: false,
      manifest: {
        name: 'Divhelp Accounts',
        short_name: 'Divhelp',
        description: 'School accounts: fees, payments, salaries, stock and assets.',
        // Same values as --primary-900 and --surface in docs/05-brand-tokens.md.
        theme_color: '#1C1E21',
        background_color: '#F3F2EF',
        display: 'standalone',
        start_url: '/',
        // Both schools' crests side by side (John, 1 Jan 2027): a home-screen icon cannot
        // take turns like the menu's mark. The maskable one keeps them inside the safe circle.
        icons: [
          { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
          {
            src: '/icons/icon-maskable-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ],
      },
      workbox: {
        // Fonts are self-hosted and precached so the app looks the same offline, and so is
        // sqlite3.wasm: the PC's database must open with no connection (docs/06). The PDFs embed
        // the TrueType copies of the print font (docs/10), so those are kept too.
        globPatterns: ['**/*.{js,css,html,woff2,ttf,wasm,png}'],
        // A new version takes over at once, as before. With injectRegister off the plugin no
        // longer adds this by itself, and an office PC would wait for a message nobody sends.
        skipWaiting: true,
        clientsClaim: true,
        cleanupOutdatedCaches: true,
      },
    }),
  ],
  server: {
    port: 5173,
    strictPort: true,
    // The API on the same origin, as Nginx serves it in production, so the SameSite=Strict
    // sign-in cookies are sent and no CORS is needed.
    proxy: {
      '/api': {
        // The browser tests point this at their own API on another port.
        target: process.env.DIVHELP_API_URL ?? 'http://localhost:3000',
        rewrite: (path) => path.replace(/^\/api/, ''),
      },
    },
  },
  build: {
    // Some office PCs run Windows 7 or 8.1, where Chrome and Edge stop at 109 (CLAUDE.md).
    // tsconfig keeps the JavaScript library at ES2022 for the same reason.
    target: ['chrome109', 'edge109'],
    // Read by scripts/check-bundle.mjs, which keeps the Proprietor's screens under 200 KB.
    manifest: true,
  },
  // SQLite ships its own WebAssembly file, which Vite's pre-bundling would lose.
  optimizeDeps: { exclude: ['@sqlite.org/sqlite-wasm'] },
  worker: { format: 'es' },
  test: {
    exclude: [...configDefaults.exclude, 'e2e/**'],
    passWithNoTests: true,
  },
});
