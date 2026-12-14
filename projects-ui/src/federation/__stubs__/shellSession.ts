// Test-only resolution stub for the `shell/session` federated module
// (specs/20261103-projects). vitest.config.ts aliases the specifier here so Vite's import
// analysis can resolve it; every test that relies on shell/session overrides
// these exports with vi.mock. In production the specifier resolves through
// @module-federation/vite (vite.config.ts `remotes`).
export const useSession = () => ({ data: null })
export const apiFetch = async (input: RequestInfo | URL, init?: RequestInit) => fetch(input, init)
export const getProjectsApiBaseUrl = () => ''
export const getAuthBaseUrl = () => ''
export const getActivitiesApiBaseUrl = () => ''
export const getMeetingsApiBaseUrl = () => ''
export const getHoursApiBaseUrl = () => ''

// No capability by default: a test of something capability-gated says what it grants.
export const usePermissions = () => ({
  epoch: 0,
  apps: [] as string[],
  roles: [] as string[],
  departments: [] as string[],
  permissions: [] as { resource: string; action: string; conditions?: unknown }[],
})
