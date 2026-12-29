# 20261221 — The desk portal is a standalone app outside the shell, and it compiles @operai/ui itself, because a guest is not an Operai principal and a shell route or remote would hand a guest the employees' chrome, session and navigation

**Date:** 2026-12-23  
**Status:** Accepted — decided at the gate of specs/20261221-service-desk-portal (plan § Architecture, decision P7; ADR candidate C5). It is the first app outside the shell's Module Federation singleton, a deliberate departure from ADR 20261114 for an app that is not a remote.  
**Deciders:** wellD product owner, at the plan gate; the architect proposed it in the plan  
**Project:** operai  
**Relates to:** ADR 20260709-suite-frontend-module-federation (the shell owns chrome and session, and a remote owns no auth guard); ADR 20261031-shared-ui-library-consumed-as-source (the library compiled from source); ADR 20261114-operai-ui-shared-singleton-provided-by-the-shell (the singleton for remotes, which this app is not); ADR 20260804-shell-identity-scoped-non-tool-screens-account-route (what the shell may own for signed-in employees); ADR 20260607-sign-in-page-hosted-by-auth-service (the central sign-in page, which a guest does not use); ADR 20261221-a-guest-is-a-principal-of-projects-api-signed-in-with-an-emailed-code-and-an-opaque-session-never-an-operai-account (the session the portal holds).

---

## Context

The desk portal is where a guest signs in with a code, sees their desks, reads tickets and opens them. A guest is not an Operai principal. The shell is built for Operai principals: it holds the JWT session, redirects unauthenticated users to the Operai sign-in page, and mounts the tools listed in `TOOLS`. ADR 20260709 has every tool mounted inside that shell and holds no separate chrome. The spec requires that a guest never reaches an Operai screen or route (AC-3.10). Rendering the portal's pages on the server from projects-api would duplicate the React design system and the rich-text editor the ticket form needs.

## Decision

We will build the portal as its own app, `desk-portal/`, outside the shell and not federated:

1. **Stack and hosting.** Vite 8, React 19, TanStack Router, Tailwind 4 and `@operai/ui`, on its own Vercel project and its own domain, `desk.operai.welld.io`. Local port 5190. It is not a remote, and the shell does not mount it.
2. **The library is compiled into the app.** It resolves `@operai/ui` through a `link:../operai-ui` devDependency, bundles it with `resolve.dedupe` and tsconfig `paths`, and compiles the `./rich-text` entry for the description editor. The shell's singleton does not exist here.
3. **Its only backend is projects-api's portal routes,** with credentials and a cookie. It calls no Operai API, uses no JWT and does not use `shell/session`.
4. **Locale.** The app sets `<html lang>` itself once at start-up, from the browser's languages, and keeps an en/it choice in `localStorage`. Nothing else is written to web storage.
5. **No link into Operai, and no third party.** The app has no Operai chrome and no route to an Operai screen. It serves its own fonts from its own origin: it imports the library's `tokens.core.css` (the tokens without the font import) and its own `@font-face` rules over committed font files. It fetches nothing from a third-party host, neither a font, a style, a script nor a picture host. Its content security policy is closed: no inline script, no inline style (the editor's injected style is off), no `'unsafe-inline'`, and connections only to projects-api and the attachment bucket (plan § Security, surface 6). Rejected: Google's font hosts, which would tell Google every guest's network address on each visit (plan D44), and `'unsafe-inline'` styles, as the shell allows.

The plan (§ Architecture, P7, and § UI surface) holds the routes, the strings and the test list. The plan's § The portal's fonts and § The portal's content policy hold the font files and the exact policy.

## Failure shape

**A surface built for one audience is reached by another, and inherits what the first audience's host gave it: its chrome, its navigation, its session, its shared components or its settings. The outsider then reaches what the host was built to keep from them, and nothing in the outsider's app says so.**

Where else the shape appears, in the mirror positions:

- **Shared component, two copies.** A library component compiled into two apps drifts from the copy in the host: a fix in one is not in the other, and the drift stays invisible until a bump. Every app that compiles a shared piece must be rebuilt and tested when the library changes. The same shape as two implementations of one rule (ADR 20261115-offer-template-self-describing-text-shared-interpreter).
- **Configuration reused across origins.** A content security policy, a cookie scope, a CORS origin or a locale rule written for one origin and copied to another gives the second origin the first one's trust. Check every such setting against the origin it is served on.
- **Gate in the app, not the server.** A route guard in the app's router is a convenience. A check the server does not repeat is not a gate. Any new page for an outsider needs its gate on the server.
- **Inbound and outbound.** An app that calls a host's routes with a host's credential, or a host page that embeds the app, carries the host's trust into the app. Recognise it when an outsider's page holds a credential the platform issued to employees.
- **Third party on an outsider's page.** A font, style, script or picture fetched from a host the platform does not run tells that host who loaded the page and from where. The outsider's network address reaches a party outside the suite, and nothing in the app says so. Every host a page for an outsider may load from, and every relaxation of its policy for inline code, has this shape, whatever the resource is for.

Recognise the shape in any new app or page that a principal the platform does not employ can reach, in any new copy of a shared component or setting, and in any new host or relaxation added to an outsider's content policy.

## Options considered

### Option A — A standalone app compiling @operai/ui itself, calling only projects-api's portal routes (chosen)

As described above.

**Pros:**
- An outsider reaches no Operai screen, route or session, and the app's failures stay the app's own.
- Its build, its domain, its content security policy and its cookie are its own. None of them changes a tool's build.

**Cons:**
- A second bundle of `@operai/ui` ships. A library change is not seen by the portal until the portal is rebuilt (plan R7). The portal needs its own changeset when its library use changes.
- Its locale detection departs from AGENTS.md's rule that the shell sets `<html lang>` once and no app detects the language. The shell cannot set it here, so the app does, and that departure needs the convention amended or an explicit exception.
- Vercel project, DNS, the bucket's cross-origin rules and the portal's content security policy are maintained by hand.

### Option B — A shell route or remote (rejected)

**Cons:** the shell's chrome is Operai's: the JWT session, the redirect to the Operai sign-in page, `TOOLS`. A4 and AC-3.10 forbid any Operai screen to a guest, and ADR 20260709 has no exception for a second audience (plan § Architecture P7).

### Option C — Server-rendered pages from projects-api, in Hono JSX as auth's sign-in page is (rejected)

**Cons:** the ticket form needs the React rich-text editor and the design system's components. Rendering them on the server would duplicate both (plan § Architecture P7).

## Consequences

**Positive:**
- The portal cannot reach an Operai route, because it has none to reach and no credential to reach one with.
- A guest's session and the employees' session never meet in one browser state.

**Negative / trade-offs:**
- Two copies of the library in production, kept in step by rebuilding the portal on each library change (R7; `mise run ui:check` builds and tests it).
- A documented departure from the locale convention (see Options A).
- The fonts are a committed copy, not a package dependency: a font change is a reviewed file change with its checksums (plan § The portal's fonts).
- A new host or a relaxed rule in the portal's content policy is a decision of this ADR's kind, checked on a built preview (plan § The portal's content policy).

**Risks:**
- **Drift between the portal's copy and the library** (R7). Mitigation: the portal's build and tests run in `mise run ui:check`, and a library API change needs a portal changeset.
- **Same-site cookie assumption** (R1). The portal and projects-api must share a registrable domain for `SameSite=Strict` to travel. The plan's early check is a stub page on the production domain before the UI work.

## Compliance notes

- GDPR / data-protection impact: **low**. The app stores nothing personal at rest: the session is an HttpOnly cookie, and only the locale is kept in `localStorage`. Its content security policy limits outbound calls to the suite's own services and the attachment bucket. Its fonts come from its own origin, so a guest's network address reaches no font host.
- Data residency: compliant. The portal's static assets are served from Vercel, like the other frontends. It transmits data only to projects-api and the EU attachment bucket.
- Audit trail: not required by this ADR.

---

*This ADR was generated during a WellForge spec-driven session. Review and amend before committing.*
