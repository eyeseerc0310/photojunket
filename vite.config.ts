import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

// Relative base so the same build works on github.io/<repo>/ or a custom domain.
export default defineConfig({
  base: './',
  worker: { format: 'es' },
  build: { target: 'es2022', chunkSizeWarningLimit: 4000 },
  optimizeDeps: { exclude: ['libraw-wasm', '@mediapipe/tasks-vision'] },
  plugins: [
    VitePWA({
      registerType: 'prompt',
      injectRegister: false,
      includeAssets: ['icon.svg', 'icon-192.png', 'icon-512.png', 'icon-maskable.png', 'apple-touch-icon.png'],
      manifest: {
        name: 'Photojunket',
        short_name: 'Photojunket',
        description: 'A private photo editor that works offline. Your photos never leave your device.',
        theme_color: '#000000',
        background_color: '#000000',
        display: 'standalone',
        orientation: 'any',
        start_url: './',
        scope: './',
        icons: [
          { src: 'icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'icon-maskable.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
        file_handlers: [
          { action: './', accept: { 'image/*': ['.jpg', '.jpeg', '.png', '.heic', '.heif', '.raf', '.cr2', '.cr3', '.nef', '.arw', '.dng'] } },
        ],
      } as any,
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,png,wasm,ico,webmanifest}'],
        globIgnores: ['mediapipe/**', 'models/**'],
        maximumFileSizeToCacheInBytes: 30 * 1024 * 1024,
        navigateFallback: 'index.html',
        runtimeCaching: [
          {
            // AI models: fetched the first time a smart mask is used, then kept for offline use.
            urlPattern: ({ url }) => url.pathname.includes('/models/') || url.pathname.includes('/mediapipe/'),
            handler: 'CacheFirst',
            options: { cacheName: 'pj-models', expiration: { maxEntries: 20 } },
          },
        ],
      },
    }),
  ],
});
