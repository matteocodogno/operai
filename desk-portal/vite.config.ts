import { defineConfig, loadEnv, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { LOCAL_API_ORIGIN, LOCAL_BUCKET_ORIGIN, buildProblems, previewHeaders } from './buildConfig.ts'

// specs/20261221-service-desk-portal: the service desk portal, a standalone app for people outside wellD
// (ADR 20261221-the-desk-portal-is-a-standalone-app-outside-the-shell-that-compiles-operai-ui-itself). Not a
// Module Federation remote: it compiles @operai/ui into its own bundle, so a change to the library reaches it only
// when it is rebuilt.
const vercel = JSON.parse(readFileSync(new URL('./vercel.json', import.meta.url), 'utf-8'))

const operaiUi = (file: string) => fileURLToPath(new URL(`../operai-ui/src/${file}`, import.meta.url))
const TIPTAP_PACKAGES = [
  '@tiptap/core',
  '@tiptap/extension-list',
  '@tiptap/extensions',
  '@tiptap/pm',
  '@tiptap/react',
  '@tiptap/starter-kit',
]

/** No build without the two public variables (AC-3.11: no page goes out without the privacy link). */
function requireBuildVariables(): Plugin {
  return {
    name: 'desk-portal:build-variables',
    apply: 'build',
    config(config, { mode }) {
      // Read as Vite reads them into `import.meta.env`, so what is checked is what is built in.
      const directory = resolve(config.root ?? process.cwd(), config.envDir || '.')
      // Vercel says which deployment it is building; a preview or a local build may use the placeholder.
      const production = process.env.VERCEL_ENV === 'production'
      const problems = buildProblems(loadEnv(mode, directory, 'VITE_'), { production })
      if (problems.length > 0) throw new Error(`desk-portal cannot be built:\n- ${problems.join('\n- ')}`)
    },
  }
}

export default defineConfig(({ mode, isPreview }) => ({
  resolve: {
    // Exact matches, so `@operai/ui` is not a prefix of the other entry.
    alias: [
      { find: /^@operai\/ui\/rich-text$/, replacement: operaiUi('richText.ts') },
      { find: /^@operai\/ui$/, replacement: operaiUi('index.ts') },
    ],
    // One React and one TipTap: the library's imports resolve from this project (operai-ui/node_modules does not
    // exist on Vercel).
    dedupe: ['react', 'react-dom', ...TIPTAP_PACKAGES],
  },
  plugins: [requireBuildVariables(), react()],
  build: {
    // The content policy refuses `data:` fonts: every asset is a file.
    assetsInlineLimit: 0,
  },
  server: {
    // Pinned (5190): projects-api allows exactly this origin locally (DESK_PORTAL_URL). No content policy here:
    // the dev server needs inline styles, so the policy is checked on a built preview.
    port: 5190,
    strictPort: true,
  },
  preview: {
    port: 5190,
    strictPort: true,
    headers: isPreview
      ? previewHeaders(vercel, {
          apiOrigin: new URL(
            loadEnv(mode, fileURLToPath(new URL('.', import.meta.url)), 'VITE_').VITE_PROJECTS_API_URL ||
              LOCAL_API_ORIGIN,
          ).origin,
          bucketOrigin: LOCAL_BUCKET_ORIGIN,
        })
      : undefined,
  },
}))
