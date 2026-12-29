/** What the build was given. Read when used, never stored. */
export const apiOrigin = (): string => new URL(import.meta.env.VITE_PROJECTS_API_URL).origin

export const privacyNoticeUrl = (): string => import.meta.env.VITE_PRIVACY_NOTICE_URL
