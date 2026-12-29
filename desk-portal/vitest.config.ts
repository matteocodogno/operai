import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

const operaiUi = (file: string) => fileURLToPath(new URL(`../operai-ui/src/${file}`, import.meta.url))

export default defineConfig({
  resolve: {
    // One React for the app and the library's source (ADR 20261031-shared-ui-library-consumed-as-source).
    dedupe: [
      'react',
      'react-dom',
      '@tiptap/core',
      '@tiptap/extension-list',
      '@tiptap/extensions',
      '@tiptap/pm',
      '@tiptap/react',
      '@tiptap/starter-kit',
    ],
    alias: [
      { find: /^@operai\/ui\/rich-text$/, replacement: operaiUi('richText.ts') },
      { find: /^@operai\/ui$/, replacement: operaiUi('index.ts') },
    ],
  },
  test: {
    environment: 'node',
    include: ['src/**/*.{test,spec}.{ts,tsx}'],
    setupFiles: ['./src/test-support/vitestSetup.ts'],
    // Stand-ins for the build's variables: no test reaches a network.
    env: {
      VITE_PROJECTS_API_URL: 'http://localhost:8086',
      VITE_PRIVACY_NOTICE_URL: 'https://privacy.test/notice',
    },
  },
})
