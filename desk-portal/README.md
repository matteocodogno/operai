# desk-portal

The **portal** of the service desk: the pages where a **guest** (a person outside wellD, listed on a project's desk) signs
in with a code sent by email, sees their desks and tickets, and opens and edits tickets
(specs/20261221-service-desk-portal). Terms: `.claude/context/glossary.md` § Service desk.

A standalone Vite + React app, deployed as its own Vercel project at `https://desk.operai.welld.io`. It is **not** a
Module Federation remote, not a `TOOLS` entry and not part of the shell: no Operai session, chrome, routes or settings
(ADR 20261221-the-desk-portal-is-a-standalone-app-outside-the-shell-that-compiles-operai-ui-itself).

## Running it

`mise run dev` serves it on `http://localhost:5190` (the port is pinned: projects-api allows exactly that origin). Alone:

```bash
pnpm install
VITE_PROJECTS_API_URL=http://localhost:8086 VITE_PRIVACY_NOTICE_URL=https://example.invalid/privacy pnpm dev
pnpm lint && pnpm test
pnpm build      # needs the same two variables; `pnpm preview` then serves it with the deployed headers
```

| Variable | |
|---|---|
| `VITE_PROJECTS_API_URL` | origin of projects-api, https (http only on localhost) |
| `VITE_PRIVACY_NOTICE_URL` | https address of wellD's privacy notice |

Both are required at build (`buildConfig.ts`); a Vercel production build also refuses a local API and the `.invalid`
placeholder. What the backends need locally: infra/README.md § Service desk portal release, "Local and e2e".

## The API it calls

Only projects-api's `/portal/v1/*` (`src/desk/portal/` there): sign-in code and verify, sign-out, the default title,
`me`, and per desk the tickets and their files. The session is an HttpOnly cookie the app cannot read. `src/lib/api.ts`
is the only place that sends credentials, and pages call it through the session's `request` (`src/lib/session.ts`), which
handles a session that ended or a desk taken away. File bytes go straight to the bucket, without credentials.

**Every rule about what a guest may see or do is the server's.** The app's router only decides what to draw.

## Rules of this app

- **Library:** `@operai/ui` and `@operai/ui/rich-text` are compiled from source through a Vite alias, with React and
  TipTap deduplicated. A change to the library reaches the portal only when the portal is rebuilt.
- **Styles and fonts:** it imports `tokens.core.css`, not `tokens.css`, and serves its own fonts
  (`src/assets/fonts/README.md`): no third party is called.
- **Content policy** (`vercel.json`): no inline script or style, only self, projects-api and the bucket. So the rich-text
  editor runs with `injectStyles={false}` and its rules are in `src/styles/prosemirror.css` (a test fails when a TipTap
  bump changes them). The dev server sends no policy: check it on `pnpm preview`.
- **Language:** the browser's, with an in-page switch (the suite's one exception to "never detect the language"). Strings
  are in `src/strings/`, `en` plus `it: Strings`; `noHardcodedStrings.test.ts` scans the pages.
- **Privacy:** the only thing stored is the chosen language (`localStorage`, `desk-portal-locale`); nothing is logged to
  the console; a tab title holds no personal data and no ticket text (`src/lib/boundaries.test.ts`).
- **No Operai branding:** guests see the desk's title, or the default one.
- **Descriptions** are rebuilt by `src/lib/safeDoc.ts` before they are drawn; a new editor node or mark is added there.
- **Pages** are declared in `src/router.ts`; a page that needs a session goes under `guestRoute`, with its case in
  `src/router.test.tsx`.
