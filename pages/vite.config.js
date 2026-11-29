import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

// Relative paths: the build works at any address. Only the share tags name the address, because link previews need
// it whole; a move changes those tags and SITE_URL in tests/test_pages_public.py.
// The design contract at the top of the source page is for authors; visitors do not need it.
const stripAuthorComments = {
  name: 'strip-author-comments',
  transformIndexHtml: (html) => html.replace(/<!--[\s\S]*?-->\s*/g, ''),
};

export default defineConfig({
  base: './',
  plugins: [stripAuthorComments],
  build: {
    rollupOptions: {
      input: {
        main: fileURLToPath(new URL('./index.html', import.meta.url)),
        guide: fileURLToPath(new URL('./guide/index.html', import.meta.url)),
      },
    },
  },
});
