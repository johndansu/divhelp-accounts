import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      manifest: {
        name: 'Divhelp Accounts',
        short_name: 'Divhelp',
        description: 'School accounts: fees, payments, salaries, stock and assets.',
        // Same values as --navy-900 and --surface in docs/05-brand-tokens.md.
        theme_color: '#13213D',
        background_color: '#F5F6F8',
        display: 'standalone',
        start_url: '/',
        // App icons come once the school logo is settled (docs/05, DECIDE on brand colours).
        icons: [],
      },
      workbox: {
        // Fonts are self-hosted and precached so the app looks the same offline.
        globPatterns: ['**/*.{js,css,html,woff2}'],
      },
    }),
  ],
  server: {
    port: 5173,
    strictPort: true,
    // The API on the same origin, as Nginx serves it in production, so the SameSite=Strict
    // sign-in cookies are sent and no CORS is needed.
    proxy: {
      '/api': { target: 'http://localhost:3000', rewrite: (path) => path.replace(/^\/api/, '') },
    },
  },
  test: {
    exclude: [...configDefaults.exclude, 'e2e/**'],
    passWithNoTests: true,
  },
});
