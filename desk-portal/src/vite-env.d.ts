/// <reference types="vite/client" />

/** The two public, build-time variables (buildConfig.ts refuses a build without them). */
interface ImportMetaEnv {
  readonly VITE_PROJECTS_API_URL: string
  readonly VITE_PRIVACY_NOTICE_URL: string
}
